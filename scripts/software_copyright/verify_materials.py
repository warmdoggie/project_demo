import argparse
from dataclasses import asdict
from dataclasses import dataclass, replace
from datetime import date
import hashlib
import json
from pathlib import Path
import re
import sys
import zipfile

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from docx import Document
import pdfplumber
from pypdf import PdfReader


EXPECTED_SOURCE_HEADER = "FRAME电商商品图智能制作系统 V1.0"
A4_WIDTH_POINTS = 595.2756
A4_HEIGHT_POINTS = 841.8898
A4_GEOMETRY_TOLERANCE = 0.5
EXPECTED_MANUAL_HEADINGS = [
    "1 软件概述",
    "2 运行环境",
    "3 系统架构",
    "4 功能说明",
    "5 操作流程",
    "6 数据与安全",
    "7 异常处理",
]
FORBIDDEN_VENDOR_PATTERN = re.compile(
    r"openai|gemini|apimart|aliyun|ali-oss|temu",
    re.IGNORECASE,
)
MANUAL_FORBIDDEN_VENDOR_PATTERN = re.compile(
    r"openai|gemini|apimart|aliyun|ali-oss|temu|阿里云|qwen|通义千问|千问|mihomo",
    re.IGNORECASE,
)
SENSITIVE_ASSIGNMENT_PATTERN = re.compile(
    r"(?:^|[^A-Za-z0-9_])(?P<quote>[\"']?)"
    r"(?P<name>password|secret|token|api_key)(?P=quote)\s*"
    r"(?::|=(?!=))\s*(?P<value>\S+)",
    re.IGNORECASE,
)
COUNTER_TOKEN_VALUE_PATTERN = re.compile(r"[+-]{2}[A-Za-z_$][\w$]*;?")
ENV_SOURCE_PATH_PATTERN = re.compile(r"\bSRC\s+\S*\.env:", re.IGNORECASE)
ENVIRONMENT_REFERENCE_PATTERN = re.compile(
    r"\bprocess\.env(?:\.[A-Za-z_$][\w$]*|\[[^\]]+\])"
)
ENVIRONMENT_LITERAL_ASSIGNMENT_PATTERN = re.compile(
    r"\b[A-Z][A-Z0-9_]{2,}=(?!=)[A-Za-z0-9_.:/-]+"
)


@dataclass(frozen=True)
class SourcePdfReport:
    page_count: int
    source_lines_per_page: list[int]
    header_valid: bool
    page_numbering_valid: bool
    transition_labels_valid: bool
    forbidden_content_clean: bool
    a4_portrait_valid: bool
    embedded_chinese_fixed_width_font_valid: bool
    source_sequence_valid: bool
    source_fidelity_valid: bool
    source_rows_unique: bool


@dataclass(frozen=True)
class ApplicationPdfReport:
    identity_valid: bool
    required_fields_present: bool
    publication_status_valid: bool
    source_line_count_valid: bool
    applicant_actions_valid: bool
    development_method_valid: bool
    rights_acquisition_valid: bool
    row_model_valid: bool
    header_valid: bool
    forbidden_content_clean: bool


@dataclass(frozen=True)
class ApplicationDocxReport:
    identity_valid: bool
    required_fields_present: bool
    publication_status_valid: bool
    source_line_count_valid: bool
    applicant_actions_valid: bool
    development_method_valid: bool
    rights_acquisition_valid: bool
    row_model_valid: bool
    header_valid: bool
    forbidden_content_clean: bool


@dataclass(frozen=True)
class SubmissionChecklistReport:
    identity_valid: bool
    active_submission_blockers: int
    signature_upload_present: bool


@dataclass(frozen=True)
class ManualMaterialReport:
    required_headings_present: bool
    zero_images: bool
    docx_zero_images: bool
    pdf_zero_images: bool
    docx_image_count: int
    pdf_image_count: int
    pdf_sections_exact: bool
    body_equivalent: bool
    a4_portrait_valid: bool
    identity_valid: bool
    forbidden_content_clean: bool
    header_valid: bool
    page_numbering_valid: bool
    text_within_page_bounds: bool
    page_count: int
    blank_pages: list[int]


@dataclass(frozen=True)
class ArtifactResult:
    filename: str
    sha256: str
    size_bytes: int
    page_count: int | None = None
    source_line_count: int | None = None
    embedded_images: int | None = None


@dataclass(frozen=True)
class VerificationReport:
    files: list[ArtifactResult]
    errors: list[str]
    submission_blockers: list[str]

    def to_dict(self) -> dict:
        return {
            "files": [asdict(item) for item in self.files],
            "errors": list(self.errors),
            "submission_blockers": list(self.submission_blockers),
        }


EXPECTED_BUNDLE_FILES = (
    "01-申请信息表.docx",
    "01-申请信息表.pdf",
    "02-源代码鉴别材料.pdf",
    "03-软件说明书.docx",
    "03-软件说明书.pdf",
    "04-提交检查清单.md",
)


def _replace_artifact_metrics(
    artifact: ArtifactResult,
    **metrics: int,
) -> ArtifactResult:
    return replace(artifact, **metrics)


