# Direct Multi-Image Analysis Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a minimal owner-facing flow that accepts 1–12 curated images, makes exactly one multimodal provider call after explicit confirmation, and renders a direct Chinese visual-analysis report.

**Architecture:** Add an isolated report validator and direct-analysis service that resolve authorized reference assets and call a thin one-request adapter. Mount one authenticated API route and replace the default `visualResearch` page/controller with a lightweight upload/select/confirm/report experience, while leaving the advanced research and strict annotation systems intact.

**Tech Stack:** Node.js 22, CommonJS, Express 5, browser-native JavaScript/CSS, existing reference-asset storage, existing OpenAI-compatible visual-analyzer configuration.

## Global Constraints

- Accept exactly 1–12 ordered reference assets; reject 0 or 13 before transport.
- Make exactly one provider call per confirmed analysis; never make an automatic repair, synthesis, per-image, generation, or retry call.
- Automated verification uses injected fake transports; real provider and generation calls remain zero.
- Do not send ontology fields, annotation state, private URLs, object-storage keys, credentials, or user-provided model configuration.
- Do not route through `visualResearchService`, its runner, leases, quotes, synthesis, signing, knowledge publication, or constraint compilation.
- Invalid provider output receives only local JSON extraction/parsing and schema validation; failure preserves inputs and requires an explicitly confirmed retry.
- Before the call, show provider, model, image count, exactly `1` call, and configured maximum estimated cost.
- Output is a Chinese report with the approved root sections and one concise note for every ordered input image.
- Do not modify or stage the pre-existing untracked `tmp/` directory.

---

### Task 1: Report schema and one-call adapter/service

**Files:**
- Create: `server/directVisualAnalysis/reportSchema.js`
- Create: `server/services/directVisualAnalysisService.js`
- Create: `server/scripts/verifyDirectVisualAnalysis.js`
- Modify: `server/agents/openaiCompatiblePromptVisualAnalyzer.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: ordered assets shaped like existing prompt visual assets (`id`, safe image content/block data), server-owned `visual_analyzer` runtime config, injected `transport`/analyzer for tests.
- Produces: `validateDirectVisualReport(value, imageCount)`, `extractAndValidateDirectVisualReport(raw, imageCount)`, `analyzeDirectWithConfig(input, config)`, and `createDirectVisualAnalysisService({ referenceAssetService, analyzer })` with `quote(...)` and `analyze(...)`.

- [ ] **Step 1: Write the failing service/schema verification**

Create `server/scripts/verifyDirectVisualAnalysis.js` using `assert` and literal fixtures. Cover: 1 and 12 accepted; 0 and 13 rejected before the analyzer; ordered assets arrive once; duplicate/missing/out-of-range `imageIndex` fails; confidence outside `0..1` fails; commercial-causality claims fail; fenced JSON can be locally extracted; malformed output fails without a second call; quote exposes only provider/model/imageCount/callCount/maxEstimatedCost; request input containing client model config is ignored or rejected.

Use a fake analyzer that returns the complete approved report structure and increments a local counter; assert on the returned report and counter, not on a mocked framework method.

- [ ] **Step 2: Run the verification and observe RED**

Run: `node server/scripts/verifyDirectVisualAnalysis.js`

Expected: FAIL because `reportSchema.js` and `directVisualAnalysisService.js` do not exist.

- [ ] **Step 3: Implement the minimal report validator**

In `reportSchema.js`, define the exact root keys:

```js
const ROOT_KEYS = [
  "summary", "composition", "layout", "visualElements",
  "colorAndLighting", "copyAndTypography", "reusablePatterns",
  "differences", "perImage"
];
```

Validate a non-empty safe `summary`; arrays of safe strings; reusable patterns shaped as `{ pattern, imageIndexes, confidence }`; and exactly one `perImage` item for every index `1..imageCount`. Reject duplicate/unknown root keys, unsafe commercial-causality claims, secret-looking/provider-private text, invalid indexes, and malformed JSON. Local extraction may strip one Markdown fence or select the first balanced JSON object; it must not call any provider.

- [ ] **Step 4: Implement the one-request adapter path**

Add `DIRECT_ANALYSIS_POLICY` and `analyzeDirectWithConfig(input, config)` to `openaiCompatiblePromptVisualAnalyzer.js`. Reuse the existing safe asset-to-image-block conversion and OpenAI-compatible transport, but send one system message plus one user message containing the question and all ordered image blocks. Parse and validate locally with `extractAndValidateDirectVisualReport`; do not call `runPromptContract` and do not define a repair callback.

- [ ] **Step 5: Implement the minimal service**

`createDirectVisualAnalysisService` must validate count/question, resolve every asset through the existing owner-authorized reference-asset service, preserve ordering, expose a server-owned quote, and call the injected analyzer once only when `confirm === true`. Return `{ report, meta }` with safe provider/model/usage/request metadata and no raw provider body or private asset fields.

- [ ] **Step 6: Run GREEN and register the script**

Add `"verify:direct-visual-analysis": "node server/scripts/verifyDirectVisualAnalysis.js"` to `package.json`.

Run: `npm run verify:direct-visual-analysis`

Expected: PASS with fake analyzer call counts proving real provider calls are zero.

- [ ] **Step 7: Commit**

```powershell
git add package.json server/directVisualAnalysis/reportSchema.js server/services/directVisualAnalysisService.js server/agents/openaiCompatiblePromptVisualAnalyzer.js server/scripts/verifyDirectVisualAnalysis.js
git commit -m "feat: add one-call direct visual analysis"
```

### Task 2: Authenticated direct-analysis HTTP API

**Files:**
- Create: `server/routes/directVisualAnalysis.js`
- Create: `server/scripts/verifyDirectVisualAnalysisHttp.js`
- Modify: `server/index.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: `createDirectVisualAnalysisService()` from Task 1 and `req.currentUser` from `requireAuthAlways`.
- Produces: authenticated `POST /api/direct-visual-analysis/quote` and `POST /api/direct-visual-analysis/analyze` endpoints.

