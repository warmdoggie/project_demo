import os
from dataclasses import dataclass


def _positive_integer(name: str, value: str, default: int) -> int:
    raw = value.strip() if value else str(default)
    try:
        parsed = int(raw)
    except ValueError as error:
        raise ValueError(f"{name} must be a positive integer") from error
    if parsed <= 0:
        raise ValueError(f"{name} must be a positive integer")
    return parsed


@dataclass(frozen=True)
class Settings:
    service_token: str = ""
    model_name: str = "u2net"
    max_bytes: int = 10 * 1024 * 1024
    max_pixels: int = 40_000_000
    preload_model: bool = False

    @classmethod
    def from_env(cls) -> "Settings":
        return cls(
            service_token=os.getenv("BACKGROUND_REMOVAL_SERVICE_TOKEN", "").strip(),
            model_name=os.getenv("BACKGROUND_REMOVAL_MODEL", "u2net").strip() or "u2net",
            max_bytes=_positive_integer(
                "BACKGROUND_REMOVAL_MAX_BYTES",
                os.getenv("BACKGROUND_REMOVAL_MAX_BYTES", ""),
                10 * 1024 * 1024,
            ),
            max_pixels=_positive_integer(
                "BACKGROUND_REMOVAL_MAX_PIXELS",
                os.getenv("BACKGROUND_REMOVAL_MAX_PIXELS", ""),
                40_000_000,
            ),
            preload_model=os.getenv("BACKGROUND_REMOVAL_PRELOAD_MODEL", "").strip().lower() == "true",
        )
