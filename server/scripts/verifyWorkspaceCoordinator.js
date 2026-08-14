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
  assert.deepEqual(savedIds, ["draft_a"]);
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

async function verifyNonActiveDraftPromotion() {
  const drafts = new Map([
    ["draft_a", { id: "draft_a", userId: "user_a", workflowType: "suite", status: "creating" }],
    ["draft_b", { id: "draft_b", userId: "user_a", workflowType: "single", status: "draft" }]
  ]);
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => drafts.get(id) || null,
      put: async (_userId, draft) => drafts.set(draft.id, draft),
      delete: async (_userId, id) => drafts.delete(id)
    },
    loadServerTask: async (id) => ({ task: { id } }),
    saveActiveView: async () => {},
    renderWorkspace: async () => {}
  });

  await coordinator.activate({ source: "local-draft", id: "draft_b" });
  const promoted = await coordinator.promoteDraft("draft_a", "task_a");

  assert.equal(promoted.task.id, "task_a");
  assert.equal(await coordinator.getActiveRef().id, "draft_b");
  assert.equal(await drafts.get("draft_a"), undefined);
  assert.equal((await drafts.get("draft_b")).id, "draft_b");
  assert.deepEqual(coordinator.getActiveRef(), { source: "local-draft", id: "draft_b" });
}

async function verifyPromotionWaitsForSameDraftPendingSave() {
  const saveGate = deferred();
  const saveStarted = deferred();
  const otherSaveGate = deferred();
  const otherSaveStarted = deferred();
  const events = [];
  const drafts = new Map([
    ["draft_a", { id: "draft_a", userId: "user_a", workflowType: "suite" }],
    ["draft_b", { id: "draft_b", userId: "user_a", workflowType: "suite" }],
    ["draft_c", { id: "draft_c", userId: "user_a", workflowType: "suite" }]
  ]);
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => drafts.get(id) || null,
      put: async (_userId, draft) => {
        events.push(`put:${draft.id}`);
        drafts.set(draft.id, draft);
      },
      delete: async (_userId, id) => {
        events.push(`delete:${id}`);
        drafts.delete(id);
      }
    },
    loadServerTask: async (id) => ({ task: { id }, workflowType: "suite" }),
    saveActiveView: async (ref) => {
      events.push(`save:start:${ref.id}`);
      if (ref.id === "draft_a") {
        saveStarted.resolve();
        await saveGate.promise;
      } else if (ref.id === "draft_b") {
        otherSaveStarted.resolve();
        await otherSaveGate.promise;
      }
      await Promise.resolve();
      drafts.set(ref.id, { ...drafts.get(ref.id), saved: true });
      events.push(`save:put:${ref.id}`);
    },
    renderWorkspace: async () => {}
  });

  await coordinator.activate({ source: "local-draft", id: "draft_a", workflowType: "suite" });
  const switchFromA = coordinator.activate({ source: "server-task", id: "task_switch_a", workflowType: "suite" });
  await saveStarted.promise;
  const promoteA = coordinator.promoteDraft("draft_a", "task_a");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(drafts.has("draft_a"), true, "Promotion must not delete while the same draft save is pending");

  saveGate.resolve();
  await Promise.all([switchFromA, promoteA]);
  assert(
    events.indexOf("save:put:draft_a") < events.indexOf("delete:draft_a"),
    "The pending save must finish before promotion deletes the draft"
  );
  assert.equal(drafts.has("draft_a"), false, "A completed pending save must not resurrect a promoted draft");

  await coordinator.activate({ source: "local-draft", id: "draft_b", workflowType: "suite" });
  const switchFromB = coordinator.activate({ source: "server-task", id: "task_switch_b", workflowType: "suite" });
  await otherSaveStarted.promise;
  const promoteC = coordinator.promoteDraft("draft_c", "task_c");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(drafts.has("draft_c"), false, "A save for another draft must not block promotion");
  otherSaveGate.resolve();
  await Promise.all([switchFromB, promoteC]);
  coordinator.dispose();
}

async function verifyActivationPreservesWorkflowType() {
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async () => ({ id: "draft_a", userId: "user_a", workflowType: "suite" }),
      put: async () => {},
      delete: async () => {}
    },
    loadServerTask: async () => { throw new Error("No server task expected"); },
    saveActiveView: async () => {},
    renderWorkspace: async () => {}
  });

  await coordinator.activate({ source: "local-draft", id: "draft_a", workflowType: "suite" });

  assert.deepEqual(coordinator.getActiveRef(), {
    source: "local-draft",
    id: "draft_a",
    workflowType: "suite"
  });
}

