# Candidate Enneagram Questionnaire Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver a remote, candidate-facing 144-question survey configuration plus an auditable Excel workbook that lets recruiting administrators import exported responses and privately calculate all nine Enneagram scores.

**Architecture:** A canonical UTF-8 mapping file extracted from the approved source workbook is the single source of truth. A platform-neutral questionnaire package is generated from that mapping and then configured on one selected third-party survey platform; a separate formula-driven `.xlsx` consumes exported responses, validates all 144 answers, maps them to A–I, and exposes administrator-only summaries. Deterministic golden fixtures reconcile generated results to the original gray-cell scoring rules.

**Tech Stack:** PowerShell + Microsoft Excel COM for read-only `.xls` extraction, Node.js 22 for deterministic validation/generation, bundled `@oai/artifact-tool` for spreadsheet authoring/rendering, JSON/CSV/Markdown artifacts, third-party survey platform web UI, Git.

## Global Constraints

- The source of truth is `C:\Users\EDY\Downloads\九型人格测试题-陈苡安.xls`; do not modify or overwrite it.
- The questionnaire has exactly 144 required single-choice questions, each with exactly two options in source order.
- Candidate-visible content must not expose A–I, gray cells, numeric score markers, personality numbers, scores, rankings, or results.
- Candidate identity collection is limited to name plus an explicit privacy-consent checkbox.
- Recommend 12 questions per page across 12 pages, with progress display and backward navigation.
- The success page only confirms submission.
- A–I map to personality numbers as `A→9, B→6, C→3, D→1, E→4, F→2, G→8, H→5, I→7`.
- Every valid response must contain 144 recognized answers and its A–I score total must equal 144.
- Missing, unknown, duplicated, or otherwise invalid response data must be marked `数据异常` and must not produce a single highest personality.
- Tied highest scores must list every tied personality.
- Same-name candidates remain separate by platform response ID and submission time.
- The result is interview-supporting information only, never an automatic rejection, hiring, or candidate-ranking rule.
- Do not add a server, database, candidate account, ATS integration, outbound messaging, or candidate result page.
- Spreadsheet creation and editing must use the bundled `@oai/artifact-tool`; render every sheet and inspect formulas/values before export.
- Use a writable task directory with a junction to the loader-provided `node_modules`; do not modify bundled runtime dependencies.
- Final deliverables go under `outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/`; builder scripts and test intermediates remain under `tools/enneagram/` and are not presented as user deliverables.

## File Structure

### Canonical data and extraction

- `tools/enneagram/extract-source.ps1` — reads the legacy `.xls` without changing it and emits canonical JSON plus a converted `.xlsx` inspection copy.
- `tools/enneagram/source-map.json` — versioned question/option/mapping data and fixed A–I personality mapping.
- `tools/enneagram/validate-source-map.mjs` — validates counts, uniqueness, option ordering, Unicode text, and mapping invariants.

### Questionnaire package

- `tools/enneagram/build-questionnaire-package.mjs` — converts the canonical map into platform-neutral CSV and administrator setup artifacts.
- `tools/enneagram/questionnaire-copy.json` — approved candidate-visible title, introduction, privacy copy, consent label, and completion copy.
- `outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格求职者问卷题库.csv` — 144-row import/reference file with no scoring letters.
- `outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格求职者问卷配置说明.md` — exact page, required-field, result-hiding, access, and export-field settings.
- `docs/verification/enneagram-platform-selection.md` — evidence-based Tencent Questionnaire versus Wenjuanxing capability decision.

### Scoring workbook

- `tools/enneagram/build-scoring-workbook.mjs` — creates the formula-driven administrator workbook with bundled artifact-tool.
- `tools/enneagram/verify-scoring-workbook.mjs` — inspects formula/value invariants, scans errors, and renders all sheets.
- `outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格招聘管理计分表.xlsx` — administrator deliverable.

### Golden reconciliation and handoff

- `tools/enneagram/fixtures/golden-responses.json` — all-option-1, all-option-2, alternating, tie, same-name, missing, and unknown-option fixtures.
- `tools/enneagram/verify-golden-reconciliation.mjs` — independently scores fixtures from the canonical map and compares workbook outputs.
- `docs/verification/enneagram-questionnaire-acceptance.md` — manual platform/mobile and end-to-end acceptance record.
- `outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格问卷发布与使用指南.md` — administrator publication, export, import, retention, and deletion instructions.

---

### Task 1: Select and Record the Third-Party Survey Platform

