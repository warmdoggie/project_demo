# FRAME Software Copyright Materials Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Generate a verified basic software-copyright application package for “FRAME电商商品图智能制作系统 V1.0”.

**Architecture:** Keep applicant facts in one machine-readable manifest, derive the application-information sheet and submission checklist from that manifest, and build the source-code PDF from an explicit ordered source manifest. Generate the text-only software manual from repository-backed feature evidence, then run structural, content, sensitive-data, and rendered-page checks across the complete bundle.

**Tech Stack:** Python 3, `python-docx`, ReportLab, PyMuPDF or Poppler rendering, JSON, Markdown, Node.js source files, PowerShell verification commands.

## Global Constraints

- Copyright owner: `杭州悠觅科技有限公司`.
- Software full name: `FRAME电商商品图智能制作系统`.
- Version: `V1.0`.
- Publication status: `未发表`.
- Development method: `独立开发`; rights acquisition: `原始取得`.
- Development completion date: tentatively `2026-08-31`; do not present the package as submission-ready before that date is reconfirmed.
- The source-code material must be exactly 60 A4 portrait pages; ordinary pages must contain at least 50 source lines.
- The manual is text-only and must not contain interface screenshots.
- Do not modify product code, invent functionality, or include credentials, environment values, temporary files, test code, deployment scripts, agent/skill files, or unrelated planning documents.
- All generated materials must use the exact header `FRAME电商商品图智能制作系统 V1.0`.
- Existing unrelated working-tree changes must remain untouched.

## Planned File Structure

- Create: `scripts/software_copyright/frame_v1_metadata.json` — single source of truth for confirmed application facts and confirmation flags.
- Create: `scripts/software_copyright/source_manifest.json` — ordered allowlist of product source files used to define the deposited source program.
- Create: `scripts/software_copyright/build_source_material.py` — reads the allowlist, calculates total program lines, selects the first/last 1,500 deposited lines, and renders the 60-page source PDF.
- Create: `scripts/software_copyright/build_text_materials.py` — generates the application-information sheet, text-only manual, and submission checklist in editable and PDF forms.
- Create: `scripts/software_copyright/verify_materials.py` — validates facts, page counts, line counts, forbidden content, document headings, and cross-document consistency.
- Create: `scripts/software_copyright/tests/test_material_builders.py` — focused regression tests for pagination, continuity, metadata consistency, and forbidden-content rejection.
- Create: `docs/software-copyright/frame-v1.0/01-申请信息表.docx` — editable application-field reference.
- Create: `docs/software-copyright/frame-v1.0/01-申请信息表.pdf` — review copy of the field reference.
- Create: `docs/software-copyright/frame-v1.0/02-源代码鉴别材料.pdf` — 60-page source-code deposit material.
- Create: `docs/software-copyright/frame-v1.0/03-软件说明书.docx` — editable text-only manual.
- Create: `docs/software-copyright/frame-v1.0/03-软件说明书.pdf` — submission-oriented manual PDF.
- Create: `docs/software-copyright/frame-v1.0/04-提交检查清单.md` — applicant actions, final date confirmation, signature, and upload checks.
- Create: `docs/software-copyright/frame-v1.0/BUILD-MANIFEST.json` — output hashes, page counts, generated timestamp, and validation result.

---

### Task 1: Freeze Applicant Facts and Validation Contract

**Files:**
- Create: `scripts/software_copyright/frame_v1_metadata.json`
- Create: `scripts/software_copyright/tests/test_material_builders.py`
- Create: `scripts/software_copyright/verify_materials.py`

**Interfaces:**
- Consumes: confirmed facts in `docs/superpowers/specs/2026-08-14-frame-software-copyright-materials-design.md`.
- Produces: `load_metadata(path: Path) -> dict` and `validate_metadata(metadata: dict, today: date) -> list[str]`; an empty list means valid, and future/tentative completion dates produce an explicit submission-blocking message.

- [ ] **Step 1: Write metadata-validation tests**

```python
def test_metadata_uses_confirmed_identity():
    metadata = load_metadata(METADATA_PATH)
    assert metadata["copyright_owner"] == "杭州悠觅科技有限公司"
    assert metadata["software_name"] == "FRAME电商商品图智能制作系统"
    assert metadata["version"] == "V1.0"
    assert metadata["publication_status"] == "未发表"
    assert metadata["development_method"] == "独立开发"
    assert metadata["rights_acquisition"] == "原始取得"

def test_tentative_future_completion_date_blocks_submission():
    metadata = load_metadata(METADATA_PATH)
    messages = validate_metadata(metadata, date(2026, 8, 14))
    assert "开发完成日期2026-08-31尚未到达，正式提交前必须复核" in messages
```

