# Remote History Direct Download Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the unreliable history-image Blob download path with direct same-origin requests to the existing protected attachment endpoint.

**Architecture:** Keep the current history selection state and sequential coordinator, but change its dependency from `fetchDownload` plus `saveBlob` to one `download(record)` callback. The browser callback navigates directly to `/api/history/:versionId/download`; the server attachment response keeps the history page in place and remains responsible for authorization, private OSS reads, MIME type, and filename.

**Tech Stack:** Browser JavaScript, Node.js CommonJS verification scripts, Express attachment endpoint

## Global Constraints

- Do not add a ZIP endpoint or a new dependency.
- Do not change private OSS, object keys, history authorization, or the backend attachment route.
- Do not change history filtering, selection, deletion, or preview behavior.
- Do not deploy production as part of this implementation.
- User-facing copy must say a download was initiated, not that a file was saved to disk.

---

### Task 1: Change the sequential coordinator to a direct-download callback

**Files:**
- Modify: `server/scripts/verifyHistorySelection.js:20-50`
- Modify: `historySelection.js:42-62`

**Interfaces:**
- Consumes: ordered history records shaped as `{ id: string, imageUrl: string }`; options shaped as `{ download(record): void | Promise<void>, wait(milliseconds): Promise<void> }`.
- Produces: `downloadSequential(records, options): Promise<{ succeeded: string[], failed: Array<{ id: string, error: Error }>, unauthorized: boolean }>` with existing batch ordering, partial-failure, and 401 stop semantics.

- [ ] **Step 1: Write the failing coordinator test**

Replace the Blob-specific test doubles in `verifyHistorySelection.js` with a direct trigger:

```js
  const triggered = [];
  const result = await downloadSequential(records.slice(0, 2), {
    download: async (record) => {
      if (record.id === "single-1") throw Object.assign(new Error("upstream failed"), { status: 502 });
      triggered.push(record.id);
    },
    wait: async () => undefined
  });
  expect(triggered.join(",") === "suite-1", "Successful downloads are triggered independently");
  expect(
    result.succeeded.join(",") === "suite-1" && result.failed[0].id === "single-1",
    "Partial failure is reported without aborting later records"
  );

  let calls = 0;
  const unauthorized = await downloadSequential(records.slice(0, 2), {
    download: async () => {
      calls += 1;
      throw Object.assign(new Error("login required"), { status: 401 });
    },
    wait: async () => undefined
  });
```

- [ ] **Step 2: Run the coordinator test and confirm the red state**

Run:

```powershell
node server/scripts/verifyHistorySelection.js
```

Expected: exit nonzero at `Successful downloads are triggered independently`, because the current coordinator still calls `options.fetchDownload` and `options.saveBlob`.

- [ ] **Step 3: Implement the minimal coordinator change**

Replace the two Blob operations in `downloadSequential` with the new callback:

```js
      try {
        await options.download(record);
        succeeded.push(record.id);
      } catch (error) {
        failed.push({ id: record.id, error });
        if (error.status === 401) {
          unauthorized = true;
          break;
        }
      }
```

Keep the existing `await options.wait(120)` after every non-breaking iteration and keep the return shape unchanged.

- [ ] **Step 4: Run the coordinator test and confirm green**

Run:

```powershell
node server/scripts/verifyHistorySelection.js
```

Expected: exit `0` with `{ "ok": true, "cases": 6 }`.

- [ ] **Step 5: Commit the coordinator contract**

```powershell
git add -- historySelection.js server/scripts/verifyHistorySelection.js
git commit -m "refactor: trigger history downloads directly"
```

### Task 2: Trigger protected attachment URLs from the history UI

**Files:**
- Modify: `server/scripts/verifyHistoryUi.js:20-45`
- Modify: `app.js:3755-3765,3922-3998`

**Interfaces:**
- Consumes: `HistorySelection.downloadSequential(records, { download, wait })` from Task 1 and the existing authenticated route `GET /api/history/:versionId/download`.
- Produces: `historyDownloadUrl(record): string` and `triggerHistoryDownload(record): void`; no Blob or frontend filename is produced.

- [ ] **Step 1: Write the failing UI contract assertions**

Create a focused source slice after the existing normalizer slices, add these assertions after the persisted-version-endpoint assertion, and update the final case count from `18` to `24`:

```js
const historyDownloadSection = app.slice(
  app.indexOf("function setHistoryDownloadFeedback"),
  app.indexOf("function setSuiteFeedback")
);
expect(historyDownloadSection.includes("function historyDownloadUrl(record)"), "History exposes a direct protected download URL helper");
expect(historyDownloadSection.includes("function triggerHistoryDownload(record)"), "History exposes a direct browser download trigger");
expect(historyDownloadSection.includes("download: triggerHistoryDownload"), "Sequential downloads use the direct trigger");
expect(historyDownloadSection.includes("window.location.assign(historyDownloadUrl(record))"), "History downloads navigate directly to the protected attachment");
expect(!historyDownloadSection.includes("URL.createObjectURL("), "History downloads do not create Blob URLs");
expect(!historyDownloadSection.includes("response.blob()"), "History downloads do not buffer image responses in the page");
```

- [ ] **Step 2: Run the UI test and confirm the red state**

Run:

```powershell
node server/scripts/verifyHistoryUi.js
```

Expected: exit nonzero at `History exposes a direct protected download URL helper`.

- [ ] **Step 3: Implement the direct URL navigation trigger**

Delete `historyDownloadFileName`, `fetchHistoryDownload`, and `saveHistoryBlob`. Add:

```js
function historyDownloadUrl(record) {
  return `${API_BASE_URL}/api/history/${encodeURIComponent(record.id)}/download`;
}

function triggerHistoryDownload(record) {
  window.location.assign(historyDownloadUrl(record));
}
```

Change the coordinator options in the button handler to:

```js
    const result = await window.HistorySelection.downloadSequential(records, {
      download: triggerHistoryDownload,
      wait: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))
    });
```

- [ ] **Step 4: Replace misleading save copy**

Use these exact messages in the history download controls and handler:

```js
downloadButton.textContent = historyDownloadInProgress ? `正在发起 ${selectedIds.size} 张下载` : "保存到本地";
setHistoryDownloadFeedback(`正在发起 ${records.length} 张图片下载…`);
setHistoryDownloadFeedback(`已发起 ${result.succeeded.length} 张，${result.failed.length} 张未能触发，可再次重试。`);
setHistoryDownloadFeedback(`已发起 ${result.succeeded.length} 张图片下载。`);
setHistoryDownloadFeedback(`发起下载失败：${error.message}`);
```

Retain the existing unauthorized branch and its selection-preservation behavior for any synchronous or future trigger that throws status `401`.

- [ ] **Step 5: Run the UI and coordinator tests**

Run:

```powershell
node server/scripts/verifyHistorySelection.js
node server/scripts/verifyHistoryUi.js
```

Expected: both commands exit `0`; history selection reports 6 cases and history UI reports 24 cases.

- [ ] **Step 6: Commit the browser fix**

```powershell
git add -- app.js server/scripts/verifyHistoryUi.js
git commit -m "fix: download history images directly"
```

### Task 3: Verify the complete history-download boundary

**Files:**
- Verify only: `historySelection.js`
- Verify only: `app.js`
- Verify only: `server/services/historyDownloadService.js`
- Verify only: `server/routes/history.js`

**Interfaces:**
- Consumes: the completed direct-download UI and the unchanged protected attachment service.
- Produces: fresh automated and browser evidence for the local candidate; no production release.

- [ ] **Step 1: Run all focused automated verification**

```powershell
npm.cmd run verify:history-selection
npm.cmd run verify:history-download
npm.cmd run verify:history-download-route
npm.cmd run verify:history-ui
npm.cmd run encoding:check
```

Expected: all five commands exit `0`; outputs report 6 coordinator cases, 14 download-service cases, 3 route cases, and 24 UI cases.

- [ ] **Step 2: Check the exact diff and repository hygiene**

```powershell
git diff --check
git status --short
git diff HEAD~2 -- historySelection.js app.js server/scripts/verifyHistorySelection.js server/scripts/verifyHistoryUi.js
```

Expected: no whitespace errors; implementation changes are limited to the four named files, while pre-existing untracked `outputs/`, `server/storage/objects/`, and `tmp/` remain untouched.

- [ ] **Step 3: Run the local browser regression**

Open `http://127.0.0.1:3000/`, sign in with the existing local test account, open “保存历史”, select one downloadable record, and click “保存到本地”.

Expected:

```text
The browser emits one download event.
The UI says “已发起 1 张图片下载。”
The selected count returns to 0.
No console error is added.
```

- [ ] **Step 4: Record the handoff boundary**

Report the implementation commit SHA and test evidence. Do not push, release, restart, or alter production; a production release requires separate approval naming the exact SHA, target environment, and release action.
