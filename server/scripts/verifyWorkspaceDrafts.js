const assert = require("assert/strict");
const fs = require("fs");
const path = require("path");
const model = require("../../workspaceDraftModel");
const appModule = require("../../app");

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
let conversationDraft;
assert.doesNotThrow(() => {
  conversationDraft = model.createDraft({
    userId: "user_a",
    workflowType: "single_conversation",
    now: () => fixed,
    randomUUID: () => uuid
  });
}, "Conversational single-image workspaces must be accepted as their own draft type");
assert.equal(conversationDraft.workflowType, "single_conversation",
  "Conversational single-image workspaces must persist as their own draft type");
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

async function verifyDebouncedAndPagehideDraftPersistence() {
  const createController = appModule.createDraftAutosaveController || (() => ({ schedule() {}, flush() { return Promise.resolve(); } }));
  let timerCallback = null;
  let visible = { formState: { prompt: "debounced edit" }, selectedAssets: ["asset_a"] };
  let persisted = null;
  const controller = createController({
    delayMs: 250,
    setTimer: (callback) => { timerCallback = callback; return 1; },
    clearTimer: () => { timerCallback = null; },
    isCurrent: () => true
  });
  const operation = {
    workspaceRef: { source: "local-draft", id: "draft_refresh", workflowType: "single" },
    capture: () => ({ ...visible, formState: { ...visible.formState }, selectedAssets: [...visible.selectedAssets] }),
    write: async (projection) => { persisted = projection; }
  };

  controller.schedule(operation);
  assert.equal(typeof timerCallback, "function");
  await timerCallback();
  assert.equal(persisted.formState.prompt, "debounced edit");
  assert.deepEqual(persisted.selectedAssets, ["asset_a"]);

  visible = { formState: { prompt: "pagehide edit" }, selectedAssets: ["asset_pagehide"] };
  controller.schedule(operation);
  const pagehideWrite = controller.flush();
  visible = { formState: { prompt: "new session DOM" }, selectedAssets: ["asset_b"] };
  await pagehideWrite;
  assert.equal(persisted.formState.prompt, "pagehide edit");
  assert.deepEqual(persisted.selectedAssets, ["asset_pagehide"]);

  visible = { formState: { prompt: "click-only pagehide edit" }, selectedAssets: ["asset_click"] };
  await controller.flush(operation);
  assert.equal(persisted.formState.prompt, "click-only pagehide edit",
    "Pagehide must capture the active projection even when no input/change debounce is pending");
  assert.deepEqual(persisted.selectedAssets, ["asset_click"]);

  let releaseFirstWrite;
  const firstWriteGate = new Promise((resolve) => { releaseFirstWrite = resolve; });
  const writes = [];
  let writeCount = 0;
  const serializedOperation = {
    ...operation,
    write: async (projection) => {
      writes.push(projection.formState.prompt);
      writeCount += 1;
      if (writeCount === 1) await firstWriteGate;
    }
  };
  visible = { formState: { prompt: "serialized first" }, selectedAssets: [] };
  controller.schedule(serializedOperation);
  const firstWrite = timerCallback();
  visible = { formState: { prompt: "serialized second" }, selectedAssets: [] };
  controller.schedule(serializedOperation);
  const secondWrite = timerCallback();
  assert.deepEqual(writes, ["serialized first"], "A newer autosave must wait for the active IndexedDB write");
  releaseFirstWrite();
  await Promise.all([firstWrite, secondWrite]);
  assert.deepEqual(writes, ["serialized first", "serialized second"]);
}

verifyDebouncedAndPagehideDraftPersistence()
  .then(() => process.stdout.write(`${JSON.stringify({ ok: true, cases: 10 })}\n`))
  .catch((error) => { console.error(error); process.exitCode = 1; });