- [ ] **Step 2: Run the focused tests and confirm failure**

Run: `python -m unittest scripts.software_copyright.tests.test_material_builders -v`

Expected: FAIL because the metadata file and validation functions do not exist.

- [ ] **Step 3: Create the metadata manifest and minimal validator**

Use this exact fact structure:

```json
{
  "copyright_owner": "杭州悠觅科技有限公司",
  "software_name": "FRAME电商商品图智能制作系统",
  "software_abbreviation": "FRAME",
  "version": "V1.0",
  "publication_status": "未发表",
  "development_method": "独立开发",
  "rights_acquisition": "原始取得",
  "completion_date": "2026-08-31",
  "completion_date_status": "tentative",
  "material_type": "基础材料包",
  "manual_has_screenshots": false
}
```

Implement `load_metadata` with UTF-8 JSON loading and make `validate_metadata` return exact, user-readable messages rather than raising for expected confirmation states.

- [ ] **Step 4: Run the focused tests and confirm success**

Run: `python -m unittest scripts.software_copyright.tests.test_material_builders -v`

Expected: metadata identity tests PASS and the future-date test PASS.

- [ ] **Step 5: Commit the metadata contract**

```powershell
git add -- scripts/software_copyright/frame_v1_metadata.json scripts/software_copyright/verify_materials.py scripts/software_copyright/tests/test_material_builders.py
git commit -m "docs: define FRAME copyright material facts"
```

### Task 2: Build a Continuous 60-Page Source-Code Deposit

**Files:**
- Create: `scripts/software_copyright/source_manifest.json`
- Create: `scripts/software_copyright/build_source_material.py`
- Modify: `scripts/software_copyright/tests/test_material_builders.py`
- Create: `docs/software-copyright/frame-v1.0/02-源代码鉴别材料.pdf`

**Interfaces:**
- Consumes: `source_manifest.json`, `frame_v1_metadata.json`, and repository product source files.
- Produces: `collect_source_lines(repo: Path, manifest: dict) -> list[SourceLine]`, `select_deposit_lines(lines: list[SourceLine]) -> list[SourceLine]`, and `render_source_pdf(lines: list[SourceLine], output: Path, header: str) -> None`.
- `SourceLine` fields: `source_path: str`, `source_line: int`, `text: str`.

- [ ] **Step 1: Write source-selection and pagination tests**

```python
def test_selects_continuous_front_and_back_sections():
    lines = [SourceLine("a.js", n, f"line {n}") for n in range(1, 4001)]
    selected = select_deposit_lines(lines)
    assert [x.source_line for x in selected[:1500]] == list(range(1, 1501))
    assert [x.source_line for x in selected[1500:]] == list(range(2501, 4001))

def test_source_pdf_has_sixty_pages_and_fifty_lines_per_page(tmp_path):
    lines = [SourceLine("a.js", n, f"const value{n} = {n};") for n in range(1, 4001)]
    output = tmp_path / "source.pdf"
    render_source_pdf(lines, output, "FRAME电商商品图智能制作系统 V1.0")
    report = inspect_source_pdf(output)
    assert report.page_count == 60
    assert report.source_lines_per_page == [50] * 60
```

- [ ] **Step 2: Run the source-material tests and confirm failure**

Run: `python -m unittest scripts.software_copyright.tests.test_material_builders.SourceMaterialTests -v`

Expected: FAIL because the source builder interfaces do not exist.

- [ ] **Step 3: Create the explicit source allowlist**

Start with real full-stack files in this order, then adjust only if the forbidden-content scan or 3,000-line minimum requires another product source file:

```json
{
  "include": [
    "workspaceCoordinator.js",
    "workspaceDraftModel.js",
    "workspaceDraftStore.js",
    "workspaceTaskList.js",
    "assetLibrarySelection.js",
    "productCardSelection.js",
    "productCardUiAdapters.js",
    "productImageStandardization.js",
    "precisionRegionSelection.js",
    "precisionSourceMetadata.js",
    "server/services/taskService.js",
    "server/services/assetService.js",
    "server/services/productCardDomain.js",
    "server/services/productCardService.js",
    "server/services/generationService.js",
    "server/services/generationScheduler.js",
    "server/services/revisionBatchService.js",
    "server/services/historyService.js",
    "server/services/workspaceAccessService.js",
    "server/repositories/postgresRepository.js"
  ],
  "exclude_globs": [
    "**/tests/**",
    "**/scripts/**",
    "deploy/**",
    "node_modules/**",
    "tmp/**",
    "outputs/**"
  ]
}
```