def _normalize_application_cell(text: str) -> str:
    return re.sub(r"\s+", "", text or "")


def _expected_application_row_items(
    metadata: dict,
    source_line_count: int,
) -> list[tuple[str, tuple[str, str, str]]]:
    from scripts.software_copyright.build_text_materials import (
        build_application_fields,
    )

    status_labels = {
        "confirmed": "已确认",
        "applicant_action": "申请人补充",
        "submission_blocker": "提交前阻断",
    }
    return [
        (
            _normalize_application_cell(row.label),
            (
                _normalize_application_cell(row.value),
                _normalize_application_cell(status_labels[row.status]),
                _normalize_application_cell(row.note),
            ),
        )
        for row in build_application_fields(metadata, source_line_count)
    ]


def _application_validation_values(
    actual_items: list[tuple[str, tuple[str, str, str]]],
    expected_items: list[tuple[str, tuple[str, str, str]]],
    metadata: dict,
    source_line_count: int,
) -> dict[str, bool]:
    rows = dict(actual_items)
    expected_rows = dict(expected_items)
    applicant_action_labels = [
        label
        for label, (_value, status, _note) in expected_items
        if status == "申请人补充"
    ]
    return {
        "identity_valid": (
            rows.get("软件全称", (None, None, None))[0]
            == _normalize_application_cell(metadata["software_name"])
            and rows.get("版本号", (None, None, None))[0]
            == _normalize_application_cell(metadata["version"])
            and rows.get("著作权人", (None, None, None))[0]
            == _normalize_application_cell(metadata["copyright_owner"])
            and rows.get("材料统一标识", (None, None, None))[0]
            == _normalize_application_cell(
                f'{metadata["software_name"]} {metadata["version"]}'
            )
        ),
        "required_fields_present": (
            [label for label, _values in actual_items]
            == [label for label, _values in expected_items]
        ),
        "publication_status_valid": rows.get(
            "发表状态",
            (None, None, None),
        )[:2]
        == (
            _normalize_application_cell(metadata["publication_status"]),
            "已确认",
        ),
        "source_line_count_valid": rows.get(
            "源程序量",
            (None, None, None),
        )[:2]
        == (f"{source_line_count}行", "已确认"),
        "applicant_actions_valid": all(
            rows.get(label) == expected_rows[label]
            for label in applicant_action_labels
        ),
        "development_method_valid": rows.get(
            "开发方式",
            (None, None, None),
        )[:2]
        == (
            _normalize_application_cell(metadata["development_method"]),
            "已确认",
        ),
        "rights_acquisition_valid": rows.get(
            "权利取得方式",
            (None, None, None),
        )[:2]
        == (
            _normalize_application_cell(metadata["rights_acquisition"]),
            "已确认",
        ),
        "row_model_valid": actual_items == expected_items,
    }


def _application_docx_row_items(
    document: Document,
) -> list[tuple[str, tuple[str, str, str]]]:
    if not document.tables:
        return []
    return [
        (
            _normalize_application_cell(row.cells[0].text),
            tuple(
                _normalize_application_cell(row.cells[index].text)
                for index in range(1, 4)
            ),
        )
        for row in document.tables[0].rows[1:]
        if len(row.cells) >= 4
    ]


def inspect_application_docx(
    path: Path,
    metadata: dict,
    source_line_count: int | None = None,
) -> ApplicationDocxReport:
    if source_line_count is None:
        source_line_count = _current_source_line_count()
    document = Document(path)
    actual_items = _application_docx_row_items(document)
    expected_items = _expected_application_row_items(metadata, source_line_count)
    values = _application_validation_values(
        actual_items,
        expected_items,
        metadata,
        source_line_count,
    )
    header_valid = bool(document.sections) and all(
        "\n".join(
            paragraph.text
            for paragraph in section.header.paragraphs
            if paragraph.text
        )
        == EXPECTED_SOURCE_HEADER
        for section in document.sections
    )
    text = "\n".join(
        [paragraph.text for paragraph in document.paragraphs]
        + [
            cell.text
            for table in document.tables
            for row in table.rows
            for cell in row.cells
        ]
        + [
            paragraph.text
            for section in document.sections
            for paragraph in section.header.paragraphs
        ]
    )
    return ApplicationDocxReport(
        **values,
        header_valid=header_valid,
        forbidden_content_clean=not bool(
            MANUAL_FORBIDDEN_VENDOR_PATTERN.search(text)
        ),
    )


def _docx_image_count(path: Path) -> int:
    with zipfile.ZipFile(path) as package:
        return sum(
            name.startswith("word/media/") and not name.endswith("/")
            for name in package.namelist()
        )


