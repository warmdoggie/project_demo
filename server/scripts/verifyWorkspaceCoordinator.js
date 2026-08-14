const assert = require("assert/strict");
const { createWorkspaceCoordinator } = require("../../workspaceCoordinator");
const { saveLocalDraftBeforeDispose } = require("../../app");

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function verifySwitchIsolation() {
  const drafts = new Map([
    ["draft_a", { id: "draft_a", userId: "user_a", workflowType: "suite" }],
    ["draft_b", { id: "draft_b", userId: "user_a", workflowType: "single" }]
  ]);
  const slowTask = deferred();
  const loadStarted = deferred();
  const renderedIds = [];
  const savedIds = [];
  const taskSignals = [];
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => drafts.get(id),
      put: async (_userId, draft) => drafts.set(draft.id, draft),
      delete: async (_userId, id) => drafts.delete(id)
    },
    loadServerTask: async (id, { signal }) => {
      taskSignals.push({ id, signal });
      signal.addEventListener("abort", () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        slowTask.reject(error);
      }, { once: true });
      loadStarted.resolve();
      return slowTask.promise;
    },
    saveActiveView: async (ref) => savedIds.push(ref.id),
    renderWorkspace: async (workspace) => renderedIds.push(workspace.id)
  });

  await coordinator.activate({ source: "local-draft", id: "draft_a" });
  const slow = coordinator.activate({ source: "server-task", id: "task_a" });
  await loadStarted.promise;
  await coordinator.activate({ source: "local-draft", id: "draft_b" });
  await slow;

  assert.deepEqual(renderedIds, ["draft_a", "draft_b"]);
  assert.deepEqual(savedIds, ["draft_a", "draft_a"]);
  assert.equal(taskSignals[0].signal.aborted, true);
  coordinator.dispose();
}

async function verifyDeactivateSavesAndAbortsActiveWorkspace() {
  const saved = [];
  const rendered = [];
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => ({ id, userId: "user_a", workflowType: "suite" }),
      put: async () => {},
      delete: async () => {}
    },
    loadServerTask: async () => { throw new Error("No server task expected"); },
    saveActiveView: async (ref) => saved.push(ref.id),
    renderWorkspace: async (workspace) => rendered.push(workspace.id)
  });

  await coordinator.activate({ source: "local-draft", id: "draft_active" });
  await coordinator.deactivate();
  await coordinator.refreshActive();

  assert.deepEqual(saved, ["draft_active"]);
  assert.deepEqual(rendered, ["draft_active"]);
  assert.equal(coordinator.getActiveRef(), null);
  coordinator.dispose();
}

async function verifyQueuedHandoff() {
  const drafts = new Map([
    ["draft_ok", { id: "draft_ok", userId: "user_a", workflowType: "suite", status: "creating" }],
    ["draft_fail", { id: "draft_fail", userId: "user_a", workflowType: "single", status: "creating" }]
  ]);
  const deleted = [];
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => drafts.get(id),
      put: async (_userId, draft) => drafts.set(draft.id, draft),
      delete: async (_userId, id) => {
        deleted.push(id);
        drafts.delete(id);
      }
    },
    loadServerTask: async (id) => {
      if (id === "task_fail") throw new Error("task is not readable yet");
      return { id };
    },
    saveActiveView: async () => {},
    renderWorkspace: async () => {}
  });

  await coordinator.markQueued("draft_ok", "task_ok");
  assert.deepEqual(deleted, ["draft_ok"]);
  assert.equal(drafts.has("draft_ok"), false);

  await assert.rejects(() => coordinator.markQueued("draft_fail", "task_fail"), /not readable/);
  assert.equal(drafts.has("draft_fail"), true);
  assert.equal(drafts.get("draft_fail").status, "save_failed");
  assert.match(drafts.get("draft_fail").submissionError.message, /not readable/);
}

async function verifyBackgroundHandoffDoesNotReplaceActiveDraft() {
  const drafts = new Map([
    ["draft_a", { id: "draft_a", userId: "user_a", workflowType: "single" }],
    ["draft_b", { id: "draft_b", userId: "user_a", workflowType: "single" }]
  ]);
  const rendered = [];
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => drafts.get(id),
      put: async (_userId, draft) => drafts.set(draft.id, draft),
      delete: async (_userId, id) => drafts.delete(id)
    },
    loadServerTask: async (id) => ({ id, workflowType: "single" }),
    saveActiveView: async () => {},
    renderWorkspace: async (workspace) => rendered.push(workspace.id)
  });

  await coordinator.activate({ source: "local-draft", id: "draft_b" });
  const handoff = await coordinator.markQueued("draft_a", "task_a");
  assert.equal(handoff.promoted, false);
  await coordinator.refreshActive();

  assert.deepEqual(rendered, ["draft_b", "draft_b"]);
  assert.equal(drafts.has("draft_a"), false);
  assert.equal(drafts.has("draft_b"), true);
}

async function verifyActiveDraftPromotesToServerTask() {
  const drafts = new Map([
    ["draft_a", { id: "draft_a", userId: "user_a", workflowType: "single" }]
  ]);
  const rendered = [];
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => drafts.get(id),
      put: async (_userId, draft) => drafts.set(draft.id, draft),
      delete: async (_userId, id) => drafts.delete(id)
    },
    loadServerTask: async (id) => ({ id, workflowType: "single" }),
    saveActiveView: async () => {},
    renderWorkspace: async (workspace) => rendered.push(workspace.id)
  });

  await coordinator.activate({ source: "local-draft", id: "draft_a" });
  const handoff = await coordinator.markQueued("draft_a", "task_a");
  assert.equal(handoff.promoted, true);
  await coordinator.refreshActive();

  assert.deepEqual(rendered, ["draft_a", "task_a"]);
}

