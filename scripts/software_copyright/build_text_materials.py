import argparse
from dataclasses import dataclass
from datetime import date, datetime
from pathlib import Path
import sys
from typing import Literal

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from docx import Document
from docx.enum.section import WD_ORIENT
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT, WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor

from scripts.software_copyright.build_source_material import (
    collect_source_lines,
    load_manifest,
)
from scripts.software_copyright.verify_materials import load_metadata, validate_metadata


FieldStatus = Literal["confirmed", "applicant_action", "submission_blocker"]


@dataclass(frozen=True)
class FieldRow:
    label: str
    value: str
    status: FieldStatus
    note: str


TABLE_WIDTH_DXA = 9360
TABLE_INDENT_DXA = 120
TABLE_COLUMN_WIDTHS_DXA = [1800, 3480, 1440, 2640]
TABLE_CELL_MARGINS_DXA = {"top": 80, "bottom": 80, "start": 120, "end": 120}
HEADER_FILL = "E8EEF5"


def _confirmed(label: str, value: str, note: str = "来源：已确认信息") -> FieldRow:
    return FieldRow(label, value, "confirmed", note)


def _applicant_action(label: str, value: str, note: str) -> FieldRow:
    return FieldRow(label, value, "applicant_action", note)


def _format_chinese_date(iso_date: str) -> str:
    parsed = datetime.strptime(iso_date, "%Y-%m-%d").date()
    return f"{parsed.year}年{parsed.month}月{parsed.day}日"


def build_application_fields(
    metadata: dict,
    source_line_count: int,
) -> list[FieldRow]:
    if source_line_count < 0:
        raise ValueError("源程序量不能为负数")

    completion_date = _format_chinese_date(metadata["completion_date"])
    header = f'{metadata["software_name"]} {metadata["version"]}'
    return [
        _confirmed("软件全称", metadata["software_name"]),
        _confirmed("软件简称", metadata["software_abbreviation"]),
        _confirmed("版本号", metadata["version"]),
        _confirmed("著作权人", metadata["copyright_owner"]),
        _applicant_action(
            "软件分类",
            "应用软件（建议）",
            "申请人根据登记系统的实际可选分类确认",
        ),
        _confirmed("发表状态", metadata["publication_status"]),
        _confirmed("开发方式", metadata["development_method"]),
        _confirmed("权利取得方式", metadata["rights_acquisition"]),
        _applicant_action(
            "开发完成日期",
            f"暂定{completion_date}",
            f"须在{completion_date}后按实际情况再次确认，确认前不得提交",
        ),
        _applicant_action(
            "统一社会信用代码",
            "申请人根据营业执照填写",
            "不得根据公司名称推测",
        ),
        _applicant_action(
            "注册地址",
            "申请人根据营业执照填写",
            "填写与营业执照一致的完整地址",
        ),
        _applicant_action(
            "法定代表人",
            "申请人根据营业执照填写",
            "不得根据公开信息推测",
        ),
        _applicant_action(
            "联系人",
            "申请人填写实际经办人",
            "填写可接收登记通知的联系人",
        ),
        _applicant_action(
            "联系电话",
            "申请人填写",
            "填写实际经办人的有效联系电话",
        ),
        _applicant_action(
            "联系邮箱",
            "申请人填写",
            "填写实际经办人的有效邮箱",
        ),
        _confirmed(
            "开发目的",
            "提高电商商品图制作的标准化程度、协作效率和过程可追溯性",
            "依据当前产品功能整理",
        ),
        _confirmed(
            "行业/领域",
            "电商视觉内容生产与数字资产管理",
            "依据当前产品用途整理",
        ),
        _confirmed(
            "主要功能",
            "账户与角色访问、商品与可复用素材、AI图像任务、精准区域编辑、商品图标准化、进度调度、返修审核和历史追溯",
            "依据当前仓库中的前后端核心模块整理",
        ),
        _confirmed(
            "技术特点",
            "采用浏览器与服务端协作架构，支持工作区访问隔离、任务调度、持久化存储及可选图像处理服务",
            "仅概括当前仓库可验证的实现",
        ),
        _confirmed("编程语言", "JavaScript、SQL、Python、HTML、CSS"),
        _confirmed(
            "源程序量",
            f"{source_line_count}行",
            "按源代码清单收集的非空物理行总数计算",
        ),
        _confirmed(
            "运行环境",
            "现代桌面浏览器、Node.js 22.19或更高版本、PostgreSQL，以及可选的Python图像处理服务",
            "依据当前仓库运行要求整理",
        ),
        _confirmed("材料统一标识", header, "申请信息、代码材料和说明书须保持一致"),
    ]


