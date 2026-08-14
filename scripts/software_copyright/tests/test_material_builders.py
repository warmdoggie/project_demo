from datetime import date
from pathlib import Path
import unittest

from scripts.software_copyright.verify_materials import load_metadata, validate_metadata


METADATA_PATH = Path(__file__).resolve().parents[1] / "frame_v1_metadata.json"


class MetadataValidationTests(unittest.TestCase):
    def test_metadata_uses_confirmed_identity(self):
        metadata = load_metadata(METADATA_PATH)

        self.assertEqual(metadata["copyright_owner"], "杭州悠觅科技有限公司")
        self.assertEqual(metadata["software_name"], "FRAME电商商品图智能制作系统")
        self.assertEqual(metadata["version"], "V1.0")
        self.assertEqual(metadata["publication_status"], "未发表")
        self.assertEqual(metadata["development_method"], "独立开发")
        self.assertEqual(metadata["rights_acquisition"], "原始取得")

    def test_tentative_future_completion_date_blocks_submission(self):
        metadata = load_metadata(METADATA_PATH)

        messages = validate_metadata(metadata, date(2026, 8, 14))

        self.assertIn(
            "开发完成日期2026-08-31尚未到达，正式提交前必须复核",
            messages,
        )


if __name__ == "__main__":
    unittest.main()