The builder must fail if an allowlisted path is missing, duplicated, outside the repository, or matched by an exclusion glob.

- [ ] **Step 4: Implement continuous collection, selection, and PDF rendering**

Use deterministic UTF-8 decoding, retain comments, omit blank physical lines from the counted deposit lines, preserve the original file path and line number as non-code gutter metadata, and never inject or duplicate a source line. If the collected source contains more than 3,000 nonblank lines, take the first 1,500 and last 1,500; if it contains fewer, fail with the exact deficit.

Render with A4 portrait pages, a Chinese-capable embedded font, the exact software header, page number `第 N 页 / 共 60 页`, and 50 monospaced source lines per page. Do not insert a cover page.

- [ ] **Step 5: Add and run sensitive/third-party-content scans**

Add tests that fail when deposited lines contain assignment-like credential patterns or these case-insensitive product/vendor terms: `openai`, `gemini`, `apimart`, `aliyun`, `ali-oss`. Also reject paths or content containing `.env`, `password`, `secret`, `token`, or `api_key` when used as configuration assignments.

Run: `python -m unittest scripts.software_copyright.tests.test_material_builders.SourceMaterialTests -v`

Expected: PASS; if the real allowlist fails, replace only the offending allowlisted file with another real core source file and rerun.

- [ ] **Step 6: Generate and inspect the source PDF**

Run: `python scripts/software_copyright/build_source_material.py --repo . --output docs/software-copyright/frame-v1.0/02-源代码鉴别材料.pdf`

Run: `python scripts/software_copyright/verify_materials.py --source-pdf docs/software-copyright/frame-v1.0/02-源代码鉴别材料.pdf`

Expected: `60 pages; 50 source lines on every page; header and page numbering valid; forbidden-content scan clean`.

- [ ] **Step 7: Commit the source-deposit builder and artifact**

```powershell
git add -- scripts/software_copyright/source_manifest.json scripts/software_copyright/build_source_material.py scripts/software_copyright/tests/test_material_builders.py docs/software-copyright/frame-v1.0/02-源代码鉴别材料.pdf
git commit -m "docs: generate FRAME source deposit material"
```

### Task 3: Generate the Application-Information Sheet and Checklist

**Files:**
- Create: `scripts/software_copyright/build_text_materials.py`
- Modify: `scripts/software_copyright/tests/test_material_builders.py`
- Create: `docs/software-copyright/frame-v1.0/01-申请信息表.docx`
- Create: `docs/software-copyright/frame-v1.0/01-申请信息表.pdf`
- Create: `docs/software-copyright/frame-v1.0/04-提交检查清单.md`

**Interfaces:**
- Consumes: validated metadata and the calculated total source-line count from Task 2.
- Produces: `build_application_fields(metadata: dict, source_line_count: int) -> list[FieldRow]`, `render_application_docx(rows: list[FieldRow], output: Path) -> None`, and `render_submission_checklist(metadata: dict, output: Path) -> None`.
- `FieldRow` fields: `label: str`, `value: str`, `status: Literal["confirmed", "applicant_action", "submission_blocker"]`, `note: str`.

- [ ] **Step 1: Write application-field and checklist tests**

```python
def test_application_fields_never_guess_company_data():
    rows = build_application_fields(load_metadata(METADATA_PATH), 12345)
    by_label = {row.label: row for row in rows}
    assert by_label["著作权人"].value == "杭州悠觅科技有限公司"
    assert by_label["源程序量"].value == "12345行"
    assert by_label["统一社会信用代码"].status == "applicant_action"
    assert by_label["统一社会信用代码"].value == "申请人根据营业执照填写"

def test_checklist_blocks_early_submission(tmp_path):
    output = tmp_path / "checklist.md"
    render_submission_checklist(load_metadata(METADATA_PATH), output)
    text = output.read_text(encoding="utf-8")
    assert "2026年8月31日后再次确认实际开发完成日期" in text
    assert "签章后上传申请确认签章页PDF" in text
```

- [ ] **Step 2: Run the text-material tests and confirm failure**

Run: `python -m unittest scripts.software_copyright.tests.test_material_builders.TextMaterialTests -v`

Expected: FAIL because the text-material builder does not exist.

- [ ] **Step 3: Implement the field content**

Use repository-backed wording:

- Development purpose: improve the standardization, collaboration efficiency, and traceability of e-commerce product-image production.
- Industry/domain: e-commerce visual content production and digital asset management.
- Main functions: account and role access, products and reusable assets, AI image tasks, precise region editing, product-image standardization, progress scheduling, revision review, and history traceability.
- Languages: JavaScript, SQL, Python, HTML, CSS.
- Runtime: modern desktop browser, Node.js 22.19 or later, PostgreSQL, and an optional Python image-processing service.

Mark the unified social credit code, registered address, legal representative/contact fields, and final completion date as applicant actions. Do not put those fields into the confirmed-facts section.

- [ ] **Step 4: Generate editable/PDF information sheets and Markdown checklist**

Use `python-docx` for the editable information sheet, with a title, a four-column table matching `FieldRow`, and no signature imitation. Convert or render the DOCX to PDF using the bundled document runtime. The checklist must distinguish “提交前阻断项” from ordinary checks.

- [ ] **Step 5: Run content verification**

Run: `python -m unittest scripts.software_copyright.tests.test_material_builders.TextMaterialTests -v`

Run: `python scripts/software_copyright/verify_materials.py --application-pdf docs/software-copyright/frame-v1.0/01-申请信息表.pdf --checklist docs/software-copyright/frame-v1.0/04-提交检查清单.md`

Expected: PASS with exact identity/version fields and one active submission blocker for the tentative completion date.

- [ ] **Step 6: Commit the information sheet and checklist**

```powershell
git add -- scripts/software_copyright/build_text_materials.py scripts/software_copyright/tests/test_material_builders.py docs/software-copyright/frame-v1.0/01-申请信息表.docx docs/software-copyright/frame-v1.0/01-申请信息表.pdf docs/software-copyright/frame-v1.0/04-提交检查清单.md
git commit -m "docs: add FRAME copyright application fields"
```

### Task 4: Generate the Text-Only Software Manual

**Files:**
- Modify: `scripts/software_copyright/build_text_materials.py`
- Modify: `scripts/software_copyright/tests/test_material_builders.py`
- Create: `docs/software-copyright/frame-v1.0/03-软件说明书.docx`
- Create: `docs/software-copyright/frame-v1.0/03-软件说明书.pdf`

**Interfaces:**
- Consumes: validated metadata and evidence from the repository files named in the design specification.
- Produces: `build_manual_sections(metadata: dict) -> list[ManualSection]` and `render_manual_docx(sections: list[ManualSection], output: Path) -> None`.
- `ManualSection` fields: `title: str`, `paragraphs: list[str]`, `steps: list[str]`; no image field is permitted.

- [ ] **Step 1: Write manual-structure tests**

```python
def test_manual_has_required_text_only_sections():
    sections = build_manual_sections(load_metadata(METADATA_PATH))
    titles = [section.title for section in sections]
    assert titles == [
        "1 软件概述",
        "2 运行环境",
        "3 系统架构",
        "4 功能说明",
        "5 操作流程",
        "6 数据与安全",
        "7 异常处理",
    ]
    assert all(not hasattr(section, "images") for section in sections)

def test_manual_uses_exact_product_identity():
    text = manual_plain_text(build_manual_sections(load_metadata(METADATA_PATH)))
    assert "FRAME电商商品图智能制作系统 V1.0" in text
    assert "杭州悠觅科技有限公司" in text
```

- [ ] **Step 2: Run manual tests and confirm failure**

Run: `python -m unittest scripts.software_copyright.tests.test_material_builders.ManualTests -v`

Expected: FAIL because the manual interfaces do not exist.

- [ ] **Step 3: Implement repository-backed manual sections**

Describe only implemented behavior supported by `README.md`, `ARCHITECTURE.md`, the selected front-end modules, and the corresponding `server/services` modules. Use neutral wording such as “外部图片生成服务” instead of vendor/product names. Explain the main operating sequence as login → product/material selection → task creation → generation → result review → revision or approval → history/download.

Do not claim multi-ECS scheduling, complete end-to-end production hardening, automatic visual quality guarantees, or any roadmap-only capability.

- [ ] **Step 4: Render DOCX and PDF without screenshots**

Use A4 portrait layout, Chinese body font, numbered headings, page footer, and the exact software/version header. Do not add image relationships to the DOCX package. Render the DOCX to page images and PDF with the bundled document runtime.

- [ ] **Step 5: Verify content and visual layout**

Run: `python -m unittest scripts.software_copyright.tests.test_material_builders.ManualTests -v`