async function verifySaveFailureKeepsPreviousWorkspaceActive() {
  const rendered = [];
  let rejectSave = false;
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => ({ id, userId: "user_a", workflowType: "single" }),
      put: async () => {},
      delete: async () => {}
    },
    loadServerTask: async (id) => ({ id, workflowType: "single" }),
    saveActiveView: async () => {
      if (rejectSave) throw new Error("draft save failed");
    },
    renderWorkspace: async (workspace) => rendered.push(workspace.id)
  });

  await coordinator.activate({ source: "local-draft", id: "draft_a" });
  rejectSave = true;
  await assert.rejects(
    () => coordinator.activate({ source: "server-task", id: "task_b" }),
    /draft save failed/
  );
  rejectSave = false;
  await coordinator.refreshActive();

  assert.deepEqual(rendered, ["draft_a", "draft_a"]);
}

async function verifyRenderFailureKeepsPreviousWorkspaceActive() {
  const rendered = [];
  let rejectedWorkspaceId = null;
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => ({ id, userId: "user_a", workflowType: "single" }),
      put: async () => {},
      delete: async () => {}
    },
    loadServerTask: async (id) => ({ id, workflowType: "single" }),
    saveActiveView: async () => {},
    renderWorkspace: async (workspace) => {
      if (workspace.id === rejectedWorkspaceId) throw new Error("render failed");
      rendered.push(workspace.id);
    }
  });

  await coordinator.activate({ source: "local-draft", id: "draft_a" });
  rejectedWorkspaceId = "task_b";
  await assert.rejects(
    () => coordinator.activate({ source: "server-task", id: "task_b" }),
    /render failed/
  );
  rejectedWorkspaceId = null;
  await coordinator.refreshActive();

  assert.deepEqual(rendered, ["draft_a", "draft_a"]);
}

async function verifyOvertakenRenderCannotCommitExternalIdentity() {
  const renderB = deferred();
  const renderBStarted = deferred();
  const saveBeforeC = deferred();
  let saveCount = 0;
  let externalRef = null;
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => ({ id, userId: "user_a", workflowType: "single" }),
      put: async () => {},
      delete: async () => {}
    },
    loadServerTask: async (id) => ({ id, workflowType: "single" }),
    saveActiveView: async () => {
      saveCount += 1;
      if (saveCount === 2) return saveBeforeC.promise;
    },
    renderWorkspace: async (workspace, context) => {
      if (workspace.id === "task_b") {
        renderBStarted.resolve();
        await renderB.promise;
      }
      if (context.isCurrent?.() !== false) externalRef = context.workspaceRef;
    }
  });

  await coordinator.activate({ source: "local-draft", id: "draft_a" });
  const activationB = coordinator.activate({ source: "server-task", id: "task_b" });
  await renderBStarted.promise;
  const activationC = coordinator.activate({ source: "server-task", id: "task_c" });
  await Promise.resolve();
  renderB.resolve();
  await activationB;
  saveBeforeC.reject(new Error("later save failed"));
  await assert.rejects(() => activationC, /later save failed/);

  assert.deepEqual(coordinator.getActiveRef(), { source: "local-draft", id: "draft_a" });
  assert.deepEqual(externalRef, { source: "local-draft", id: "draft_a" });
}

async function verifyLocalDraftSavedBeforeDispose() {
  const events = [];
  let persisted = null;
  const draft = {
    id: "draft_suite", userId: "user_a", workflowType: "suite", title: "Old title",
    selectedAssets: ["asset_old"], attachments: [], formState: {}, updatedAt: "old"
  };

  const saved = await saveLocalDraftBeforeDispose({
    userId: "user_a",
    draft,
    capture: () => {
      events.push("capture");
      return { title: "Rose suite", formState: { productName: "Rose" }, selectedAssets: ["asset_new"] };
    },
    dispose: () => events.push("dispose"),
    put: async (_userId, value) => { events.push("put"); persisted = value; },
    now: () => "2026-08-13T10:00:00.000Z"
  });

  assert.deepEqual(events, ["capture", "put", "dispose"]);
  assert.equal(persisted.formState.productName, "Rose");
  assert.deepEqual(persisted.selectedAssets, ["asset_new"]);
  assert.equal(persisted.updatedAt, "2026-08-13T10:00:00.000Z");
  assert.deepEqual(saved, persisted);
}

async function verifyFailedDraftSaveKeepsWorkspaceAttached() {
  let disposed = false;
  await assert.rejects(() => saveLocalDraftBeforeDispose({
    userId: "user_a",
    draft: { id: "draft_single", selectedAssets: [], attachments: [] },
    capture: () => ({ formState: { prompt: "keep me" } }),
    dispose: () => { disposed = true; },
    put: async () => { throw new Error("quota full"); },
    now: () => "2026-08-13T10:00:00.000Z"
  }), /quota full/);
  assert.equal(disposed, false);
}

async function main() {
  await verifySwitchIsolation();
  await verifyDeactivateSavesAndAbortsActiveWorkspace();
  await verifyLocalDraftSavedBeforeDispose();
  await verifyFailedDraftSaveKeepsWorkspaceAttached();
  await verifyQueuedHandoff();
  await verifyBackgroundHandoffDoesNotReplaceActiveDraft();
  await verifyActiveDraftPromotesToServerTask();
  await verifySaveFailureKeepsPreviousWorkspaceActive();
  await verifyRenderFailureKeepsPreviousWorkspaceActive();
  await verifyOvertakenRenderCannotCommitExternalIdentity();
  process.stdout.write(`${JSON.stringify({ ok: true, cases: 24 })}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