def verify_bundle(output_dir: Path, metadata: dict) -> VerificationReport:
    errors = []
    files_by_name = {}
    for filename in EXPECTED_BUNDLE_FILES:
        path = output_dir / filename
        if not path.is_file():
            errors.append(f"缺少{filename}")
            continue
        files_by_name[filename] = ArtifactResult(
            filename=filename,
            sha256=hashlib.sha256(path.read_bytes()).hexdigest(),
            size_bytes=path.stat().st_size,
        )
    allowed = {*EXPECTED_BUNDLE_FILES, "BUILD-MANIFEST.json"}
    if output_dir.is_dir():
        for path in sorted(output_dir.iterdir(), key=lambda item: item.name):
            if path.is_file() and path.name not in allowed:
                errors.append(f"存在未声明文件{path.name}")

    repo = Path(__file__).resolve().parents[2]
    source_line_count = None
    expected_source_lines = None
    try:
        from scripts.software_copyright.build_source_material import (
            collect_source_lines,
            load_manifest,
            select_deposit_lines,
        )

        source_manifest = load_manifest(
            Path(__file__).resolve().parent / "source_manifest.json"
        )
        collected_source_lines = collect_source_lines(repo, source_manifest)
        source_line_count = len(collected_source_lines)
        expected_source_lines = select_deposit_lines(collected_source_lines)
    except (OSError, ValueError, KeyError) as exc:
        errors.append(f"源代码清单校验失败:{exc}")

    application_docx = output_dir / "01-申请信息表.docx"
    application_pdf = output_dir / "01-申请信息表.pdf"
    source_pdf = output_dir / "02-源代码鉴别材料.pdf"
    manual_docx = output_dir / "03-软件说明书.docx"
    manual_pdf = output_dir / "03-软件说明书.pdf"
    checklist = output_dir / "04-提交检查清单.md"

    if application_docx.is_file() and source_line_count is not None:
        try:
            application_docx_report = inspect_application_docx(
                application_docx,
                metadata,
                source_line_count=source_line_count,
            )
            image_count = _docx_image_count(application_docx)
            files_by_name[application_docx.name] = _replace_artifact_metrics(
                files_by_name[application_docx.name],
                embedded_images=image_count,
            )
            if not application_docx_report.identity_valid:
                errors.append("01-申请信息表.docx身份信息不一致")
            if not application_docx_report.publication_status_valid:
                errors.append("01-申请信息表.docx发表状态必须为未发表且状态为已确认")
            if not application_docx_report.source_line_count_valid:
                errors.append(
                    f"01-申请信息表.docx源程序量必须为当前收集值{source_line_count}行"
                )
            if not application_docx_report.applicant_actions_valid:
                errors.append("01-申请信息表.docx申请人补充字段值或状态不准确")
            if not application_docx_report.development_method_valid:
                errors.append("01-申请信息表.docx开发方式必须为独立开发且状态为已确认")
            if not application_docx_report.rights_acquisition_valid:
                errors.append("01-申请信息表.docx权利取得方式必须为原始取得且状态为已确认")
            if not application_docx_report.row_model_valid:
                errors.append("01-申请信息表.docx字段内容不准确")
            if not application_docx_report.header_valid:
                errors.append("01-申请信息表.docx页眉不一致")
            if not application_docx_report.forbidden_content_clean:
                errors.append("01-申请信息表.docx包含禁用内容")
        except (OSError, ValueError, zipfile.BadZipFile) as exc:
            errors.append(f"01-申请信息表.docx校验失败:{exc}")

    if application_pdf.is_file() and source_line_count is not None:
        try:
            application_report = inspect_application_pdf(
                application_pdf,
                metadata,
                source_line_count=source_line_count,
            )
            application_pages = len(PdfReader(application_pdf).pages)
            files_by_name[application_pdf.name] = _replace_artifact_metrics(
                files_by_name[application_pdf.name],
                page_count=application_pages,
                source_line_count=source_line_count,
            )
            if application_pages != 3:
                errors.append(f"01-申请信息表.pdf页数应为3，实际为{application_pages}")
            if not application_report.identity_valid:
                errors.append("01-申请信息表.pdf身份信息不一致")
            if not application_report.required_fields_present:
                errors.append("01-申请信息表.pdf缺少必填字段")
            if not application_report.publication_status_valid:
                errors.append("01-申请信息表.pdf发表状态必须为未发表且状态为已确认")
            if not application_report.source_line_count_valid:
                errors.append(
                    f"01-申请信息表.pdf源程序量必须为当前收集值{source_line_count}行"
                )
            if not application_report.applicant_actions_valid:
                errors.append("01-申请信息表.pdf申请人补充字段值或状态不准确")
            if not application_report.development_method_valid:
                errors.append("01-申请信息表.pdf开发方式必须为独立开发且状态为已确认")
            if not application_report.rights_acquisition_valid:
                errors.append("01-申请信息表.pdf权利取得方式必须为原始取得且状态为已确认")
            if not application_report.row_model_valid:
                errors.append("01-申请信息表.pdf字段内容不准确")
            if not application_report.header_valid:
                errors.append("01-申请信息表.pdf页眉不一致")
            if not application_report.forbidden_content_clean:
                errors.append("01-申请信息表.pdf包含禁用内容")
        except Exception as exc:
            errors.append(f"01-申请信息表.pdf校验失败:{exc}")

    if source_pdf.is_file() and expected_source_lines is not None:
        try:
            source_report = inspect_source_pdf(
                source_pdf,
                expected_source_lines=expected_source_lines,
            )
            files_by_name[source_pdf.name] = _replace_artifact_metrics(
                files_by_name[source_pdf.name],
                page_count=source_report.page_count,
                source_line_count=sum(source_report.source_lines_per_page),
            )
            source_checks = {
                "页数必须为60": source_report.page_count == 60,
                "每页必须为50行源代码": source_report.source_lines_per_page == [50] * 60,
                "页眉不一致": source_report.header_valid,
                "页码不连续": source_report.page_numbering_valid,
                "前后30页标识不准确": source_report.transition_labels_valid,
                "包含禁用内容": source_report.forbidden_content_clean,
                "页面必须为A4纵向": source_report.a4_portrait_valid,
                "未使用嵌入式中文等宽字体": source_report.embedded_chinese_fixed_width_font_valid,
                "源代码沟槽序列与当前清单不一致": source_report.source_sequence_valid,
                "源代码正文与仓库不一致": source_report.source_fidelity_valid,
                "源代码行不唯一": source_report.source_rows_unique,
            }
            errors.extend(
                f"02-源代码鉴别材料.pdf{message}"
                for message, valid in source_checks.items()
                if not valid
            )
        except Exception as exc:
            errors.append(f"02-源代码鉴别材料.pdf校验失败:{exc}")

    if manual_docx.is_file() and manual_pdf.is_file():
        try:
            manual_report = inspect_manual_materials(manual_docx, manual_pdf, metadata)
            files_by_name[manual_docx.name] = _replace_artifact_metrics(
                files_by_name[manual_docx.name],
                embedded_images=_docx_image_count(manual_docx),
            )
            files_by_name[manual_pdf.name] = _replace_artifact_metrics(
                files_by_name[manual_pdf.name],
                page_count=manual_report.page_count,
                embedded_images=manual_report.pdf_image_count,
            )
            manual_checks = {
                "标题层级不完整": manual_report.required_headings_present,
                "DOCX至少需要8张界面截图": manual_report.docx_image_count >= 8,
                "PDF至少需要8张界面截图": manual_report.pdf_image_count >= 8,
                "PDF章节必须为七个规定章节": manual_report.pdf_sections_exact,
                "DOCX与PDF正文不一致": manual_report.body_equivalent,
                "PDF页面必须为A4纵向且CropBox和旋转有效": manual_report.a4_portrait_valid,
                "身份信息不一致": manual_report.identity_valid,
                "包含禁用内容": manual_report.forbidden_content_clean,
                "页眉不一致": manual_report.header_valid,
                "页码不连续": manual_report.page_numbering_valid,
                "文字超出页面边界": manual_report.text_within_page_bounds,
                "页数必须不少于10": manual_report.page_count >= 10,
                "存在空白正文页": manual_report.blank_pages == [],
            }
            errors.extend(
                f"03-软件说明书{message}"
                for message, valid in manual_checks.items()
                if not valid
            )
        except Exception as exc:
            errors.append(f"03-软件说明书校验失败:{exc}")

    if checklist.is_file():
        try:
            checklist_report = inspect_submission_checklist(checklist, metadata)
            checklist_text = checklist.read_text(encoding="utf-8")
            if not checklist_report.identity_valid:
                errors.append("04-提交检查清单.md身份信息不一致")
            if checklist_report.active_submission_blockers != 0:
                errors.append("04-提交检查清单.md不得保留活动提交阻断项")
            if not checklist_report.signature_upload_present:
                errors.append("04-提交检查清单.md缺少签章上传检查")
            if MANUAL_FORBIDDEN_VENDOR_PATTERN.search(checklist_text):
                errors.append("04-提交检查清单.md包含禁用内容")
        except (OSError, UnicodeError) as exc:
            errors.append(f"04-提交检查清单.md校验失败:{exc}")

    blockers = []
    if metadata.get("completion_date_status") == "tentative":
        blockers.append(
            f"开发完成日期需在{metadata['completion_date']}后复核"
        )
    files = [
        files_by_name[filename]
        for filename in EXPECTED_BUNDLE_FILES
        if filename in files_by_name
    ]
    return VerificationReport(files, errors, blockers)


