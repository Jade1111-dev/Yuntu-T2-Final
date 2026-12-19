"""Authenticated, opt-in ticket images for the vision model."""

from contextlib import closing

from fastapi import APIRouter, Header, HTTPException, Request
from python_multipart.exceptions import FormParserError
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser

from . import accounts, usage, vision
from .navigation.t2 import graph
from .ticket_fields import ScanResult, review

MAX_BYTES = 10 * 1024 * 1024
MAX_BODY = MAX_BYTES + 64 * 1024
FILE_SCHEMA = {
    "type": "object",
    "required": ["file"],
    "properties": {"file": {"type": "string", "format": "binary"}},
}


async def read_image(request):
    # Bound the actual stream, including chunked requests. Keep the single file in RAM.
    if (
        request.headers.get("content-type", "").split(";")[0].strip().lower()
        != "multipart/form-data"
    ):
        raise HTTPException(415, "请使用 multipart/form-data 上传图片。")

    async def limited():
        total = 0
        async for chunk in request.stream():
            total += len(chunk)
            if total > MAX_BODY:
                raise HTTPException(413, "请上传 10 MB 以内的图片。")
            yield chunk

    parser = MultiPartParser(request.headers, limited(), max_files=1, max_fields=0)
    parser.spool_max_size = MAX_BODY
    parser.max_file_size = MAX_BODY  # Starlette < 0.46
    try:
        form = await parser.parse()
    except (MultiPartException, FormParserError, ValueError):
        raise HTTPException(400, "请仅上传一张机票图片。") from None
    try:
        file = form.get("file")
        if not isinstance(file, UploadFile) or not file.size:
            raise HTTPException(422, "请在 file 字段中上传一张图片。")
        if file.size > MAX_BYTES:
            raise HTTPException(413, "请上传 10 MB 以内的图片。")
        return await file.read()
    finally:
        await form.close()


def image_type(data: bytes) -> str:
    """Check the container, ignoring the upload's filename and declared MIME type."""
    if data.startswith(b"\x89PNG\r\n\x1a\n") and data[12:16] == b"IHDR":
        return "image/png"
    if data.startswith(b"\xff\xd8\xff") and len(data) > 16:
        return "image/jpeg"
    if (
        data.startswith(b"RIFF")
        and data[8:12] == b"WEBP"
        and data[12:16] in {b"VP8 ", b"VP8L", b"VP8X"}
        and len(data) > 20
    ):
        if data[12:16] == b"VP8X" and data[20] & 2:
            raise HTTPException(415, "请上传静态图片。")
        return "image/webp"
    raise HTTPException(415, "请上传 JPG、PNG 或 WebP 格式的机票截图或照片。")


def routes(connect):
    router = APIRouter()

    @router.post(
        "/api/v2/t2/ticket/scan",
        response_model=ScanResult,
        openapi_extra={
            "requestBody": {
                "required": True,
                "content": {
                    "multipart/form-data": {"schema": FILE_SCHEMA},
                },
            }
        },
    )
    async def scan_ticket(
        request: Request,
        consent: str | None = Header(
            default=None,
            alias="X-Share-With-OpenAI",
            description="Set to true only after agreeing to send this image to OpenAI.",
        ),
    ):
        """Share one ticket with OpenAI for extraction, then review before planning."""
        with closing(connect()) as db:
            owner = accounts.current(db, request)
            if not owner:
                raise HTTPException(401, "会话已过期，请刷新后再试。")
            if consent != "true":
                raise HTTPException(403, "请先确认同意将本张机票图片发送给 OpenAI。")
            key = vision.api_key()
            if not key:
                raise HTTPException(
                    503, "图片识别未启用，请配置 OPENAI_API_KEY 并关闭离线模式，或手动填写。"
                )
            accounts.limit(db, request, "ticket-scan")
        image = await read_image(request)
        media_type = image_type(image)
        try:
            await run_in_threadpool(usage.reserve, "ticket", usage.Budget(connect, owner, request))
        except usage.Blocked as exc:
            raise HTTPException(
                429 if exc.retry_after else 503,
                f"{exc}，请稍后重试或手动填写。",
                headers={"Retry-After": str(exc.retry_after)} if exc.retry_after else None,
            ) from None
        reading = await vision.extract(image, media_type, key)
        result = review(reading, graph()["gate_floors"])
        if result is None:
            raise HTTPException(
                422, "未识别到机票信息，请裁剪到单个航段并保持文字清晰，或手动填写。"
            )
        return result

    return router