Run: `python scripts/software_copyright/verify_materials.py --manual-docx docs/software-copyright/frame-v1.0/03-软件说明书.docx --manual-pdf docs/software-copyright/frame-v1.0/03-软件说明书.pdf`

Expected: required headings present, zero embedded images, exact identity fields present, forbidden vendor terms absent, no clipped or blank rendered pages.

- [ ] **Step 6: Commit the software manual**

```powershell
git add -- scripts/software_copyright/build_text_materials.py scripts/software_copyright/tests/test_material_builders.py docs/software-copyright/frame-v1.0/03-软件说明书.docx docs/software-copyright/frame-v1.0/03-软件说明书.pdf
git commit -m "docs: add FRAME software copyright manual"
```

### Task 5: Verify and Package the Complete Material Set

**Files:**
- Modify: `scripts/software_copyright/verify_materials.py`
- Modify: `scripts/software_copyright/tests/test_material_builders.py`
- Create: `docs/software-copyright/frame-v1.0/BUILD-MANIFEST.json`

**Interfaces:**
- Consumes: all outputs from Tasks 1–4.
- Produces: `verify_bundle(output_dir: Path, metadata: dict) -> VerificationReport` and `write_build_manifest(report: VerificationReport, output: Path) -> None`.
- `VerificationReport` fields: `files: list[ArtifactResult]`, `errors: list[str]`, `submission_blockers: list[str]`; technical completion requires `errors == []`, while the tentative completion date remains in `submission_blockers` until the applicant reconfirms it after 2026-08-31.

- [ ] **Step 1: Write complete-bundle verification tests**

```python
def test_bundle_requires_every_declared_artifact(tmp_path):
    report = verify_bundle(tmp_path, load_metadata(METADATA_PATH))
    assert "缺少02-源代码鉴别材料.pdf" in report.errors

def test_manifest_records_hashes_and_submission_blocker(built_bundle):
    report = verify_bundle(built_bundle, load_metadata(METADATA_PATH))
    manifest = report.to_dict()
    assert all(item["sha256"] for item in manifest["files"])
    assert manifest["errors"] == []
    assert "开发完成日期需在2026-08-31后复核" in manifest["submission_blockers"]
```

- [ ] **Step 2: Run bundle tests and confirm failure**

Run: `python -m unittest scripts.software_copyright.tests.test_material_builders.BundleTests -v`

Expected: FAIL because complete-bundle verification is not implemented.

- [ ] **Step 3: Implement final verification and manifest generation**

Verify expected filenames, SHA-256 hashes, PDF page counts, source-line counts, DOCX image count, exact identity strings, completion-date blocker, and absence of forbidden content. Write `BUILD-MANIFEST.json` in deterministic UTF-8 JSON with sorted keys.

- [ ] **Step 4: Run the full material build**

```powershell
python scripts/software_copyright/build_source_material.py --repo . --output docs/software-copyright/frame-v1.0/02-源代码鉴别材料.pdf
python scripts/software_copyright/build_text_materials.py --repo . --output-dir docs/software-copyright/frame-v1.0
python scripts/software_copyright/verify_materials.py --bundle docs/software-copyright/frame-v1.0 --write-manifest
```

Expected: no technical errors; exactly one business submission blocker stating that the tentative completion date must be reconfirmed after 2026-08-31.

- [ ] **Step 5: Perform rendered-page spot checks**

Render every PDF page to PNG. Inspect all pages for clipping, replacement glyphs, unexpected blank pages, broken table wrapping, and inconsistent headers. For the 60-page source PDF, inspect pages 1, 30, 31, and 60 at original resolution and confirm that the front/back transition is labeled and page numbering remains continuous.

- [ ] **Step 6: Run all automated checks**

Run: `python -m unittest discover -s scripts/software_copyright/tests -p "test_*.py" -v`

Run: `python scripts/software_copyright/verify_materials.py --bundle docs/software-copyright/frame-v1.0`

Expected: all unit tests PASS; technical error count is zero; the completion-date confirmation remains clearly reported as a submission blocker.

- [ ] **Step 7: Commit final verification state**

```powershell
git add -- scripts/software_copyright/verify_materials.py scripts/software_copyright/tests/test_material_builders.py docs/software-copyright/frame-v1.0/BUILD-MANIFEST.json
git commit -m "test: verify FRAME copyright material bundle"
```

- [ ] **Step 8: Hand off the package with the date warning**

Provide clickable links to the five user-facing artifacts, summarize verification evidence, and state plainly that the materials are technically complete but must not be submitted using `2026-08-31` as the completion date until that date has occurred and the applicant has reconfirmed it.
