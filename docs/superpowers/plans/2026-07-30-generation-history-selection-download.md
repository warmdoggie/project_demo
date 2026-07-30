# Generation History Selection and Download Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make saved-history cards visually uniform, remove the canvas-return action, and let users select one or more generated images for individual local downloads.

**Architecture:** Keep rendering orchestration in the existing `app.js`, but move selection reconciliation and sequential-download behavior into a small browser/CommonJS helper so it can be tested without a DOM. Add one authenticated history download route backed by a focused service that resolves assets from persisted versions, reads local files safely, and only proxies explicitly allowed external HTTPS hosts.

**Tech Stack:** Node.js 24, Express 5, browser JavaScript, HTML/CSS, PostgreSQL/legacy JSON repository abstraction, built-in `fetch`, `node:test`-style script assertions used by the repository.

## Global Constraints

- Real images use one square media viewport with `object-fit: contain`; product content must not be cropped.
- Remove “回到对应画布” from history cards without changing generation, automatic history saving, filtering, sorting, or deletion.
- Downloads remain individual image files; do not add ZIP creation or temporary archives.
- Selection survives history filters during the page session, but does not persist across browser reloads.
- “全选当前结果” affects only visible downloadable records; records without `imageUrl` remain visible but cannot be selected.
- Every download is resolved from a persisted version and asset; the client must never submit an arbitrary asset URL.
- Local file resolution must remain under `uploadsDir`; external downloads require HTTPS and a hostname in `HISTORY_DOWNLOAD_ALLOWED_HOSTS`.
- Do not include or clean unrelated untracked workspace files in any commit.

---

## File Structure

- Create `historySelection.js`: pure selection reconciliation and sequential-download functions, exported to both `window.HistorySelection` and CommonJS.
- Create `server/services/historyDownloadService.js`: validate a saved version, resolve its asset, sanitize a filename, and return bytes plus MIME metadata.
- Create `server/scripts/verifyHistorySelection.js`: behavior tests for selection and partial download failure.
- Create `server/scripts/verifyHistoryDownload.js`: service tests for local files, invalid versions, path traversal, and external-host policy.
- Create `server/scripts/verifyHistoryDownloadRoute.js`: isolated HTTP checks for authentication and attachment headers.
- Create `server/scripts/verifyHistoryUi.js`: static UI contract checks for toolbar, card controls, helper wiring, and uniform media CSS.
- Modify `index.html`: load the helper and add selection/download controls and live feedback.
- Modify `app.js`: render selectable cards, reconcile selection, handle select-all, deletion cleanup, preview, and save-to-local.
- Modify `styles.css`: normalize the media viewport/card height and style selection/download states.
- Modify `server/routes/history.js`: expose the authenticated `GET /:versionId/download` response.
- Modify `server/services/historyService.js`: expose one exact saved-version lookup used by the download service.
- Modify `server/index.js`: serve `historySelection.js` with the existing frontend assets.
- Modify `.env.example`: document `HISTORY_DOWNLOAD_ALLOWED_HOSTS`.
- Modify `package.json`: add focused verification scripts and include them in `npm run verify`.

---

### Task 1: Testable history-selection state