def write_build_manifest(report: VerificationReport, output: Path) -> None:
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(
        json.dumps(report.to_dict(), ensure_ascii=False, indent=2, sort_keys=True)
        + "\n",
        encoding="utf-8",
    )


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


def _contains_sensitive_assignment(text: str) -> bool:
    for match in SENSITIVE_ASSIGNMENT_PATTERN.finditer(text):
        if (
            match.group("name").lower() == "token"
            and COUNTER_TOKEN_VALUE_PATTERN.fullmatch(match.group("value"))
        ):
            continue
        return True
    return False


def _contains_environment_configuration(text: str) -> bool:
    return bool(
        ENVIRONMENT_REFERENCE_PATTERN.search(text)
        or ENVIRONMENT_LITERAL_ASSIGNMENT_PATTERN.search(text)
    )


def _font_supports_embedded_fixed_width_chinese(font: dict) -> bool:
    descriptor_reference = font.get("/FontDescriptor")
    to_unicode_reference = font.get("/ToUnicode")
    widths = font.get("/Widths")
    if not descriptor_reference or not to_unicode_reference or not widths:
        return False
    descriptor = descriptor_reference.get_object()
    if not any(descriptor.get(key) for key in ("/FontFile", "/FontFile2", "/FontFile3")):
        return False

    mappings = {
        int(source, 16): int(target, 16)
        for source, target in re.findall(
            rb"<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]{4,6})>",
            to_unicode_reference.get_object().get_data(),
        )
    }
    first_char = int(font.get("/FirstChar", 0))
    unicode_widths = {
        unicode_value: float(widths[char_code - first_char])
        for char_code, unicode_value in mappings.items()
        if first_char <= char_code < first_char + len(widths)
    }
    ascii_widths = {
        width for code, width in unicode_widths.items() if 0x20 <= code <= 0x7E
    }
    chinese_widths = {
        width for code, width in unicode_widths.items() if 0x3400 <= code <= 0x9FFF
    }
    return bool(chinese_widths) and len(ascii_widths) == 1 and len(chinese_widths) == 1


