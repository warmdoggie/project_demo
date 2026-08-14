from datetime import date
from pathlib import Path
import tempfile
import unittest

from reportlab.pdfgen import canvas as pdf_canvas

from scripts.software_copyright.build_source_material import (
    SourceLine,
    collect_source_lines,
    load_manifest,
    render_source_pdf,
    select_deposit_lines,
    validate_deposit_lines,
)
from scripts.software_copyright.verify_materials import (
    inspect_source_pdf,
    load_metadata,
    validate_metadata,
)


METADATA_PATH = Path(__file__).resolve().parents[1] / "frame_v1_metadata.json"
MANIFEST_PATH = Path(__file__).resolve().parents[1] / "source_manifest.json"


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


class SourceMaterialTests(unittest.TestCase):
    def test_selects_continuous_front_and_back_sections(self):
        lines = [SourceLine("a.js", n, f"line {n}") for n in range(1, 4001)]

        selected = select_deposit_lines(lines)

        self.assertEqual(
            [x.source_line for x in selected[:1500]],
            list(range(1, 1501)),
        )
        self.assertEqual(
            [x.source_line for x in selected[1500:]],
            list(range(2501, 4001)),
        )

    def test_selection_reports_the_exact_line_deficit(self):
        lines = [SourceLine("a.js", n, f"line {n}") for n in range(1, 2999)]

        with self.assertRaisesRegex(ValueError, "缺少 2 行"):
            select_deposit_lines(lines)

    def test_collection_retains_comments_and_skips_only_blank_physical_lines(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            repo = Path(temp_dir)
            (repo / "feature.js").write_text(
                "// retained comment\n\nconst value = 1;\n   \n",
                encoding="utf-8",
            )

            lines = collect_source_lines(
                repo,
                {"include": ["feature.js"], "exclude_globs": ["**/tests/**"]},
            )

        self.assertEqual(
            lines,
            [
                SourceLine("feature.js", 1, "// retained comment"),
                SourceLine("feature.js", 3, "const value = 1;"),
            ],
        )

    def test_collection_rejects_a_missing_allowlisted_path(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            repo = Path(temp_dir)

            with self.assertRaisesRegex(ValueError, "不存在"):
                collect_source_lines(
                    repo,
                    {"include": ["missing.js"], "exclude_globs": []},
                )

    def test_collection_rejects_duplicate_allowlisted_paths(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            repo = Path(temp_dir)
            (repo / "feature.js").write_text("const value = 1;\n", encoding="utf-8")

            with self.assertRaisesRegex(ValueError, "重复"):
                collect_source_lines(
                    repo,
                    {"include": ["feature.js", "feature.js"], "exclude_globs": []},
                )

    def test_collection_rejects_paths_outside_the_repository(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            repo = Path(temp_dir) / "repo"
            repo.mkdir()
            outside = Path(temp_dir) / "outside.js"
            outside.write_text("const value = 1;\n", encoding="utf-8")

            with self.assertRaisesRegex(ValueError, "仓库之外"):
                collect_source_lines(
                    repo,
                    {"include": ["../outside.js"], "exclude_globs": []},
                )

    def test_collection_rejects_allowlisted_paths_matched_by_an_exclusion(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            repo = Path(temp_dir)
            excluded = repo / "tests" / "feature.js"
            excluded.parent.mkdir()
            excluded.write_text("const value = 1;\n", encoding="utf-8")

            with self.assertRaisesRegex(ValueError, "排除规则"):
                collect_source_lines(
                    repo,
                    {"include": ["tests/feature.js"], "exclude_globs": ["**/tests/**"]},
                )

    def test_forbidden_vendor_terms_are_rejected_case_insensitively(self):
        lines = [SourceLine("service.js", 1, "const provider = 'OpenAI';")]

        with self.assertRaisesRegex(ValueError, "openai"):
            validate_deposit_lines(lines)

    def test_assignment_like_credentials_are_rejected(self):
        cases = [
            SourceLine("config.js", 1, "password = 'value'"),
            SourceLine("settings.env", 1, "PORT=3000"),
            SourceLine("config.js", 1, "const api_key: 'value'"),
        ]

        for line in cases:
            with self.subTest(line=line):
                with self.assertRaisesRegex(ValueError, "敏感配置"):
                    validate_deposit_lines([line])

    def test_quoted_credential_keys_are_rejected(self):
        cases = [
            SourceLine("config.js", 1, '"password": "hardcoded"'),
            SourceLine("config.js", 1, "'secret': process.env.SECRET"),
            SourceLine("config.js", 1, '{"api_key": "hardcoded"}'),
        ]

        for line in cases:
            with self.subTest(line=line):
                with self.assertRaisesRegex(ValueError, "敏感配置"):
                    validate_deposit_lines([line])

    def test_environment_configuration_is_rejected(self):
        cases = [
            SourceLine(
                "repository.js",
                10,
                'const value = String(process.env.DATABASE_URL || "").trim();',
            ),
            SourceLine(
                "repository.js",
                13,
                'new Error("DATABASE_URL is required when STORAGE_DRIVER=postgres")',
            ),
        ]

        for line in cases:
            with self.subTest(line=line):
                with self.assertRaisesRegex(ValueError, "环境配置"):
                    validate_deposit_lines([line])

    def test_uppercase_application_constant_is_not_environment_configuration(self):
        lines = [SourceLine("coordinator.js", 1, "const SOURCES = new Set([]);")]

        validate_deposit_lines(lines)

    def test_control_flow_token_counter_is_not_configuration(self):
        lines = [SourceLine("coordinator.js", 1, "const token = ++activeToken;")]

        validate_deposit_lines(lines)

    def test_config_derived_token_assignment_is_rejected(self):
        lines = [SourceLine("config.js", 1, "const token = config.token;")]

        with self.assertRaisesRegex(ValueError, "敏感配置"):
            validate_deposit_lines(lines)

    def test_pdf_verifier_rejects_config_derived_token_assignment(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            output = Path(temp_dir) / "sensitive.pdf"
            pdf = pdf_canvas.Canvas(str(output))
            pdf.drawString(36, 800, "const token = config.token;")
            pdf.save()

            report = inspect_source_pdf(output)

        self.assertFalse(report.forbidden_content_clean)

    def test_pdf_verifier_rejects_quoted_credential_keys(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            output = Path(temp_dir) / "quoted-credentials.pdf"
            pdf = pdf_canvas.Canvas(str(output))
            pdf.drawString(36, 800, '"password": "hardcoded"')
            pdf.drawString(36, 780, "'secret': process.env.SECRET")
            pdf.drawString(36, 760, '{"api_key": "hardcoded"}')
            pdf.save()

            report = inspect_source_pdf(output)

        self.assertFalse(report.forbidden_content_clean)

    def test_pdf_verifier_rejects_environment_configuration(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            output = Path(temp_dir) / "environment-config.pdf"
            pdf = pdf_canvas.Canvas(str(output))
            pdf.drawString(36, 800, "const value = process.env.DATABASE_URL;")
            pdf.drawString(36, 780, 'new Error("STORAGE_DRIVER=postgres")')
            pdf.save()

            report = inspect_source_pdf(output)

        self.assertFalse(report.forbidden_content_clean)

    def test_source_pdf_has_sixty_pages_and_fifty_lines_per_page(self):
        lines = [
            SourceLine("a.js", n, f"const value{n} = {n};")
            for n in range(1, 4001)
        ]

        with tempfile.TemporaryDirectory() as temp_dir:
            output = Path(temp_dir) / "source.pdf"
            render_source_pdf(
                lines,
                output,
                "FRAME电商商品图智能制作系统 V1.0",
            )
            report = inspect_source_pdf(output)

        self.assertEqual(report.page_count, 60)
        self.assertEqual(report.source_lines_per_page, [50] * 60)
        self.assertTrue(report.header_valid)
        self.assertTrue(report.page_numbering_valid)

    def test_real_manifest_collects_a_clean_deposit(self):
        repo = Path(__file__).resolve().parents[3]
        manifest = load_manifest(MANIFEST_PATH)

        selected = select_deposit_lines(collect_source_lines(repo, manifest))
        validate_deposit_lines(selected)

        self.assertEqual(len(selected), 3000)


if __name__ == "__main__":
    unittest.main()