async function verifyTargetPreparedBeforeFailingServerLoad() {
  const loadGate = deferred();
  const loadStarted = deferred();
  const events = [];
  const rendered = [];
  const activationErrors = [];
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => ({ id, userId: "user_a", workflowType: "suite" }),
      put: async () => {}, delete: async () => {}
    },
    saveActiveView: async (ref) => events.push(`save:${ref.id}`),
    prepareWorkspace: async (ref) => events.push(`prepare:${ref.workflowType}:${ref.id}`),
    loadServerTask: async (id) => {
      events.push(`load:${id}`);
      loadStarted.resolve();
      return loadGate.promise;
    },
    renderWorkspace: async (workspace) => rendered.push(workspace.id),
    onActivationError: async (error, ref) => activationErrors.push({ message: error.message, ref })
  });
  await coordinator.activate({ source: "local-draft", id: "draft_a", workflowType: "suite" });
  events.length = 0;
  const activation = coordinator.activate({ source: "server-task", id: "task_b", workflowType: "suite" });
  await loadStarted.promise;
  assert.deepEqual(events, ["save:draft_a", "prepare:suite:task_b", "load:task_b"]);
  loadGate.reject(new Error("server unavailable"));
  await assert.rejects(() => activation, /server unavailable/);
  assert.deepEqual(rendered, ["draft_a"], "A failed target load must not render the previous workspace as the target");
  assert.deepEqual(activationErrors, [{
    message: "server unavailable",
    ref: { source: "server-task", id: "task_b", workflowType: "suite" }
  }]);
  coordinator.dispose();
}

async function verifyFailedLocalSaveKeepsOriginalWorkspaceActive() {
  const prepared = [];
  const activationErrors = [];
  let failSave = false;
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => ({ id, userId: "user_a", workflowType: "suite" }),
      put: async () => {}, delete: async () => {}
    },
    loadServerTask: async (id) => ({ id, workflowType: "suite" }),
    saveActiveView: async () => { if (failSave) throw new Error("quota full"); },
    prepareWorkspace: async (ref) => prepared.push(ref.id),
    renderWorkspace: async () => {},
    onActivationError: async (error, ref) => activationErrors.push({ message: error.message, ref })
  });
  await coordinator.activate({ source: "local-draft", id: "draft_a", workflowType: "suite" });
  prepared.length = 0;
  failSave = true;
  await assert.rejects(
    () => coordinator.activate({ source: "server-task", id: "task_b", workflowType: "suite" }),
    /quota full/
  );
  assert.deepEqual(coordinator.getActiveRef(), { source: "local-draft", id: "draft_a", workflowType: "suite" });
  assert.deepEqual(prepared, [], "A failed save must not prepare or expose the target workspace");
  assert.deepEqual(activationErrors, [{
    message: "quota full",
    ref: { source: "local-draft", id: "draft_a", workflowType: "suite" }
  }]);
  coordinator.dispose();
}

async function verifyRapidSwitchCannotBypassPendingDraftSave() {
  const saveGate = deferred();
  const prepared = [];
  const activationErrors = [];
  let deferSave = false;
  let saveCalls = 0;
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => ({ id, userId: "user_a", workflowType: "suite" }),
      put: async () => {}, delete: async () => {}
    },
    loadServerTask: async (id) => ({ id, workflowType: "suite" }),
    saveActiveView: async () => {
      saveCalls += 1;
      if (deferSave) await saveGate.promise;
    },
    prepareWorkspace: async (ref) => prepared.push(ref.id),
    renderWorkspace: async () => {},
    onActivationError: async (error, ref) => activationErrors.push({ message: error.message, ref })
  });
  await coordinator.activate({ source: "local-draft", id: "draft_a", workflowType: "suite" });
  prepared.length = 0;
  deferSave = true;
  const firstSwitch = coordinator.activate({ source: "server-task", id: "task_b", workflowType: "suite" });
  const latestSwitch = coordinator.activate({ source: "server-task", id: "task_c", workflowType: "suite" });
  saveGate.reject(new Error("quota full"));
  await firstSwitch;
  await assert.rejects(() => latestSwitch, /quota full/);

  assert.equal(saveCalls, 1, "Rapid switches must share the same active-draft save");
  assert.deepEqual(prepared, [], "No rapid-switch target may prepare before the shared save succeeds");
  assert.deepEqual(coordinator.getActiveRef(), { source: "local-draft", id: "draft_a", workflowType: "suite" });
  assert.deepEqual(activationErrors, [{
    message: "quota full",
    ref: { source: "local-draft", id: "draft_a", workflowType: "suite" }
  }]);
  coordinator.dispose();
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
  await verifyNonActiveDraftPromotion();
  await verifyPromotionWaitsForSameDraftPendingSave();
  await verifyActivationPreservesWorkflowType();
  await verifyTargetPreparedBeforeFailingServerLoad();
  await verifyFailedLocalSaveKeepsOriginalWorkspaceActive();
  await verifyRapidSwitchCannotBypassPendingDraftSave();
  process.stdout.write(`${JSON.stringify({ ok: true, cases: 24 })}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
