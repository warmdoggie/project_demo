from pathlib import Path
import sys

from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.style import WD_STYLE_TYPE
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor


REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "scripts" / "software_copyright"))

from build_source_material import (  # noqa: E402
    LINES_PER_PAGE,
    PAGE_COUNT,
    collect_source_lines,
    load_manifest,
    select_deposit_lines,
    validate_deposit_lines,
)


OUTPUT = REPO / "docs" / "software-copyright" / "frame-v1.0" / "02-源代码鉴别材料（重点功能版）.docx"
METADATA = REPO / "scripts" / "software_copyright" / "frame_v1_metadata.json"
MANIFEST = REPO / "scripts" / "software_copyright" / "source_manifest.json"


def set_font(run, font_name, size, color=None):
    run.font.name = font_name
    run.font.size = Pt(size)
    run._element.rPr.rFonts.set(qn("w:ascii"), font_name)
    run._element.rPr.rFonts.set(qn("w:hAnsi"), font_name)
    run._element.rPr.rFonts.set(qn("w:eastAsia"), font_name)
    if color:
        run.font.color.rgb = RGBColor(*color)


def set_exact_spacing(paragraph, points):
    paragraph.paragraph_format.space_before = Pt(0)
    paragraph.paragraph_format.space_after = Pt(0)
    paragraph.paragraph_format.line_spacing = Pt(points)
    paragraph.paragraph_format.keep_together = True


def add_page_header(section, title):
    paragraph = section.header.paragraphs[0]
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    paragraph.paragraph_format.space_after = Pt(1)
    run = paragraph.add_run(title)
    set_font(run, "SimSun", 9, (17, 24, 39))


def add_page_footer(section):
    paragraph = section.footer.paragraphs[0]
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    field = paragraph.add_run("第 ")
    set_font(field, "SimSun", 7, (71, 85, 105))
    field = paragraph.add_run()
    fld_begin = OxmlElement("w:fldChar")
    fld_begin.set(qn("w:fldCharType"), "begin")
    instr = OxmlElement("w:instrText")
    instr.set(qn("xml:space"), "preserve")
    instr.text = " PAGE "
    fld_end = OxmlElement("w:fldChar")
    fld_end.set(qn("w:fldCharType"), "end")
    field._element.extend((fld_begin, instr, fld_end))
    tail = paragraph.add_run(" 页 / 共 60 页")
    set_font(tail, "SimSun", 7, (71, 85, 105))


def configure_section(section, title):
    section.page_width = Cm(21)
    section.page_height = Cm(29.7)
    section.top_margin = Cm(1.45)
    section.bottom_margin = Cm(1.3)
    section.left_margin = Cm(1.0)
    section.right_margin = Cm(1.0)
    section.header_distance = Cm(0.6)
    section.footer_distance = Cm(0.55)
    add_page_header(section, title)
    add_page_footer(section)


def main():
    metadata = load_manifest(METADATA)
    title = f'{metadata["software_name"]} {metadata["version"]} 源代码鉴别材料'
    source_lines = collect_source_lines(REPO, load_manifest(MANIFEST))
    selected = select_deposit_lines(source_lines)
    validate_deposit_lines(selected)
    assert len(selected) == LINES_PER_PAGE * PAGE_COUNT

    document = Document()
    configure_section(document.sections[0], title)
    normal = document.styles["Normal"]
    normal.font.name = "Consolas"
    normal._element.rPr.rFonts.set(qn("w:ascii"), "Consolas")
    normal._element.rPr.rFonts.set(qn("w:hAnsi"), "Consolas")

    for index, source_line in enumerate(selected):
        if index and index % LINES_PER_PAGE == 0:
            document.add_paragraph().add_run().add_break(WD_BREAK.PAGE)

        code = document.add_paragraph()
        set_exact_spacing(code, 6.35)
        run = code.add_run(source_line.text)
        set_font(run, "Consolas", 5.25, (15, 23, 42))

    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    document.save(OUTPUT)
    print(OUTPUT)


if __name__ == "__main__":
    main()