**Files:**
- Create: `docs/verification/enneagram-platform-selection.md`
- Reference: `docs/superpowers/specs/2026-08-12-candidate-enneagram-questionnaire-design.md`

**Interfaces:**
- Consumes: the approved platform checklist in the design spec.
- Produces: a named primary platform, exact tested export headers, an import/manual-entry decision, and a documented fallback platform used by Tasks 3 and 6.

- [ ] **Step 1: Create the capability matrix before logging in**

Write these rows into `docs/verification/enneagram-platform-selection.md`: 144 single-choice questions, 12-page pagination, required answers, backward navigation, progress display, mobile link, QR code, hidden results, restricted administrator access, response ID, submission time, full Excel export, stop collection, delete responses, two-factor authentication, draft autosave, and bulk question import. Add columns for `腾讯问卷`, `问卷星`, `证据`, and `结论`.

- [ ] **Step 2: Verify both platforms using current product pages or signed-in test workspaces**

Use the in-app browser skill because this task depends on current interactive page state. Record a URL or a dated signed-in observation for every required row; do not copy unverified marketing claims into the conclusion.

- [ ] **Step 3: Apply the deterministic selection rule**

Reject any platform that cannot export the candidate name, a stable response identifier or equivalent record key, submission time, and all 144 raw answers. Among remaining platforms, select the one supporting all required mobile and privacy behaviors; break a tie in favor of bulk question import, then draft autosave. If neither passes, stop before questionnaire entry and report the exact unmet requirement instead of weakening the design.

- [ ] **Step 4: Capture an export-header fixture**

Create a temporary two-question test survey on the selected platform, submit one response, export it, and record the exact metadata headers plus the question-column naming pattern. Delete the temporary response after recording the schema. The document must state whether exports contain full option text, stable option numbers, or both.

- [ ] **Step 5: Review and commit the platform decision**

Run:

```powershell
rg -n "待`定|T`BD|T`ODO|未验`证" docs/verification/enneagram-platform-selection.md
git diff --check -- docs/verification/enneagram-platform-selection.md
git add docs/verification/enneagram-platform-selection.md
git commit -m "docs: select enneagram survey platform"
```

Expected: placeholder scan returns no matches, `git diff --check` is clean, and the commit includes only the selection record.

### Task 2: Extract and Validate the Canonical Question Map

**Files:**
- Create: `tools/enneagram/extract-source.ps1`
- Create: `tools/enneagram/source-map.json`
- Create: `tools/enneagram/validate-source-map.mjs`
- Create: `tools/enneagram/fixtures/source-map-invalid.json`
- Reference: `C:\Users\EDY\Downloads\九型人格测试题-陈苡安.xls`

**Interfaces:**
- Consumes: Sheet1 rows 4–291 and gray fills in columns C–K, plus Sheet2 personality mapping.
- Produces: `source-map.json` shaped as `{ version, sourceFile, personalityByLetter, questions }`, where each question is `{ questionId, options: [{ optionId, text, scoreLetter }] }`.

- [ ] **Step 1: Write the failing canonical-map validator**

Implement `validate-source-map.mjs` using `node:assert/strict`. It must export `validateSourceMap(map)` and reject unless:

```js
map.questions.length === 144;
map.questions.map((q) => q.questionId).join(",") === Array.from({ length: 144 }, (_, i) => i + 1).join(",");
map.questions.every((q) => q.options.length === 2);
map.questions.flatMap((q) => q.options).length === 288;
map.questions.every((q) => q.options.map((o) => o.optionId).join(",") === "1,2");
map.questions.every((q) => q.options.every((o) => o.text.trim() && /^[A-I]$/.test(o.scoreLetter)));
Object.values(map.personalityByLetter).join(",") === "9,6,3,1,4,2,8,5,7";
```

It must also reject duplicate question IDs and duplicate option IDs within a question. The CLI must exit nonzero and print a precise invariant name for invalid input.

- [ ] **Step 2: Run the validator against an intentionally invalid fixture**

Create `source-map-invalid.json` with one question and an empty option text, then run:

```powershell
node tools/enneagram/validate-source-map.mjs tools/enneagram/fixtures/source-map-invalid.json
```

Expected: nonzero exit with both `question_count` and `option_text` in the diagnostic output.

- [ ] **Step 3: Implement read-only `.xls` extraction**

