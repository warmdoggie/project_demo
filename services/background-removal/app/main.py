import io
import logging
import secrets
import time
import asyncio
from contextlib import asynccontextmanager

from fastapi import FastAPI, File, Request, UploadFile
from fastapi.responses import JSONResponse, Response
from PIL import Image, UnidentifiedImageError

from .bundle import build_result_bundle
from .config import Settings
from .image_pipeline import standardize_image
from .rembg_engine import RembgEngine


LOGGER = logging.getLogger("background_removal")
SUPPORTED_MIME_TYPES = {"image/jpeg", "image/png", "image/webp"}


class ServiceError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


def _authenticate(request: Request, settings: Settings) -> None:
    if not settings.service_token:
        return
    supplied = request.headers.get("X-Service-Token", "")
    if not supplied or not secrets.compare_digest(supplied, settings.service_token):
        raise ServiceError(401, "UNAUTHORIZED", "Service authentication failed")


def _validate_source(source_bytes: bytes, max_pixels: int) -> None:
    try:
        with Image.open(io.BytesIO(source_bytes)) as source:
            if getattr(source, "n_frames", 1) > 1:
                raise ServiceError(422, "INVALID_IMAGE", "Animated images are not supported")
            width, height = source.size
            if width <= 0 or height <= 0:
                raise ServiceError(422, "INVALID_IMAGE", "Image dimensions are invalid")
            if width * height > max_pixels:
                raise ServiceError(422, "IMAGE_PIXEL_LIMIT_EXCEEDED", "Image pixel limit exceeded")
            source.verify()
    except ServiceError:
        raise
    except (UnidentifiedImageError, OSError, ValueError) as error:
        raise ServiceError(422, "INVALID_IMAGE", "Image data is invalid") from error


def create_app(settings: Settings | None = None, engine=None) -> FastAPI:
    configured = settings or Settings.from_env()
    inference_engine = engine or RembgEngine(configured.model_name)

    @asynccontextmanager
    async def lifespan(_application: FastAPI):
        if configured.preload_model:
            try:
                await asyncio.to_thread(inference_engine.load)
            except Exception as error:
                LOGGER.exception("Background removal model preload failed", exc_info=error)
        yield

    application = FastAPI(title="FRAME Background Removal", version="1", lifespan=lifespan)

    @application.exception_handler(ServiceError)
    async def service_error_handler(_request: Request, error: ServiceError):
        return JSONResponse(
            status_code=error.status,
            content={"error": {"code": error.code, "message": error.message}},
        )

    @application.get("/health/live")
    async def liveness():
        return {"status": "ok"}

    @application.get("/health/ready")
    async def readiness():
        ready = bool(inference_engine.is_ready())
        return JSONResponse(
            status_code=200 if ready else 503,
            content={
                "status": "ready" if ready else "not_ready",
                "model": inference_engine.model_name,
            },
        )

    @application.post("/v1/remove-background")
    async def remove_background(request: Request, file: UploadFile = File(...)):
        _authenticate(request, configured)
        if file.content_type not in SUPPORTED_MIME_TYPES:
            raise ServiceError(415, "UNSUPPORTED_IMAGE_TYPE", "Image type is not supported")

        source_bytes = await file.read(configured.max_bytes + 1)
        if len(source_bytes) > configured.max_bytes:
            raise ServiceError(413, "IMAGE_TOO_LARGE", "Image exceeds the byte limit")
        _validate_source(source_bytes, configured.max_pixels)

        started = time.perf_counter()
        try:
            alpha = inference_engine.alpha(source_bytes)
            duration_ms = max(0, round((time.perf_counter() - started) * 1000))
            result = standardize_image(
                source_bytes,
                alpha,
                inference_engine.model_name,
                inference_engine.model_version,
                duration_ms,
            )
        except ValueError as error:
            raise ServiceError(422, "INVALID_IMAGE", str(error)) from error
        except Exception as error:
            LOGGER.exception("Background removal inference failed", exc_info=error)
            raise ServiceError(503, "INFERENCE_FAILED", "Background removal failed") from error

        return Response(
            content=build_result_bundle(result),
            media_type="application/zip",
            headers={"Content-Disposition": 'attachment; filename="background-removal-result.zip"'},
        )

    return application


app = create_app()