- [ ] **Step 1: Write the failing HTTP verification**

Build an isolated Express test server with an injected fake service. Assert: unauthenticated requests are rejected; quote accepts ordered `assetIds` and returns safe quote fields; analyze requires literal confirmation; actor comes only from `req.currentUser`; client `provider`, `model`, `modelConfig`, storage key, URL, and raw image fields are rejected; service errors use the existing safe error envelope and never expose raw provider output.

- [ ] **Step 2: Run the verification and observe RED**

Run: `node server/scripts/verifyDirectVisualAnalysisHttp.js`

Expected: FAIL because the route module does not exist.

- [ ] **Step 3: Add the minimal router**

Implement `createDirectVisualAnalysisRouter({ service = createDirectVisualAnalysisService() } = {})`. Apply `requireAuthAlways`, allow only `{ assetIds, question }` on quote and `{ assetIds, question, confirm }` on analyze, pass `req.currentUser` as actor, and return through `sendSuccess`. No runner wake-up, run ID, quote digest, persistence, or background state.

- [ ] **Step 4: Mount and verify**

Mount at `/api/direct-visual-analysis` in `server/index.js`. Add `verify:direct-visual-analysis-http` to `package.json`.

Run: `npm run verify:direct-visual-analysis-http`

Expected: PASS; fake service handles all calls and real provider calls remain zero.

- [ ] **Step 5: Commit**

```powershell
git add package.json server/index.js server/routes/directVisualAnalysis.js server/scripts/verifyDirectVisualAnalysisHttp.js
git commit -m "feat: expose direct visual analysis api"
```

### Task 3: Simplified default visual-analysis page

