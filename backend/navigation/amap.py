"""Amap Web Service transport for Guangzhou access routes."""

import logging
import os

import httpx
from fastapi import HTTPException

from .models import Geo

ENDPOINT = "https://restapi.amap.com/v5/direction/driving"
# Amap reports quota and routing failures in HTTP 200 responses as well.
QUOTA_CODES = {"10003", "10004", "10010", "10014", "10019", "10020", "10021", "10044"}
NO_ROUTE_CODES = {"20800", "20801", "20802", "20803"}


def _hide_coordinates(record):
    # httpx at INFO logs the full query string, including the key and addresses.
    return "https://restapi.amap.com/" not in record.getMessage()


logging.getLogger("httpx").addFilter(_hide_coordinates)


def configured():
    return os.getenv("RBCC_OFFLINE") != "1" and bool(os.getenv("AMAP_WEB_SERVICE_KEY", "").strip())


def coordinate(point):
    return f"{point.lng:.6f},{point.lat:.6f}"


def fetch(endpoint: str, params: dict) -> dict:
    """Only server-selected endpoints receive the Web Service key."""
    if not configured():
        raise HTTPException(503, "Amap unavailable. Check AMAP_WEB_SERVICE_KEY and RBCC_OFFLINE.")
    try:
        response = httpx.get(
            endpoint,
            params={**params, "key": os.environ["AMAP_WEB_SERVICE_KEY"].strip()},
            timeout=8,
            follow_redirects=False,
        )
        if response.status_code == 429:
            raise HTTPException(429, "Amap request limit reached. Please try again later.")
        response.raise_for_status()
        data = response.json()
    except ImportError:
        raise HTTPException(503, "Amap proxy transport unavailable.") from None
    except httpx.TimeoutException:
        raise HTTPException(504, "Amap timed out. Please try again.") from None
    except (httpx.HTTPError, httpx.InvalidURL, TypeError, ValueError, KeyError, RecursionError):
        raise HTTPException(502, "Amap did not return a usable response.") from None
    if not isinstance(data, dict):
        raise HTTPException(502, "Amap did not return a usable response.")
    code = str(data.get("infocode", "10000"))
    if code in QUOTA_CODES:
        raise HTTPException(429, "Amap request limit reached. Please try again later.")
    if code in NO_ROUTE_CODES:
        raise HTTPException(422, "No route found. Try different points or another travel mode.")
    if data.get("status") != "1" or code != "10000":
        raise HTTPException(502, "Amap rejected the request. Check the Web Service key and quota.")
    return data