def _source_rows_from_page_texts(page_texts: list[str]) -> list[tuple[str, str]]:
    rows = []
    for text in page_texts:
        lines = text.splitlines()
        for index, line in enumerate(lines):
            if line.startswith("SRC "):
                source_text = lines[index + 1] if index + 1 < len(lines) else ""
                rows.append((line.removeprefix("SRC "), source_text))
    return rows


def _pdf_text_runs(page) -> list[tuple[str, float, float, float, dict | None]]:
    runs = []

    def collect(text, _cm, text_matrix, font, font_size) -> None:
        normalized = text.rstrip("\r\n")
        if normalized:
            runs.append(
                (
                    normalized,
                    float(text_matrix[4]),
                    float(text_matrix[5]),
                    float(font_size),
                    font,
                )
            )

    page.extract_text(visitor_text=collect)
    return runs


def _has_exact_text_run(
    runs: list[tuple[str, float, float, float, dict | None]],
    expected_text: str,
    expected_y: float,
    expected_size: float,
) -> bool:
    located_text = [
        text
        for text, _x, y, font_size, _font in runs
        if abs(y - expected_y) <= 0.1
        and abs(font_size - expected_size) <= 0.1
    ]
    return located_text == [expected_text]


def _page_has_effective_a4_portrait_geometry(page) -> bool:
    rotation = int(page.get("/Rotate", 0) or 0) % 360
    if rotation != 0:
        return False
    media = tuple(float(value) for value in page.mediabox)
    crop = tuple(float(value) for value in page.cropbox)
    media_width = abs(media[2] - media[0])
    media_height = abs(media[3] - media[1])
    crop_width = abs(crop[2] - crop[0])
    crop_height = abs(crop[3] - crop[1])
    return (
        abs(media_width - A4_WIDTH_POINTS) <= A4_GEOMETRY_TOLERANCE
        and abs(media_height - A4_HEIGHT_POINTS) <= A4_GEOMETRY_TOLERANCE
        and abs(crop_width - A4_WIDTH_POINTS) <= A4_GEOMETRY_TOLERANCE
        and abs(crop_height - A4_HEIGHT_POINTS) <= A4_GEOMETRY_TOLERANCE
        and media_height > media_width
        and crop_height > crop_width
        and all(
            abs(media_coordinate - crop_coordinate) <= A4_GEOMETRY_TOLERANCE
            for media_coordinate, crop_coordinate in zip(media, crop)
        )
    )


def inspect_source_pdf(
    path: Path,
    expected_source_lines: list | None = None,
) -> SourcePdfReport:
    if expected_source_lines is None:
        from scripts.software_copyright.build_source_material import (
            select_deposit_lines,
        )

        expected_source_lines = select_deposit_lines(_current_collected_source_lines())
    with pdfplumber.open(path) as document:
        page_texts = [page.extract_text() or "" for page in document.pages]
    reader = PdfReader(path)
    page_runs = [_pdf_text_runs(page) for page in reader.pages]

    line_counts = [len(re.findall(r"\bSRC\s", text)) for text in page_texts]
    header_valid = all(
        _has_exact_text_run(
            runs,
            EXPECTED_SOURCE_HEADER,
            float(page.mediabox.height) - 30,
            10,
        )
        for page, runs in zip(reader.pages, page_runs)
    )
    page_numbering_valid = all(
        _has_exact_text_run(
            runs,
            f"第 {page_number} 页 / 共 60 页",
            22,
            7,
        )
        for page_number, runs in enumerate(page_runs, start=1)
    )
    transition_labels_valid = all(
        _has_exact_text_run(
            runs,
            "鉴别段：前30页" if page_number <= 30 else "鉴别段：后30页",
            22,
            6.5,
        )
        for page_number, runs in enumerate(page_runs, start=1)
    )
    forbidden_content_clean = not any(
        FORBIDDEN_VENDOR_PATTERN.search(text)
        or _contains_sensitive_assignment(text)
        or _contains_environment_configuration(text)
        or ENV_SOURCE_PATH_PATTERN.search(text)
        for text in page_texts
    )
    a4_portrait_valid = bool(reader.pages) and all(
        _page_has_effective_a4_portrait_geometry(page)
        for page in reader.pages
    )
    source_text_fonts = [
        font
        for runs in page_runs
        for text, _x, _y, font_size, font in runs
        if text and (abs(font_size - 3.6) <= 0.1 or abs(font_size - 5.8) <= 0.1)
    ]
    embedded_font_valid = (
        len(source_text_fonts) == 6000
        and all(
            font is not None
            and _font_supports_embedded_fixed_width_chinese(font)
            for font in source_text_fonts
        )
    )
    exact_page_texts = [page.extract_text() or "" for page in reader.pages]
    actual_rows = _source_rows_from_page_texts(exact_page_texts)
    source_rows_unique = (
        len(actual_rows) == 3000
        and len({gutter for gutter, _ in actual_rows}) == 3000
    )
    expected_gutters = [
        f"{line.source_path}:{line.source_line}" for line in expected_source_lines
    ]
    expected_texts = [line.text for line in expected_source_lines]
    source_sequence_valid = [gutter for gutter, _ in actual_rows] == expected_gutters
    source_fidelity_valid = [text for _, text in actual_rows] == expected_texts
    return SourcePdfReport(
        page_count=len(page_texts),
        source_lines_per_page=line_counts,
        header_valid=header_valid,
        page_numbering_valid=page_numbering_valid,
        transition_labels_valid=transition_labels_valid,
        forbidden_content_clean=forbidden_content_clean,
        a4_portrait_valid=a4_portrait_valid,
        embedded_chinese_fixed_width_font_valid=embedded_font_valid,
        source_sequence_valid=source_sequence_valid,
        source_fidelity_valid=source_fidelity_valid,
        source_rows_unique=source_rows_unique,
    )


