import json
from datetime import date
from pathlib import Path


def load_metadata(path: Path) -> dict:
    with path.open(encoding="utf-8") as metadata_file:
        return json.load(metadata_file)


def validate_metadata(metadata: dict, today: date) -> list[str]:
    messages = []
    completion_date = date.fromisoformat(metadata["completion_date"])

    if completion_date > today:
        messages.append(
            f"开发完成日期{completion_date.isoformat()}尚未到达，正式提交前必须复核"
        )

    if metadata["completion_date_status"] == "tentative":
        messages.append("开发完成日期为暂定，正式提交前必须复核")

    return messages
