import argparse
from dataclasses import dataclass
from datetime import date
import json
from pathlib import Path
import re
import zipfile

from docx import Document
import pdfplumber


EXPECTED_SOURCE_HEADER = "FRAME电商商品图智能制作系统 V1.0"
FORBIDDEN_VENDOR_PATTERN = re.compile(
    r"openai|gemini|apimart|aliyun|ali-oss",
    re.IGNORECASE,
)
MANUAL_FORBIDDEN_VENDOR_PATTERN = re.compile(
    r"openai|gemini|apimart|aliyun|ali-oss|阿里云|qwen|通义千问|千问|mihomo",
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
    forbidden_content_clean: bool


@dataclass(frozen=True)
class ApplicationPdfReport:
    identity_valid: bool
    required_fields_present: bool


@dataclass(frozen=True)
class SubmissionChecklistReport:
    identity_valid: bool
    active_submission_blockers: int
    signature_upload_present: bool


@dataclass(frozen=True)
class ManualMaterialReport:
    required_headings_present: bool
    zero_images: bool
    identity_valid: bool
    forbidden_content_clean: bool
    header_valid: bool
    page_numbering_valid: bool
    text_within_page_bounds: bool
    page_count: int
    blank_pages: list[int]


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


def inspect_source_pdf(path: Path) -> SourcePdfReport:
    with pdfplumber.open(path) as document:
        page_texts = [page.extract_text() or "" for page in document.pages]

    line_counts = [len(re.findall(r"\bSRC\s", text)) for text in page_texts]
    header_valid = all(EXPECTED_SOURCE_HEADER in text for text in page_texts)
    page_numbering_valid = all(
        f"第 {page_number} 页 / 共 60 页" in text
        for page_number, text in enumerate(page_texts, start=1)
    )
    forbidden_content_clean = not any(
        FORBIDDEN_VENDOR_PATTERN.search(text)
        or _contains_sensitive_assignment(text)
        or _contains_environment_configuration(text)
        or ENV_SOURCE_PATH_PATTERN.search(text)
        for text in page_texts
    )
    return SourcePdfReport(
        page_count=len(page_texts),
        source_lines_per_page=line_counts,
        header_valid=header_valid,
        page_numbering_valid=page_numbering_valid,
        forbidden_content_clean=forbidden_content_clean,
    )


def inspect_application_pdf(path: Path, metadata: dict) -> ApplicationPdfReport:
    with pdfplumber.open(path) as document:
        text = "\n".join(page.extract_text() or "" for page in document.pages)
        table_cells = [
            re.sub(r"\s+", "", cell or "")
            for page in document.pages
            for table in page.extract_tables()
            for row in table
            for cell in row
        ]
    normalized_table_text = "\n".join(table_cells)

    identity_valid = all(
        value in text
        for value in (
            metadata["software_name"],
            metadata["version"],
            metadata["copyright_owner"],
        )
    )
    required_fields_present = all(
        label in normalized_table_text
        for label in (
            "软件全称",
            "软件简称",
            "版本号",
            "著作权人",
            "统一社会信用代码",
            "开发完成日期",
            "源程序量",
            "运行环境",
        )
    )
    return ApplicationPdfReport(identity_valid, required_fields_present)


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


def inspect_manual_materials(
    docx_path: Path,
    pdf_path: Path,
    metadata: dict,
) -> ManualMaterialReport:
    document = Document(docx_path)
    expected_headings = [
        "1 软件概述",
        "2 运行环境",
        "3 系统架构",
        "4 功能说明",
        "5 操作流程",
        "6 数据与安全",
        "7 异常处理",
    ]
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
    zero_images = (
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
    pdf_text = "\n".join(page_texts)
    identity_valid = all(
        value in pdf_text
        for value in (
            metadata["software_name"],
            metadata["version"],
            metadata["copyright_owner"],
        )
    )
    combined_text = f"{docx_text}\n{pdf_text}"
    return ManualMaterialReport(
        required_headings_present=actual_headings == expected_headings,
        zero_images=zero_images,
        identity_valid=identity_valid,
        forbidden_content_clean=not bool(
            MANUAL_FORBIDDEN_VENDOR_PATTERN.search(combined_text)
        ),
        header_valid=bool(page_texts) and all(
            EXPECTED_SOURCE_HEADER in text for text in page_texts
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
        )
    ):
        parser.error("至少提供一种待校验材料")

    if args.source_pdf:
        report = inspect_source_pdf(args.source_pdf)
        valid = (
            report.page_count == 60
            and report.source_lines_per_page == [50] * 60
            and report.header_valid
            and report.page_numbering_valid
            and report.forbidden_content_clean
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
            and checklist_report.identity_valid
            and checklist_report.active_submission_blockers == 1
            and checklist_report.signature_upload_present
        )
        if not valid:
            raise SystemExit(
                "申请信息材料校验失败: "
                f"application={application_report}, checklist={checklist_report}"
            )
        print(
            "application identity/version valid; required fields present; "
            "one active submission blocker; signature upload check present"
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
            and report.zero_images
            and report.identity_valid
            and report.forbidden_content_clean
            and report.header_valid
            and report.page_numbering_valid
            and report.text_within_page_bounds
            and report.page_count > 1
            and report.blank_pages == []
        )
        if not valid:
            raise SystemExit(f"软件说明书校验失败: {report}")
        print(
            f"{report.page_count} pages; required headings present; zero embedded "
            "images; identity/header/page numbering/text bounds valid; "
            "forbidden-content scan clean"
        )


if __name__ == "__main__":
    main()
