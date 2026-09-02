import argparse
from dataclasses import dataclass, field
from datetime import date, datetime
from html import escape
from pathlib import Path
import sys
from typing import Literal

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from docx import Document
from docx.enum.section import WD_ORIENT
from docx.enum.style import WD_STYLE_TYPE
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT, WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, Mm, Pt, RGBColor
from reportlab.lib.colors import HexColor
from reportlab.lib.enums import TA_CENTER, TA_LEFT
from reportlab.lib.pagesizes import A4 as REPORTLAB_A4, letter
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas as pdf_canvas
from reportlab.platypus import Image as PdfImage
from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from scripts.software_copyright.build_source_material import (
    _register_font,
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


@dataclass(frozen=True)
class ManualFigure:
    path: Path
    caption: str


@dataclass(frozen=True)
class ManualSection:
    title: str
    paragraphs: list[str]
    steps: list[str]
    figures: list[ManualFigure] = field(default_factory=list)


TABLE_WIDTH_DXA = 9360
TABLE_INDENT_DXA = 120
TABLE_COLUMN_WIDTHS_DXA = [1800, 3480, 1440, 2640]
TABLE_CELL_MARGINS_DXA = {"top": 80, "bottom": 80, "start": 120, "end": 120}
HEADER_FILL = "E8EEF5"
MANUAL_HEADER = "FRAME电商商品图智能制作系统 V1.0"
MANUAL_OWNER = "杭州悠觅科技有限公司"
MANUAL_SUBTITLE = "软件操作说明书（含界面截图）"
MANUAL_COMPLETION_STATUS = "开发完成日期：2026年8月31日"
MANUAL_ASSET_DIR = (
    Path(__file__).resolve().parents[2]
    / "docs"
    / "software-copyright"
    / "frame-v1.0"
    / "assets"
)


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
        _confirmed("开发完成日期", completion_date),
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


def build_manual_sections(metadata: dict) -> list[ManualSection]:
    identity = f'{metadata["software_name"]} {metadata["version"]}'
    completion_date = _format_chinese_date(metadata["completion_date"])
    completion_status = f"开发完成日期为{completion_date}。"
    figures = {
        "home": ManualFigure(MANUAL_ASSET_DIR / "01-home.png", "图1 系统首页与制作方式入口"),
        "suite": ManualFigure(MANUAL_ASSET_DIR / "02-suite-workspace.png", "图2 AI 套图策划工作区"),
        "single": ManualFigure(MANUAL_ASSET_DIR / "03-single-workspace.png", "图3 AI 单张制作工作区"),
        "sku": ManualFigure(MANUAL_ASSET_DIR / "04-sku-workspace.png", "图4 AI SKU 图工作区"),
        "precision": ManualFigure(MANUAL_ASSET_DIR / "05-precision-workspace.png", "图5 精确需求制作工作区"),
        "product": ManualFigure(MANUAL_ASSET_DIR / "06-product-library.png", "图6 商品库管理界面"),
        "history": ManualFigure(MANUAL_ASSET_DIR / "07-history.png", "图7 保存历史界面"),
        "designer": ManualFigure(MANUAL_ASSET_DIR / "08-designer-workbench.png", "图8 美工工作台"),
    }
    return [
        ManualSection(
            title="1 软件概述",
            paragraphs=[
                f"{identity}由{metadata['copyright_owner']}独立开发，面向公司内部电商商品图制作与协作流程。系统将商品资料、参考素材、图片任务、生成版本、返修审核和历史记录组织在同一工作区内。",
                "软件适用于运营、美工、审核人员及系统管理员协同处理套图、单图、精准区域编辑和产品图标准化任务。其目标是提高商品图制作的标准化程度、协作效率和过程可追溯性。",
                "当前版本为内部 Alpha 系统，已实现主要业务链路，但不表述为已经完成全部生产加固，也不对外部图片生成结果作自动视觉质量保证。" + completion_status,
            ],
            steps=[],
            figures=[figures["home"]],
        ),
        ManualSection(
            title="2 运行环境",
            paragraphs=[
                "客户端通过现代桌面浏览器访问系统页面。前端由 HTML、CSS 和 JavaScript 构成；本地未提交草稿按登录用户保存在浏览器 IndexedDB 中。",
                "服务端使用 Node.js 22.19 或更高版本运行 Express 应用，业务记录使用 PostgreSQL 持久化。启用产品图标准化时，还需运行可选的 Python 图像处理服务。",
                "当前调度实现以单个服务进程为运行边界。部署时需要提供数据库连接、会话密钥、访问来源和认证开关等配置；跨进程调度所有权不属于当前实现范围。",
            ],
            steps=[],
        ),
        ManualSection(
            title="3 系统架构",
            paragraphs=[
                "系统采用浏览器前端、Express API、业务服务、Repository 数据层和外部图片生成服务协作的分层结构。浏览器负责需求录入、素材选择、任务状态轮询、结果展示和审核操作；服务端负责身份与权限、业务校验、任务调度和持久化。",
                "任务、素材、生成作业、图位状态、生成版本、商品卡和历史记录写入 PostgreSQL。图片内容通过受控存储接口读取，服务端在返回上传内容、存储对象或历史下载之前执行登录与工作区访问校验。",
                "生成调度器在单个服务进程内限制全局并发和单任务并发，并让超过当前执行名额的图位继续排队。可选图像处理服务负责产品抠图与标准化产物，结果进入待确认状态后由用户人工确认。",
            ],
            steps=[],
        ),
        ManualSection(
            title="4 功能说明",
            paragraphs=[
                "当前仓库可验证的主要功能如下。各项均以现有前端模块和对应服务端业务服务为依据，不包含路线图中的待实现能力。",
            ],
            steps=[
                "用户登录与权限管理：系统建立会话并按管理员、运营、美工和审核角色限制操作；登录失败会记录审计信息并执行账户锁定策略。",
                "商品与素材管理：用户可维护商品卡、SKU、商品图和可复用参考素材，选择有效商品与图片，并在填充前复核冲突。",
                "套图与单图任务：系统把需求、素材和选定商品信息保存为任务快照，再创建包含一个或多个图位的生成作业。",
                "精准区域编辑：用户可指定原图、替换参考、允许修改区域和需要保持的元素；服务端校验素材角色和归一化区域后再创建操作。",
                "产品图标准化：系统创建异步处理任务，生成透明底产品图、商品 Mask 和标准白底图，并要求用户人工确认处理结果。",
                "任务进度与调度：工作区显示草稿、排队、生成、待确认、部分失败和完成等状态；调度器执行单进程全局与单任务并发限制。",
                "版本返修与审核：美工可基于已有版本提交返修，审核人员可执行通过、小修、重做或拒绝，系统保存版本、审核记录和审计事件。",
                "历史与下载：历史服务按登录用户的工作区读取已保存版本，下载接口在授权后从受控存储、服务端文件或外部地址读取图片并返回附件。",
            ],
            figures=[
                figures["suite"],
                figures["single"],
                figures["sku"],
                figures["precision"],
                figures["product"],
            ],
        ),
        ManualSection(
            title="5 操作流程",
            paragraphs=[
                "以下流程覆盖当前实现的主要操作顺序。不同制作方式的表单字段可能不同，但任务、生成版本和审核记录遵循同一条可追溯链路。",
            ],
            steps=[
                "登录系统：输入有效账户凭据建立会话，系统根据用户角色和工作区所有权开放相应功能。",
                "选择商品或素材：从商品库选择有效商品、SKU 和图片，或从参考素材库选择可复用素材；如发现字段冲突，先复核并确认填充方案。",
                "创建任务：填写产品名称、制作方式、提示要求和图位数量；系统保存所选商品事实与图片快照，并登记任务素材。",
                "提交生成：确认任务内容后创建生成作业；每个图位进入排队并由调度器分配执行名额，再调用外部图片生成服务。",
                "结果复核：在任务详情中查看图位状态与生成版本；产品图标准化结果和需要人工判断的质量状态必须由用户复核。",
                "返修或审核：对需调整的版本填写返修范围和说明，或由审核角色执行通过、小修、重做或拒绝决定。",
                "查看历史记录：进入历史页面读取已保存版本，按任务、状态或其他可用条件定位记录。",
                "下载结果：选择有读取权限的历史版本并执行下载；若文件不可用或读取失败，根据错误提示处理后重试。",
            ],
            figures=[figures["history"], figures["designer"]],
        ),
        ManualSection(
            title="6 数据与安全",
            paragraphs=[
                "未提交草稿保存在当前浏览器，并以用户标识分区；草稿中的 File 或 Blob 不会作为已提交任务自动上传。任务提交后，任务、素材引用、生成作业、版本、审核和历史记录由服务端持久化。",
                "服务端根据会话用户、角色和资源所有者校验读取与写入权限。普通用户只能访问本人工作区，管理员可执行授权范围内的管理与读取操作；任务、生成、返修、审核和图像处理等关键动作写入审计日志。",
                "图片下载和内容读取不绕过应用权限。生产部署仍应使用非默认会话密钥、限定允许来源、启用认证并落实数据库和图片数据的备份恢复措施。",
            ],
            steps=[
                "不要在提示词、素材名称或任务备注中写入密码、密钥、令牌等敏感配置。",
                "提交前确认当前账号、商品、SKU、图片和工作区均属于本次任务。",
                "对标准化结果、精准编辑结果和生成版本进行人工复核，再执行审核通过或对外使用。",
            ],
        ),
        ManualSection(
            title="7 异常处理",
            paragraphs=[
                "系统对草稿保存、商品选择、上传、生成、图像处理、审核和下载分别记录状态或返回明确错误。处理异常时应先保留原任务和已成功结果，再根据错误状态执行复核、重试或重新提交。",
            ],
            steps=[
                "草稿保存失败：工作区显示保存失败状态；检查浏览器存储空间和当前登录用户后重新保存，避免直接关闭仍未提交的草稿。",
                "商品或素材失效：商品卡、SKU、图片被归档或版本发生变化时，系统拒绝使用过期选择；刷新商品信息并重新完成冲突复核。",
                "上传部分失败：保留已成功登记的素材，根据失败文件的提示检查格式、大小和网络后，仅重新上传失败项。",
                "生成失败：图位失败状态和经过清理的诊断会写入任务记录；确认服务配置和错误类别后，对允许重试的图位执行重试或新建任务。",
                "任务中断恢复：页面切换或浏览器关闭只停止前端轮询，不取消已提交的服务器任务；重新登录并打开任务即可继续查看状态。服务重启后的恢复仅处理可识别的持久化作业。",
                "标准化失败：处理任务进入失败状态并记录错误代码；排除图像处理服务或源图问题后，通过界面重试。成功结果仍需人工确认。",
                "审核或返修失败：保留原生成版本和既有审核记录，核对版本归属、权限和返修参数后重新操作。",
                "历史下载失败：确认版本仍处于可保存状态且当前用户有读取权限；对于文件不存在、上游读取失败或文件过大的提示，修复对应原因后再下载。",
            ],
        ),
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
    header_run = header_paragraph.add_run(MANUAL_HEADER)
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


def _configure_manual_styles(document: Document) -> None:
    _configure_styles(document)

    # Named override: restrained editorial cover, centered and text-only.
    title = document.styles["Title"]
    _set_font(title.font, size=26, color="0B2545", bold=True)
    title.paragraph_format.space_before = Pt(96)
    title.paragraph_format.space_after = Pt(10)
    title.paragraph_format.line_spacing = 1.0
    title.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.CENTER

    subtitle = document.styles["Subtitle"]
    _set_font(subtitle.font, size=12, color="1F4D78")
    subtitle.paragraph_format.space_before = Pt(0)
    subtitle.paragraph_format.space_after = Pt(28)
    subtitle.paragraph_format.line_spacing = 1.0
    subtitle.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.CENTER

    cover_metadata = document.styles.add_style(
        "Manual Cover Metadata",
        WD_STYLE_TYPE.PARAGRAPH,
    )
    _set_font(cover_metadata.font, size=10, color="475569")
    _set_east_asia_font(cover_metadata)
    cover_metadata.paragraph_format.space_before = Pt(0)
    cover_metadata.paragraph_format.space_after = Pt(6)
    cover_metadata.paragraph_format.line_spacing = 1.0
    cover_metadata.paragraph_format.alignment = WD_ALIGN_PARAGRAPH.CENTER

    manual_step = document.styles.add_style("Manual Step", WD_STYLE_TYPE.PARAGRAPH)
    _set_font(manual_step.font, size=11)
    _set_east_asia_font(manual_step)
    manual_step.paragraph_format.space_before = Pt(0)
    manual_step.paragraph_format.space_after = Pt(4)
    manual_step.paragraph_format.line_spacing = 1.25
    manual_step.paragraph_format.left_indent = Inches(0.375)
    manual_step.paragraph_format.first_line_indent = -Inches(0.188)


def _configure_manual_section(document: Document) -> None:
    section = document.sections[0]
    section.orientation = WD_ORIENT.PORTRAIT
    section.page_width = Mm(210)
    section.page_height = Mm(297)
    section.top_margin = Inches(1)
    section.right_margin = Inches(1)
    section.bottom_margin = Inches(1)
    section.left_margin = Inches(1)
    section.header_distance = Inches(0.492)
    section.footer_distance = Inches(0.492)

    header_paragraph = section.header.paragraphs[0]
    header_paragraph.alignment = WD_ALIGN_PARAGRAPH.LEFT
    header_paragraph.paragraph_format.space_before = Pt(0)
    header_paragraph.paragraph_format.space_after = Pt(0)
    header_run = header_paragraph.add_run(MANUAL_HEADER)
    _set_font(header_run.font, size=8, color="64748B")
    _set_east_asia_font(header_run)

    footer_paragraph = section.footer.paragraphs[0]
    footer_paragraph.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    footer_paragraph.paragraph_format.space_before = Pt(0)
    footer_paragraph.paragraph_format.space_after = Pt(0)
    label = footer_paragraph.add_run("第 ")
    _set_font(label.font, size=8, color="64748B")
    _set_east_asia_font(label)
    field = OxmlElement("w:fldSimple")
    field.set(qn("w:instr"), "PAGE")
    field_run = OxmlElement("w:r")
    field_properties = OxmlElement("w:rPr")
    field_size = OxmlElement("w:sz")
    field_size.set(qn("w:val"), "16")
    field_properties.append(field_size)
    field_run.append(field_properties)
    field_text = OxmlElement("w:t")
    field_text.text = "1"
    field_run.append(field_text)
    field.append(field_run)
    footer_paragraph._p.append(field)
    suffix = footer_paragraph.add_run(" 页")
    _set_font(suffix.font, size=8, color="64748B")
    _set_east_asia_font(suffix)


def _add_manual_numbering(document: Document) -> int:
    numbering = document.part.numbering_part.element
    abstract_ids = [
        int(item.get(qn("w:abstractNumId")))
        for item in numbering.findall(qn("w:abstractNum"))
    ]
    num_ids = [
        int(item.get(qn("w:numId")))
        for item in numbering.findall(qn("w:num"))
    ]
    abstract_id = max(abstract_ids, default=-1) + 1
    num_id = max(num_ids, default=0) + 1

    abstract = OxmlElement("w:abstractNum")
    abstract.set(qn("w:abstractNumId"), str(abstract_id))
    multi_level = OxmlElement("w:multiLevelType")
    multi_level.set(qn("w:val"), "singleLevel")
    abstract.append(multi_level)

    level = OxmlElement("w:lvl")
    level.set(qn("w:ilvl"), "0")
    start = OxmlElement("w:start")
    start.set(qn("w:val"), "1")
    level.append(start)
    number_format = OxmlElement("w:numFmt")
    number_format.set(qn("w:val"), "decimal")
    level.append(number_format)
    level_text = OxmlElement("w:lvlText")
    level_text.set(qn("w:val"), "%1.")
    level.append(level_text)
    suffix = OxmlElement("w:suff")
    suffix.set(qn("w:val"), "tab")
    level.append(suffix)

    paragraph_properties = OxmlElement("w:pPr")
    tabs = OxmlElement("w:tabs")
    tab = OxmlElement("w:tab")
    tab.set(qn("w:val"), "num")
    tab.set(qn("w:pos"), "540")
    tabs.append(tab)
    paragraph_properties.append(tabs)
    spacing = OxmlElement("w:spacing")
    spacing.set(qn("w:before"), "0")
    spacing.set(qn("w:after"), "80")
    spacing.set(qn("w:line"), "300")
    spacing.set(qn("w:lineRule"), "auto")
    paragraph_properties.append(spacing)
    indent = OxmlElement("w:ind")
    indent.set(qn("w:left"), "540")
    indent.set(qn("w:hanging"), "271")
    paragraph_properties.append(indent)
    level.append(paragraph_properties)
    abstract.append(level)

    first_num = numbering.find(qn("w:num"))
    if first_num is None:
        numbering.append(abstract)
    else:
        numbering.insert(numbering.index(first_num), abstract)

    num = OxmlElement("w:num")
    num.set(qn("w:numId"), str(num_id))
    abstract_reference = OxmlElement("w:abstractNumId")
    abstract_reference.set(qn("w:val"), str(abstract_id))
    num.append(abstract_reference)
    numbering.append(num)
    return num_id


def _add_numbered_paragraph(document: Document, text: str, num_id: int) -> None:
    paragraph = document.add_paragraph(style="Manual Step")
    number_properties = OxmlElement("w:numPr")
    level = OxmlElement("w:ilvl")
    level.set(qn("w:val"), "0")
    number_properties.append(level)
    number_id = OxmlElement("w:numId")
    number_id.set(qn("w:val"), str(num_id))
    number_properties.append(number_id)
    paragraph._p.get_or_add_pPr().append(number_properties)
    paragraph.add_run(text)


def render_manual_docx(sections: list[ManualSection], output: Path) -> None:
    document = Document()
    _configure_manual_styles(document)
    _configure_manual_section(document)
    document.core_properties.title = MANUAL_HEADER
    document.core_properties.subject = MANUAL_SUBTITLE
    document.core_properties.author = MANUAL_OWNER

    document.add_paragraph(MANUAL_HEADER, style="Title")
    document.add_paragraph(MANUAL_SUBTITLE, style="Subtitle")
    document.add_paragraph(f"著作权人：{MANUAL_OWNER}", style="Manual Cover Metadata")
    document.add_paragraph(MANUAL_COMPLETION_STATUS, style="Manual Cover Metadata")
    document.add_page_break()

    for section in sections:
        document.add_paragraph(section.title, style="Heading 1")
        for text in section.paragraphs:
            document.add_paragraph(text, style="Normal")
        if section.steps:
            number_id = _add_manual_numbering(document)
            for step in section.steps:
                _add_numbered_paragraph(document, step, number_id)
        for figure in section.figures:
            if not figure.path.is_file():
                raise FileNotFoundError(f"说明书截图不存在：{figure.path}")
            document.add_page_break()
            picture = document.add_picture(str(figure.path), width=Inches(6.4))
            picture.alignment = WD_ALIGN_PARAGRAPH.CENTER
            caption = document.add_paragraph(figure.caption, style="Normal")
            caption.alignment = WD_ALIGN_PARAGRAPH.CENTER

    output.parent.mkdir(parents=True, exist_ok=True)
    document.save(output)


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


def _invariant_canvas(filename, **kwargs):
    kwargs["invariant"] = 1
    return pdf_canvas.Canvas(filename, **kwargs)


def _pdf_text(text: str, style: ParagraphStyle) -> Paragraph:
    return Paragraph(escape(text), style)


def _draw_application_pdf_page(pdf, document) -> None:
    font_name = _register_font()
    width, height = letter
    pdf.saveState()
    pdf.setTitle(f"{MANUAL_HEADER} 申请信息表")
    pdf.setAuthor(MANUAL_OWNER)
    pdf.setFillColor(HexColor("#64748B"))
    pdf.setFont(font_name, 8)
    pdf.drawString(document.leftMargin, height - 30, MANUAL_HEADER)
    pdf.setStrokeColor(HexColor("#CBD5E1"))
    pdf.line(document.leftMargin, height - 39, width - document.rightMargin, height - 39)
    pdf.setFont(font_name, 8)
    pdf.drawRightString(
        width - document.rightMargin,
        28,
        f"第 {document.page} 页",
    )
    pdf.restoreState()


def _application_pdf_table(
    rows: list[FieldRow],
    styles: dict[str, ParagraphStyle],
) -> Table:
    status_labels = {
        "confirmed": "已确认",
        "applicant_action": "申请人补充",
        "submission_blocker": "提交前阻断",
    }
    data = [
        [
            _pdf_text("字段", styles["table_header"]),
            _pdf_text("建议填写内容", styles["table_header"]),
            _pdf_text("状态", styles["table_header"]),
            _pdf_text("说明", styles["table_header"]),
        ]
    ]
    for row in rows:
        data.append(
            [
                _pdf_text(row.label, styles["table_label"]),
                _pdf_text(row.value, styles["table_body"]),
                _pdf_text(status_labels[row.status], styles[f"status_{row.status}"]),
                _pdf_text(row.note, styles["table_note"]),
            ]
        )
    table = Table(
        data,
        colWidths=[90, 174, 72, 132],
        repeatRows=1,
        hAlign="LEFT",
        splitByRow=1,
    )
    table.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), HexColor("#E8EEF5")),
                ("GRID", (0, 0), (-1, -1), 0.35, HexColor("#B8C4D1")),
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("LEFTPADDING", (0, 0), (-1, -1), 6),
                ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
            ]
        )
    )
    return table


