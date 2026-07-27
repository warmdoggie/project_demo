from dataclasses import dataclass


@dataclass(frozen=True)
class StandardizationResult:
    cutout_png: bytes
    mask_png: bytes
    white_png: bytes
    metadata: dict[str, object]