def _set_font(
    font,
    *,
    name: str = "Calibri",
    size: float | None = None,
    color: str | None = None,
    bold: bool | None = None,
) -> None:
    font.name = name
    if size is not None:
        font.size = Pt(size)
    if color is not None:
        font.color.rgb = RGBColor.from_string(color)
    if bold is not None:
        font.bold = bold


def _set_east_asia_font(style_or_run, name: str = "Microsoft YaHei") -> None:
    properties = style_or_run._element.get_or_add_rPr()
    fonts = properties.get_or_add_rFonts()
    fonts.set(qn("w:eastAsia"), name)


def _configure_styles(document: Document) -> None:
    normal = document.styles["Normal"]
    _set_font(normal.font, size=11)
    _set_east_asia_font(normal)
    normal.paragraph_format.space_before = Pt(0)
    normal.paragraph_format.space_after = Pt(6)
    normal.paragraph_format.line_spacing = 1.25

    heading_tokens = {
        "Heading 1": (16, "2E74B5", 18, 10),
        "Heading 2": (13, "2E74B5", 14, 7),
        "Heading 3": (12, "1F4D78", 10, 5),
    }
    for style_name, (size, color, before, after) in heading_tokens.items():
        style = document.styles[style_name]
        _set_font(style.font, size=size, color=color, bold=True)
        _set_east_asia_font(style)
        style.paragraph_format.space_before = Pt(before)
        style.paragraph_format.space_after = Pt(after)
        style.paragraph_format.keep_with_next = True

    # Named override: restrained memo title block, with no rule or bottom border.
    title = document.styles["Title"]
    _set_font(title.font, size=20, color="0B2545", bold=True)
    _set_east_asia_font(title)
    title.paragraph_format.space_before = Pt(0)
    title.paragraph_format.space_after = Pt(4)
    title.paragraph_format.line_spacing = 1.0
    title.paragraph_format.keep_with_next = True
    title_ppr = title.element.get_or_add_pPr()
    for border in title_ppr.findall(qn("w:pBdr")):
        title_ppr.remove(border)

    subtitle = document.styles["Subtitle"]
    _set_font(subtitle.font, size=10, color="475569")
    _set_east_asia_font(subtitle)
    subtitle.paragraph_format.space_before = Pt(0)
    subtitle.paragraph_format.space_after = Pt(12)
    subtitle.paragraph_format.line_spacing = 1.0


def _configure_section(document: Document) -> None:
    section = document.sections[0]
    section.orientation = WD_ORIENT.PORTRAIT
    section.page_width = Inches(8.5)
    section.page_height = Inches(11)
    section.top_margin = Inches(1)
    section.right_margin = Inches(1)
    section.bottom_margin = Inches(1)
    section.left_margin = Inches(1)
    section.header_distance = Inches(0.492)
    section.footer_distance = Inches(0.492)

    header = section.header
    header_paragraph = header.paragraphs[0]
    header_paragraph.alignment = WD_ALIGN_PARAGRAPH.LEFT
    header_paragraph.paragraph_format.space_before = Pt(0)
    header_paragraph.paragraph_format.space_after = Pt(0)
    header_run = header_paragraph.add_run("FRAME电商商品图智能制作系统 V1.0 | 申请信息表")
    _set_font(header_run.font, size=8, color="64748B")
    _set_east_asia_font(header_run)

    footer = section.footer
    footer_paragraph = footer.paragraphs[0]
    footer_paragraph.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    footer_paragraph.paragraph_format.space_before = Pt(0)
    footer_paragraph.paragraph_format.space_after = Pt(0)
    label = footer_paragraph.add_run("第 ")
    _set_font(label.font, size=8, color="64748B")
    field = OxmlElement("w:fldSimple")
    field.set(qn("w:instr"), "PAGE")
    field_run = OxmlElement("w:r")
    field_text = OxmlElement("w:t")
    field_text.text = "1"
    field_run.append(field_text)
    field.append(field_run)
    footer_paragraph._p.append(field)
    suffix = footer_paragraph.add_run(" 页")
    _set_font(suffix.font, size=8, color="64748B")


