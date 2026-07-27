import io
import json
import sys
from pathlib import Path
from zipfile import ZipFile

from fastapi.testclient import TestClient
from PIL import Image


SERVICE_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVICE_ROOT))

from app.config import Settings
from app.main import create_app


def png_bytes(size: tuple[int, int] = (4, 4), color: str = "red") -> bytes:
    output = io.BytesIO()
    Image.new("RGB", size, color).save(output, format="PNG")
    return output.getvalue()


def animated_gif_bytes() -> bytes:
    output = io.BytesIO()
    first = Image.new("RGB", (2, 2), "red")
    second = Image.new("RGB", (2, 2), "blue")
    first.save(output, format="GIF", save_all=True, append_images=[second], loop=0)
    return output.getvalue()


class FakeEngine:
    model_name = "fake-model"
    model_version = "1.2.3"

    def __init__(self, *, fail: bool = False):
        self.ready = False
        self.fail = fail

    def is_ready(self) -> bool:
        return self.ready

    def load(self) -> None:
        if self.fail:
            raise RuntimeError("secret engine failure")
        self.ready = True

    def alpha(self, source_bytes: bytes) -> Image.Image:
        if self.fail:
            raise RuntimeError("secret engine failure")
        with Image.open(io.BytesIO(source_bytes)) as source:
            size = source.size
        self.ready = True
        alpha = Image.new("L", size, 0)
        for y in range(1, max(1, size[1] - 1)):
            for x in range(1, max(1, size[0] - 1)):
                alpha.putpixel((x, y), 255)
        return alpha


def client_for(engine: FakeEngine, **overrides) -> TestClient:
    values = {
        "service_token": "test-token",
        "model_name": "fake-model",
        "max_bytes": 1024 * 1024,
        "max_pixels": 100,
    }
    values.update(overrides)
    return TestClient(create_app(Settings(**values), engine))


def test_health_reports_liveness_and_inference_readiness():
    engine = FakeEngine()
    client = client_for(engine)

    assert client.get("/health/live").json() == {"status": "ok"}
    before = client.get("/health/ready")
    assert before.status_code == 503
    assert before.json() == {"status": "not_ready", "model": "fake-model"}

    processed = client.post(
        "/v1/remove-background",
        headers={"X-Service-Token": "test-token"},
        files={"file": ("product.png", png_bytes(), "image/png")},
    )
    assert processed.status_code == 200
    after = client.get("/health/ready")
    assert after.status_code == 200
    assert after.json() == {"status": "ready", "model": "fake-model"}


def test_preload_setting_loads_model_during_application_startup():
    engine = FakeEngine()
    settings = Settings(
        service_token="test-token",
        model_name="fake-model",
        max_bytes=1024,
        max_pixels=100,
        preload_model=True,
    )

    with TestClient(create_app(settings, engine)) as client:
        readiness = client.get("/health/ready")

    assert readiness.status_code == 200
    assert readiness.json() == {"status": "ready", "model": "fake-model"}


def test_remove_background_returns_exact_zip_contract():
    response = client_for(FakeEngine()).post(
        "/v1/remove-background",
        headers={"X-Service-Token": "test-token"},
        files={"file": ("product.png", png_bytes(), "image/png")},
    )

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/zip")
    with ZipFile(io.BytesIO(response.content)) as archive:
        assert set(archive.namelist()) == {"cutout.png", "mask.png", "white.png", "metadata.json"}
        metadata = json.loads(archive.read("metadata.json"))
        assert metadata["schemaVersion"] == 1
        assert metadata["modelName"] == "fake-model"
        assert metadata["modelVersion"] == "1.2.3"
        assert metadata["width"] == 4
        assert metadata["height"] == 4


def test_remove_background_rejects_missing_or_wrong_service_token():
    client = client_for(FakeEngine())
    request = {"files": {"file": ("product.png", png_bytes(), "image/png")}}

    missing = client.post("/v1/remove-background", **request)
    wrong = client.post("/v1/remove-background", headers={"X-Service-Token": "wrong"}, **request)

    assert missing.status_code == 401
    assert missing.json() == {"error": {"code": "UNAUTHORIZED", "message": "Service authentication failed"}}
    assert wrong.status_code == 401


def test_remove_background_rejects_unsupported_mime_and_oversized_bytes():
    client = client_for(FakeEngine(), max_bytes=16)
    headers = {"X-Service-Token": "test-token"}

    unsupported = client.post(
        "/v1/remove-background",
        headers=headers,
        files={"file": ("product.gif", b"not-an-image", "image/gif")},
    )
    oversized = client.post(
        "/v1/remove-background",
        headers=headers,
        files={"file": ("product.png", png_bytes(), "image/png")},
    )

    assert unsupported.status_code == 415
    assert unsupported.json()["error"]["code"] == "UNSUPPORTED_IMAGE_TYPE"
    assert oversized.status_code == 413
    assert oversized.json()["error"]["code"] == "IMAGE_TOO_LARGE"


def test_remove_background_rejects_excessive_pixels_and_animated_input():
    client = client_for(FakeEngine(), max_pixels=4)
    headers = {"X-Service-Token": "test-token"}

    excessive = client.post(
        "/v1/remove-background",
        headers=headers,
        files={"file": ("product.png", png_bytes((3, 3)), "image/png")},
    )
    animated = client.post(
        "/v1/remove-background",
        headers=headers,
        files={"file": ("product.webp", animated_gif_bytes(), "image/webp")},
    )

    assert excessive.status_code == 422
    assert excessive.json()["error"]["code"] == "IMAGE_PIXEL_LIMIT_EXCEEDED"
    assert animated.status_code == 422
    assert animated.json()["error"]["code"] == "INVALID_IMAGE"


def test_remove_background_hides_engine_failure_details():
    response = client_for(FakeEngine(fail=True)).post(
        "/v1/remove-background",
        headers={"X-Service-Token": "test-token"},
        files={"file": ("product.png", png_bytes(), "image/png")},
    )

    assert response.status_code == 503
    assert response.json() == {
        "error": {"code": "INFERENCE_FAILED", "message": "Background removal failed"}
    }
    assert "secret engine failure" not in response.text


def test_container_and_compose_keep_inference_private_and_persistent():
    dockerfile = (SERVICE_ROOT / "Dockerfile").read_text(encoding="utf-8")
    compose = (SERVICE_ROOT.parents[1] / "docker-compose.yml").read_text(encoding="utf-8")

    assert dockerfile.startswith("FROM python:3.12-slim")
    assert "USER appuser" in dockerfile
    assert "U2NET_HOME=/models" in dockerfile
    assert 'CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8001"]' in dockerfile
    assert "background-removal:" in compose
    assert '127.0.0.1:8001:8001' in compose
    assert "rembg_models:/models" in compose
    assert "/health/ready" in compose