In `extract-source.ps1`, open Excel with `Visible = $false`, `DisplayAlerts = $false`, `AutomationSecurity = 3`, and `ReadOnly = $true`. For question `q` and option `o`, calculate `row = 4 + ((q - 1) * 2) + (o - 1)`, read option text from column B, and find the only non-default fill from columns C–K. Convert column C to `A`, D to `B`, through K to `I`. Always close the workbook and release COM objects in `finally`.

- [ ] **Step 4: Emit normalized UTF-8 JSON and a converted inspection copy**

The script writes `tools/enneagram/source-map.json` with `Set-Content -Encoding utf8` and saves a converted read-only inspection copy to a temporary task directory, never beside or over the source `.xls`. It must ignore existing numeric entries in the gray cells because only fill position defines the mapping.

- [ ] **Step 5: Run extraction and validator**

Run:

```powershell
powershell -ExecutionPolicy Bypass -File tools/enneagram/extract-source.ps1 -SourcePath "C:\Users\EDY\Downloads\九型人格测试题-陈苡安.xls"
node tools/enneagram/validate-source-map.mjs tools/enneagram/source-map.json
```

Expected: `144 questions`, `288 options`, `0 mapping errors`; first mappings are `Q1/O1→E`, `Q1/O2→B`, `Q2/O1→G`, and `Q2/O2→A`.

- [ ] **Step 6: Commit the canonical source artifacts**

```powershell
git add tools/enneagram/extract-source.ps1 tools/enneagram/source-map.json tools/enneagram/validate-source-map.mjs tools/enneagram/fixtures/source-map-invalid.json
git commit -m "feat: extract canonical enneagram question map"
```

### Task 3: Generate the Candidate-Safe Questionnaire Package

**Files:**
- Create: `tools/enneagram/questionnaire-copy.json`
- Create: `tools/enneagram/build-questionnaire-package.mjs`
- Create: `tools/enneagram/verify-questionnaire-package.mjs`
- Create: `outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格求职者问卷题库.csv`
- Create: `outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格求职者问卷配置说明.md`

**Interfaces:**
- Consumes: `source-map.json` and the selected platform/export pattern from Task 1.
- Produces: candidate-visible content without score metadata and an administrator configuration guide with 12 pages of 12 required questions.

- [ ] **Step 1: Write failing package-safety assertions**

Implement `verify-questionnaire-package.mjs` to load the generated CSV and configuration. Assert 144 data rows, sequential question IDs, two nonempty options per row, `required=true`, page values `1..12`, exactly 12 questions per page, and no columns named `scoreLetter`, `personality`, `score`, or `result`. Assert candidate-visible fields do not contain the explicit strings `A–I`, `灰格`, `填1`, `得分`, `最高分`, or `人格结果`.

- [ ] **Step 2: Run the verifier before package generation**

```powershell
node tools/enneagram/verify-questionnaire-package.mjs outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格求职者问卷题库.csv outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格求职者问卷配置说明.md
```

Expected: FAIL because the package files do not exist.

- [ ] **Step 3: Define exact candidate-visible copy**

Create `questionnaire-copy.json` with these required meanings in concise Chinese:

- title: `九型人格倾向问卷`;
- introduction: answer according to the option closer to the candidate's usual real behavior, with no right or wrong answer;
- privacy: name and answers are used only as interview-supporting recruitment information, accessible only to authorized recruiting staff, normally retained no more than six months, with a configurable recruiting contact for access/deletion requests;
- consent: explicit agreement to the described collection and use;
- completion: `问卷已成功提交，感谢你的配合。`;
- disclaimer: results are not the sole basis for hiring or rejection.

Keep the recruiting contact as a clearly labeled administrator configuration field in the private setup guide, not as unresolved candidate-visible placeholder text.

- [ ] **Step 4: Implement the platform-neutral package builder**

Generate UTF-8 CSV columns `question_id,title,option_1,option_2,required,page`. Use `Q001` through `Q144`; set `title` to `第 N 题`, preserve both source option texts exactly, set `required` to `true`, and compute `page = Math.floor((N - 1) / 12) + 1`. Do not emit scoring letters or personality numbers.

- [ ] **Step 5: Generate the selected-platform setup guide**

The guide must name the platform selected in Task 1 and include exact settings for name, consent, 12 pages, all questions required, backward navigation, progress, autosave availability, hidden statistics/results, success copy, administrator permissions, collection close, export, and deletion. If bulk import is unsupported, state that the CSV is the authoritative entry checklist and require a second-person row-by-row comparison before publication.

- [ ] **Step 6: Run safety verification and commit**

