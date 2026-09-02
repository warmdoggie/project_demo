from pathlib import Path
import sys
import zipfile

from docx import Document
from pypdf import PdfReader


REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "scripts" / "software_copyright"))

from build_source_material import (  # noqa: E402
    collect_source_lines,
    load_manifest,
    select_deposit_lines,
)


def main():
    manifest = REPO / "scripts" / "software_copyright" / "source_manifest.json"
    selected = select_deposit_lines(collect_source_lines(REPO, load_manifest(manifest)))
    output = REPO / "docs" / "software-copyright" / "frame-v1.0" / "02-源代码鉴别材料（可编辑）.docx"
    source_pdf = REPO / "docs" / "software-copyright" / "frame-v1.0" / "02-源代码鉴别材料.pdf"

    doc = Document(output)
    pairs = [(doc.paragraphs[index].text, doc.paragraphs[index + 1].text)
             for index in range(len(doc.paragraphs) - 1)
             if doc.paragraphs[index].text.startswith("SRC ")]
    expected = [(f"SRC {line.source_path}:{line.source_line}", line.text) for line in selected]
    assert pairs == expected, f"DOCX source pairs mismatch: {len(pairs)} / {len(expected)}"

    pdf = PdfReader(source_pdf)
    assert len(pdf.pages) == 60, len(pdf.pages)

    with zipfile.ZipFile(output) as archive:
        settings = archive.read("word/settings.xml").decode("utf-8")
    assert "documentProtection" not in settings
    print("verified: 60-page source PDF, 3000 matching DOCX source pairs, editable DOCX without protection")


if __name__ == "__main__":
    main()