def _set_table_borders(table) -> None:
    properties = table._tbl.tblPr
    borders = properties.find(qn("w:tblBorders"))
    if borders is None:
        borders = OxmlElement("w:tblBorders")
        properties.append(borders)
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        element = borders.find(qn(f"w:{edge}"))
        if element is None:
            element = OxmlElement(f"w:{edge}")
            borders.append(element)
        element.set(qn("w:val"), "single")
        element.set(qn("w:sz"), "4")
        element.set(qn("w:space"), "0")
        element.set(qn("w:color"), "B8C4D1")


def _set_table_geometry(table) -> None:
    table.autofit = False
    table.alignment = WD_TABLE_ALIGNMENT.LEFT
    properties = table._tbl.tblPr
    table_width = properties.find(qn("w:tblW"))
    if table_width is None:
        table_width = OxmlElement("w:tblW")
        properties.insert(0, table_width)
    table_width.set(qn("w:type"), "dxa")
    table_width.set(qn("w:w"), str(TABLE_WIDTH_DXA))

    table_indent = properties.find(qn("w:tblInd"))
    if table_indent is None:
        table_indent = OxmlElement("w:tblInd")
        properties.append(table_indent)
    table_indent.set(qn("w:type"), "dxa")
    table_indent.set(qn("w:w"), str(TABLE_INDENT_DXA))

    layout = properties.find(qn("w:tblLayout"))
    if layout is None:
        layout = OxmlElement("w:tblLayout")
        properties.append(layout)
    layout.set(qn("w:type"), "fixed")

    margins = properties.find(qn("w:tblCellMar"))
    if margins is None:
        margins = OxmlElement("w:tblCellMar")
        properties.append(margins)
    for side, width in TABLE_CELL_MARGINS_DXA.items():
        margin = margins.find(qn(f"w:{side}"))
        if margin is None:
            margin = OxmlElement(f"w:{side}")
            margins.append(margin)
        margin.set(qn("w:type"), "dxa")
        margin.set(qn("w:w"), str(width))

    grid_columns = table._tbl.tblGrid.gridCol_lst
    for grid_column, width in zip(grid_columns, TABLE_COLUMN_WIDTHS_DXA):
        grid_column.set(qn("w:w"), str(width))

    for row in table.rows:
        row_properties = row._tr.get_or_add_trPr()
        if row_properties.find(qn("w:cantSplit")) is None:
            row_properties.append(OxmlElement("w:cantSplit"))
        for cell, width in zip(row.cells, TABLE_COLUMN_WIDTHS_DXA):
            cell_width = cell._tc.get_or_add_tcPr().get_or_add_tcW()
            cell_width.set(qn("w:type"), "dxa")
            cell_width.set(qn("w:w"), str(width))

    _set_table_borders(table)


def _set_cell_text(cell, text: str, *, bold: bool = False, color: str = "111827") -> None:
    cell.text = ""
    paragraph = cell.paragraphs[0]
    paragraph.paragraph_format.space_before = Pt(0)
    paragraph.paragraph_format.space_after = Pt(6)
    paragraph.paragraph_format.line_spacing = 1.25
    run = paragraph.add_run(text)
    _set_font(run.font, size=10.5, color=color, bold=bold)
    _set_east_asia_font(run)
    cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER


def _shade_cell(cell, fill: str) -> None:
    properties = cell._tc.get_or_add_tcPr()
    shading = properties.find(qn("w:shd"))
    if shading is None:
        shading = OxmlElement("w:shd")
        properties.append(shading)
    shading.set(qn("w:val"), "clear")
    shading.set(qn("w:color"), "auto")
    shading.set(qn("w:fill"), fill)


