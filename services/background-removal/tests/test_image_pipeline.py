import hashlib
import io
import sys
from pathlib import Path

from PIL import Image


SERVICE_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVICE_ROOT))

from app.image_pipeline import standardize_image


def png_bytes(image: Image.Image) -> bytes:
    output = io.BytesIO()
    image.save(output, format="PNG")
    return output.getvalue()


def test_standardize_image_preserves_source_rgb_and_applies_inferred_alpha():
    source = Image.new("RGB", (4, 4))
    for y in range(4):
        for x in range(4):
            source.putpixel((x, y), (x * 40 + 5, y * 50 + 7, (x + y) * 25 + 9))
    alpha = Image.new("L", (4, 4), 0)
    alpha.putpixel((1, 1), 128)
    alpha.putpixel((2, 1), 255)
    alpha.putpixel((1, 2), 255)
    alpha.putpixel((2, 2), 255)

    result = standardize_image(png_bytes(source), alpha, "fake", "1", 7)

    cutout = Image.open(io.BytesIO(result.cutout_png)).convert("RGBA")
    mask = Image.open(io.BytesIO(result.mask_png))
    white = Image.open(io.BytesIO(result.white_png)).convert("RGB")
    assert cutout.size == source.size
    assert cutout.getpixel((1, 1))[:3] == source.getpixel((1, 1))
    assert cutout.getpixel((1, 1))[3] == 128
    assert cutout.getpixel((2, 2))[:3] == source.getpixel((2, 2))
    assert mask.mode == "L"
    assert mask.getpixel((1, 1)) == 128
    assert white.getpixel((0, 0)) == (255, 255, 255)
    assert white.getpixel((2, 2)) == source.getpixel((2, 2))
    assert result.metadata["schemaVersion"] == 1
    assert result.metadata["width"] == 4
    assert result.metadata["height"] == 4
    assert result.metadata["modelName"] == "fake"
    assert result.metadata["modelVersion"] == "1"
    assert result.metadata["durationMs"] == 7
    assert result.metadata["foregroundBoundingBox"] == [1, 1, 3, 3]
    assert result.metadata["sha256"]["cutout.png"] == hashlib.sha256(result.cutout_png).hexdigest()
    assert result.metadata["sha256"]["mask.png"] == hashlib.sha256(result.mask_png).hexdigest()
    assert result.metadata["sha256"]["white.png"] == hashlib.sha256(result.white_png).hexdigest()


def test_standardize_image_flags_empty_foreground():
    source = Image.new("RGB", (4, 4), (20, 30, 40))
    result = standardize_image(png_bytes(source), Image.new("L", (4, 4), 0), "fake", "1", 1)

    assert result.metadata["foregroundBoundingBox"] is None
    assert result.metadata["foregroundAreaRatio"] == 0.0
    assert "EMPTY_FOREGROUND" in result.metadata["riskFlags"]


def test_standardize_image_flags_full_frame_and_edge_contact():
    source = Image.new("RGB", (4, 4), (20, 30, 40))
    result = standardize_image(png_bytes(source), Image.new("L", (4, 4), 255), "fake", "1", 1)

    assert result.metadata["foregroundBoundingBox"] == [0, 0, 4, 4]
    assert result.metadata["foregroundAreaRatio"] == 1.0
    assert "FULL_FRAME_FOREGROUND" in result.metadata["riskFlags"]
    assert "TOUCHES_IMAGE_EDGE" in result.metadata["riskFlags"]


def test_standardize_image_flags_semitransparent_boundary():
    source = Image.new("RGB", (10, 10), (20, 30, 40))
    alpha = Image.new("L", (10, 10), 0)
    for y in range(2, 8):
        for x in range(2, 8):
            alpha.putpixel((x, y), 128 if x in (2, 7) or y in (2, 7) else 255)

    result = standardize_image(png_bytes(source), alpha, "fake", "1", 1)

    assert result.metadata["semiTransparentRatio"] == 0.2
    assert "SEMITRANSPARENT_BOUNDARY" in result.metadata["riskFlags"]


def test_standardize_image_rejects_animated_sources():
    first = Image.new("RGB", (2, 2), "red")
    second = Image.new("RGB", (2, 2), "blue")
    animated = io.BytesIO()
    first.save(animated, format="GIF", save_all=True, append_images=[second], loop=0)

    try:
        standardize_image(animated.getvalue(), Image.new("L", (2, 2), 255), "fake", "1", 1)
    except ValueError as error:
        assert str(error) == "Animated images are not supported"
    else:
        raise AssertionError("Expected animated input to be rejected")
