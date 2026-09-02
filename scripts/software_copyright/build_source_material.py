import argparse
from dataclasses import dataclass
import fnmatch
import json
from pathlib import Path, PurePosixPath
import re

from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A4
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas


DEPOSIT_LINE_COUNT = 3000
LINES_PER_PAGE = 50
PAGE_COUNT = 60
SOURCE_MARKER = "SRC"
FORBIDDEN_VENDOR_PATTERN = re.compile(
    r"openai|gemini|apimart|aliyun|ali-oss|temu",
    re.IGNORECASE,
)
SENSITIVE_ASSIGNMENT_PATTERN = re.compile(
    r"(?:^|[^A-Za-z0-9_])(?P<quote>[\"']?)"
    r"(?P<name>password|secret|token|api_key)(?P=quote)\s*"
    r"(?::|=(?!=))\s*(?P<value>\S+)",
    re.IGNORECASE,
)
COUNTER_TOKEN_VALUE_PATTERN = re.compile(r"[+-]{2}[A-Za-z_$][\w$]*;?")
ENVIRONMENT_REFERENCE_PATTERN = re.compile(
    r"\bprocess\.env(?:\.[A-Za-z_$][\w$]*|\[[^\]]+\])"
)
ENVIRONMENT_LITERAL_ASSIGNMENT_PATTERN = re.compile(
    r"\b[A-Z][A-Z0-9_]{2,}=(?!=)[A-Za-z0-9_.:/-]+"
)


@dataclass(frozen=True)
class SourceLine:
    source_path: str
    source_line: int
    text: str


def load_manifest(path: Path) -> dict:
    with path.open(encoding="utf-8") as manifest_file:
        return json.load(manifest_file)


def _matches_exclusion(source_path: str, patterns: list[str]) -> bool:
    path = PurePosixPath(source_path)
    for pattern in patterns:
        if path.match(pattern) or fnmatch.fnmatchcase(source_path, pattern):
            return True
        if pattern.startswith("**/"):
            root_pattern = pattern[3:]
            if path.match(root_pattern) or fnmatch.fnmatchcase(source_path, root_pattern):
                return True
    return False


def collect_source_lines(repo: Path, manifest: dict) -> list[SourceLine]:
    repo = repo.resolve()
    include = manifest.get("include", [])
    exclude_globs = manifest.get("exclude_globs", [])
    seen: set[Path] = set()
    collected: list[SourceLine] = []

    for raw_path in include:
        source_path = PurePosixPath(raw_path).as_posix()
        candidate = (repo / Path(*PurePosixPath(source_path).parts)).resolve()
        try:
            relative = candidate.relative_to(repo)
        except ValueError as exc:
            raise ValueError(f"允许列表路径位于仓库之外: {raw_path}") from exc
        if candidate in seen:
            raise ValueError(f"允许列表路径重复: {raw_path}")
        seen.add(candidate)
        normalized = relative.as_posix()
        if _matches_exclusion(normalized, exclude_globs):
            raise ValueError(f"允许列表路径命中排除规则: {raw_path}")
        if not candidate.is_file():
            raise ValueError(f"允许列表路径不存在: {raw_path}")

        for line_number, text in enumerate(
            candidate.read_text(encoding="utf-8").splitlines(),
            start=1,
        ):
            if text.strip():
                collected.append(SourceLine(normalized, line_number, text))

    return collected


def select_deposit_lines(lines: list[SourceLine]) -> list[SourceLine]:
    deficit = DEPOSIT_LINE_COUNT - len(lines)
    if deficit > 0:
        raise ValueError(f"源代码不足 3000 个非空物理行，缺少 {deficit} 行")
    if len(lines) == DEPOSIT_LINE_COUNT:
        return list(lines)
    return list(lines[:1500]) + list(lines[-1500:])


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


def validate_deposit_lines(lines: list[SourceLine]) -> None:
    for line in lines:
        vendor_match = FORBIDDEN_VENDOR_PATTERN.search(
            f"{line.source_path}\n{line.text}"
        )
        if vendor_match:
            raise ValueError(
                f"禁止的第三方产品或厂商词: {vendor_match.group(0).lower()} "
                f"({line.source_path}:{line.source_line})"
            )
        if ".env" in line.source_path.lower() or _contains_sensitive_assignment(
            line.text
        ):
            raise ValueError(
                f"敏感配置赋值: {line.source_path}:{line.source_line}"
            )
        if _contains_environment_configuration(line.text):
            raise ValueError(
                f"环境配置引用: {line.source_path}:{line.source_line}"
            )


