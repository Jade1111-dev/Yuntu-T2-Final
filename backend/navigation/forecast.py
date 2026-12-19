"""A3 inference on historical Philadelphia checkpoint signs, not a live CAN feed.

Both runtimes use the same lossless GateMate LightGBM export. T2 borrows
only the *change* in the median. It does not treat a US posted waiting time
as a measurement of a specific passenger in Guangzhou.
"""

import base64
from datetime import datetime
from functools import lru_cache
import json
import math
from pathlib import Path
import struct
from typing import Literal

_MODEL = Path(__file__).resolve().parents[2] / "frontend/src/decision/phl-board.json"
Scenario = Literal["default", "busy"]


def _unpack(encoded, splits):
    raw = base64.b64decode(encoded, validate=True)
    offset = 0

    def tree():
        nonlocal offset
        tag, = struct.unpack_from("<H", raw, offset)
        offset += 2
        if tag == 0xffff:
            value, = struct.unpack_from("<d", raw, offset)
            offset += 8
            return value
        feature, threshold = splits[tag]
        return feature, threshold, tree(), tree()

    forest = []
    while offset < len(raw):
        forest.append(tree())
    if len(forest) != 500:
        raise ValueError("Incomplete A3 estimator")
    return tuple(forest)


@lru_cache(maxsize=1)
def _model():
    model = json.loads(_MODEL.read_text(encoding="utf-8"))
    for q in ("p50", "p90"):
        model[q] = _unpack(model[q], model["splits"])
    return model


def _evaluate(trees, x):
    total = 0.0
    for node in trees:
        while isinstance(node, tuple):
            node = node[2 if x[node[0]] <= node[1] else 3]
        total += node
    return total


def predict_board(station: str, target_minute: int, weekday: int, horizon_min: int,
                  observations_min: list[float]) -> tuple[float, float]:
    """Return P50 / calibrated P90 in seconds using the A3 predictor.py feature order.

    The seven readings go backwards in five-minute increments. Target minute
    and weekday (Monday=0) refer to the Philadelphia clock, not the device.
    """
    model = _model()
    w = observations_min
    if (station not in model["stations"] or str(horizon_min) not in model["offset"]
            or weekday not in range(7) or target_minute % 5
            or not 5 * 60 + horizon_min <= target_minute < 20 * 60
            or len(w) != 7 or any(type(v) not in (int, float) or not math.isfinite(v) or v < 0 for v in w)):
        raise ValueError("Invalid historical checkpoint window")
    x = [model["stations"].index(station), target_minute, weekday, horizon_min, *w,
         w[0] - w[1], w[0] - w[3], w[0] - w[6], sum(w[:4]) / 4, sum(w) / 7, max(w) - min(w)]
    med = max(0.0, _evaluate(model["p50"], x))
    high = max(med, _evaluate(model["p90"], x) + model["offset"][str(horizon_min)])
    return med * 60, high * 60


def _seconds(sample):
    target = datetime.fromisoformat(sample["target_at"])
    med, high = predict_board(sample["station"], target.hour * 60 + target.minute,
                              target.weekday(), sample["horizon_min"], sample["observations_min"])
    return math.floor(med + .5), math.floor(high + .5)


def forecast(scenario: Scenario = "default") -> dict:
    """Map a historical difference in P50 seconds onto the T2 demonstration."""
    if scenario not in ("default", "busy"):
        raise ValueError("Unknown A3 scenario")
    model = _model()
    sample = model["samples"][scenario]
    p50, p90 = _seconds(sample)
    baseline = p50 if scenario == "default" else _seconds(model["samples"]["default"])[0]
    return dict(
        **{**sample, "observations_min": list(sample["observations_min"])},
        scenario=scenario, source=model["source"], p50_s=p50, p90_s=p90,
        delta_s=p50 - baseline, label="PHL 历史看板样本 · 演示映射，非白云现场数据",
        attribution=model["attribution"],
    )