def render_application_pdf(rows: list[FieldRow], output: Path) -> None:
    font_name = _register_font()
    output.parent.mkdir(parents=True, exist_ok=True)
    styles = {
        "title": ParagraphStyle(
            "ApplicationPdfTitle",
            fontName=font_name,
            fontSize=18,
            leading=22,
            textColor=HexColor("#0B2545"),
            alignment=TA_LEFT,
            spaceAfter=5,
            wordWrap="CJK",
        ),
        "subtitle": ParagraphStyle(
            "ApplicationPdfSubtitle",
            fontName=font_name,
            fontSize=9,
            leading=12,
            textColor=HexColor("#475569"),
            alignment=TA_LEFT,
            spaceAfter=10,
            wordWrap="CJK",
        ),
        "table_header": ParagraphStyle(
            "ApplicationPdfTableHeader",
            fontName=font_name,
            fontSize=8,
            leading=10.5,
            textColor=HexColor("#0B2545"),
            alignment=TA_LEFT,
            wordWrap="CJK",
        ),
        "table_label": ParagraphStyle(
            "ApplicationPdfTableLabel",
            fontName=font_name,
            fontSize=8,
            leading=10.5,
            textColor=HexColor("#1F4D78"),
            alignment=TA_LEFT,
            wordWrap="CJK",
        ),
        "table_body": ParagraphStyle(
            "ApplicationPdfTableBody",
            fontName=font_name,
            fontSize=8,
            leading=10.5,
            textColor=HexColor("#111827"),
            alignment=TA_LEFT,
            wordWrap="CJK",
        ),
        "table_note": ParagraphStyle(
            "ApplicationPdfTableNote",
            fontName=font_name,
            fontSize=7.5,
            leading=10,
            textColor=HexColor("#475569"),
            alignment=TA_LEFT,
            wordWrap="CJK",
        ),
    }
    for status, color in (
        ("confirmed", "#1F3A5F"),
        ("applicant_action", "#7A5A00"),
        ("submission_blocker", "#9B1C1C"),
    ):
        styles[f"status_{status}"] = ParagraphStyle(
            f"ApplicationPdfStatus{status}",
            fontName=font_name,
            fontSize=7.5,
            leading=10,
            textColor=HexColor(color),
            alignment=TA_CENTER,
            wordWrap="CJK",
        )

    document = SimpleDocTemplate(
        str(output),
        pagesize=letter,
        leftMargin=72,
        rightMargin=72,
        topMargin=54,
        bottomMargin=48,
        title=f"{MANUAL_HEADER} 申请信息表",
        author=MANUAL_OWNER,
    )
    page_groups = (rows[:11], rows[11:20], rows[20:])
    story = [
        _pdf_text("软件著作权登记申请信息表", styles["title"]),
        _pdf_text(
            "登记字段整理参考 | 可编辑版本 | 待申请人补充企业证照、联系人及最终完成日期",
            styles["subtitle"],
        ),
        _application_pdf_table(list(page_groups[0]), styles),
        PageBreak(),
        _application_pdf_table(list(page_groups[1]), styles),
        PageBreak(),
        _application_pdf_table(list(page_groups[2]), styles),
    ]
    document.build(
        story,
        onFirstPage=_draw_application_pdf_page,
        onLaterPages=_draw_application_pdf_page,
        canvasmaker=_invariant_canvas,
    )


