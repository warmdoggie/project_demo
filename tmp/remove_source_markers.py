from pathlib import Path

from docx import Document


INPUT = Path("docs/software-copyright/frame-v1.0/02-源代码鉴别材料（可编辑）.docx")
OUTPUT = Path("docs/software-copyright/frame-v1.0/02-源代码鉴别材料（无定位标记）.docx")


def main():
    document = Document(INPUT)
    markers = [paragraph for paragraph in document.paragraphs if paragraph.text.startswith("SRC ")]
    if len(markers) != 3000:
        raise ValueError(f"Expected 3000 source markers, found {len(markers)}")
    for paragraph in markers:
        paragraph._element.getparent().remove(paragraph._element)
    document.save(OUTPUT)
    print(f"Removed {len(markers)} source markers from {INPUT} into {OUTPUT}")


if __name__ == "__main__":
    main()
