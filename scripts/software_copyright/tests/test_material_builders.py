from base64 import b64decode
from datetime import date
from dataclasses import fields
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile

from pypdf import PdfReader, PdfWriter
from pypdf.generic import DecodedStreamObject, NameObject
import pdfplumber
from reportlab.pdfgen import canvas as pdf_canvas
from reportlab.lib.pagesizes import A4, letter
from reportlab.lib.utils import ImageReader
from reportlab.platypus import SimpleDocTemplate, Table

import scripts.software_copyright.verify_materials as materials_verifier

from scripts.software_copyright.build_text_materials import (
    ManualFigure,
    ManualSection,
    build_application_fields,
    build_manual_sections,
    render_application_docx,
    render_manual_docx,
    render_submission_checklist,
)

from scripts.software_copyright.build_source_material import (
    SourceLine,
    _register_font,
    collect_source_lines,
    load_manifest,
    render_source_pdf,
    select_deposit_lines,
    validate_deposit_lines,
)
from scripts.software_copyright.verify_materials import (
    EXPECTED_SOURCE_HEADER,
    inspect_application_pdf,
    inspect_manual_materials,
    inspect_submission_checklist,
    inspect_source_pdf,
    load_metadata,
    validate_metadata,
    verify_bundle,
    write_build_manifest,
)


METADATA_PATH = Path(__file__).resolve().parents[1] / "frame_v1_metadata.json"
MANIFEST_PATH = Path(__file__).resolve().parents[1] / "source_manifest.json"
APPLICATION_PDF_PATH = (
    Path(__file__).resolve().parents[3]
    / "docs"
    / "software-copyright"
    / "frame-v1.0"
    / "01-申请信息表.pdf"
)
SOURCE_PDF_PATH = APPLICATION_PDF_PATH.with_name("02-源代码鉴别材料.pdf")
MANUAL_DOCX_PATH = (
    Path(__file__).resolve().parents[3]
    / "docs"
    / "software-copyright"
    / "frame-v1.0"
    / "03-软件说明书.docx"
)
MANUAL_PDF_PATH = MANUAL_DOCX_PATH.with_suffix(".pdf")
BUNDLE_PATH = APPLICATION_PDF_PATH.parent
EXPECTED_BUNDLE_FILENAMES = (
    "01-申请信息表.docx",
    "01-申请信息表.pdf",
    "02-源代码鉴别材料.pdf",
    "03-软件说明书.docx",
    "03-软件说明书.pdf",
    "04-提交检查清单.md",
)


def _write_pdf_with_mutated_page_streams(source: Path, output: Path, mutate) -> None:
    reader = PdfReader(source)
    writer = PdfWriter()
    writer.clone_document_from_reader(reader)
    for page_number, page in enumerate(writer.pages, start=1):
        stream = DecodedStreamObject()
        stream.set_data(mutate(page.get_contents().get_data(), page_number))
        page[NameObject("/Contents")] = writer._add_object(stream)
    with output.open("wb") as output_file:
        writer.write(output_file)


def _independent_manifest_line_count(repo: Path) -> int:
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    return sum(
        sum(bool(line.strip()) for line in (repo / relative).read_text(encoding="utf-8").splitlines())
        for relative in manifest["include"]
    )


def _application_pdf_fixture(
    output: Path,
    rows,
    *,
    header: str = EXPECTED_SOURCE_HEADER,
) -> None:
    font_name = _register_font()
    display_status = {
        "confirmed": "已确认",
        "applicant_action": "申请人补充",
        "submission_blocker": "提交阻断",
    }
    table_rows = [["字段", "建议填写内容", "状态", "说明"]]
    table_rows.extend(
        [row.label, row.value, display_status[row.status], row.note]
        for row in rows
    )
    document = SimpleDocTemplate(
        str(output),
        pagesize=(1300, letter[1]),
        leftMargin=25,
        rightMargin=25,
        topMargin=54,
        bottomMargin=36,
    )
    table = Table(
        table_rows,
        colWidths=[160, 520, 150, 420],
        repeatRows=1,
    )
    table.setStyle(
        [
            ("FONTNAME", (0, 0), (-1, -1), font_name),
            ("FONTSIZE", (0, 0), (-1, -1), 6),
            ("GRID", (0, 0), (-1, -1), 0.25, "#B8C4D1"),
        ]
    )

    def draw_header(pdf, _document) -> None:
        pdf.setFont(font_name, 8)
        pdf.drawString(25, letter[1] - 30, header)

    document.build(
        [table],
        onFirstPage=draw_header,
        onLaterPages=draw_header,
    )


def _manual_pdf_fixture(
    output: Path,
    metadata: dict,
    *,
    section_titles: list[str],
    include_image: bool = False,
) -> None:
    font_name = _register_font()
    pdf = pdf_canvas.Canvas(str(output), pagesize=A4)
    header = f'{metadata["software_name"]} {metadata["version"]}'
    section_index = 0
    for page_number in range(1, 6):
        pdf.setFont(font_name, 8)
        pdf.drawString(54, A4[1] - 30, header)
        pdf.setFont(font_name, 10)
        if page_number == 1:
            pdf.drawString(72, A4[1] - 70, "FRAME 电商商品图智能制作系统 V1.0")
            pdf.drawString(72, A4[1] - 90, "纯文字版软件说明书")
            pdf.drawString(
                72,
                A4[1] - 110,
                f'著作权人：{metadata["copyright_owner"]}',
            )
            pdf.drawString(72, A4[1] - 130, "开发完成日期状态：暂定2026年8月31日，正式提交前须复核")
        else:
            y = A4[1] - 72
            titles_on_page = 2 if page_number < 5 else 1
            for _ in range(titles_on_page):
                if section_index >= len(section_titles):
                    break
                pdf.drawString(72, y, section_titles[section_index])
                pdf.drawString(72, y - 20, f"第{section_index + 1}节错误的替代正文。")
                y -= 70
                section_index += 1
        if include_image and page_number == 2:
            pixel = ImageReader(
                BytesIO(
                    b64decode(
                        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
                    )
                )
            )
            pdf.drawImage(pixel, 72, 72, width=8, height=8)
        pdf.setFont(font_name, 8)
        pdf.drawRightString(A4[0] - 54, 30, f"第 {page_number} 页")
        if page_number < 5:
            pdf.showPage()
    pdf.save()