def _find_chinese_font() -> Path:
    candidates = [
        Path("C:/Windows/Fonts/simsun.ttc"),
        Path("C:/Windows/Fonts/simsunb.ttf"),
        Path("C:/Windows/Fonts/simhei.ttf"),
        Path("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"),
        Path("/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc"),
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    raise RuntimeError("未找到可嵌入的中文字体")


def _register_font() -> str:
    font_name = "CopyrightSourceFont"
    if font_name not in pdfmetrics.getRegisteredFontNames():
        pdfmetrics.registerFont(TTFont(font_name, _find_chinese_font(), subfontIndex=1))
    return font_name


def _draw_fitted_text(
    pdf: canvas.Canvas,
    text: str,
    x: float,
    y: float,
    max_width: float,
    font_name: str,
    font_size: float,
) -> None:
    width = pdfmetrics.stringWidth(text, font_name, font_size)
    horizontal_scale = min(100.0, max_width / width * 100.0) if width else 100.0
    text_object = pdf.beginText(x, y)
    text_object.setFont(font_name, font_size)
    text_object.setHorizScale(horizontal_scale)
    text_object.textLine(text)
    pdf.drawText(text_object)


def render_source_pdf(lines: list[SourceLine], output: Path, header: str) -> None:
    selected = select_deposit_lines(lines)
    validate_deposit_lines(selected)
    font_name = _register_font()
    output.parent.mkdir(parents=True, exist_ok=True)
    page_width, page_height = A4
    left = 36
    right = 36
    top = page_height - 53
    bottom = 45
    row_height = (top - bottom) / LINES_PER_PAGE
    pdf = canvas.Canvas(str(output), pagesize=A4, pageCompression=1)
    pdf.setTitle(f"{header} 源代码鉴别材料")
    pdf.setAuthor("杭州悠觅科技有限公司")

    for page_index in range(PAGE_COUNT):
        pdf.setFillColor(HexColor("#111827"))
        pdf.setFont(font_name, 10)
        pdf.drawCentredString(page_width / 2, page_height - 30, header)
        pdf.setStrokeColor(HexColor("#CBD5E1"))
        pdf.line(left, page_height - 39, page_width - right, page_height - 39)

        page_lines = selected[
            page_index * LINES_PER_PAGE : (page_index + 1) * LINES_PER_PAGE
        ]
        for row_index, source_line in enumerate(page_lines):
            row_top = top - row_index * row_height
            metadata = (
                f"{SOURCE_MARKER} {source_line.source_path}:{source_line.source_line}"
            )
            pdf.setFillColor(HexColor("#64748B"))
            _draw_fitted_text(
                pdf,
                metadata,
                left,
                row_top + 2.5,
                page_width - left - right,
                font_name,
                3.6,
            )
            pdf.setFillColor(HexColor("#0F172A"))
            _draw_fitted_text(
                pdf,
                source_line.text,
                left,
                row_top - 4.1,
                page_width - left - right,
                font_name,
                5.8,
            )

        pdf.setStrokeColor(HexColor("#CBD5E1"))
        pdf.line(left, 36, page_width - right, 36)
        pdf.setFillColor(HexColor("#475569"))
        pdf.setFont(font_name, 6.5)
        pdf.drawString(
            left,
            22,
            "鉴别段：前30页" if page_index < 30 else "鉴别段：后30页",
        )
        pdf.setFont(font_name, 7)
        pdf.drawCentredString(
            page_width / 2,
            22,
            f"第 {page_index + 1} 页 / 共 60 页",
        )
        pdf.showPage()

    pdf.save()


def build_source_material(repo: Path, output: Path) -> None:
    script_dir = Path(__file__).resolve().parent
    manifest = load_manifest(script_dir / "source_manifest.json")
    metadata = load_manifest(script_dir / "frame_v1_metadata.json")
    header = f'{metadata["software_name"]} {metadata["version"]}'
    lines = collect_source_lines(repo, manifest)
    render_source_pdf(lines, output, header)


def main() -> None:
    parser = argparse.ArgumentParser(description="生成 FRAME 源代码鉴别材料")
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    build_source_material(args.repo, args.output)


if __name__ == "__main__":
    main()