**Files:**
- Create: `historySelection.js`
- Create: `server/scripts/verifyHistorySelection.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `HistorySelection.createState()` returning `{ selectedIds, reconcile(records), toggle(id), toggleVisible(records), remove(id), snapshot() }`.
- Produces: `HistorySelection.downloadSequential(records, options)` returning `Promise<{ succeeded: string[], failed: Array<{ id: string, error: Error }>, unauthorized: boolean }>`.
- Records consumed by this helper have `{ id: string, imageUrl: string }`.

- [ ] **Step 1: Write the failing selection and download behavior test**

Create `server/scripts/verifyHistorySelection.js`:

```js
const { createState, downloadSequential } = require("../../historySelection");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  const state = createState();
  const records = [
    { id: "suite-1", imageUrl: "/uploads/suite-1.png" },
    { id: "single-1", imageUrl: "/uploads/single-1.png" },
    { id: "legacy-1", imageUrl: "" }
  ];

  state.toggleVisible(records.slice(0, 2));
  expect(state.snapshot().join(",") === "suite-1,single-1", "Visible downloadable records are selected");
  state.toggleVisible(records.slice(0, 1));
  expect(state.snapshot().join(",") === "single-1", "A fully selected visible group toggles off only that group");
  state.reconcile([records[0], records[2]]);
  expect(state.snapshot().length === 0, "Missing and non-downloadable records are removed during reconciliation");

  const saved = [];
  const result = await downloadSequential(records.slice(0, 2), {
    fetchDownload: async (record) => {
      if (record.id === "single-1") throw Object.assign(new Error("upstream failed"), { status: 502 });
      return { blob: new Blob(["png"], { type: "image/png" }), fileName: "suite-1.png" };
    },
    saveBlob: async (_blob, fileName) => saved.push(fileName),
    wait: async () => undefined
  });
  expect(saved.join(",") === "suite-1.png", "Successful files are saved independently");
  expect(result.succeeded.join(",") === "suite-1" && result.failed[0].id === "single-1", "Partial failure is reported without aborting later records");

  let calls = 0;
  const unauthorized = await downloadSequential(records.slice(0, 2), {
    fetchDownload: async () => {
      calls += 1;
      throw Object.assign(new Error("login required"), { status: 401 });
    },
    saveBlob: async () => undefined,
    wait: async () => undefined
  });
  expect(calls === 1 && unauthorized.unauthorized, "Authentication failure stops the remaining batch");

  console.log(JSON.stringify({ ok: true, cases: 6 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
```

- [ ] **Step 2: Run the focused test and verify the missing module failure**

Run: `node server/scripts/verifyHistorySelection.js`

Expected: FAIL with `Cannot find module '../../historySelection'`.

- [ ] **Step 3: Implement the pure selection and sequential-download helper**

Create `historySelection.js` as a UMD-style module. Its core implementation must match these behaviors:

```js
(function expose(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.HistorySelection = api;
})(typeof window !== "undefined" ? window : globalThis, () => {
  function downloadable(record) {
    return Boolean(record?.id && String(record.imageUrl || "").trim());
  }

  function createState() {
    const selectedIds = new Set();
    return {
      selectedIds,
      reconcile(records) {
        const allowed = new Set(records.filter(downloadable).map((record) => record.id));
        for (const id of selectedIds) if (!allowed.has(id)) selectedIds.delete(id);
      },
      toggle(id) {
        if (selectedIds.has(id)) selectedIds.delete(id);
        else selectedIds.add(id);
      },
      toggleVisible(records) {
        const ids = records.filter(downloadable).map((record) => record.id);
        const allSelected = ids.length > 0 && ids.every((id) => selectedIds.has(id));
        ids.forEach((id) => allSelected ? selectedIds.delete(id) : selectedIds.add(id));
      },
      remove(id) { selectedIds.delete(id); },
      snapshot() { return Array.from(selectedIds); }
    };
  }

  async function downloadSequential(records, options) {
    const succeeded = [];
    const failed = [];
    let unauthorized = false;
    for (const record of records) {
      try {
        const result = await options.fetchDownload(record);
        await options.saveBlob(result.blob, result.fileName);
        succeeded.push(record.id);
      } catch (error) {
        failed.push({ id: record.id, error });
        if (error.status === 401) { unauthorized = true; break; }
      }
      await options.wait(120);
    }
    return { succeeded, failed, unauthorized };
  }

  return { createState, downloadSequential };
});
```

- [ ] **Step 4: Add and run the focused script**

Add `"verify:history-selection": "node server/scripts/verifyHistorySelection.js"` to `package.json` and insert it into the main `verify` chain.

Run: `npm run verify:history-selection`

Expected: PASS with `{ "ok": true, "cases": 6 }`.

- [ ] **Step 5: Commit the selection helper**

```powershell
git add -- historySelection.js server/scripts/verifyHistorySelection.js package.json
git commit -m "test: define saved history selection behavior"
```

---

### Task 2: Authenticated single-image download service and route

**Files:**
- Create: `server/services/historyDownloadService.js`
- Create: `server/scripts/verifyHistoryDownload.js`
- Create: `server/scripts/verifyHistoryDownloadRoute.js`
- Modify: `server/services/historyService.js`
- Modify: `server/routes/history.js`
- Modify: `.env.example`
- Modify: `package.json`

**Interfaces:**
- Consumes: persisted `generatedVersions`, `assets`, and `tasks` through `readDatabase()`.
- Produces: `historyService.getSavedHistoryItem(versionId)` returning the same public history item shape as `listHistory`, or throwing `404 NOT_FOUND`.
- Produces: `historyDownloadService.getDownload(versionId, dependencies?)` returning `{ bytes: Buffer, fileName: string, mimeType: string }`.
- Produces: `createHistoryRouter(dependencies?)`, while preserving the default exported router used by `server/index.js`.
- Route: `GET /api/history/:versionId/download`, guarded by `requireAuth`, returns an attachment response.

- [ ] **Step 1: Write the failing service contract test**

Create `server/scripts/verifyHistoryDownload.js`. Set `STORAGE_DRIVER=json` before imports, create a temporary `STORAGE_DIR/uploads` file, seed one task/asset/version through `updateDatabase`, and assert:

```js
const download = await historyDownloadService.getDownload("version_downloadable");
expect(download.bytes.toString() === "image-bytes", "Local image bytes are returned");
expect(download.mimeType === "image/png", "Persisted MIME type is retained");
expect(download.fileName.endsWith(".png") && !/[\\/:*?\"<>|]/.test(download.fileName), "Attachment name is safe");

await expectError(() => historyDownloadService.getDownload("version_missing"), 404, "Missing version is rejected");
await expectError(() => historyDownloadService.getDownload("version_deleted"), 404, "Deleted version is rejected");
await expectError(() => historyDownloadService.getDownload("version_unsaved"), 404, "Unsaved version is rejected");
await expectError(() => historyDownloadService.getDownload("version_traversal"), 400, "Local traversal is rejected");
await expectError(
  () => historyDownloadService.getDownload("version_external", { allowedExternalHosts: new Set() }),
  422,
  "Unapproved external host is rejected"
);
```

The seeded downloadable asset must use `url: "/uploads/generated.png"`, `storageType: "local"`, `mimeType: "image/png"`, and a title containing invalid Windows filename characters so sanitization is exercised.

- [ ] **Step 2: Run the service test and verify it fails**

Run: `node server/scripts/verifyHistoryDownload.js`

Expected: FAIL with `Cannot find module '../services/historyDownloadService'`.

- [ ] **Step 3: Add exact saved-history lookup**

In `server/services/historyService.js`, add:

```js
async function getSavedHistoryItem(versionId) {
  const normalizedId = normalizeString(versionId);
  const db = await readDatabase();
  const version = db.generatedVersions.find((item) => item.id === normalizedId);
  if (!version || version.status === "deleted" || version.isSaved === false) {
    throw createHttpError(404, "NOT_FOUND", "Saved history item was not found");
  }
  const item = buildHistoryItem(version, db);
  if (!item.assetId || !item.url) {
    throw createHttpError(404, "NOT_FOUND", "Saved history image was not found");
  }
  return item;
}
```

Import `createHttpError` and export `getSavedHistoryItem` next to `listHistory`.

- [ ] **Step 4: Implement safe local and allowlisted external retrieval**

Create `server/services/historyDownloadService.js` with these concrete rules:

```js
const fs = require("fs/promises");
const path = require("path");
const { uploadsDir } = require("../config/storagePaths");
const { createHttpError } = require("../utils/errors");
const historyService = require("./historyService");

const MIME_EXTENSIONS = new Map([
  ["image/png", ".png"], ["image/jpeg", ".jpg"], ["image/webp", ".webp"],
  ["image/gif", ".gif"], ["image/svg+xml", ".svg"]
]);

function configuredHosts() {
  return new Set(String(process.env.HISTORY_DOWNLOAD_ALLOWED_HOSTS || "")
    .split(",").map((value) => value.trim().toLowerCase()).filter(Boolean));
}

function safeName(value) {
  return String(value || "generated-image").replace(/[\\/:*?"<>|\x00-\x1f]/g, "-").replace(/\s+/g, " ").trim().slice(0, 100) || "generated-image";
}

function attachmentName(item) {
  const extension = MIME_EXTENSIONS.get(String(item.mimeType || "").toLowerCase()) || path.extname(item.url) || ".png";
  return `${safeName(item.title)}-${safeName(item.workflowType || "image")}-V${Number(item.versionNumber) || 1}-${Number(item.candidateIndex) || 1}${extension}`;
}
```

For a local URL, strip query text, require the pathname to start with `/uploads/`, decode the portion after that prefix, resolve it under `uploadsDir`, and verify `path.relative(uploadsDir, resolved)` neither starts with `..` nor is absolute before `fs.readFile`. Do not call `path.basename` before this validation because that would silently convert a traversal attempt into a different in-directory filename.

For an external URL, require `https:`, require `url.hostname.toLowerCase()` in `allowedExternalHosts`, call injected `fetchImpl` or global `fetch` with `redirect: "error"` and an abort timeout of 15 seconds, reject non-2xx responses as `502 UPSTREAM_DOWNLOAD_FAILED`, and reject bodies above 25 MiB using `content-length` before converting `arrayBuffer()` to a Buffer. Convert expected validation failures to status `400` or `422` with stable codes and do not include filesystem paths in messages.

- [ ] **Step 5: Add the authenticated attachment route**

Refactor `server/routes/history.js` to expose `createHistoryRouter(dependencies = {})`, using real services by default, and keep `module.exports = createHistoryRouter()` for `server/index.js`. Import `requireAuth` and place this route before `router.get("/")`:

```js
router.get("/:versionId/download", requireAuth, async (req, res, next) => {
  try {
    const result = await historyDownloadService.getDownload(req.params.versionId);
    res.status(200);
    res.type(result.mimeType);
    res.attachment(result.fileName);
    res.send(result.bytes);
  } catch (error) {
    next(error);
  }
});
```

Export the factory without breaking the current default router:

```js
const router = createHistoryRouter();
module.exports = router;
module.exports.createHistoryRouter = createHistoryRouter;
```

Document `HISTORY_DOWNLOAD_ALLOWED_HOSTS=` in `.env.example` with the comment that locally stored generated outputs require no hostname configuration.

- [ ] **Step 6: Write and run isolated HTTP route verification**

Create `server/scripts/verifyHistoryDownloadRoute.js`. Set `AUTH_REQUIRED=true`, mount `createHistoryRouter()` into a temporary Express app, attach `req.currentUser` only when the request carries `X-Test-User: yes`, and inject this service:

```js
const fakeDownloadService = {
  async getDownload(versionId) {
    if (versionId !== "version_ok") throw createHttpError(404, "NOT_FOUND", "Saved history item was not found");
    return { bytes: Buffer.from("png-bytes"), fileName: "Product-suite-V1-1.png", mimeType: "image/png" };
  }
};
```

Assert an anonymous `GET /version_ok/download` returns `401`, an authenticated missing ID returns `404`, and an authenticated successful response returns `200`, body `png-bytes`, `Content-Type: image/png`, and `Content-Disposition` containing `attachment` plus `Product-suite-V1-1.png`. Close the temporary server in `finally`.

Run: `node server/scripts/verifyHistoryDownloadRoute.js`

Expected: PASS with `{ "ok": true, "cases": 3 }`.

- [ ] **Step 7: Run focused backend verification**

Add these scripts to `package.json` and to the main `verify` chain:

```json
"verify:history-download": "node server/scripts/verifyHistoryDownload.js",
"verify:history-download-route": "node server/scripts/verifyHistoryDownloadRoute.js"
```

Run:

```powershell
npm run verify:history-download
npm run verify:history-download-route
```

Expected: PASS with all service assertions and three HTTP route assertions.

- [ ] **Step 8: Commit the backend download contract**

```powershell
git add -- .env.example package.json server/routes/history.js server/services/historyService.js server/services/historyDownloadService.js server/scripts/verifyHistoryDownload.js server/scripts/verifyHistoryDownloadRoute.js
git commit -m "feat: add protected history image downloads"
```

---

### Task 3: Uniform cards, explicit selection, and individual downloads

**Files:**
- Create: `server/scripts/verifyHistoryUi.js`
- Modify: `index.html`
- Modify: `app.js`
- Modify: `styles.css`
- Modify: `server/index.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: `window.HistorySelection.createState()` and `window.HistorySelection.downloadSequential()` from Task 1.
- Consumes: `GET /api/history/:versionId/download` from Task 2.
- Produces DOM IDs: `historySelectVisible`, `historySelectedCount`, `historyDownloadSelected`, `historyDownloadFeedback`.
- Produces card attributes: `data-history-id`, `data-select-history`, and selected class `is-selected`.

- [ ] **Step 1: Write the failing UI contract test**

Create `server/scripts/verifyHistoryUi.js` to read `index.html`, `app.js`, `styles.css`, and `server/index.js`, then assert:

```js
expect(html.includes('id="historySelectVisible"'), "History exposes select-visible control");
expect(html.includes('id="historySelectedCount"'), "History exposes selected count");
expect(html.includes('id="historyDownloadSelected"'), "History exposes local-download action");
expect(html.includes('id="historyDownloadFeedback"') && html.includes('aria-live="polite"'), "Download result is announced accessibly");
expect(html.includes('<script src="historySelection.js"></script>'), "Selection helper loads before app orchestration");
expect(!app.includes('data-open-history='), "History cards no longer return to a canvas");
expect(app.includes('data-select-history='), "History cards expose explicit selection");
expect(app.includes('HistorySelection.downloadSequential'), "Selected images download sequentially");
expect(app.includes('/api/history/${encodeURIComponent(record.id)}/download'), "Downloads use the persisted version endpoint");
expect(styles.includes('.history-thumb.remote img') && /object-fit:\s*contain/.test(styles), "Real history images are contained without cropping");
expect(!/\.history-thumb\.single\s*\{[^}]*aspect-ratio:\s*4\s*\/\s*5/s.test(styles), "Single mode no longer changes card media ratio");
expect(serverIndex.includes('"/historySelection.js"'), "Server exposes the browser helper");
```

- [ ] **Step 2: Run the UI contract and verify it fails**

Run: `node server/scripts/verifyHistoryUi.js`

Expected: FAIL first at `History exposes select-visible control`.

- [ ] **Step 3: Add toolbar controls and helper loading**

In `index.html`, keep the existing filters and source label, then add:

```html
<div class="history-download-actions">
  <label class="history-select-visible"><input id="historySelectVisible" type="checkbox"> <span>全选当前结果</span></label>
  <span id="historySelectedCount">已选 0 张</span>
  <button type="button" class="primary-button" id="historyDownloadSelected" disabled>保存到本地</button>
</div>
<div class="history-download-feedback" id="historyDownloadFeedback" role="status" aria-live="polite"></div>
```

Load `<script src="historySelection.js"></script>` immediately before the existing `<script src="app.js"></script>`.

In `server/index.js`, add `"/historySelection.js"` to the existing static frontend-file route array.

- [ ] **Step 4: Render normalized selectable cards**

In `app.js`, create one module-level state and record map:

```js
const historySelectionState = window.HistorySelection.createState();
let currentHistoryRecords = new Map();
let visibleHistoryRecords = [];
let historyDownloadInProgress = false;
```

Inside `renderHistory()`:

- assign `visibleHistoryRecords = records` and `currentHistoryRecords = new Map(allRecords.map((record) => [record.id, record]))`;
- call `historySelectionState.reconcile(allRecords)`;
- render `<article class="history-card${selected ? " is-selected" : ""}" data-history-id="...">`;
- render a left-top checkbox with `data-select-history`, checked state, and disabled state when `!record.imageUrl`;
- remove `openMode` and the entire `data-open-history` button;
- call `updateHistorySelectionControls()` after assigning `grid.innerHTML`.

Implement `updateHistorySelectionControls()` to derive visible downloadable IDs, set the select-visible checkbox `checked` and `indeterminate` states, write `已选 X 张`, disable the download button when the count is zero or a batch is running, and update `.is-selected` plus each card checkbox without rerendering.

- [ ] **Step 5: Wire selection, deletion cleanup, preview, and select-visible**

In the history grid click handler, process `[data-select-history]` before preview, toggle only that record ID, and call `updateHistorySelectionControls()`. When deletion succeeds, call `historySelectionState.remove(id)` before rerendering.

Add one handler for `#historySelectVisible` that calls `historySelectionState.toggleVisible(visibleHistoryRecords)` and updates controls. Ignore the action while a batch download is running.

Keep preview separate by calling `showImageLightbox(image.src, image.alt)` only when the click target is the image or its preview area and the record has a real image URL.

- [ ] **Step 6: Implement sequential individual browser downloads**

Add these helpers to `app.js`:

```js
function historyDownloadFileName(response, record) {
  const disposition = response.headers.get("content-disposition") || "";
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  const plain = disposition.match(/filename="?([^";]+)"?/i)?.[1];
  return encoded ? decodeURIComponent(encoded) : plain || `${record.title || "generated-image"}.png`;
}

async function fetchHistoryDownload(record) {
  const response = await fetch(`${API_BASE_URL}/api/history/${encodeURIComponent(record.id)}/download`, { credentials: "include" });
  if (!response.ok) {
    const error = new Error(response.status === 401 ? "登录已失效，请重新登录" : `图片下载失败（${response.status}）`);
    error.status = response.status;
    throw error;
  }
  return { blob: await response.blob(), fileName: historyDownloadFileName(response, record) };
}

async function saveHistoryBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
```

The `#historyDownloadSelected` handler must capture selected records in selection order, set the in-progress state and “正在保存 X 张…”, call `HistorySelection.downloadSequential`, remove only `result.succeeded` IDs, retain failures, and show one of:

- `已保存 X 张图片。`
- `已保存 X 张，Y 张失败，可再次重试。`
- `登录已失效，未完成的图片仍保持选中。`

Always clear the in-progress state in `finally` and refresh controls.

- [ ] **Step 7: Normalize visual layout and responsive behavior**

In `styles.css`:

- make `.history-card` a grid with `grid-template-rows: auto 1fr` and stretch equal-height grid items;
- keep `.history-thumb { aspect-ratio: 1 / 1; }` for every mode;
- remove the `aspect-ratio: 4 / 5` and `max-height` override from `.history-thumb.single`;
- set `.history-thumb.remote img { object-fit: contain; background: #f3f5f7; }`;
- make `.history-card-body` a flex column and remove bottom space reserved for the canvas-return button;
- add clear `is-selected` border/ring styling and an explicit top-left checkbox pill;
- position deletion top-right without overlapping selection;
- style `.history-download-actions`, disabled/busy button states, feedback, and narrow-screen wrapping;
- add day-theme equivalents using the current tokens rather than new hardcoded dark-only colors.

- [ ] **Step 8: Add and run the UI verification script**

Add `"verify:history-ui": "node server/scripts/verifyHistoryUi.js"` to `package.json` and the main `verify` chain.

Run: `npm run verify:history-ui`

Expected: PASS for toolbar, removed canvas action, explicit selection, sequential downloads, contained images, and static serving.

- [ ] **Step 9: Commit the history-page UI**

```powershell
git add -- index.html app.js styles.css historySelection.js server/index.js server/scripts/verifyHistoryUi.js package.json
git commit -m "feat: add selectable saved history downloads"
```

---

### Task 4: Integrated verification and manual acceptance

**Files:**
- Modify only if verification finds a defect in a file already listed above.

**Interfaces:**
- Verifies the complete UI-to-route flow built by Tasks 1–3.

- [ ] **Step 1: Run focused checks together**

Run:

```powershell
npm run encoding:check
npm run verify:history-selection
npm run verify:history-download
npm run verify:history-download-route
npm run verify:history-ui
npm run verify:generation-ui
```

Expected: every command exits `0`; encoding check passes and every script prints `{ "ok": true }`.

- [ ] **Step 2: Run broader automated regression**

Run: `npm run verify`

Expected: PASS. If PostgreSQL is unavailable because Docker Desktop is not running, record the exact PostgreSQL-dependent failure and still require all focused non-PostgreSQL checks above to pass; do not claim the full suite passed.

- [ ] **Step 3: Perform browser acceptance against a running app**

Run `npm run dev`, open the saved-history page, and verify:

1. A portrait, landscape, and square output occupy equal square viewports with the full image visible.
2. No card contains “回到对应画布”.
3. Selecting one card updates the count and downloads one original image.
4. Selecting multiple cards across two filters preserves both selections and triggers separate image downloads.
5. “全选当前结果” affects only the current filter and shows checked/indeterminate state correctly.
6. Deleting a selected record removes it from the selected count.
7. A forced failed download stays selected while successful downloads clear.
8. Keyboard focus can reach selection, delete, select-visible, and save controls.

Expected: all eight behaviors match the approved design. The browser may display its standard one-time permission prompt for multiple downloads.

- [ ] **Step 4: Inspect the final diff**

Run:

```powershell
git diff --check
git status --short
git diff --stat HEAD~3..HEAD
```

Expected: no whitespace errors; only the planned history/download files and their tests are changed or committed, while unrelated pre-existing untracked files remain untouched.

- [ ] **Step 5: Commit any verification-only correction**

If Step 1–3 required a correction, stage only the corrected planned files and commit:

```powershell
git commit -m "fix: harden saved history downloads"
```

If no correction was needed, do not create an empty commit.