```powershell
node tools/enneagram/build-questionnaire-package.mjs --output outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444
node tools/enneagram/verify-questionnaire-package.mjs outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格求职者问卷题库.csv outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格求职者问卷配置说明.md
git add tools/enneagram/questionnaire-copy.json tools/enneagram/build-questionnaire-package.mjs tools/enneagram/verify-questionnaire-package.mjs outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格求职者问卷题库.csv outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格求职者问卷配置说明.md
git commit -m "feat: generate candidate-safe enneagram questionnaire package"
```

Expected: verifier reports `144 safe questions`, `12 pages`, and `0 scoring leaks`.

### Task 4: Build the Formula-Driven Administrator Scoring Workbook

**Files:**
- Create: `tools/enneagram/build-scoring-workbook.mjs`
- Create: `tools/enneagram/verify-scoring-workbook.mjs`
- Create: `outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格招聘管理计分表.xlsx`

**Interfaces:**
- Consumes: canonical mapping, platform export headers, and golden fixtures.
- Produces: workbook sheets `使用说明`, `原始答卷`, `题目映射`, `结果汇总`, and `单人详情`; accepts up to 200 response rows without changing formulas.

- [ ] **Step 1: Write the failing workbook verifier**

Using bundled artifact-tool, make `verify-scoring-workbook.mjs` import the workbook and assert:

```js
const expectedSheets = ["使用说明", "原始答卷", "题目映射", "结果汇总", "单人详情"];
const expectedHeaders = ["记录编号", "姓名", "提交时间"];
const expectedLetters = ["A", "B", "C", "D", "E", "F", "G", "H", "I"];
```

Also inspect that `题目映射` contains 288 mapping rows, `结果汇总` contains formula columns for nine letter scores and nine personality scores, validation status, highest personality, and full ranking, and no formula error matches `#REF!|#DIV/0!|#VALUE!|#NAME\?|#N/A`.

- [ ] **Step 2: Run the verifier before building**

```powershell
node tools/enneagram/verify-scoring-workbook.mjs outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格招聘管理计分表.xlsx
```

Expected: FAIL because the workbook does not exist.

- [ ] **Step 3: Create the workbook skeleton and instructions**

Use `Workbook.create()` and add the five sheets in expected order. `使用说明` must state the questionnaire version, selected platform, supported export header pattern, paste/import steps, the `数据异常` rule, A–I/personality mapping, six-month recommended retention, restricted storage, and interview-support-only disclaimer.

- [ ] **Step 4: Populate auditable input and mapping tables**

In `原始答卷`, create columns `记录编号`, `姓名`, `提交时间`, and `Q001` through `Q144`, with 200 empty response rows. Preserve response ID as text and submission time as a real date/time value. In `题目映射`, write columns `题号`, `选项编号`, `选项文本`, `计分字母`, `人格编号`; populate all 288 rows from JSON, add a warning banner, and hide this sheet after verification.

- [ ] **Step 5: Add row-level validation and nine score formulas**

For each `结果汇总` row, link metadata to `原始答卷`. Count blank answers, unknown answers, and recognized answers. Set status to `正常` only when there are 144 recognized answers, zero blanks, zero unknowns, a nonblank unique response ID, and the nine score total is 144; otherwise set `数据异常`. Calculate A–I using bounded lookup/count formulas against the 288-row mapping range, not hardcoded question weights.

- [ ] **Step 6: Add personality mapping, ties, and ranking formulas**

Expose personality scores in numeric order 1–9 by referencing the corresponding A–I cells. `最高分人格` must list all personalities tied for maximum with `、` separators and append `（并列）` when more than one is tied. `完整排序` must order all nine personality labels by descending score with deterministic numeric-order tie handling. Both cells must return `数据异常` when row status is abnormal.

- [ ] **Step 7: Add the single-person detail view**

Create a record-ID selector using data validation against populated response IDs. Display selected name, submission time, status, nine personality scores, highest/tied personalities, complete ranking, and a 144-row table of question ID, chosen option text, and validation state. Do not display internal letters on this management-facing detail unless needed for an explicit audit column; the mapping sheet remains the audit source.

- [ ] **Step 8: Apply restrained, role-based formatting**

Use a dark teal title band, light input fill for `原始答卷`, neutral formula fill for derived cells, visible warning/error fill for `数据异常`, filters on tabular headers, freeze panes, wrapped question text, bounded column widths, and hidden gridlines where explicit structure is present. Do not add decorative charts in v1.