def _application_pdf_row_items(
    path: Path,
) -> list[tuple[str, tuple[str, str, str]]]:
    rows = []
    with pdfplumber.open(path) as document:
        for page in document.pages:
            for table in page.extract_tables():
                for raw_row in table:
                    if len(raw_row) < 4:
                        continue
                    cells = [
                        _normalize_application_cell(cell or "")
                        for cell in raw_row[:4]
                    ]
                    if cells[0] and cells[0] not in {"字段", "None"}:
                        rows.append((cells[0], tuple(cells[1:4])))
    return rows


def _current_collected_source_lines() -> list:
    from scripts.software_copyright.build_source_material import (
        collect_source_lines,
        load_manifest,
    )

    repo = Path(__file__).resolve().parents[2]
    manifest_path = Path(__file__).resolve().parent / "source_manifest.json"
    return collect_source_lines(repo, load_manifest(manifest_path))


def _current_source_line_count() -> int:
    return len(_current_collected_source_lines())


def inspect_application_pdf(
    path: Path,
    metadata: dict,
    source_line_count: int | None = None,
) -> ApplicationPdfReport:
    with pdfplumber.open(path) as document:
        page_texts = [page.extract_text() or "" for page in document.pages]
    text = "\n".join(page_texts)
    if source_line_count is None:
        source_line_count = _current_source_line_count()
    actual_items = _application_pdf_row_items(path)
    expected_items = _expected_application_row_items(metadata, source_line_count)
    values = _application_validation_values(
        actual_items,
        expected_items,
        metadata,
        source_line_count,
    )
    header_valid = bool(text) and all(
        bool(page_text.splitlines())
        and page_text.splitlines()[0] == EXPECTED_SOURCE_HEADER
        for page_text in page_texts
    )
    forbidden_content_clean = not bool(
        MANUAL_FORBIDDEN_VENDOR_PATTERN.search(text)
    )
    return ApplicationPdfReport(
        **values,
        header_valid=header_valid,
        forbidden_content_clean=forbidden_content_clean,
    )


def inspect_submission_checklist(
    path: Path,
    metadata: dict,
) -> SubmissionChecklistReport:
    text = path.read_text(encoding="utf-8")
    identity_valid = all(
        value in text
        for value in (
            metadata["software_name"],
            metadata["version"],
            metadata["copyright_owner"],
        )
    )
    blocker_section = ""
    if "## 提交前阻断项" in text:
        blocker_section = text.split("## 提交前阻断项", 1)[1].split("## ", 1)[0]
    active_submission_blockers = len(
        re.findall(r"^- \[ \] ", blocker_section, flags=re.MULTILINE)
    )
    return SubmissionChecklistReport(
        identity_valid=identity_valid,
        active_submission_blockers=active_submission_blockers,
        signature_upload_present="签章后上传申请确认签章页PDF" in text,
    )


def _resolved_pdf_object(value):
    return value.get_object() if hasattr(value, "get_object") else value


def _pdf_image_count(reader: PdfReader) -> int:
    seen: set[tuple[int, int] | int] = set()

    def count_resources(resources) -> int:
        resources = _resolved_pdf_object(resources)
        if not resources:
            return 0
        xobjects = _resolved_pdf_object(resources.get("/XObject"))
        if not xobjects:
            return 0
        count = 0
        for reference in xobjects.values():
            identity = (
                (reference.idnum, reference.generation)
                if hasattr(reference, "idnum")
                else id(reference)
            )
            if identity in seen:
                continue
            seen.add(identity)
            xobject = _resolved_pdf_object(reference)
            if xobject.get("/Subtype") == "/Image":
                count += 1
            elif xobject.get("/Subtype") == "/Form":
                count += count_resources(xobject.get("/Resources"))
        return count

    return sum(count_resources(page.get("/Resources")) for page in reader.pages)


