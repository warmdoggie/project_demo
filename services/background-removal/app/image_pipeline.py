import hashlib
import io

from PIL import Image, ImageOps

from .contracts import StandardizationResult


def _png_bytes(image: Image.Image) -> bytes:
    output = io.BytesIO()
    image.save(output, format="PNG")
    return output.getvalue()


def _round_ratio(value: float) -> float:
    return round(value, 6)


def _risk_metrics(alpha: Image.Image) -> tuple[list[int] | None, float, float, list[str]]:
    histogram = alpha.histogram()
    total_pixels = alpha.width * alpha.height
    foreground_pixels = total_pixels - histogram[0]
    semitransparent_pixels = sum(histogram[1:255])
    foreground_ratio = foreground_pixels / total_pixels
    semitransparent_ratio = semitransparent_pixels / total_pixels
    bounding_box = alpha.getbbox()
    risk_flags: list[str] = []

    if foreground_pixels == 0:
        risk_flags.append("EMPTY_FOREGROUND")
    if foreground_ratio >= 0.98:
        risk_flags.append("FULL_FRAME_FOREGROUND")
    if semitransparent_pixels > 0:
        risk_flags.append("SEMITRANSPARENT_BOUNDARY")

    touches_edge = False
    if foreground_pixels:
        top = alpha.crop((0, 0, alpha.width, 1)).getbbox()
        bottom = alpha.crop((0, alpha.height - 1, alpha.width, alpha.height)).getbbox()
        left = alpha.crop((0, 0, 1, alpha.height)).getbbox()
        right = alpha.crop((alpha.width - 1, 0, alpha.width, alpha.height)).getbbox()
        touches_edge = any(edge is not None for edge in (top, bottom, left, right))
    if touches_edge:
        risk_flags.append("TOUCHES_IMAGE_EDGE")

    return (
        list(bounding_box) if bounding_box is not None else None,
        _round_ratio(foreground_ratio),
        _round_ratio(semitransparent_ratio),
        risk_flags,
    )


def standardize_image(
    source_bytes: bytes,
    alpha: Image.Image,
    model_name: str,
    model_version: str,
    duration_ms: int,
) -> StandardizationResult:
    with Image.open(io.BytesIO(source_bytes)) as opened:
        if getattr(opened, "n_frames", 1) > 1:
            raise ValueError("Animated images are not supported")
        opened.load()
        source = ImageOps.exif_transpose(opened).convert("RGBA")

    normalized_alpha = alpha.convert("L")
    if normalized_alpha.size != source.size:
        normalized_alpha = normalized_alpha.resize(source.size, Image.Resampling.NEAREST)

    cutout = source.copy()
    cutout.putalpha(normalized_alpha)
    white_background = Image.new("RGBA", source.size, "white")
    white = Image.alpha_composite(white_background, cutout).convert("RGB")

    cutout_png = _png_bytes(cutout)
    mask_png = _png_bytes(normalized_alpha)
    white_png = _png_bytes(white)
    bounding_box, foreground_ratio, semitransparent_ratio, risk_flags = _risk_metrics(normalized_alpha)

    metadata: dict[str, object] = {
        "schemaVersion": 1,
        "width": source.width,
        "height": source.height,
        "modelName": str(model_name),
        "modelVersion": str(model_version),
        "durationMs": int(duration_ms),
        "foregroundBoundingBox": bounding_box,
        "foregroundAreaRatio": foreground_ratio,
        "semiTransparentRatio": semitransparent_ratio,
        "riskFlags": risk_flags,
        "sha256": {
            "cutout.png": hashlib.sha256(cutout_png).hexdigest(),
            "mask.png": hashlib.sha256(mask_png).hexdigest(),
            "white.png": hashlib.sha256(white_png).hexdigest(),
        },
    }

    return StandardizationResult(
        cutout_png=cutout_png,
        mask_png=mask_png,
        white_png=white_png,
        metadata=metadata,
    )