- [ ] **Step 9: Verify formulas and render every sheet**

Inspect representative ranges and the formula-error scan, then render all five sheets to PNG at readable scale. Open every render and correct clipped headers, unreadable instructions, excessive row height, or exposed unused areas. Unhide `题目映射` for its render check, then hide it again before final export.

- [ ] **Step 10: Export and commit the workbook**

```powershell
node tools/enneagram/build-scoring-workbook.mjs --output outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格招聘管理计分表.xlsx
node tools/enneagram/verify-scoring-workbook.mjs outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格招聘管理计分表.xlsx
git add tools/enneagram/build-scoring-workbook.mjs tools/enneagram/verify-scoring-workbook.mjs outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格招聘管理计分表.xlsx
git commit -m "feat: add enneagram administrator scoring workbook"
```

Expected: all sheet assertions pass, formula error scan is empty, and visual review passes for every sheet.

### Task 5: Reconcile Golden Answers and Edge Cases

**Files:**
- Create: `tools/enneagram/fixtures/golden-responses.json`
- Create: `tools/enneagram/verify-golden-reconciliation.mjs`
- Modify: `outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格招聘管理计分表.xlsx`

**Interfaces:**
- Consumes: `scoreResponse(sourceMap, response)` implemented in the verifier and the workbook formulas from Task 4.
- Produces: deterministic expected scores and proof that workbook outputs match the original gray-cell logic.

- [ ] **Step 1: Define three normal golden responses**

Create fixtures with stable record IDs and expected A–I totals:

```json
{
  "all_option_1": { "A": 10, "B": 21, "C": 15, "D": 9, "E": 19, "F": 22, "G": 17, "H": 21, "I": 10 },
  "all_option_2": { "A": 22, "B": 13, "C": 14, "D": 23, "E": 15, "F": 9, "G": 16, "H": 8, "I": 24 },
  "alternating_1_2": { "A": 19, "B": 14, "C": 11, "D": 17, "E": 14, "F": 18, "G": 19, "H": 14, "I": 18 }
}
```

These totals are the frozen manual reconciliation baseline from the original gray-cell layout; each sums to 144.

- [ ] **Step 2: Define abnormal and identity fixtures**

Add two responses with the same name but distinct IDs/timestamps, one response missing Q144, and one response whose Q050 option is `无法识别的选项`. Add a tie fixture found deterministically by starting from `alternating_1_2` and changing the smallest-numbered questions until at least two personality scores share the maximum; freeze the resulting 144 choices and expected tied labels in JSON.

- [ ] **Step 3: Write the independent scorer and failing workbook comparison**

Implement `scoreResponse(sourceMap, response)` without reading workbook formulas. It returns `{ status, letterScores, personalityScores, highest, ranking }`. Compare its outputs to the frozen expected totals, then import the workbook and compare the same fixture rows to `结果汇总`. Before inserting fixtures into the workbook, the comparison must fail because the expected response IDs are absent.

- [ ] **Step 4: Insert fixtures through the workbook builder input path**

Pass the fixture JSON to `build-scoring-workbook.mjs --fixtures ...` so test responses populate only `原始答卷`; never hardcode expected results into formula cells.

- [ ] **Step 5: Run reconciliation**

```powershell
node tools/enneagram/build-scoring-workbook.mjs --fixtures tools/enneagram/fixtures/golden-responses.json --output outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格招聘管理计分表.xlsx
node tools/enneagram/verify-golden-reconciliation.mjs tools/enneagram/source-map.json tools/enneagram/fixtures/golden-responses.json outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格招聘管理计分表.xlsx
```

Expected: three baseline totals match exactly; tie displays all tied personalities; same-name records remain separate; missing and unknown responses show `数据异常`; every normal score total equals 144.

- [ ] **Step 6: Rebuild the clean delivery workbook and commit tests**

```powershell
node tools/enneagram/build-scoring-workbook.mjs --output outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格招聘管理计分表.xlsx
node tools/enneagram/verify-scoring-workbook.mjs outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格招聘管理计分表.xlsx
git add tools/enneagram/fixtures/golden-responses.json tools/enneagram/verify-golden-reconciliation.mjs outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格招聘管理计分表.xlsx
git commit -m "test: reconcile enneagram scoring fixtures"
```

Expected: delivery workbook contains no candidate fixture data while the committed JSON retains repeatable acceptance fixtures.

### Task 6: Configure, Pilot, and Document the Live Questionnaire