def _draw_manual_pdf_page(pdf, document) -> None:
    font_name = _register_font()
    width, height = REPORTLAB_A4
    pdf.saveState()
    pdf.setTitle(MANUAL_HEADER)
    pdf.setSubject(MANUAL_SUBTITLE)
    pdf.setAuthor(MANUAL_OWNER)
    pdf.setFillColor(HexColor("#64748B"))
    pdf.setFont(font_name, 8)
    pdf.drawString(document.leftMargin, height - 30, MANUAL_HEADER)
    pdf.setStrokeColor(HexColor("#CBD5E1"))
    pdf.line(document.leftMargin, height - 39, width - document.rightMargin, height - 39)
    pdf.setFont(font_name, 8)
    pdf.drawRightString(
        width - document.rightMargin,
        28,
        f"第 {document.page} 页",
    )
    pdf.restoreState()


def render_manual_pdf(sections: list[ManualSection], output: Path) -> None:
    font_name = _register_font()
    output.parent.mkdir(parents=True, exist_ok=True)
    styles = {
        "title": ParagraphStyle(
            "ManualPdfTitle",
            fontName=font_name,
            fontSize=26,
            leading=31,
            textColor=HexColor("#0B2545"),
            alignment=TA_CENTER,
            spaceAfter=10,
            wordWrap="CJK",
        ),
        "subtitle": ParagraphStyle(
            "ManualPdfSubtitle",
            fontName=font_name,
            fontSize=12,
            leading=16,
            textColor=HexColor("#1F4D78"),
            alignment=TA_CENTER,
            spaceAfter=28,
            wordWrap="CJK",
        ),
        "cover": ParagraphStyle(
            "ManualPdfCover",
            fontName=font_name,
            fontSize=10,
            leading=14,
            textColor=HexColor("#475569"),
            alignment=TA_CENTER,
            spaceAfter=6,
            wordWrap="CJK",
        ),
        "heading": ParagraphStyle(
            "ManualPdfHeading",
            fontName=font_name,
            fontSize=16,
            leading=20,
            textColor=HexColor("#2E74B5"),
            alignment=TA_LEFT,
            spaceBefore=14,
            spaceAfter=8,
            keepWithNext=True,
            wordWrap="CJK",
        ),
        "body": ParagraphStyle(
            "ManualPdfBody",
            fontName=font_name,
            fontSize=10.5,
            leading=13.5,
            textColor=HexColor("#111827"),
            alignment=TA_LEFT,
            spaceAfter=6,
            wordWrap="CJK",
        ),
        "step": ParagraphStyle(
            "ManualPdfStep",
            fontName=font_name,
            fontSize=10.5,
            leading=13.5,
            textColor=HexColor("#111827"),
            alignment=TA_LEFT,
            leftIndent=18,
            firstLineIndent=-18,
            spaceAfter=4,
            wordWrap="CJK",
        ),
        "caption": ParagraphStyle(
            "ManualPdfCaption",
            fontName=font_name,
            fontSize=9,
            leading=12,
            textColor=HexColor("#475569"),
            alignment=TA_CENTER,
            spaceBefore=6,
            wordWrap="CJK",
        ),
    }
    document = SimpleDocTemplate(
        str(output),
        pagesize=REPORTLAB_A4,
        leftMargin=72,
        rightMargin=72,
        topMargin=64,
        bottomMargin=54,
        title=MANUAL_HEADER,
        author=MANUAL_OWNER,
        subject=MANUAL_SUBTITLE,
    )
    story = [
        Spacer(1, 96),
        _pdf_text(MANUAL_HEADER, styles["title"]),
        _pdf_text(MANUAL_SUBTITLE, styles["subtitle"]),
        _pdf_text(f"著作权人：{MANUAL_OWNER}", styles["cover"]),
        _pdf_text(MANUAL_COMPLETION_STATUS, styles["cover"]),
        PageBreak(),
    ]
    for section_index, section in enumerate(sections):
        if section_index in {3, 4, 6}:
            story.append(PageBreak())
        story.append(_pdf_text(section.title, styles["heading"]))
        story.extend(_pdf_text(text, styles["body"]) for text in section.paragraphs)
        story.extend(
            _pdf_text(f"{index}. {text}", styles["step"])
            for index, text in enumerate(section.steps, start=1)
        )
        for figure in section.figures:
            if not figure.path.is_file():
                raise FileNotFoundError(f"说明书截图不存在：{figure.path}")
            width, height = ImageReader(str(figure.path)).getSize()
            display_width = 450
            display_height = display_width * height / width
            if display_height > 610:
                display_height = 610
                display_width = display_height * width / height
            story.extend(
                [
                    PageBreak(),
                    PdfImage(
                        str(figure.path),
                        width=display_width,
                        height=display_height,
                    ),
                    _pdf_text(figure.caption, styles["caption"]),
                ]
            )
    document.build(
        story,
        onFirstPage=_draw_manual_pdf_page,
        onLaterPages=_draw_manual_pdf_page,
        canvasmaker=_invariant_canvas,
    )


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
            "- [ ] 按真实开发关系准备职务开发说明、委托开发合同、合作开发协议或著作权转让协议之一。",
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
            "本轮材料以2026年8月31日当前工作区作为临时V1.0基线；代码更新后需重新生成并复核。",
            "本清单不代替申请人对企业证照、联系人、权属依据及在线登记信息的最终确认，也不包含代签章或代提交服务。",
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
    sections = build_manual_sections(metadata)
    render_application_docx(rows, output_dir / "01-申请信息表.docx")
    render_application_pdf(rows, output_dir / "01-申请信息表.pdf")
    render_manual_docx(sections, output_dir / "03-软件说明书.docx")
    render_manual_pdf(sections, output_dir / "03-软件说明书.pdf")
    render_submission_checklist(metadata, output_dir / "04-提交检查清单.md")
    return source_line_count


def main() -> None:
    parser = argparse.ArgumentParser(description="生成 FRAME 软件著作权文字材料")
    parser.add_argument("--repo", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    args = parser.parse_args()
    source_line_count = build_text_materials(args.repo, args.output_dir)
    print(f"申请信息表、软件说明书和提交检查清单已生成；源程序量：{source_line_count}行")


if __name__ == "__main__":
    main()