**Files:**
- Create: `directVisualAnalysisWorkspace.js`
- Create: `server/scripts/verifyDirectVisualAnalysisUi.js`
- Modify: `index.html`
- Modify: `app.js`
- Modify: `styles.css`
- Modify: `server/index.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: existing `/api/reference-assets/upload`, `/api/reference-assets`, and Task 2 quote/analyze endpoints.
- Produces: `window.DirectVisualAnalysisWorkspace.createController(...)` and the default `visualResearch` view with input, question, confirmation, loading/error/retry, and report states.

- [ ] **Step 1: Write the failing UI verification**

Create a DOM-light controller verification that supplies literal elements and fake request/upload functions. Assert: 1–12 thumbnails render in order; remove and reorder update `assetIds`; submit first fetches quote and displays provider/model/image count/`1` call/max cost; confirmation performs one analyze request; cancellation performs none; failure keeps assets/question and exposes retry; report renders every approved section and each `perImage` note; reset clears only this page state.

Also assert the default `data-view="visualResearch"` markup loads the new controller and does not expose accept/edit/reject/uncertain, ontology, publication, signing, or generation controls.

- [ ] **Step 2: Run the verification and observe RED**

Run: `node server/scripts/verifyDirectVisualAnalysisUi.js`

Expected: FAIL because `directVisualAnalysisWorkspace.js` does not exist and the old page markup remains.

- [ ] **Step 3: Implement the lightweight controller**

Keep controller state to `{ assets, question, quote, report, status, error }`. Reuse reference-asset upload/list endpoints, cap selection at 12, preserve order, and request quote before showing the explicit confirmation panel. Only the confirmation button may call `/analyze`. A retry repeats quote/confirmation rather than silently calling analyze.

- [ ] **Step 4: Replace only the default page markup**

Keep the `visualResearch` view/nav identity but replace its owner-facing content with three visible areas: `输入图片`, `分析要求`, and `分析结果`. Use the default question `分析这些图片的构图、排版、视觉元素和可复用规律`. Render Chinese headings for all report sections and numbered thumbnails/notes. Leave the separate admin-only strict annotation view unchanged.

- [ ] **Step 5: Add responsive styling and static serving**

Add focused CSS for a desktop thumbnail grid/report and a single-column mobile layout. Add `directVisualAnalysisWorkspace.js` to the existing static-file whitelist and load it before `app.js`.

- [ ] **Step 6: Verify GREEN**

Add `verify:direct-visual-analysis-ui` to `package.json`.

Run: `npm run verify:direct-visual-analysis-ui`

Expected: PASS with no network access and zero provider/generation calls.

- [ ] **Step 7: Commit**

```powershell
git add package.json index.html app.js styles.css directVisualAnalysisWorkspace.js server/index.js server/scripts/verifyDirectVisualAnalysisUi.js
git commit -m "feat: simplify visual analysis workspace"
```

### Task 4: Integrated regression and browser acceptance

**Files:**
- Create: `server/scripts/verifyDirectVisualAnalysisAcceptance.js`
- Modify: `package.json`
- Modify only if a failure is proven: files introduced or touched by Tasks 1–3.

**Interfaces:**
- Consumes: completed service, HTTP API, page/controller, and existing reference-asset/advanced visual-research/strict-annotation verification scripts.
- Produces: one aggregate command `npm run verify:direct-visual-analysis-all` plus desktop/mobile browser evidence.

- [ ] **Step 1: Write and observe the failing acceptance verification**

Add a focused acceptance script that starts an isolated app with fake analyzer transport and safe reference-asset fixtures. Exercise quote then confirmed analyze; assert one transport call contains all ordered images and no private identifiers; assert the returned report maps every image. Run it before implementation wiring is complete and record the expected failure.

- [ ] **Step 2: Make the acceptance path GREEN**

Apply only integration fixes demonstrated by the failing script. Do not add persistence, async jobs, annotation fields, or a second call.

- [ ] **Step 3: Add and run aggregate verification**

Add:

```json
"verify:direct-visual-analysis-all": "npm run verify:direct-visual-analysis && npm run verify:direct-visual-analysis-http && npm run verify:direct-visual-analysis-ui && node server/scripts/verifyDirectVisualAnalysisAcceptance.js"
```

Run:

```powershell
npm run verify:direct-visual-analysis-all
npm run verify:visual-research
npm run verify:visual-annotation-http
npm run verify:visual-annotation-ui
npm run encoding:check
```

Expected: all commands PASS. Do not run or repair the unrelated known-broken `verify:postgres` baseline.

- [ ] **Step 4: Perform browser QA at desktop and mobile widths**

Start the local app with fake/inert provider configuration. In the browser, verify navigation opens the simplified page; upload/select/reorder/remove work; confirmation shows provider/model/image count/one call/max cost; cancel makes no call; fake success renders all Chinese sections; fake failure preserves inputs and retry requires confirmation. Inspect approximately 1440×900 and 390×844 layouts and save screenshots in this plan's SDD workspace, not in tracked source.

- [ ] **Step 5: Confirm zero live calls and commit**

Check fake transport count from acceptance output and confirm no live-provider or generation command was run.

```powershell
git add package.json server/scripts/verifyDirectVisualAnalysisAcceptance.js
git add <only-any-proven-integration-fix-files>
git commit -m "test: verify direct visual analysis flow"
```