**Files:**
- Create: `docs/verification/enneagram-questionnaire-acceptance.md`
- Create: `outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格问卷发布与使用指南.md`
- Modify only if defects are found: questionnaire package and scoring workbook files from Tasks 3–5.

**Interfaces:**
- Consumes: selected platform, candidate-safe CSV/setup guide, scoring workbook, and golden fixtures.
- Produces: a tested draft survey link and QR code recorded for administrator handoff, end-to-end export/import evidence, and operating instructions.

- [ ] **Step 1: Build the draft survey on the selected platform**

Use bulk import if Task 1 verified it; otherwise enter from the authoritative CSV. Configure name, privacy consent, 12 pages, 12 required questions per page, progress, backward navigation, hidden results/statistics, administrator permissions, success copy, and autosave if supported. Keep collection closed or the survey unpublished during setup.

- [ ] **Step 2: Perform a second-source content comparison**

Compare all 144 live question texts and both option texts against the CSV. Record counts and any corrected question IDs in `enneagram-questionnaire-acceptance.md`. Acceptance requires `144/144 questions`, `288/288 options`, correct order, and zero candidate-visible scoring metadata.

- [ ] **Step 3: Run mobile link and QR tests**

Test the link and QR route at a mobile viewport. Verify start, consent, required validation, page progress, backward edit, final submission, and result-free completion. Record platform, browser, date, and pass/fail for each behavior.

- [ ] **Step 4: Submit the three normal golden responses**

Submit `all_option_1`, `all_option_2`, and `alternating_1_2` using distinct pilot names and record IDs. Export the actual platform workbook and preserve it only in a temporary controlled directory.

- [ ] **Step 5: Import and reconcile the actual platform export**

Paste/import the three rows into a temporary copy of the scoring workbook and run `verify-golden-reconciliation.mjs`. Acceptance requires exact A–I totals from Task 5, correct personality mapping, correct highest/tied display, and 144 recognized answers per response.

- [ ] **Step 6: Remove pilot personal data and reset delivery state**

Delete pilot responses from the third-party platform, remove temporary exports, and rebuild a clean scoring workbook. Keep only non-personal pass/fail evidence and expected score totals in the acceptance document.

- [ ] **Step 7: Write the administrator guide**

Document: how to open/close collection; share the link and QR code; manage access; export responses; paste/import into `原始答卷`; inspect `数据异常`; view/filter `结果汇总`; use `单人详情`; distinguish same-name records; store files in a controlled directory; delete platform/local data after the retention period; and avoid using scores as an automatic hiring decision.

- [ ] **Step 8: Run final acceptance and commit**

```powershell
node tools/enneagram/validate-source-map.mjs tools/enneagram/source-map.json
node tools/enneagram/verify-questionnaire-package.mjs outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格求职者问卷题库.csv outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格求职者问卷配置说明.md
node tools/enneagram/verify-scoring-workbook.mjs outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格招聘管理计分表.xlsx
node tools/enneagram/verify-golden-reconciliation.mjs tools/enneagram/source-map.json tools/enneagram/fixtures/golden-responses.json outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格招聘管理计分表.xlsx --clean-delivery
git diff --check
git add docs/verification/enneagram-questionnaire-acceptance.md outputs/019ff3d0-3d8c-7dd3-a845-b589a5800444/九型人格问卷发布与使用指南.md
git commit -m "docs: complete enneagram questionnaire handoff"
```

Expected: automated checks pass, acceptance document has no failed required behavior, delivery workbook contains no pilot rows, and the final guide contains no live administrator credentials or private response data.

## Final Verification Gate

- [ ] Confirm `git status --short` contains no accidental source workbook, temporary exports, render PNGs, pilot responses, credentials, or unrelated workspace files.
- [ ] Confirm the original `.xls` hash and last-write time are unchanged from the start of implementation.
- [ ] Open the candidate survey from both link and QR code and verify no result or scoring metadata is visible.
- [ ] Open the final workbook in Excel, paste one synthetic response, confirm formula recalculation, then remove it and save the clean workbook.
- [ ] Render and visually inspect all five workbook sheets after the last formula or style change.
- [ ] Scan workbook formulas for `#REF!`, `#DIV/0!`, `#VALUE!`, `#NAME?`, and `#N/A`.
- [ ] Confirm the three golden expected score vectors remain exactly as frozen in Task 5.
- [ ] Confirm only the selected recruiting administrators can view/export live submissions.
