# Private OSS History Download Fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make authenticated generation-history downloads read production private OSS objects without exposing object keys or changing legacy download behavior.

**Architecture:** Keep the public history-list projection unchanged. Add the authorized asset `objectKey` only to the internal saved-history lookup, then let the download service reuse `imageContentService.readImageAsset` for object-backed images while retaining the existing mock, legacy upload, and allowlisted external URL branches.

**Tech Stack:** Node.js CommonJS, Express 5, repository verification scripts, local object-storage test double.

## Global Constraints

- Keep `/api/history` responses free of `objectKey`, signed URLs, credentials, and bucket structure.
- Preserve login and workspace-read authorization before any image bytes are read.
- Preserve the existing 25 MiB history-download limit.
- Do not change frontend behavior, attachment naming, legacy `/uploads/...` downloads, mock images, or controlled external HTTPS downloads.
- Do not mutate ECS, OSS, PostgreSQL, network routing, or release state.

---

### Task 1: Read private object-backed history images

**Files:**
- Modify: `server/scripts/verifyHistoryDownload.js`
- Modify: `server/services/historyService.js:48-73`
- Modify: `server/services/historyDownloadService.js:1-122`

**Interfaces:**
- Consumes: `createObjectStorage().putObject({ key, body, contentType })` and `imageContentService.readImageAsset(asset, { maxBytes })`.
- Produces: `historyService.getSavedHistoryItem(versionId, actor)` returns an internal item with `objectKey`; `historyDownloadService.getDownload(versionId, options)` returns `{ bytes, fileName, mimeType }` for private object-backed images.

- [ ] **Step 1: Write the failing production-shape regression test**

In `server/scripts/verifyHistoryDownload.js`, create a real local object-storage object after `STORAGE_DIR` is configured:

```js
const { createObjectStorage } = require("../storage/objectStorage");
const objectStorage = createObjectStorage();
const privateObjectKey = "frame/tasks/task_download/generations/version_private.png";
await objectStorage.putObject({
  key: privateObjectKey,
  body: Buffer.from("private-oss-image"),
  contentType: "image/png"
});
```

Add an asset and saved version with the production representation:

```js
{
  ...baseAsset,
  id: "asset_private_oss",
  storageType: "oss",
  objectKey: privateObjectKey,
  url: "/api/stored-objects/assets/asset_private_oss"
}
```

```js
{ ...baseVersion, id: "version_private_oss", assetId: "asset_private_oss" }
```

Assert the real download result and ensure the public list projection remains private:

```js
const privateDownload = await historyDownloadService.getDownload("version_private_oss", { actor });
expect(privateDownload.bytes.toString() === "private-oss-image", "Private OSS history bytes are returned");
expect(privateDownload.mimeType === "image/png", "Private OSS history MIME type is returned");

const publicHistory = await require("../services/historyService").listHistory({}, actor);
expect(publicHistory.every((item) => !Object.hasOwn(item, "objectKey")), "History list does not expose object keys");
```

Increase the reported case count from `12` to `14`: one private-object download case and one public-projection privacy case.

- [ ] **Step 2: Run the test and verify RED**

Run: `npm.cmd run verify:history-download`

Expected: FAIL at the private OSS download with `INVALID_ASSET_PATH`, proving the test exercises the production-only bug.

- [ ] **Step 3: Expose the object key only from the authorized internal lookup**

In `server/services/historyService.js`, leave `buildHistoryItem` unchanged. In `getSavedHistoryItem`, resolve the asset after authorization and return the internal-only field:

```js
const asset = db.assets.find((entry) => entry.id === version.assetId);
const item = buildHistoryItem(version, db, actor);
if (!item.assetId || !item.url) {
  throw createHttpError(404, "NOT_FOUND", "Saved history image was not found");
}

return {
  ...item,
  objectKey: normalizeString(asset?.objectKey)
};
```

- [ ] **Step 4: Reuse the private image reader for object-backed downloads**

In `server/services/historyDownloadService.js`, import the existing service:

```js
const imageContentService = require("./imageContentService");
```

In `getDownload`, read `objectKey` assets before the legacy URL branches and retain the MIME returned by storage:

```js
const storedImage = item.objectKey
  ? await imageContentService.readImageAsset(item, { maxBytes: MAX_DOWNLOAD_BYTES })
  : null;
const bytes = storedImage
  ? storedImage.body
  : mockMatch
    ? Buffer.from(renderMockGeneratedImage(mockMatch[1]))
    : isRemoteUrl
      ? await readExternal(item, options)
      : await fs.readFile(localAssetPath(item.url)).catch((error) => {
        if (error.status) throw error;
        if (error.code === "ENOENT") {
          throw createHttpError(404, "NOT_FOUND", "Saved history image was not found");
        }
        throw createHttpError(500, "DOWNLOAD_READ_FAILED", "Saved history image could not be read");
      });
```

Return `storedImage?.mimeType || item.mimeType || "application/octet-stream"` as the download MIME type. Do not alter the existing external-host allowlist or local path checks.

- [ ] **Step 5: Run focused tests and verify GREEN**

Run:

```powershell
npm.cmd run verify:history-download
npm.cmd run verify:history-download-route
```

Expected: both scripts exit `0`; the history-download output includes the updated passing case count.

- [ ] **Step 6: Run authorization and production-safety regressions**

Run:

```powershell
npm.cmd run verify:workspace-reads
npm.cmd run verify:private-image-consumers
npm.cmd run verify:production-security
```

Expected: all scripts exit `0`, no object key appears in the history list assertion, and no real provider or production mutation runs.

- [ ] **Step 7: Review the surgical diff and commit**

Run:

```powershell
git diff --check
git diff -- server/scripts/verifyHistoryDownload.js server/services/historyService.js server/services/historyDownloadService.js
git status --short
```

Verify every changed line traces to the private OSS history-download fix and unrelated workspace files remain unstaged. Then commit only the three implementation files:

```powershell
git add -- server/scripts/verifyHistoryDownload.js server/services/historyService.js server/services/historyDownloadService.js
git commit -m "fix: download private OSS history images"
```
