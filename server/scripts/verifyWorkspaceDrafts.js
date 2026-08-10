const assert = require("assert/strict");
const fs = require("fs");
const path = require("path");
const model = require("../../workspaceDraftModel");

const projectRoot = path.join(__dirname, "..", "..");
const fixed = "2026-08-07T02:00:00.000Z";
const uuid = "3d25f350-6c35-4f7f-9121-d8086909cc48";

const draft = model.createDraft({
  userId: "user_a",
  workflowType: "suite",
  now: () => fixed,
  randomUUID: () => uuid
});

assert.equal(draft.clientSubmissionId, uuid);
assert.equal(draft.userId, "user_a");
assert.equal(draft.workflowType, "suite");
assert.equal(draft.status, "draft");
assert.equal(draft.createdAt, fixed);
assert.equal(model.draftStorageKey("user_a", draft.id), `user_a:${draft.id}`);
assert.throws(() => model.normalizeDraft({ ...draft, userId: "" }), /userId/);
assert.throws(() => model.normalizeDraft({ ...draft, workflowType: "precision" }), /workflowType/);
assert.throws(() => model.normalizeDraft({ ...draft, status: "submitted" }), /status/);

const attachment = new Blob(["image-bytes"], { type: "image/png" });
const normalized = model.normalizeDraft({
  ...draft,
  formState: { productName: "A" },
  selectedAssets: ["asset_a"],
  attachments: [attachment]
});
assert.equal(normalized.attachments[0], attachment, "normalization must retain structured-clone Blob values");
assert.equal(Object.isFrozen(model.DRAFT_STATUSES), true);

const storeSource = fs.readFileSync(path.join(projectRoot, "workspaceDraftStore.js"), "utf8");
assert.match(storeSource, /createObjectStore\(["']drafts["'],\s*\{\s*keyPath:\s*["']storageKey["']/);
assert.match(storeSource, /createIndex\(["']userId["'],\s*["']userId["']/);
assert.match(storeSource, /index\(["']userId["']\)\.getAll/);
assert.match(storeSource, /DRAFT_STORAGE_QUOTA_EXCEEDED/);
assert.equal(/JSON\.stringify\([^)]*attachments/.test(storeSource), false, "attachments must use IndexedDB structured clone");

process.stdout.write(`${JSON.stringify({ ok: true, cases: 8 })}\n`);