class MetadataValidationTests(unittest.TestCase):
    def test_metadata_uses_confirmed_identity(self):
        metadata = load_metadata(METADATA_PATH)

        self.assertEqual(metadata["copyright_owner"], "杭州悠觅科技有限公司")
        self.assertEqual(metadata["software_name"], "FRAME电商商品图智能制作系统")
        self.assertEqual(metadata["version"], "V1.0")
        self.assertEqual(metadata["publication_status"], "未发表")
        self.assertEqual(metadata["development_method"], "独立开发")
        self.assertEqual(metadata["rights_acquisition"], "原始取得")

    def test_confirmed_completion_date_does_not_block_submission(self):
        metadata = load_metadata(METADATA_PATH)

        messages = validate_metadata(metadata, date(2026, 8, 31))

        self.assertEqual(messages, [])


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
        for term in ("OpenAI", "TeMu"):
            with self.subTest(term=term):
                lines = [SourceLine("service.js", 1, f"const provider = '{term}';")]

                with self.assertRaisesRegex(ValueError, term.lower()):
                    validate_deposit_lines(lines)

    def test_real_selected_deposit_contains_no_prohibited_third_party_branding(self):
        repo = Path(__file__).resolve().parents[3]
        selected = select_deposit_lines(
            collect_source_lines(repo, load_manifest(MANIFEST_PATH))
        )
        forbidden = re.compile(
            r"openai|gemini|apimart|aliyun|ali-oss|temu",
            re.IGNORECASE,
        )

        hits = [
            f"{line.source_path}:{line.source_line}"
            for line in selected
            if forbidden.search(f"{line.source_path}\n{line.text}")
        ]

        self.assertEqual(hits, [])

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

    def test_pdf_verifier_rejects_temu_case_insensitively(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            output = Path(temp_dir) / "third-party-brand.pdf"
            pdf = pdf_canvas.Canvas(str(output))
            pdf.drawString(36, 800, "const standard = 'tEmU';")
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
            report = inspect_source_pdf(
                output,
                expected_source_lines=select_deposit_lines(lines),
            )
            with pdfplumber.open(output) as document:
                page_30 = document.pages[29].extract_text() or ""
                page_31 = document.pages[30].extract_text() or ""

        self.assertEqual(report.page_count, 60)
        self.assertEqual(report.source_lines_per_page, [50] * 60)
        self.assertTrue(report.header_valid)
        self.assertTrue(report.page_numbering_valid)
        self.assertTrue(report.transition_labels_valid)

        self.assertIn("鉴别段：前30页", page_30)
        self.assertIn("鉴别段：后30页", page_31)

    def test_real_manifest_collects_a_clean_deposit(self):
        repo = Path(__file__).resolve().parents[3]
        manifest = load_manifest(MANIFEST_PATH)

        selected = select_deposit_lines(collect_source_lines(repo, manifest))
        validate_deposit_lines(selected)

        self.assertEqual(len(selected), 3000)

    def test_source_pdf_verifier_rejects_wrong_geometry_font_and_source_rows(self):
        repo = Path(__file__).resolve().parents[3]
        expected = select_deposit_lines(
            collect_source_lines(repo, load_manifest(MANIFEST_PATH))
        )
        report = inspect_source_pdf(SOURCE_PDF_PATH, expected_source_lines=expected)

        self.assertTrue(report.a4_portrait_valid)
        self.assertTrue(report.embedded_chinese_fixed_width_font_valid)
        self.assertTrue(report.source_sequence_valid)
        self.assertTrue(report.source_fidelity_valid)
        self.assertTrue(report.source_rows_unique)

        with tempfile.TemporaryDirectory() as temp_dir:
            malformed_path = Path(temp_dir) / "malformed-source.pdf"
            reader = PdfReader(SOURCE_PDF_PATH)
            writer = PdfWriter()
            writer.clone_document_from_reader(reader)
            writer.pages[0].mediabox.upper_right = (612, 792)
            font = writer.pages[0]["/Resources"]["/Font"]["/F2+0"].get_object()
            font["/FontDescriptor"].get_object().pop("/FontFile2")
            with malformed_path.open("wb") as output:
                writer.write(output)

            malformed = inspect_source_pdf(
                malformed_path,
                expected_source_lines=[
                    expected[0],
                    expected[0],
                    SourceLine(
                        expected[2].source_path,
                        expected[2].source_line,
                        "altered source text",
                    ),
                    *expected[3:],
                ],
            )

        self.assertFalse(malformed.a4_portrait_valid)
        self.assertFalse(malformed.embedded_chinese_fixed_width_font_valid)
        self.assertFalse(malformed.source_sequence_valid)
        self.assertFalse(malformed.source_fidelity_valid)
        self.assertTrue(malformed.source_rows_unique)

    def test_source_pdf_verifier_uses_cropbox_and_effective_rotation(self):
        repo = Path(__file__).resolve().parents[3]
        expected = select_deposit_lines(
            collect_source_lines(repo, load_manifest(MANIFEST_PATH))
        )
        with tempfile.TemporaryDirectory() as temp_dir:
            for mutation in ("cropbox", "rotate"):
                with self.subTest(mutation=mutation):
                    output = Path(temp_dir) / f"invalid-{mutation}.pdf"
                    reader = PdfReader(SOURCE_PDF_PATH)
                    writer = PdfWriter()
                    writer.clone_document_from_reader(reader)
                    if mutation == "cropbox":
                        writer.pages[0].cropbox.upper_right = (612, 792)
                    else:
                        writer.pages[0].rotate(90)
                    with output.open("wb") as output_file:
                        writer.write(output_file)

                    report = inspect_source_pdf(
                        output,
                        expected_source_lines=expected,
                    )

                    self.assertFalse(report.a4_portrait_valid)

    def test_source_pdf_verifier_rejects_an_actual_duplicate_gutter_row(self):
        lines = [
            SourceLine("a.js", line_number, f"const value{line_number} = {line_number};")
            for line_number in range(1, 3001)
        ]
        lines[1] = lines[0]

        with tempfile.TemporaryDirectory() as temp_dir:
            output = Path(temp_dir) / "duplicate-source-row.pdf"
            render_source_pdf(lines, output, EXPECTED_SOURCE_HEADER)
            report = inspect_source_pdf(output, expected_source_lines=lines)

        self.assertTrue(report.source_sequence_valid)
        self.assertTrue(report.source_fidelity_valid)
        self.assertFalse(report.source_rows_unique)

    def test_source_pdf_font_check_uses_the_font_rendering_source_rows(self):
        repo = Path(__file__).resolve().parents[3]
        expected = select_deposit_lines(
            collect_source_lines(repo, load_manifest(MANIFEST_PATH))
        )

        def use_helvetica_for_page_one(data: bytes, page_number: int) -> bytes:
            if page_number != 1:
                return data
            return data.replace(b"/F2+0", b"/F1")

        with tempfile.TemporaryDirectory() as temp_dir:
            output = Path(temp_dir) / "invalid-source-font.pdf"
            _write_pdf_with_mutated_page_streams(
                SOURCE_PDF_PATH,
                output,
                use_helvetica_for_page_one,
            )
            report = inspect_source_pdf(output, expected_source_lines=expected)
            reader = PdfReader(output)
            fonts = reader.pages[0]["/Resources"]["/Font"]

        self.assertIn("/F2+0", fonts)
        descriptor = fonts["/F2+0"].get_object()["/FontDescriptor"].get_object()
        self.assertIn("/FontFile2", descriptor)
        self.assertFalse(report.embedded_chinese_fixed_width_font_valid)

    def test_source_identity_and_page_numbers_must_be_exact_at_their_locations(self):
        repo = Path(__file__).resolve().parents[3]
        expected = select_deposit_lines(
            collect_source_lines(repo, load_manifest(MANIFEST_PATH))
        )

        def move_exact_footer_and_extend_header(data: bytes, page_number: int) -> bytes:
            header = re.search(
                rb"BT 1 0 0 1 [^\r\n]+ Tm /F2\+0 10 Tf.*? Tj T\* ET",
                data,
            )
            footer = re.search(
                rb"BT 1 0 0 1 [^\r\n]+ 22 Tm /F2\+0 7 Tf.*? Tj T\* ET",
                data,
            )
            self.assertIsNotNone(header)
            self.assertIsNotNone(footer)
            longer_header = header.group(0).replace(b") Tj", b" WRONG) Tj")
            moved_footer = footer.group(0).replace(b" 22 Tm", b" 100 Tm")
            wrong_footer = re.sub(rb"\([^\r\n]*\) Tj", b"(WRONG) Tj", footer.group(0))
            return (
                data[: header.start()]
                + longer_header
                + data[header.end() : footer.start()]
                + wrong_footer
                + b"\n"
                + moved_footer
                + data[footer.end() :]
            )

        with tempfile.TemporaryDirectory() as temp_dir:
            output = Path(temp_dir) / "misplaced-identity.pdf"
            _write_pdf_with_mutated_page_streams(
                SOURCE_PDF_PATH,
                output,
                move_exact_footer_and_extend_header,
            )
            report = inspect_source_pdf(output, expected_source_lines=expected)

        self.assertFalse(report.header_valid)
        self.assertFalse(report.page_numbering_valid)


class TextMaterialTests(unittest.TestCase):
    def test_clean_directory_cli_builds_all_text_outputs_and_verifies_bundle(self):
        repo = Path(__file__).resolve().parents[3]
        script = repo / "scripts" / "software_copyright" / "build_text_materials.py"
        source_script = repo / "scripts" / "software_copyright" / "build_source_material.py"
        verifier_script = repo / "scripts" / "software_copyright" / "verify_materials.py"
        expected_text_outputs = {
            "01-申请信息表.docx",
            "01-申请信息表.pdf",
            "03-软件说明书.docx",
            "03-软件说明书.pdf",
            "04-提交检查清单.md",
        }
        expected_source_count = _independent_manifest_line_count(repo)
        with tempfile.TemporaryDirectory() as temp_dir:
            first = Path(temp_dir) / "first"
            second = Path(temp_dir) / "second"
            for output_dir in (first, second):
                output_dir.mkdir()
                completed = subprocess.run(
                    [
                        sys.executable,
                        str(script),
                        "--repo",
                        str(repo),
                        "--output-dir",
                        str(output_dir),
                    ],
                    cwd=repo,
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    env={**os.environ, "PYTHONIOENCODING": "utf-8"},
                    check=False,
                )
                self.assertEqual(completed.returncode, 0, completed.stderr)
                self.assertIn(
                    f"源程序量：{expected_source_count}行",
                    completed.stdout,
                )
                self.assertEqual(
                    {path.name for path in output_dir.iterdir()},
                    expected_text_outputs,
                )

            for filename in ("01-申请信息表.pdf", "03-软件说明书.pdf"):
                self.assertEqual(
                    hashlib.sha256((first / filename).read_bytes()).digest(),
                    hashlib.sha256((second / filename).read_bytes()).digest(),
                )

            source_build = subprocess.run(
                [
                    sys.executable,
                    str(source_script),
                    "--repo",
                    str(repo),
                    "--output",
                    str(first / "02-源代码鉴别材料.pdf"),
                ],
                cwd=repo,
                capture_output=True,
                text=True,
                encoding="utf-8",
                env={**os.environ, "PYTHONIOENCODING": "utf-8"},
                check=False,
            )
            self.assertEqual(source_build.returncode, 0, source_build.stderr)

            verification = subprocess.run(
                [
                    sys.executable,
                    str(verifier_script),
                    "--bundle",
                    str(first),
                    "--write-manifest",
                ],
                cwd=repo,
                capture_output=True,
                text=True,
                encoding="utf-8",
                env={**os.environ, "PYTHONIOENCODING": "utf-8"},
                check=False,
            )
            self.assertEqual(verification.returncode, 0, verification.stderr)
            self.assertIn("技术错误: 0", verification.stdout)
            self.assertIn("业务提交阻断项: 0", verification.stdout)
            manifest = json.loads(
                (first / "BUILD-MANIFEST.json").read_text(encoding="utf-8")
            )
            self.assertEqual(manifest["errors"], [])
            self.assertEqual(len(manifest["submission_blockers"]), 0)
            self.assertEqual(
                [item["filename"] for item in manifest["files"]],
                list(EXPECTED_BUNDLE_FILENAMES),
            )

    def test_application_fields_never_guess_company_data(self):
        rows = build_application_fields(load_metadata(METADATA_PATH), 12345)
        by_label = {row.label: row for row in rows}

        self.assertEqual(by_label["著作权人"].value, "杭州悠觅科技有限公司")
        self.assertEqual(by_label["源程序量"].value, "12345行")
        self.assertEqual(by_label["统一社会信用代码"].status, "applicant_action")
        self.assertEqual(
            by_label["统一社会信用代码"].value,
            "申请人根据营业执照填写",
        )

    def test_checklist_has_no_completion_date_blocker(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            output = Path(temp_dir) / "checklist.md"
            render_submission_checklist(load_metadata(METADATA_PATH), output)
            text = output.read_text(encoding="utf-8")

        self.assertIn("当前无提交前阻断项", text)
        self.assertIn("签章后上传申请确认签章页PDF", text)
        blocker_section = text.split("## 提交前阻断项", 1)[1].split("## ", 1)[0]
        self.assertEqual(blocker_section.count("- [ ]"), 0)

    def test_checklist_verifier_reports_no_active_blocker(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            output = Path(temp_dir) / "checklist.md"
            metadata = load_metadata(METADATA_PATH)
            render_submission_checklist(metadata, output)
            report = inspect_submission_checklist(output, metadata)

        self.assertTrue(report.identity_valid)
        self.assertTrue(report.signature_upload_present)
        self.assertEqual(report.active_submission_blockers, 0)

    def test_generated_application_pdf_retains_required_fields(self):
        repo = Path(__file__).resolve().parents[3]
        current_source_count = len(
            collect_source_lines(repo, load_manifest(MANIFEST_PATH))
        )
        report = inspect_application_pdf(
            APPLICATION_PDF_PATH,
            load_metadata(METADATA_PATH),
            source_line_count=current_source_count,
        )

        self.assertTrue(report.identity_valid)
        self.assertTrue(report.required_fields_present)
        self.assertTrue(report.publication_status_valid)
        self.assertTrue(report.source_line_count_valid)
        self.assertTrue(report.applicant_actions_valid)
        self.assertTrue(report.development_method_valid)
        self.assertTrue(report.rights_acquisition_valid)
        self.assertTrue(report.row_model_valid)
        self.assertTrue(report.header_valid)
        self.assertTrue(report.forbidden_content_clean)

    def test_application_pdf_verifier_rejects_wrong_exact_values_and_statuses(self):
        metadata = load_metadata(METADATA_PATH)
        repo = Path(__file__).resolve().parents[3]
        current_source_count = len(
            collect_source_lines(repo, load_manifest(MANIFEST_PATH))
        )
        rows = build_application_fields(metadata, current_source_count)
        display_status = {
            "confirmed": "已确认",
            "applicant_action": "申请人补充",
            "submission_blocker": "提交阻断",
        }
        table_rows = [["字段", "建议填写内容", "状态", "说明"]]
        for row in rows:
            value = row.value
            status = display_status[row.status]
            if row.label == "发表状态":
                value = "已发表"
            elif row.label == "开发方式":
                value = "合作开发"
            elif row.label == "权利取得方式":
                value = "继受取得"
            elif row.label == "源程序量":
                value = f"{current_source_count - 1}行"
            elif row.label == "统一社会信用代码":
                value = "91330100XXXXXXXXXX"
                status = "已确认"
            elif row.label == "技术特点":
                value = "使用Qwen服务"
            table_rows.append([row.label, value, status, row.note])

        with tempfile.TemporaryDirectory() as temp_dir:
            output = Path(temp_dir) / "malformed-application.pdf"
            font_name = _register_font()
            document = SimpleDocTemplate(str(output), pagesize=A4)
            table = Table(table_rows, repeatRows=1)
            table.setStyle(
                [
                    ("FONTNAME", (0, 0), (-1, -1), font_name),
                    ("FONTSIZE", (0, 0), (-1, -1), 6),
                ]
            )
            document.build([table])
            report = inspect_application_pdf(
                output,
                metadata,
                source_line_count=current_source_count,
            )

        self.assertFalse(report.publication_status_valid)
        self.assertFalse(report.development_method_valid)
        self.assertFalse(report.rights_acquisition_valid)
        self.assertFalse(report.source_line_count_valid)
        self.assertFalse(report.applicant_actions_valid)
        self.assertFalse(report.row_model_valid)
        self.assertFalse(report.forbidden_content_clean)

    def test_application_pdf_verifier_requires_exact_shared_rows_and_header(self):
        metadata = load_metadata(METADATA_PATH)
        repo = Path(__file__).resolve().parents[3]
        source_count = _independent_manifest_line_count(repo)
        rows = build_application_fields(metadata, source_count)
        malformed_rows = [
            row
            if row.label != "技术特点"
            else type(row)(row.label, "错误技术特点", row.status, row.note)
            for row in rows
        ]

        with tempfile.TemporaryDirectory() as temp_dir:
            output = Path(temp_dir) / "stale-application.pdf"
            _application_pdf_fixture(
                output,
                malformed_rows,
                header=f"{EXPECTED_SOURCE_HEADER} | 申请信息表",
            )
            report = inspect_application_pdf(
                output,
                metadata,
                source_line_count=source_count,
            )

        self.assertTrue(report.identity_valid)
        self.assertTrue(report.publication_status_valid)
        self.assertTrue(report.source_line_count_valid)
        self.assertTrue(report.applicant_actions_valid)
        self.assertTrue(report.development_method_valid)
        self.assertTrue(report.rights_acquisition_valid)
        self.assertFalse(report.row_model_valid)
        self.assertFalse(report.header_valid)

    def test_application_identity_must_equal_the_designated_table_cells(self):
        metadata = load_metadata(METADATA_PATH)
        repo = Path(__file__).resolve().parents[3]
        source_count = len(collect_source_lines(repo, load_manifest(MANIFEST_PATH)))
        display_status = {
            "confirmed": "已确认",
            "applicant_action": "申请人补充",
            "submission_blocker": "提交阻断",
        }
        table_rows = [["字段", "建议填写内容", "状态", "说明"]]
        for row in build_application_fields(metadata, source_count):
            value = row.value
            note = row.note
            if row.label == "软件全称":
                value = f"错误前缀{value}错误后缀"
                note = metadata["software_name"]
            elif row.label == "版本号":
                value = f"错误{value}"
                note = metadata["version"]
            elif row.label == "著作权人":
                value = f"错误{value}"
                note = metadata["copyright_owner"]
            table_rows.append([row.label, value, display_status[row.status], note])

        with tempfile.TemporaryDirectory() as temp_dir:
            output = Path(temp_dir) / "wrong-identity-cells.pdf"
            font_name = _register_font()
            document = SimpleDocTemplate(str(output), pagesize=A4)
            table = Table(table_rows, repeatRows=1)
            table.setStyle(
                [
                    ("FONTNAME", (0, 0), (-1, -1), font_name),
                    ("FONTSIZE", (0, 0), (-1, -1), 6),
                ]
            )
            document.build([table])
            report = inspect_application_pdf(
                output,
                metadata,
                source_line_count=source_count,
            )

        self.assertFalse(report.identity_valid)

    def test_application_docx_verifier_rejects_every_required_exact_row(self):
        from docx import Document

        metadata = load_metadata(METADATA_PATH)
        repo = Path(__file__).resolve().parents[3]
        source_count = _independent_manifest_line_count(repo)
        applicant_actions = (
            "软件分类",
            "统一社会信用代码",
            "注册地址",
            "法定代表人",
            "联系人",
            "联系电话",
            "联系邮箱",
        )
        mutations = [
            ("软件全称", 1, "错误软件名称", "identity_valid"),
            ("发表状态", 1, "已发表", "publication_status_valid"),
            ("源程序量", 1, f"{source_count - 1}行", "source_line_count_valid"),
            ("开发方式", 1, "合作开发", "development_method_valid"),
            ("权利取得方式", 1, "继受取得", "rights_acquisition_valid"),
        ]
        mutations.extend(
            (label, 2, "已确认", "applicant_actions_valid")
            for label in applicant_actions
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            for label, cell_index, replacement, property_name in mutations:
                with self.subTest(label=label):
                    output = Path(temp_dir) / f"invalid-{len(label)}-{cell_index}.docx"
                    render_application_docx(
                        build_application_fields(metadata, source_count),
                        output,
                    )
                    document = Document(output)
                    table_row = next(
                        row
                        for row in document.tables[0].rows
                        if row.cells[0].text == label
                    )
                    table_row.cells[cell_index].text = replacement
                    document.save(output)

                    report = materials_verifier.inspect_application_docx(
                        output,
                        metadata,
                        source_line_count=source_count,
                    )

                    self.assertFalse(getattr(report, property_name))
                    self.assertFalse(report.row_model_valid)

            invalid_header = Path(temp_dir) / "invalid-header.docx"
            render_application_docx(
                build_application_fields(metadata, source_count),
                invalid_header,
            )
            document = Document(invalid_header)
            document.sections[0].header.paragraphs[0].text = (
                f"{EXPECTED_SOURCE_HEADER} | 申请信息表"
            )
            document.save(invalid_header)
            report = materials_verifier.inspect_application_docx(
                invalid_header,
                metadata,
                source_line_count=source_count,
            )
            self.assertFalse(report.header_valid)

    def test_bundle_rejects_invalid_application_docx_with_valid_pdf_counterpart(self):
        from docx import Document

        metadata = load_metadata(METADATA_PATH)
        repo = Path(__file__).resolve().parents[3]
        source_count = _independent_manifest_line_count(repo)
        with tempfile.TemporaryDirectory() as temp_dir:
            bundle = Path(temp_dir)
            docx_path = bundle / "01-申请信息表.docx"
            render_application_docx(
                build_application_fields(metadata, source_count),
                docx_path,
            )
            document = Document(docx_path)
            publication_row = next(
                row
                for row in document.tables[0].rows
                if row.cells[0].text == "发表状态"
            )
            publication_row.cells[1].text = "已发表"
            document.save(docx_path)
            shutil.copy2(APPLICATION_PDF_PATH, bundle / "01-申请信息表.pdf")

            report = verify_bundle(bundle, metadata)

        self.assertTrue(
            any(error.startswith("01-申请信息表.docx") for error in report.errors),
            report.errors,
        )

    def test_application_docx_uses_required_preset_and_table_geometry(self):
        from docx import Document
        from docx.oxml.ns import qn

        rows = build_application_fields(load_metadata(METADATA_PATH), 12345)
        with tempfile.TemporaryDirectory() as temp_dir:
            output = Path(temp_dir) / "application.docx"
            render_application_docx(rows, output)
            document = Document(output)

        section = document.sections[0]
        self.assertEqual(section.page_width.twips, 12240)
        self.assertEqual(section.page_height.twips, 15840)
        self.assertEqual(
            [
                section.top_margin.twips,
                section.right_margin.twips,
                section.bottom_margin.twips,
                section.left_margin.twips,
            ],
            [1440, 1440, 1440, 1440],
        )
        self.assertEqual(section.header_distance.twips, 708)
        self.assertEqual(section.footer_distance.twips, 708)
        self.assertEqual(
            section.header.paragraphs[0].text,
            EXPECTED_SOURCE_HEADER,
        )

        expected_styles = {
            "Normal": (22, 0, 120, 300, None),
            "Heading 1": (32, 360, 200, None, "2E74B5"),
            "Heading 2": (26, 280, 140, None, "2E74B5"),
            "Heading 3": (24, 200, 100, None, "1F4D78"),
        }
        for style_name, expected in expected_styles.items():
            style = document.styles[style_name]
            actual_color = (
                str(style.font.color.rgb) if style.font.color.rgb is not None else None
            )
            spacing = style.element.get_or_add_pPr().get_or_add_spacing()
            self.assertEqual(
                (
                    round(style.font.size.pt * 2),
                    style.paragraph_format.space_before.twips,
                    style.paragraph_format.space_after.twips,
                    int(spacing.get(qn("w:line"))) if spacing.get(qn("w:line")) else None,
                    actual_color,
                ),
                expected,
            )
            self.assertEqual(style.font.name, "Calibri")

        table = document.tables[0]
        table_properties = table._tbl.tblPr
        table_width = table_properties.find(qn("w:tblW"))
        self.assertEqual(table_width.get(qn("w:type")), "dxa")
        self.assertEqual(table_width.get(qn("w:w")), "9360")
        table_indent = table_properties.find(qn("w:tblInd"))
        self.assertEqual(table_indent.get(qn("w:w")), "120")
        self.assertEqual(table_indent.get(qn("w:type")), "dxa")
        expected_widths = [1800, 3480, 1440, 2640]
        self.assertEqual(
            [int(column.get(qn("w:w"))) for column in table._tbl.tblGrid.gridCol_lst],
            expected_widths,
        )
        for row in table.rows:
            self.assertIsNotNone(row._tr.get_or_add_trPr().find(qn("w:cantSplit")))
            self.assertEqual(
                [int(cell._tc.tcPr.tcW.get(qn("w:w"))) for cell in row.cells],
                expected_widths,
            )
        cell_margins = table_properties.find(qn("w:tblCellMar"))
        self.assertEqual(
            {
                side: int(cell_margins.find(qn(f"w:{side}")).get(qn("w:w")))
                for side in ("top", "bottom", "start", "end")
            },
            {"top": 80, "bottom": 80, "start": 120, "end": 120},
        )
        header_fill = table.rows[0].cells[0]._tc.tcPr.find(qn("w:shd"))
        self.assertEqual(header_fill.get(qn("w:fill")), "E8EEF5")


class ManualTests(unittest.TestCase):
    @staticmethod
    def plain_text(sections):
        return "\n".join(
            text
            for section in sections
            for text in (section.title, *section.paragraphs, *section.steps)
        )

    def test_manual_has_required_sections_and_real_screenshots(self):
        sections = build_manual_sections(load_metadata(METADATA_PATH))

        self.assertEqual(
            [section.title for section in sections],
            [
                "1 软件概述",
                "2 运行环境",
                "3 系统架构",
                "4 功能说明",
                "5 操作流程",
                "6 数据与安全",
                "7 异常处理",
            ],
        )
        self.assertEqual(
            [field.name for field in fields(ManualSection)],
            ["title", "paragraphs", "steps", "figures"],
        )
        figures = [figure for section in sections for figure in section.figures]
        self.assertGreaterEqual(len(figures), 8)
        self.assertTrue(all(isinstance(figure, ManualFigure) for figure in figures))
        self.assertTrue(all(figure.path.is_file() for figure in figures))

    def test_manual_uses_exact_identity_and_supported_workflow(self):
        sections = build_manual_sections(load_metadata(METADATA_PATH))
        text = self.plain_text(sections)

        self.assertIn("FRAME电商商品图智能制作系统 V1.0", text)
        self.assertIn("杭州悠觅科技有限公司", text)
        workflow = ["登录", "商品或素材", "创建任务", "生成", "结果复核", "返修或审核", "历史记录", "下载"]
        operation_text = "\n".join(sections[4].steps)
        positions = [operation_text.index(label) for label in workflow]
        self.assertEqual(positions, sorted(positions))
        for forbidden in (
            "OpenAI",
            "Gemini",
            "APIMart",
            "Aliyun",
            "阿里云",
            "多ECS",
            "多 ECS",
            "自动保证视觉质量",
        ):
            self.assertNotIn(forbidden, text)
        self.assertIn("外部图片生成服务", text)
        self.assertIn("单个服务进程", text)
        self.assertIn("人工复核", text)

    def test_manual_docx_uses_a4_preset_real_lists_and_screenshots(self):
        from docx import Document
        from docx.oxml.ns import qn

        sections = build_manual_sections(load_metadata(METADATA_PATH))
        with tempfile.TemporaryDirectory() as temp_dir:
            output = Path(temp_dir) / "manual.docx"
            render_manual_docx(sections, output)
            document = Document(output)
            with zipfile.ZipFile(output) as package:
                members = package.namelist()
                relationships = "\n".join(
                    package.read(name).decode("utf-8")
                    for name in members
                    if name.endswith(".rels")
                )

        section = document.sections[0]
        self.assertEqual(section.page_width.twips, 11906)
        self.assertEqual(section.page_height.twips, 16838)
        self.assertEqual(
            [
                section.top_margin.twips,
                section.right_margin.twips,
                section.bottom_margin.twips,
                section.left_margin.twips,
            ],
            [1440, 1440, 1440, 1440],
        )
        self.assertEqual(section.header_distance.twips, 708)
        self.assertEqual(section.footer_distance.twips, 708)
        self.assertEqual(
            section.header.paragraphs[0].text,
            "FRAME电商商品图智能制作系统 V1.0",
        )
        self.assertIsNotNone(
            section.footer.paragraphs[0]._p.find(qn("w:fldSimple"))
        )

        expected_styles = {
            "Normal": (22, 0, 120, 300, None),
            "Heading 1": (32, 360, 200, None, "2E74B5"),
            "Heading 2": (26, 280, 140, None, "2E74B5"),
            "Heading 3": (24, 200, 100, None, "1F4D78"),
        }
        for style_name, expected in expected_styles.items():
            style = document.styles[style_name]
            spacing = style.element.get_or_add_pPr().get_or_add_spacing()
            actual_color = (
                str(style.font.color.rgb) if style.font.color.rgb is not None else None
            )
            self.assertEqual(
                (
                    round(style.font.size.pt * 2),
                    style.paragraph_format.space_before.twips,
                    style.paragraph_format.space_after.twips,
                    int(spacing.get(qn("w:line"))) if spacing.get(qn("w:line")) else None,
                    actual_color,
                ),
                expected,
            )
            self.assertEqual(style.font.name, "Calibri")

        self.assertEqual(document.paragraphs[0].text, "FRAME电商商品图智能制作系统 V1.0")
        self.assertEqual(document.paragraphs[0].style.name, "Title")
        self.assertIsNone(document.paragraphs[0]._p.pPr.find(qn("w:pBdr")))
        self.assertIn("软件操作说明书", document.paragraphs[1].text)
        self.assertEqual(document.paragraphs[2].text, "著作权人：杭州悠觅科技有限公司")
        self.assertEqual("开发完成日期：2026年8月31日", document.paragraphs[3].text)

        headings = [
            paragraph.text
            for paragraph in document.paragraphs
            if paragraph.style.name == "Heading 1"
        ]
        self.assertEqual(headings, [section.title for section in sections])
        numbered = [
            paragraph
            for paragraph in document.paragraphs
            if paragraph.style.name == "Manual Step"
        ]
        self.assertGreaterEqual(len(numbered), 8)
        self.assertTrue(
            all(paragraph._p.pPr.find(qn("w:numPr")) is not None for paragraph in numbered)
        )
        self.assertTrue(all(not paragraph.text.startswith(("-", "•")) for paragraph in numbered))

        section_list_starts = []
        offset = 0
        for manual_section in sections:
            if manual_section.steps:
                section_list_starts.append(
                    numbered[offset]._p.pPr.numPr.numId.val
                )
                offset += len(manual_section.steps)
        self.assertEqual(len(section_list_starts), len(set(section_list_starts)))

        numbering_root = document.part.numbering_part.element
        manual_num_id = numbered[0]._p.pPr.numPr.numId.val
        num = next(
            item
            for item in numbering_root.findall(qn("w:num"))
            if int(item.get(qn("w:numId"))) == manual_num_id
        )
        abstract_id = num.find(qn("w:abstractNumId")).get(qn("w:val"))
        abstract = next(
            item
            for item in numbering_root.findall(qn("w:abstractNum"))
            if item.get(qn("w:abstractNumId")) == abstract_id
        )
        level = abstract.find(qn("w:lvl"))
        indent = level.find(qn("w:pPr")).find(qn("w:ind"))
        spacing = level.find(qn("w:pPr")).find(qn("w:spacing"))
        tab = level.find(qn("w:pPr")).find(qn("w:tabs")).find(qn("w:tab"))
        self.assertEqual(
            (indent.get(qn("w:left")), indent.get(qn("w:hanging"))),
            ("540", "271"),
        )
        self.assertEqual(tab.get(qn("w:pos")), "540")
        self.assertEqual(
            (spacing.get(qn("w:after")), spacing.get(qn("w:line"))),
            ("80", "300"),
        )
        self.assertGreaterEqual(sum(name.startswith("word/media/") for name in members), 8)
        self.assertIn("/relationships/image", relationships)

    def test_manual_verifier_accepts_final_artifacts(self):
        report = inspect_manual_materials(
            MANUAL_DOCX_PATH,
            MANUAL_PDF_PATH,
            load_metadata(METADATA_PATH),
        )

        self.assertTrue(report.required_headings_present)
        self.assertGreaterEqual(report.docx_image_count, 8)
        self.assertGreaterEqual(report.pdf_image_count, 8)
        self.assertTrue(report.pdf_sections_exact)
        self.assertTrue(report.body_equivalent)
        self.assertTrue(report.a4_portrait_valid)
        self.assertTrue(report.identity_valid)
        self.assertTrue(report.forbidden_content_clean)
        self.assertTrue(report.text_within_page_bounds)
        self.assertGreaterEqual(report.page_count, 10)
        self.assertEqual(report.blank_pages, [])

    def test_manual_verifier_rejects_vendor_name_and_header_footer_only_page(self):
        from docx import Document

        metadata = load_metadata(METADATA_PATH)
        header = f'{metadata["software_name"]} {metadata["version"]}'
        with tempfile.TemporaryDirectory() as temp_dir:
            docx_path = Path(temp_dir) / "manual.docx"
            pdf_path = Path(temp_dir) / "manual.pdf"
            document = Document()
            document.add_paragraph("图片服务：Qwen")
            document.save(docx_path)

            font_name = _register_font()
            pdf = pdf_canvas.Canvas(str(pdf_path), pagesize=A4)
            pdf.setFont(font_name, 10)
            pdf.drawString(72, 800, header)
            pdf.drawString(72, 760, metadata["copyright_owner"])
            pdf.drawString(500, 36, "第 1 页")
            pdf.showPage()
            pdf.setFont(font_name, 10)
            pdf.drawString(72, 800, header)
            pdf.drawString(500, 36, "第 2 页")
            pdf.save()

            report = inspect_manual_materials(docx_path, pdf_path, metadata)

        self.assertFalse(report.forbidden_content_clean)
        self.assertEqual(report.blank_pages, [2])

    def test_manual_identity_and_header_must_match_designated_locations_exactly(self):
        from docx import Document

        metadata = load_metadata(METADATA_PATH)
        identity = f'{metadata["software_name"]} {metadata["version"]}'
        with tempfile.TemporaryDirectory() as temp_dir:
            docx_path = Path(temp_dir) / "wrong-manual-identity.docx"
            pdf_path = Path(temp_dir) / "wrong-manual-identity.pdf"
            document = Document()
            document.add_paragraph(f"错误{identity}错误")
            document.add_paragraph("纯文字版软件说明书")
            document.add_paragraph(f'著作权人：错误{metadata["copyright_owner"]}')
            document.add_paragraph(identity)
            document.add_paragraph(f'著作权人：{metadata["copyright_owner"]}')
            document.save(docx_path)

            font_name = _register_font()
            pdf = pdf_canvas.Canvas(str(pdf_path), pagesize=A4)
            for page_number in (1, 2):
                pdf.setFont(font_name, 10)
                pdf.drawString(72, 800, f"错误{identity}错误")
                pdf.drawString(72, 760, identity)
                pdf.drawString(72, 740, metadata["copyright_owner"])
                pdf.drawString(500, 36, f"第 {page_number} 页")
                if page_number == 1:
                    pdf.showPage()
            pdf.save()

            report = inspect_manual_materials(docx_path, pdf_path, metadata)

        self.assertFalse(report.identity_valid)
        self.assertFalse(report.header_valid)

    def test_manual_pdf_verifier_uses_cropbox_and_effective_rotation(self):
        metadata = load_metadata(METADATA_PATH)
        with tempfile.TemporaryDirectory() as temp_dir:
            for mutation in ("cropbox", "rotate"):
                with self.subTest(mutation=mutation):
                    output = Path(temp_dir) / f"invalid-manual-{mutation}.pdf"
                    reader = PdfReader(MANUAL_PDF_PATH)
                    writer = PdfWriter()
                    writer.clone_document_from_reader(reader)
                    if mutation == "cropbox":
                        writer.pages[0].cropbox.upper_right = (612, 792)
                    else:
                        writer.pages[0].rotate(90)
                    with output.open("wb") as output_file:
                        writer.write(output_file)

                    report = inspect_manual_materials(
                        MANUAL_DOCX_PATH,
                        output,
                        metadata,
                    )

                    self.assertFalse(report.a4_portrait_valid)

    def test_manual_pdf_verifier_rejects_images_and_wrong_section_set(self):
        metadata = load_metadata(METADATA_PATH)
        wrong_titles = [
            "1 软件概述",
            "2 运行环境",
            "3 系统架构",
            "4 功能说明",
            "5 操作流程",
            "6 数据与安全",
            "7 错误章节",
        ]
        with tempfile.TemporaryDirectory() as temp_dir:
            output = Path(temp_dir) / "image-bearing-wrong-sections.pdf"
            _manual_pdf_fixture(
                output,
                metadata,
                section_titles=wrong_titles,
                include_image=True,
            )
            report = inspect_manual_materials(
                MANUAL_DOCX_PATH,
                output,
                metadata,
            )

        self.assertGreaterEqual(report.docx_image_count, 8)
        self.assertFalse(report.pdf_zero_images)
        self.assertFalse(report.zero_images)
        self.assertFalse(report.pdf_sections_exact)

    def test_manual_body_equivalence_rejects_stale_docx_and_pdf_independently(self):
        from docx import Document

        metadata = load_metadata(METADATA_PATH)
        exact_titles = [
            "1 软件概述",
            "2 运行环境",
            "3 系统架构",
            "4 功能说明",
            "5 操作流程",
            "6 数据与安全",
            "7 异常处理",
        ]
        with tempfile.TemporaryDirectory() as temp_dir:
            stale_docx = Path(temp_dir) / "stale-manual.docx"
            shutil.copy2(MANUAL_DOCX_PATH, stale_docx)
            document = Document(stale_docx)
            body_paragraph = next(
                paragraph
                for paragraph in document.paragraphs
                if paragraph.style.name == "Normal" and paragraph.text
            )
            body_paragraph.text = "错误的说明书正文，只存在于DOCX。"
            document.save(stale_docx)
            stale_docx_report = inspect_manual_materials(
                stale_docx,
                MANUAL_PDF_PATH,
                metadata,
            )

            stale_pdf = Path(temp_dir) / "stale-manual.pdf"
            _manual_pdf_fixture(
                stale_pdf,
                metadata,
                section_titles=exact_titles,
            )
            stale_pdf_report = inspect_manual_materials(
                MANUAL_DOCX_PATH,
                stale_pdf,
                metadata,
            )

        self.assertFalse(stale_docx_report.body_equivalent)
        self.assertTrue(stale_pdf_report.pdf_sections_exact)
        self.assertFalse(stale_pdf_report.body_equivalent)

    def test_manual_pdf_identity_must_match_designated_locations_exactly(self):
        metadata = load_metadata(METADATA_PATH)
        header = f'{metadata["software_name"]} {metadata["version"]}'
        cases = (
            (
                "title",
                "FRAME 错误软件名称 V9.9",
                "著作权人：杭州悠觅科技有限公司",
            ),
            (
                "owner",
                "FRAME 电商商品图智能制作系统 V1.0",
                "著作权人：错误公司",
            ),
        )
        with tempfile.TemporaryDirectory() as temp_dir:
            for invalid_field, designated_title, designated_owner in cases:
                with self.subTest(invalid_field=invalid_field):
                    pdf_path = Path(temp_dir) / f"wrong-{invalid_field}.pdf"
                    font_name = _register_font()
                    pdf = pdf_canvas.Canvas(str(pdf_path), pagesize=A4)
                    for page_number in range(1, 6):
                        pdf.setFont(font_name, 10)
                        pdf.drawString(72, 800, header)
                        if page_number == 1:
                            pdf.drawString(72, 770, designated_title)
                            pdf.drawString(72, 750, "纯文字版软件说明书")
                            pdf.drawString(72, 730, designated_owner)
                            pdf.drawString(
                                72,
                                710,
                                "FRAME 电商商品图智能制作系统 V1.0",
                            )
                            pdf.drawString(
                                72,
                                690,
                                "著作权人：杭州悠觅科技有限公司",
                            )
                        pdf.drawString(72, 650, f"第 {page_number} 页正文内容")
                        pdf.drawString(500, 36, f"第 {page_number} 页")
                        if page_number < 5:
                            pdf.showPage()
                    pdf.save()

                    report = inspect_manual_materials(
                        MANUAL_DOCX_PATH,
                        pdf_path,
                        metadata,
                    )

                    self.assertFalse(report.identity_valid)
                    self.assertTrue(report.header_valid)
                    self.assertTrue(report.page_numbering_valid)


class BundleTests(unittest.TestCase):
    def test_bundle_requires_every_declared_artifact(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            report = verify_bundle(Path(temp_dir), load_metadata(METADATA_PATH))

        self.assertIn("缺少02-源代码鉴别材料.pdf", report.errors)

    def test_manifest_records_hashes_and_submission_blocker_deterministically(self):
        report = verify_bundle(BUNDLE_PATH, load_metadata(METADATA_PATH))
        manifest = report.to_dict()

        self.assertTrue(all(item["sha256"] for item in manifest["files"]))
        self.assertEqual(manifest["errors"], [])
        self.assertEqual(manifest["submission_blockers"], [])
        by_name = {item["filename"]: item for item in manifest["files"]}
        self.assertEqual(list(by_name), list(EXPECTED_BUNDLE_FILENAMES))
        self.assertEqual(by_name["01-申请信息表.pdf"]["page_count"], 3)
        self.assertEqual(by_name["02-源代码鉴别材料.pdf"]["page_count"], 60)
        self.assertEqual(
            by_name["02-源代码鉴别材料.pdf"]["source_line_count"],
            3000,
        )
        self.assertGreaterEqual(by_name["03-软件说明书.pdf"]["page_count"], 10)
        self.assertGreaterEqual(by_name["03-软件说明书.docx"]["embedded_images"], 8)

        with tempfile.TemporaryDirectory() as temp_dir:
            first = Path(temp_dir) / "first.json"
            second = Path(temp_dir) / "second.json"
            write_build_manifest(report, first)
            write_build_manifest(report, second)

            self.assertEqual(first.read_bytes(), second.read_bytes())
            self.assertEqual(
                json.loads(first.read_text(encoding="utf-8")),
                manifest,
            )

    def test_bundle_rejects_an_unexpected_file(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            bundle = Path(temp_dir)
            for source in BUNDLE_PATH.iterdir():
                if source.is_file():
                    shutil.copy2(source, bundle / source.name)
            (bundle / "unexpected.txt").write_text("unexpected", encoding="utf-8")

            report = verify_bundle(bundle, load_metadata(METADATA_PATH))

        self.assertIn("存在未声明文件unexpected.txt", report.errors)

    def test_bundle_rejects_invalid_application_pdf_with_valid_docx_counterpart(self):
        metadata = load_metadata(METADATA_PATH)
        repo = Path(__file__).resolve().parents[3]
        source_count = _independent_manifest_line_count(repo)
        rows = build_application_fields(metadata, source_count)
        malformed_rows = [
            row
            if row.label != "权利取得方式"
            else type(row)(row.label, "继受取得", row.status, row.note)
            for row in rows
        ]
        with tempfile.TemporaryDirectory() as temp_dir:
            bundle = Path(temp_dir)
            render_application_docx(
                rows,
                bundle / "01-申请信息表.docx",
            )
            _application_pdf_fixture(
                bundle / "01-申请信息表.pdf",
                malformed_rows,
            )

            report = verify_bundle(bundle, metadata)

        self.assertIn("01-申请信息表.pdf字段内容不准确", report.errors)

    def test_bundle_cli_separates_technical_errors_and_business_blockers(self):
        repo = Path(__file__).resolve().parents[3]
        script = repo / "scripts" / "software_copyright" / "verify_materials.py"
        with tempfile.TemporaryDirectory() as temp_dir:
            bundle = Path(temp_dir)
            for source in BUNDLE_PATH.iterdir():
                if source.is_file() and source.name != "BUILD-MANIFEST.json":
                    shutil.copy2(source, bundle / source.name)
            completed = subprocess.run(
                [
                    sys.executable,
                    str(script),
                    "--bundle",
                    str(bundle),
                    "--write-manifest",
                ],
                cwd=repo,
                capture_output=True,
                text=True,
                encoding="utf-8",
                env={**os.environ, "PYTHONIOENCODING": "utf-8"},
                check=False,
            )

            self.assertEqual(completed.returncode, 0, completed.stderr)
            self.assertTrue((bundle / "BUILD-MANIFEST.json").is_file())
        self.assertIn("技术错误: 0", completed.stdout)
        self.assertIn("业务提交阻断项: 0", completed.stdout)


if __name__ == "__main__":
    unittest.main()