def render_application_docx(rows: list[FieldRow], output: Path) -> None:
    document = Document()
    _configure_styles(document)
    _configure_section(document)
    document.core_properties.title = "FRAME电商商品图智能制作系统 V1.0 申请信息表"
    document.core_properties.subject = "软件著作权登记申请字段整理参考"
    document.core_properties.author = "杭州悠觅科技有限公司"

    document.add_paragraph("软件著作权登记申请信息表", style="Title")
    document.add_paragraph(
        "登记字段整理参考 | 可编辑版本 | 待申请人补充企业证照、联系人及最终完成日期",
        style="Subtitle",
    )

    table = document.add_table(rows=1, cols=4)
    header_cells = table.rows[0].cells
    for cell, text in zip(header_cells, ("字段", "建议填写内容", "状态", "说明")):
        _set_cell_text(cell, text, bold=True, color="0B2545")
        _shade_cell(cell, HEADER_FILL)
    header_properties = table.rows[0]._tr.get_or_add_trPr()
    repeat_header = OxmlElement("w:tblHeader")
    repeat_header.set(qn("w:val"), "true")
    header_properties.append(repeat_header)

    status_labels = {
        "confirmed": ("已确认", "1F3A5F"),
        "applicant_action": ("申请人补充", "7A5A00"),
        "submission_blocker": ("提交前阻断", "9B1C1C"),
    }
    for row in rows:
        cells = table.add_row().cells
        status_label, status_color = status_labels[row.status]
        _set_cell_text(cells[0], row.label, bold=True, color="1F4D78")
        _set_cell_text(cells[1], row.value)
        _set_cell_text(cells[2], status_label, bold=True, color=status_color)
        _set_cell_text(cells[3], row.note, color="475569")

    _set_table_geometry(table)
    output.parent.mkdir(parents=True, exist_ok=True)
    document.save(output)


def render_submission_checklist(metadata: dict, output: Path) -> None:
    completion_date = _format_chinese_date(metadata["completion_date"])
    header = f'{metadata["software_name"]} {metadata["version"]}'
    blocker_lines = []
    if metadata.get("completion_date_status") == "tentative":
        blocker_lines.append(
            f"- [ ] {completion_date}后再次确认实际开发完成日期，并按实际情况更新申请信息表；确认前不得提交。"
        )
    else:
        blocker_lines.append("当前无提交前阻断项。")

    text = "\n".join(
        [
            f"# {header} 提交检查清单",
            "",
            "> 当前状态：基础材料可供复核，但仍需申请人完成下列补充、确认和签章操作。",
            "",
            "## 提交前阻断项",
            "",
            *blocker_lines,
            "",
            "## 申请人补充事项",
            "",
            "- [ ] 根据营业执照填写统一社会信用代码。",
            "- [ ] 根据营业执照填写完整注册地址。",
            "- [ ] 核对并填写法定代表人。",
            "- [ ] 填写实际经办联系人、联系电话和联系邮箱。",
            "- [ ] 根据登记系统的实际可选项确认软件分类。",
            "",
            "## 材料一致性检查",
            "",
            f"- [ ] 所有材料的软件全称均为“{metadata['software_name']}”。",
            f"- [ ] 所有材料的版本号均为“{metadata['version']}”。",
            f"- [ ] 著作权人均为“{metadata['copyright_owner']}”。",
            f"- [ ] 发表状态为“{metadata['publication_status']}”，开发方式为“{metadata['development_method']}”，权利取得方式为“{metadata['rights_acquisition']}”。",
            "- [ ] 申请信息表、源代码鉴别材料和软件说明书中的功能表述一致。",
            "",
            "## 在线提交与签章检查",
            "",
            "- [ ] 使用申请人账号完成实名认证并录入登记申请。",
            "- [ ] 上传最终版源代码鉴别材料和软件说明书。",
            "- [ ] 下载并核对申请确认签章页。",
            "- [ ] 按登记要求完成签章。",
            "- [ ] 签章后上传申请确认签章页PDF。",
            "- [ ] 提交前再次核对系统预览中的软件名称、版本号和著作权人。",
            "",
            "## 范围提示",
            "",
            "本清单不代替申请人对企业证照、联系人、实际完成日期及在线登记信息的最终确认，也不包含代签章或代提交服务。",
            "",
        ]
    )
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(text, encoding="utf-8")


def build_text_materials(repo: Path, output_dir: Path) -> int:
    script_dir = Path(__file__).resolve().parent
    metadata = load_metadata(script_dir / "frame_v1_metadata.json")
    validate_metadata(metadata, date.today())
    manifest = load_manifest(script_dir / "source_manifest.json")
    source_line_count = len(collect_source_lines(repo, manifest))
    rows = build_application_fields(metadata, source_line_count)
    render_application_docx(rows, output_dir / "01-申请信息表.docx")
    render_submission_checklist(metadata, output_dir / "04-提交检查清单.md")
    return source_line_count


def main() -> None:
    parser = argparse.ArgumentParser(description="生成 FRAME 软件著作权文字材料")
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    args = parser.parse_args()
    source_line_count = build_text_materials(args.repo, args.output_dir)
    print(f"申请信息表和提交检查清单已生成；源程序量：{source_line_count}行")


if __name__ == "__main__":
    main()
