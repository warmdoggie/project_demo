import io
import json
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from .contracts import StandardizationResult


def _entry(name: str) -> ZipInfo:
    info = ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
    info.compress_type = ZIP_DEFLATED
    info.external_attr = 0o600 << 16
    return info


def build_result_bundle(result: StandardizationResult) -> bytes:
    files = {
        "cutout.png": result.cutout_png,
        "mask.png": result.mask_png,
        "metadata.json": json.dumps(
            result.metadata,
            ensure_ascii=False,
            separators=(",", ":"),
            sort_keys=True,
        ).encode("utf-8"),
        "white.png": result.white_png,
    }
    output = io.BytesIO()
    with ZipFile(output, mode="w") as archive:
        for name in sorted(files):
            archive.writestr(_entry(name), files[name])
    return output.getvalue()