def _normalized_manual_docx_body(document: Document) -> str:
    return re.sub(
        r"\s+",
        "",
        "\n".join(
            paragraph.text
            for paragraph in document.paragraphs
            if paragraph.text.strip()
        ),
    )


def _normalized_manual_pdf_body(page_texts: list[str]) -> str:
    body_lines = []
    for page_number, page_text in enumerate(page_texts, start=1):
        for line_index, line in enumerate(page_text.splitlines()):
            stripped = line.strip()
            if not stripped:
                continue
            if line_index == 0 and stripped == EXPECTED_SOURCE_HEADER:
                continue
            if re.fullmatch(rf"第\s*{page_number}\s*页", stripped):
                continue
            body_lines.append(re.sub(r"^\d+\.\s*", "", stripped))
    return re.sub(r"\s+", "", "\n".join(body_lines))


def inspect_manual_materials(
    docx_path: Path,
    pdf_path: Path,
    metadata: dict,
) -> ManualMaterialReport:
    document = Document(docx_path)
    actual_headings = [
        paragraph.text
        for paragraph in document.paragraphs
        if paragraph.style.name == "Heading 1"
    ]
    docx_text = "\n".join(
        [paragraph.text for paragraph in document.paragraphs]
        + [paragraph.text for section in document.sections for paragraph in section.header.paragraphs]
        + [paragraph.text for section in document.sections for paragraph in section.footer.paragraphs]
    )
    with zipfile.ZipFile(docx_path) as package:
        members = package.namelist()
        relationship_xml = "\n".join(
            package.read(name).decode("utf-8")
            for name in members
            if name.endswith(".rels")
        )
    docx_image_count = _docx_image_count(docx_path)
    docx_zero_images = (
        not any(name.startswith("word/media/") for name in members)
        and "/relationships/image" not in relationship_xml
    )

    with pdfplumber.open(pdf_path) as pdf:
        page_texts = [page.extract_text() or "" for page in pdf.pages]
        text_within_page_bounds = all(
            -0.5 <= float(word["x0"])
            and float(word["x1"]) <= float(page.width) + 0.5
            and -0.5 <= float(word["top"])
            and float(word["bottom"]) <= float(page.height) + 0.5
            for page in pdf.pages
            for word in page.extract_words()
        )
    reader = PdfReader(pdf_path)
    pdf_image_count = _pdf_image_count(reader)
    pdf_zero_images = pdf_image_count == 0
    a4_portrait_valid = bool(reader.pages) and all(
        _page_has_effective_a4_portrait_geometry(page)
        for page in reader.pages
    )
    pdf_text = "\n".join(page_texts)
    identity = f'{metadata["software_name"]} {metadata["version"]}'
    page_one_lines = page_texts[0].splitlines() if page_texts else []
    pdf_headings = [
        line.strip()
        for page_text in page_texts
        for line in page_text.splitlines()
        if re.fullmatch(r"[1-9]\s+\S.*", line.strip())
    ]
    pdf_sections_exact = pdf_headings == EXPECTED_MANUAL_HEADINGS
    body_equivalent = (
        _normalized_manual_docx_body(document)
        == _normalized_manual_pdf_body(page_texts)
    )
    identity_valid = (
        len(document.paragraphs) >= 3
        and document.paragraphs[0].text == identity
        and document.paragraphs[2].text
        == f'著作权人：{metadata["copyright_owner"]}'
        and len(page_one_lines) >= 4
        and _normalize_application_cell(page_one_lines[1])
        == _normalize_application_cell(identity)
        and page_one_lines[3]
        == f'著作权人：{metadata["copyright_owner"]}'
    )
    combined_text = f"{docx_text}\n{pdf_text}"
    return ManualMaterialReport(
        required_headings_present=(
            actual_headings == EXPECTED_MANUAL_HEADINGS
            and pdf_sections_exact
        ),
        zero_images=docx_zero_images and pdf_zero_images,
        docx_zero_images=docx_zero_images,
        pdf_zero_images=pdf_zero_images,
        docx_image_count=docx_image_count,
        pdf_image_count=pdf_image_count,
        pdf_sections_exact=pdf_sections_exact,
        body_equivalent=body_equivalent,
        a4_portrait_valid=a4_portrait_valid,
        identity_valid=identity_valid,
        forbidden_content_clean=not bool(
            MANUAL_FORBIDDEN_VENDOR_PATTERN.search(combined_text)
        ),
        header_valid=bool(page_texts)
        and all(
            bool(text.splitlines()) and text.splitlines()[0] == EXPECTED_SOURCE_HEADER
            for text in page_texts
        ),
        page_numbering_valid=bool(page_texts) and all(
            re.search(rf"第\s*{page_number}\s*页", text)
            for page_number, text in enumerate(page_texts, start=1)
        ),
        text_within_page_bounds=text_within_page_bounds,
        page_count=len(page_texts),
        blank_pages=[
            page_number
            for page_number, text in enumerate(page_texts, start=1)
            if not "\n".join(
                line
                for line in (line.strip() for line in text.splitlines())
                if line
                and line != EXPECTED_SOURCE_HEADER
                and not re.fullmatch(rf"第\s*{page_number}\s*页", line)
            ).strip()
        ],
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="校验软件著作权材料")
    parser.add_argument("--bundle", type=Path)
    parser.add_argument("--write-manifest", action="store_true")
    parser.add_argument("--source-pdf", type=Path)
    parser.add_argument("--application-pdf", type=Path)
    parser.add_argument("--checklist", type=Path)
    parser.add_argument("--manual-docx", type=Path)
    parser.add_argument("--manual-pdf", type=Path)
    args = parser.parse_args()
    if not any(
        (
            args.source_pdf,
            args.application_pdf,
            args.checklist,
            args.manual_docx,
            args.manual_pdf,
            args.bundle,
        )
    ):
        parser.error("至少提供一种待校验材料")
    if args.write_manifest and not args.bundle:
        parser.error("--write-manifest 只能与 --bundle 同时使用")
    if args.bundle:
        if any(
            (
                args.source_pdf,
                args.application_pdf,
                args.checklist,
                args.manual_docx,
                args.manual_pdf,
            )
        ):
            parser.error("--bundle 不能与单项校验参数同时使用")
        metadata_path = Path(__file__).resolve().parent / "frame_v1_metadata.json"
        report = verify_bundle(args.bundle, load_metadata(metadata_path))
        if args.write_manifest:
            write_build_manifest(report, args.bundle / "BUILD-MANIFEST.json")
        print(f"技术错误: {len(report.errors)}")
        for error in report.errors:
            print(f"- {error}")
        print(f"业务提交阻断项: {len(report.submission_blockers)}")
        for blocker in report.submission_blockers:
            print(f"- {blocker}")
        if report.errors:
            raise SystemExit(1)
        return

    if args.source_pdf:
        report = inspect_source_pdf(args.source_pdf)
        valid = (
            report.page_count == 60
            and report.source_lines_per_page == [50] * 60
            and report.header_valid
            and report.page_numbering_valid
            and report.transition_labels_valid
            and report.forbidden_content_clean
            and report.a4_portrait_valid
            and report.embedded_chinese_fixed_width_font_valid
            and report.source_sequence_valid
            and report.source_fidelity_valid
            and report.source_rows_unique
        )
        if not valid:
            raise SystemExit(f"源代码鉴别材料校验失败: {report}")
        print(
            "60 pages; 50 source lines on every page; header and page numbering "
            "valid; forbidden-content scan clean"
        )

    if bool(args.application_pdf) != bool(args.checklist):
        parser.error("--application-pdf 与 --checklist 必须同时提供")
    if args.application_pdf and args.checklist:
        metadata_path = Path(__file__).resolve().parent / "frame_v1_metadata.json"
        metadata = load_metadata(metadata_path)
        application_report = inspect_application_pdf(args.application_pdf, metadata)
        checklist_report = inspect_submission_checklist(args.checklist, metadata)
        valid = (
            application_report.identity_valid
            and application_report.required_fields_present
            and application_report.publication_status_valid
            and application_report.source_line_count_valid
            and application_report.applicant_actions_valid
            and application_report.development_method_valid
            and application_report.rights_acquisition_valid
            and application_report.row_model_valid
            and application_report.header_valid
            and application_report.forbidden_content_clean
            and checklist_report.identity_valid
            and checklist_report.active_submission_blockers == 0
            and checklist_report.signature_upload_present
        )
        if not valid:
            raise SystemExit(
                "申请信息材料校验失败: "
                f"application={application_report}, checklist={checklist_report}"
            )
        print(
            "application identity/version valid; required fields present; "
            "no active submission blockers; signature upload check present"
        )

    if bool(args.manual_docx) != bool(args.manual_pdf):
        parser.error("--manual-docx 与 --manual-pdf 必须同时提供")
    if args.manual_docx and args.manual_pdf:
        metadata_path = Path(__file__).resolve().parent / "frame_v1_metadata.json"
        metadata = load_metadata(metadata_path)
        report = inspect_manual_materials(
            args.manual_docx,
            args.manual_pdf,
            metadata,
        )
        valid = (
            report.required_headings_present
            and report.docx_image_count >= 8
            and report.pdf_image_count >= 8
            and report.pdf_sections_exact
            and report.body_equivalent
            and report.a4_portrait_valid
            and report.identity_valid
            and report.forbidden_content_clean
            and report.header_valid
            and report.page_numbering_valid
            and report.text_within_page_bounds
            and report.page_count >= 10
            and report.blank_pages == []
        )
        if not valid:
            raise SystemExit(f"软件说明书校验失败: {report}")
        print(
            f"{report.page_count} pages; required headings present; embedded "
            "screenshots valid; identity/header/page numbering/text bounds valid; "
            "forbidden-content scan clean"
        )


if __name__ == "__main__":
    main()
