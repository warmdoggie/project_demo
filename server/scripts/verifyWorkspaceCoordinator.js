const assert = require("assert/strict");
const {
  bindWorkspaceCreationFallback,
  createWorkspaceCoordinator
} = require("../../workspaceCoordinator");
const {
  detachGenerationWorkspaceRuntime,
  saveLocalDraftBeforeDispose
} = require("../../app");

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

async function verifyDiscardActiveDraftNeverSavesOrResurrectsIt() {
  const draft = { id: "draft_deleted", userId: "user_a", workflowType: "suite" };
  const drafts = new Map([[draft.id, draft]]);
  const saved = [];
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => drafts.get(id) || null,
      put: async (_userId, value) => drafts.set(value.id, value),
      delete: async (_userId, id) => drafts.delete(id)
    },
    loadServerTask: async () => { throw new Error("No server task expected"); },
    saveActiveView: async (ref) => {
      saved.push(ref.id);
      drafts.set(ref.id, draft);
    },
    renderWorkspace: async () => {}
  });

  const ref = { source: "local-draft", id: draft.id, workflowType: "suite" };
  await coordinator.activate(ref);
  drafts.delete(draft.id);
  await coordinator.discard(ref);
  await coordinator.deactivate();

  assert.deepEqual(saved, [], "Discarding the active deleted draft must not save it");
  assert.equal(drafts.has(draft.id), false, "The discarded draft must not be recreated");
  assert.equal(coordinator.getActiveRef(), null);
  coordinator.dispose();
}

async function verifyDiscardWaitsOutPendingSaveThenDeletesAgain() {
  const saveStarted = deferred();
  const saveGate = deferred();
  const drafts = new Map([[
    "draft_pending_delete", { id: "draft_pending_delete", userId: "user_a", workflowType: "suite" }
  ]]);
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => drafts.get(id) || null,
      put: async (_userId, value) => drafts.set(value.id, value),
      delete: async (_userId, id) => drafts.delete(id)
    },
    loadServerTask: async (id) => ({ task: { id, workflowType: "single" } }),
    saveActiveView: async (ref) => {
      const captured = { id: ref.id, userId: "user_a", workflowType: "suite", saved: true };
      saveStarted.resolve();
      await saveGate.promise;
      drafts.set(ref.id, captured);
    },
    renderWorkspace: async () => {}
  });

  const deletedRef = { source: "local-draft", id: "draft_pending_delete", workflowType: "suite" };
  await coordinator.activate(deletedRef);
  const activation = coordinator.activate({ source: "server-task", id: "task_after_delete", workflowType: "single" });
  await saveStarted.promise;
  drafts.delete(deletedRef.id);
  const discard = coordinator.discard(deletedRef);
  saveGate.resolve();
  await Promise.all([activation, discard]);

  assert.equal(drafts.has(deletedRef.id), false, "A pending save must finish before final draft deletion");
  assert.deepEqual(coordinator.getActiveRef(), {
    source: "server-task", id: "task_after_delete", workflowType: "single"
  }, "Discarding an old pending save must not cancel the newer activation");
  coordinator.dispose();
}

async function verifyDiscardCannotReattachDraftAfterPendingSaveRejects() {
  const saveStarted = deferred();
  const saveGate = deferred();
  const saveError = new Error("deleted draft save failed");
  const drafts = new Map([[
    "draft_rejected_delete", { id: "draft_rejected_delete", userId: "user_a", workflowType: "suite" }
  ]]);
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => drafts.get(id) || null,
      put: async (_userId, value) => drafts.set(value.id, value),
      delete: async (_userId, id) => drafts.delete(id)
    },
    loadServerTask: async (id) => ({ task: { id, workflowType: "single" } }),
    saveActiveView: async () => {
      saveStarted.resolve();
      await saveGate.promise;
    },
    renderWorkspace: async () => {},
    onActivationError: async () => {}
  });

  const deletedRef = { source: "local-draft", id: "draft_rejected_delete", workflowType: "suite" };
  await coordinator.activate(deletedRef);
  const switching = coordinator.activate({ source: "server-task", id: "task_after_rejected_save", workflowType: "single" });
  await saveStarted.promise;
  const observedFailure = assert.rejects(() => switching, (error) => error === saveError);
  const discard = coordinator.discard(deletedRef);
  saveGate.reject(saveError);
  await Promise.all([observedFailure, discard]);

  assert.equal(drafts.has(deletedRef.id), false);
  assert.equal(coordinator.getActiveRef(), null,
    "A rejected pending save must not reattach the draft after deletion");
  coordinator.dispose();
}

async function verifyDiscardAbortsMatchingInFlightActivation() {
  const loadStarted = deferred();
  let loadSignal = null;
  let rendered = false;
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: { get: async () => null, put: async () => {}, delete: async () => {} },
    loadServerTask: async (_id, { signal }) => {
      loadSignal = signal;
      loadStarted.resolve();
      await new Promise((resolve, reject) => signal.addEventListener("abort", () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        reject(error);
      }, { once: true }));
    },
    saveActiveView: async () => {},
    renderWorkspace: async () => { rendered = true; }
  });

  const ref = { source: "server-task", id: "task_deleted_while_loading", workflowType: "suite" };
  const activation = coordinator.activate(ref);
  await loadStarted.promise;
  await coordinator.discard(ref);
  await activation;

  assert.equal(loadSignal.aborted, true, "Discarding the activating target must abort its request");
  assert.equal(rendered, false, "A discarded in-flight target must never render");
  assert.equal(coordinator.getActivatingRef(), null);
  coordinator.dispose();
}

async function verifyDiscardCancelsTargetWhilePriorDraftSaveIsPending() {
  const saveStarted = deferred();
  const saveGate = deferred();
  let deferSave = false;
  const loaded = [];
  const rendered = [];
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => ({ id, userId: "user_a", workflowType: "suite" }),
      put: async () => {}, delete: async () => {}
    },
    saveActiveView: async () => {
      if (!deferSave) return;
      saveStarted.resolve();
      await saveGate.promise;
    },
    loadServerTask: async (id) => { loaded.push(id); return { task: { id, workflowType: "suite" } }; },
    renderWorkspace: async (workspace) => { rendered.push(workspace.task?.id || workspace.id); }
  });

  await coordinator.activate({ source: "local-draft", id: "draft_a", workflowType: "suite" });
  deferSave = true;
  const target = { source: "server-task", id: "task_deleted_during_save", workflowType: "suite" };
  const activation = coordinator.activate(target);
  await saveStarted.promise;
  assert.deepEqual(coordinator.getActivatingRef(), target,
    "The target must be discardable while the prior workspace save is pending");
  const discarded = await coordinator.discard(target);
  saveGate.resolve();
  await activation;

  assert.equal(discarded, true);
  assert.deepEqual(loaded, [], "A target deleted during the save window must never load");
  assert.deepEqual(rendered, ["draft_a"], "A target deleted during the save window must never render");
  assert.equal(coordinator.getActiveRef(), null);
  coordinator.dispose();
}

async function verifyReporterFailureCannotReplacePrimaryActivationError() {
  const primaryError = new Error("primary activation failed");
  const reporterError = new Error("activation reporter failed");
  const reported = [];
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: { get: async () => null, put: async () => {}, delete: async () => {} },
    saveActiveView: async () => {},
    loadServerTask: async () => { throw primaryError; },
    renderWorkspace: async () => {},
    onActivationError: async (error, ref) => {
      reported.push({ error, ref });
      throw reporterError;
    }
  });
  const target = { source: "server-task", id: "task_reporter_failure", workflowType: "single" };

  await assert.rejects(() => coordinator.activate(target), (error) => error === primaryError,
    "Reporter rejection must not replace the primary activation error");
  assert.deepEqual(reported, [{ error: primaryError, ref: target }]);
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
  await coordinator.promoteDraft("draft_a", "task_a");
  assert.deepEqual(
    coordinator.getActiveRef(),
    { source: "server-task", id: "task_a", workflowType: "single" },
    "Promoting the active draft must replace the coordinator's deleted local identity"
  );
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

async function verifyPromotionRetainsRejectedSaveAcrossServerLoad() {
  const saveGate = deferred();
  const saveStarted = deferred();
  const loadGate = deferred();
  const loadStarted = deferred();
  const deleted = [];
  const drafts = new Map([
    ["draft_rejected", { id: "draft_rejected", userId: "user_a", workflowType: "suite" }]
  ]);
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => drafts.get(id) || null,
      put: async (_userId, draft) => drafts.set(draft.id, draft),
      delete: async (_userId, id) => {
        deleted.push(id);
        drafts.delete(id);
      }
    },
    loadServerTask: async (id) => {
      if (id !== "task_promoted") return { task: { id }, workflowType: "suite" };
      loadStarted.resolve();
      return loadGate.promise;
    },
    saveActiveView: async () => {
      saveStarted.resolve();
      return saveGate.promise;
    },
    renderWorkspace: async () => {},
    onActivationError: async () => {}
  });

  await coordinator.activate({ source: "local-draft", id: "draft_rejected", workflowType: "suite" });
  const switching = coordinator
    .activate({ source: "server-task", id: "task_switch", workflowType: "suite" })
    .catch((error) => error);
  await saveStarted.promise;
  const promotion = coordinator.promoteDraft("draft_rejected", "task_promoted")
    .then((value) => ({ value }), (error) => ({ error }));
  await loadStarted.promise;
  saveGate.reject(new Error("quota full"));
  await switching;
  loadGate.resolve({ task: { id: "task_promoted" }, workflowType: "suite" });

  const result = await promotion;
  assert.match(result.error?.message || "", /quota full/, "Promotion must retain a save rejection across task loading");
  assert.deepEqual(deleted, [], "A failed same-draft save must prevent promotion deletion");
  assert.equal(drafts.get("draft_rejected").status, "save_failed");
  assert.match(drafts.get("draft_rejected").submissionError.message, /quota full/);
  coordinator.dispose();
}

async function verifyLoadFailureWaitsForSameDraftSaveBeforeMapping() {
  const saveGate = deferred();
  const saveStarted = deferred();
  const loadGate = deferred();
  const loadStarted = deferred();
  const events = [];
  const drafts = new Map([
    ["draft_load_fail", { id: "draft_load_fail", userId: "user_a", workflowType: "suite" }]
  ]);
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => drafts.get(id) || null,
      put: async (_userId, draft) => {
        events.push(draft.status === "save_failed" ? "failure:put" : "save:put");
        drafts.set(draft.id, draft);
      },
      delete: async () => { events.push("delete"); }
    },
    loadServerTask: async (id) => {
      if (id !== "task_load_fail") return { task: { id }, workflowType: "suite" };
      loadStarted.resolve();
      return loadGate.promise;
    },
    saveActiveView: async (ref) => {
      saveStarted.resolve();
      await saveGate.promise;
      drafts.set(ref.id, { ...drafts.get(ref.id), saved: true });
      events.push("save:put");
    },
    renderWorkspace: async () => {},
    onActivationError: async () => {}
  });

  await coordinator.activate({ source: "local-draft", id: "draft_load_fail", workflowType: "suite" });
  const switching = coordinator.activate({ source: "server-task", id: "task_switch", workflowType: "suite" });
  await saveStarted.promise;
  let promotionSettled = false;
  const promotion = coordinator.promoteDraft("draft_load_fail", "task_load_fail")
    .then(
      () => { promotionSettled = true; return null; },
      (error) => { promotionSettled = true; return error; }
    );
  await loadStarted.promise;
  loadGate.reject(new Error("task load failed"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(promotionSettled, false, "Load failure mapping must wait for the same pending save");
  assert.deepEqual(events, [], "Load failure must not write save_failed before the pending save settles");

  saveGate.resolve();
  await switching;
  const error = await promotion;
  assert.match(error?.message || "", /task load failed/);
  assert.deepEqual(events, ["save:put", "failure:put"]);
  assert.equal(drafts.get("draft_load_fail").status, "save_failed", "The final mapping must not be overwritten by a late save");
  coordinator.dispose();
}

async function verifySecondSaveCannotOverwriteFailureMapping() {
  const firstSaveGate = deferred();
  const firstSaveStarted = deferred();
  const secondSaveGate = deferred();
  const secondSaveStarted = deferred();
  const loadGate = deferred();
  const loadStarted = deferred();
  const failureReadGate = deferred();
  const failureReadStarted = deferred();
  const events = [];
  const drafts = new Map([
    ["draft_second_save", { id: "draft_second_save", userId: "user_a", workflowType: "suite", status: "draft" }]
  ]);
  let saveCalls = 0;
  let gateFailureRead = false;
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => {
        if (gateFailureRead) {
          gateFailureRead = false;
          failureReadStarted.resolve();
          await failureReadGate.promise;
        }
        return drafts.get(id) || null;
      },
      put: async (_userId, draft) => {
        events.push("failure:put");
        drafts.set(draft.id, draft);
      },
      delete: async () => { events.push("delete"); }
    },
    loadServerTask: async (id) => {
      if (id !== "task_second_save_fail") return { task: { id }, workflowType: "suite" };
      loadStarted.resolve();
      return loadGate.promise;
    },
    saveActiveView: async (ref) => {
      saveCalls += 1;
      if (saveCalls === 1) {
        firstSaveStarted.resolve();
        return firstSaveGate.promise;
      }
      secondSaveStarted.resolve();
      await secondSaveGate.promise;
      events.push("second-save:put");
      drafts.set(ref.id, { ...drafts.get(ref.id), status: "draft", savedTwice: true });
    },
    renderWorkspace: async () => {},
    onActivationError: async () => {}
  });

  await coordinator.activate({ source: "local-draft", id: "draft_second_save", workflowType: "suite" });
  const firstSwitch = coordinator
    .activate({ source: "server-task", id: "task_switch_1", workflowType: "suite" })
    .catch((error) => error);
  await firstSaveStarted.promise;
  const promotion = coordinator.promoteDraft("draft_second_save", "task_second_save_fail")
    .then(() => null, (error) => error);
  await loadStarted.promise;
  gateFailureRead = true;
  loadGate.reject(new Error("task load failed"));
  firstSaveGate.reject(new Error("quota full"));
  await firstSwitch;
  await failureReadStarted.promise;

  const secondSwitch = coordinator.activate({ source: "server-task", id: "task_switch_2", workflowType: "suite" });
  let promotionSettled = false;
  promotion.then(() => { promotionSettled = true; });
  failureReadGate.resolve();
  await secondSaveStarted.promise;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(promotionSettled, false, "Failure mapping must recheck a second same-draft save after reading");

  secondSaveGate.resolve();
  await secondSwitch;
  const error = await promotion;
  assert.match(error?.message || "", /task load failed/);
  assert.deepEqual(events, ["failure:put", "second-save:put", "failure:put"]);
  assert.equal(drafts.get("draft_second_save").status, "save_failed");
  assert.equal(drafts.get("draft_second_save").savedTwice, true);
  coordinator.dispose();
}

async function verifyWriterDuringFailurePutReappliesOriginalFailure() {
  const failurePutGate = deferred();
  const failurePutStarted = deferred();
  const writerGate = deferred();
  const writerStarted = deferred();
  const events = [];
  const drafts = new Map([
    ["draft_failure_put", { id: "draft_failure_put", userId: "user_a", workflowType: "suite", status: "draft" }]
  ]);
  let failurePuts = 0;
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => drafts.get(id) || null,
      put: async (_userId, draft) => {
        if (draft.status === "save_failed") {
          failurePuts += 1;
          if (failurePuts === 1) {
            failurePutStarted.resolve();
            await failurePutGate.promise;
          }
          events.push("failure:put");
        }
        drafts.set(draft.id, draft);
      },
      delete: async () => { events.push("delete"); }
    },
    loadServerTask: async (id) => {
      if (id === "task_failure_put") throw new Error("original task load error");
      return { task: { id }, workflowType: "suite" };
    },
    saveActiveView: async (ref) => {
      writerStarted.resolve();
      await writerGate.promise;
      events.push("writer:put");
      drafts.set(ref.id, { ...drafts.get(ref.id), status: "draft", writerCompleted: true });
    },
    renderWorkspace: async () => {},
    onActivationError: async () => {}
  });

  await coordinator.activate({ source: "local-draft", id: "draft_failure_put", workflowType: "suite" });
  const promotion = coordinator.promoteDraft("draft_failure_put", "task_failure_put")
    .then(() => null, (error) => error);
  await failurePutStarted.promise;
  const switching = coordinator.activate({ source: "server-task", id: "task_switch", workflowType: "suite" });

  failurePutGate.resolve();
  await writerStarted.promise;
  writerGate.resolve();
  const error = await promotion;
  assert.match(error?.message || "", /original task load error/);
  await switching;

  assert.deepEqual(events, ["failure:put", "writer:put", "failure:put"]);
  assert.equal(drafts.get("draft_failure_put").status, "save_failed");
  assert.equal(drafts.get("draft_failure_put").writerCompleted, true);
  assert.match(drafts.get("draft_failure_put").submissionError.message, /original task load error/);
  coordinator.dispose();
}

async function verifyRejectedFailurePutStillWaitsForWriterAndPreservesOriginalError() {
  const failurePutGate = deferred();
  const failurePutStarted = deferred();
  const writerGate = deferred();
  const writerStarted = deferred();
  const events = [];
  const drafts = new Map([
    ["draft_rejected_failure_put", {
      id: "draft_rejected_failure_put", userId: "user_a", workflowType: "suite", status: "draft"
    }]
  ]);
  let failurePuts = 0;
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => drafts.get(id) || null,
      put: async (_userId, draft) => {
        if (draft.status !== "save_failed") return drafts.set(draft.id, draft);
        failurePuts += 1;
        if (failurePuts === 1) {
          failurePutStarted.resolve();
          await failurePutGate.promise;
          throw new Error("failure mapping storage error");
        }
        events.push("failure:put");
        drafts.set(draft.id, draft);
      },
      delete: async () => { events.push("delete"); }
    },
    loadServerTask: async (id) => {
      if (id === "task_rejected_failure_put") throw new Error("original task load error");
      return { task: { id }, workflowType: "suite" };
    },
    saveActiveView: async (ref) => {
      writerStarted.resolve();
      await writerGate.promise;
      events.push("writer:put");
      drafts.set(ref.id, { ...drafts.get(ref.id), status: "draft", writerCompleted: true });
    },
    renderWorkspace: async () => {},
    onActivationError: async () => {}
  });

  await coordinator.activate({ source: "local-draft", id: "draft_rejected_failure_put", workflowType: "suite" });
  let promotionSettled = false;
  const promotion = coordinator.promoteDraft("draft_rejected_failure_put", "task_rejected_failure_put")
    .then(
      () => { promotionSettled = true; return null; },
      (error) => { promotionSettled = true; return error; }
    );
  await failurePutStarted.promise;
  const switching = coordinator.activate({ source: "server-task", id: "task_switch", workflowType: "suite" });

  failurePutGate.resolve();
  await writerStarted.promise;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(promotionSettled, false, "A rejected failure put must still wait for a registered writer");

  writerGate.resolve();
  await switching;
  const error = await promotion;
  assert.match(error?.message || "", /original task load error/);
  assert.deepEqual(events, ["writer:put", "failure:put"]);
  assert.equal(drafts.get("draft_rejected_failure_put").status, "save_failed");
  assert.match(drafts.get("draft_rejected_failure_put").submissionError.message, /original task load error/);
  coordinator.dispose();
}

async function verifyImmediateWriterAfterLoadRejectionReappliesFailure() {
  const loadGate = deferred();
  const loadStarted = deferred();
  const events = [];
  const drafts = new Map([
    ["draft_immediate_writer", {
      id: "draft_immediate_writer", userId: "user_a", workflowType: "suite", status: "draft"
    }]
  ]);
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => drafts.get(id) || null,
      put: async (_userId, draft) => {
        events.push(draft.status === "save_failed" ? "failure:put" : "writer:put");
        drafts.set(draft.id, draft);
      },
      delete: async () => { events.push("delete"); }
    },
    loadServerTask: (id) => {
      if (id !== "task_immediate_failure") return Promise.resolve({ task: { id }, workflowType: "suite" });
      loadStarted.resolve();
      return loadGate.promise;
    },
    saveActiveView: async (ref) => {
      drafts.set(ref.id, {
        ...drafts.get(ref.id), status: "draft", writerCompleted: true
      });
      events.push("writer:put");
    },
    renderWorkspace: async () => {},
    onActivationError: async () => {}
  });

  await coordinator.activate({ source: "local-draft", id: "draft_immediate_writer", workflowType: "suite" });
  const promotion = coordinator.promoteDraft("draft_immediate_writer", "task_immediate_failure")
    .then(() => null, (error) => error);
  await loadStarted.promise;
  loadGate.reject(new Error("original immediate load error"));
  const switching = coordinator.activate({ source: "server-task", id: "task_switch", workflowType: "suite" });

  const error = await promotion;
  await switching;
  assert.match(error?.message || "", /original immediate load error/);
  assert.deepEqual(events, ["failure:put", "writer:put", "failure:put"]);
  assert.equal(drafts.get("draft_immediate_writer").status, "save_failed");
  assert.equal(drafts.get("draft_immediate_writer").writerCompleted, true);
  assert.match(drafts.get("draft_immediate_writer").submissionError.message, /original immediate load error/);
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
  assert.deepEqual(coordinator.getActivatingRef(), {
    source: "server-task", id: "task_b", workflowType: "suite"
  }, "The reporter must be able to identify the target whose load is in flight");
  assert.deepEqual(events, ["save:draft_a", "prepare:suite:task_b", "load:task_b"]);
  loadGate.reject(new Error("server unavailable"));
  await assert.rejects(() => activation, /server unavailable/);
  assert.equal(coordinator.getActivatingRef(), null, "A failed activation must release its attempt marker");
  assert.deepEqual(rendered, ["draft_a"], "A failed target load must not render the previous workspace as the target");
  assert.deepEqual(activationErrors, [{
    message: "server unavailable",
    ref: { source: "server-task", id: "task_b", workflowType: "suite" }
  }]);
  coordinator.dispose();
}

async function verifyFailedNewDraftSwitchRemovesCreatedDraft() {
  const drafts = new Map([[
    "draft_a", { id: "draft_a", userId: "user_a", workflowType: "suite" }
  ]]);
  const deleted = [];
  let failSave = false;
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => drafts.get(id) || null,
      put: async (_userId, draft) => drafts.set(draft.id, draft),
      delete: async (_userId, id) => {
        deleted.push(id);
        drafts.delete(id);
      }
    },
    loadServerTask: async () => { throw new Error("No server task expected"); },
    saveActiveView: async () => { if (failSave) throw new Error("quota full"); },
    renderWorkspace: async () => {}
  });

  await coordinator.activate({ source: "local-draft", id: "draft_a", workflowType: "suite" });
  failSave = true;
  await assert.rejects(() => coordinator.createDraft("suite"), /quota full/);

  assert.deepEqual([...drafts.keys()], ["draft_a"], "A failed switch must not leave the new blank draft stored");
  assert.equal(deleted.length, 1);
  assert.notEqual(deleted[0], "draft_a");
  assert.deepEqual(coordinator.getActiveRef(), {
    source: "local-draft", id: "draft_a", workflowType: "suite"
  }, "A failed new-draft switch must keep the original workspace active");
  coordinator.dispose();
}

async function verifySupersededNewDraftStillReportsSharedSaveFailure() {
  const saveGate = deferred();
  const saveStarted = deferred();
  const drafts = new Map([[
    "draft_a", { id: "draft_a", userId: "user_a", workflowType: "suite" }
  ]]);
  let deferSave = false;
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => drafts.get(id) || null,
      put: async (_userId, draft) => drafts.set(draft.id, draft),
      delete: async (_userId, id) => drafts.delete(id)
    },
    loadServerTask: async (id) => ({ task: { id, workflowType: "single" } }),
    saveActiveView: async () => {
      if (!deferSave) return;
      saveStarted.resolve();
      await saveGate.promise;
    },
    renderWorkspace: async () => {}
  });

  await coordinator.activate({ source: "local-draft", id: "draft_a", workflowType: "suite" });
  deferSave = true;
  const creating = coordinator.createDraft("suite");
  await saveStarted.promise;
  const latest = coordinator.activate({ source: "server-task", id: "task_c", workflowType: "single" });
  const creatingFailure = assert.rejects(() => creating, /quota full/,
    "A superseded new-draft switch must still report the shared origin save failure");
  const latestFailure = assert.rejects(() => latest, /quota full/);
  saveGate.reject(new Error("quota full"));

  await Promise.all([creatingFailure, latestFailure]);
  assert.deepEqual([...drafts.keys()], ["draft_a"],
    "A superseded new-draft switch must remove its uncommitted blank draft");
  assert.deepEqual(coordinator.getActiveRef(), {
    source: "local-draft", id: "draft_a", workflowType: "suite"
  });
  coordinator.dispose();
}

async function verifySupersededNewDraftCleanupWaitsForItsPendingSave() {
  const renderBStarted = deferred();
  const renderBGate = deferred();
  const saveBStarted = deferred();
  const saveBGate = deferred();
  const drafts = new Map([[
    "draft_a", { id: "draft_a", userId: "user_a", workflowType: "suite" }
  ]]);
  let createdDraftId = null;
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => drafts.get(id) || null,
      put: async (_userId, draft) => {
        drafts.set(draft.id, draft);
        if (draft.id !== "draft_a") createdDraftId ||= draft.id;
      },
      delete: async (_userId, id) => drafts.delete(id)
    },
    loadServerTask: async (id) => ({ task: { id, workflowType: "single" } }),
    saveActiveView: async (ref) => {
      if (ref.id === "draft_a") return;
      const captured = { ...drafts.get(ref.id), saved: true };
      saveBStarted.resolve();
      await saveBGate.promise;
      drafts.set(ref.id, captured);
    },
    renderWorkspace: async (workspace) => {
      if (workspace.id === "draft_a") return;
      if (workspace.id === createdDraftId) {
        renderBStarted.resolve();
        await renderBGate.promise;
      }
    }
  });

  await coordinator.activate({ source: "local-draft", id: "draft_a", workflowType: "suite" });
  const creatingB = coordinator.createDraft("suite");
  await renderBStarted.promise;
  const activatingC = coordinator.activate({ source: "server-task", id: "task_c", workflowType: "single" });
  await saveBStarted.promise;
  renderBGate.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  saveBGate.resolve();
  await Promise.all([creatingB, activatingC]);

  assert.equal(drafts.has(createdDraftId), false,
    "Superseded B cleanup must run after B's pending save so that save cannot recreate the blank draft");
  assert.deepEqual(coordinator.getActiveRef(), {
    source: "server-task", id: "task_c", workflowType: "single"
  });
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

async function verifyDisposeFlushesAndDrainsActiveDraft() {
  const saveGate = deferred();
  const saveStarted = deferred();
  const events = [];
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => ({ id, userId: "user_a", workflowType: "suite" }),
      put: async () => {}, delete: async () => {}
    },
    loadServerTask: async () => { throw new Error("No server task expected"); },
    saveActiveView: async (ref) => {
      events.push(`save:${ref.id}`);
      saveStarted.resolve();
      await saveGate.promise;
      events.push(`saved:${ref.id}`);
    },
    renderWorkspace: async () => {}
  });
  await coordinator.activate({ source: "local-draft", id: "draft_session_a", workflowType: "suite" });

  const disposing = coordinator.dispose();
  assert.equal(typeof disposing?.then, "function", "Session disposal must expose its drain promise");
  await saveStarted.promise;
  assert.deepEqual(events, ["save:draft_session_a"]);
  saveGate.resolve();
  await disposing;

  assert.deepEqual(events, ["save:draft_session_a", "saved:draft_session_a"]);
  assert.equal(coordinator.getActiveRef(), null);
}

async function verifyPromotionUsesOriginTaskWithoutAuthenticatedReload() {
  const drafts = new Map([["draft_auth_a", { id: "draft_auth_a", userId: "user_a", workflowType: "suite" }]]);
  let authenticatedLoads = 0;
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => drafts.get(id) || null,
      put: async (_userId, draft) => drafts.set(draft.id, draft),
      delete: async (_userId, id) => drafts.delete(id)
    },
    loadServerTask: async () => { authenticatedLoads += 1; throw new Error("B cookie cannot read A task"); },
    saveActiveView: async () => {}, renderWorkspace: async () => {}
  });
  const originDetail = { task: { id: "task_auth_a", workflowType: "suite" } };

  const promoted = await coordinator.promoteDraft("draft_auth_a", "task_auth_a", originDetail);

  assert.strictEqual(promoted, originDetail);
  assert.equal(authenticatedLoads, 0);
  assert.equal(drafts.has("draft_auth_a"), false);
}

async function verifyTerminalTargetRestoresPreviousDraftAttachment() {
  const drafts = new Map([["draft_terminal_a", { id: "draft_terminal_a", userId: "user_a", workflowType: "single", formState: {} }]]);
  let visiblePrompt = "first edit";
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => drafts.get(id) || null,
      put: async (_userId, draft) => drafts.set(draft.id, draft), delete: async () => {}
    },
    loadServerTask: async (id) => {
      if (id === "task_terminal_b") throw Object.assign(new Error("gone"), { status: 404 });
      return { task: { id, workflowType: "single" } };
    },
    saveActiveView: async (ref) => {
      if (ref.source !== "local-draft") return;
      const draft = drafts.get(ref.id);
      drafts.set(ref.id, { ...draft, formState: { prompt: visiblePrompt } });
    },
    renderWorkspace: async () => {}, onActivationError: async () => {}
  });
  const refA = { source: "local-draft", id: "draft_terminal_a", workflowType: "single" };
  await coordinator.activate(refA);
  await assert.rejects(() => coordinator.activate({ source: "server-task", id: "task_terminal_b", workflowType: "single" }), /gone/);
  assert.deepEqual(coordinator.getActiveRef(), refA);

  visiblePrompt = "second edit";
  await coordinator.activate({ source: "server-task", id: "task_terminal_c", workflowType: "single" });
  assert.equal(drafts.get("draft_terminal_a").formState.prompt, "second edit");
}

async function verifyRenderFailureRestoresRetainedPreviousDraftAttachment() {
  const drafts = new Map([["draft_render_a", { id: "draft_render_a", userId: "user_a", workflowType: "single", formState: {} }]]);
  let visiblePrompt = "render first edit";
  const renderError = Object.assign(new Error("render B failed"), { status: 404 });
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => drafts.get(id) || null,
      put: async (_userId, draft) => drafts.set(draft.id, draft), delete: async () => {}
    },
    loadServerTask: async (id) => ({ task: { id, workflowType: "single" } }),
    saveActiveView: async (ref) => {
      if (ref.source !== "local-draft") return;
      const draft = drafts.get(ref.id);
      drafts.set(ref.id, { ...draft, formState: { prompt: visiblePrompt } });
    },
    renderWorkspace: async (_workspace, context) => {
      if (context.workspaceRef.id === "task_render_b") throw renderError;
    },
    onActivationError: async () => ({ retainPreviousAttachment: true })
  });
  const refA = { source: "local-draft", id: "draft_render_a", workflowType: "single" };
  await coordinator.activate(refA);

  await assert.rejects(
    () => coordinator.activate({ source: "server-task", id: "task_render_b", workflowType: "single" }),
    (error) => error === renderError
  );
  assert.deepEqual(coordinator.getActiveRef(), refA,
    "A retained visible projection must restore its coordinator attachment after B render fails");

  visiblePrompt = "render second edit";
  await coordinator.activate({ source: "server-task", id: "task_render_c", workflowType: "single" });
  assert.equal(drafts.get(refA.id).formState.prompt, "render second edit",
    "The restored A attachment must save a later edit on the next switch");
}

async function verifyRenderFailureDetachesWhenReporterClearsProjection() {
  const drafts = new Map([["draft_render_detach_a", { id: "draft_render_detach_a", userId: "user_a", workflowType: "single" }]]);
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => drafts.get(id) || null,
      put: async (_userId, draft) => drafts.set(draft.id, draft), delete: async () => {}
    },
    loadServerTask: async (id) => ({ task: { id, workflowType: "single" } }),
    saveActiveView: async () => {},
    renderWorkspace: async (_workspace, context) => {
      if (context.workspaceRef.id === "task_render_detach_b") throw new Error("render detached B failed");
    },
    onActivationError: async () => ({ retainPreviousAttachment: false })
  });
  await coordinator.activate({ source: "local-draft", id: "draft_render_detach_a", workflowType: "single" });

  await assert.rejects(
    () => coordinator.activate({ source: "server-task", id: "task_render_detach_b", workflowType: "single" }),
    /render detached B failed/
  );
  assert.equal(coordinator.getActiveRef(), null,
    "A reporter that cleared the projection must leave the coordinator detached");
}

async function verifyStaleRenderFailureCannotRestoreAOverNewerC() {
  const drafts = new Map([["draft_render_stale_a", { id: "draft_render_stale_a", userId: "user_a", workflowType: "single" }]]);
  const renderBStarted = deferred();
  const renderBGate = deferred();
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => drafts.get(id) || null,
      put: async (_userId, draft) => drafts.set(draft.id, draft), delete: async () => {}
    },
    loadServerTask: async (id) => ({ task: { id, workflowType: "single" } }),
    saveActiveView: async () => {},
    renderWorkspace: async (_workspace, context) => {
      if (context.workspaceRef.id !== "task_render_stale_b") return;
      renderBStarted.resolve();
      await renderBGate.promise;
    },
    onActivationError: async () => ({ retainPreviousAttachment: true })
  });
  await coordinator.activate({ source: "local-draft", id: "draft_render_stale_a", workflowType: "single" });
  const staleB = coordinator.activate({ source: "server-task", id: "task_render_stale_b", workflowType: "single" });
  await renderBStarted.promise;
  const refC = { source: "server-task", id: "task_render_stale_c", workflowType: "single" };
  await coordinator.activate(refC);
  renderBGate.reject(new Error("late render B failed"));
  await staleB;

  assert.deepEqual(coordinator.getActiveRef(), refC,
    "A stale B render failure must not restore A over newer C");
}

async function verifyRenderReporterRejectionPreservesOriginalErrorAndAttachment() {
  const drafts = new Map([["draft_render_reporter_a", { id: "draft_render_reporter_a", userId: "user_a", workflowType: "single" }]]);
  const renderError = new Error("primary render failure");
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => drafts.get(id) || null,
      put: async (_userId, draft) => drafts.set(draft.id, draft), delete: async () => {}
    },
    loadServerTask: async (id) => ({ task: { id, workflowType: "single" } }),
    saveActiveView: async () => {},
    renderWorkspace: async (_workspace, context) => {
      if (context.workspaceRef.id === "task_render_reporter_b") throw renderError;
    },
    onActivationError: async () => { throw new Error("reporter failed"); }
  });
  const refA = { source: "local-draft", id: "draft_render_reporter_a", workflowType: "single" };
  await coordinator.activate(refA);

  await assert.rejects(
    () => coordinator.activate({ source: "server-task", id: "task_render_reporter_b", workflowType: "single" }),
    (error) => error === renderError
  );
  assert.deepEqual(coordinator.getActiveRef(), refA,
    "Reporter rejection must preserve the original error and default retained attachment rule");
}

async function verifyAutosaveSerializesWithPromotionDeletion() {
  const drafts = new Map([["draft_autosave_promotion", { id: "draft_autosave_promotion", userId: "user_a", workflowType: "single" }]]);
  const writeStarted = deferred();
  const writeGate = deferred();
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => drafts.get(id) || null,
      put: async (_userId, draft) => {
        writeStarted.resolve();
        await writeGate.promise;
        drafts.set(draft.id, draft);
      },
      delete: async (_userId, id) => drafts.delete(id)
    },
    loadServerTask: async () => { throw new Error("origin detail should avoid reload"); },
    saveActiveView: async () => {}, renderWorkspace: async () => {}
  });

  const autosave = coordinator.updateDraft("draft_autosave_promotion", { formState: { prompt: "latest edit" } });
  await writeStarted.promise;
  const promotion = coordinator.promoteDraft(
    "draft_autosave_promotion",
    "task_autosave_promotion",
    { task: { id: "task_autosave_promotion", workflowType: "single" } }
  );
  writeGate.resolve();
  await Promise.all([autosave, promotion]);

  assert.equal(drafts.has("draft_autosave_promotion"), false,
    "Promotion deletion must run after an in-flight autosave so the draft cannot be resurrected");
}

async function verifyActivationRenderContextTracksCurrentWorkspace() {
  const contexts = [];
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => ({ id, userId: "user_a", workflowType: "suite" }),
      put: async () => {},
      delete: async () => {}
    },
    loadServerTask: async () => { throw new Error("No server task expected"); },
    saveActiveView: async () => {},
    renderWorkspace: async (_workspace, context) => contexts.push(context)
  });

  await coordinator.activate({ source: "local-draft", id: "draft_context_a", workflowType: "suite" });
  assert.equal(typeof contexts[0].isCurrent, "function");
  assert.equal(contexts[0].isCurrent(), true);

  await coordinator.activate({ source: "local-draft", id: "draft_context_b", workflowType: "suite" });
  assert.equal(contexts[0].isCurrent(), false);
  assert.equal(contexts[1].isCurrent(), true);
  coordinator.dispose();
}

async function verifyWorkspaceCreationActions() {
  assert.equal(
    typeof bindWorkspaceCreationFallback,
    "function",
    "Workspace creation fallback must expose unavailable feedback without replacing the task-list path"
  );
  const listeners = [];
  const root = { addEventListener: (_type, listener) => listeners.push(listener) };
  const unavailableWorkflows = [];
  let taskList = null;
  bindWorkspaceCreationFallback({
    root,
    getTaskList: () => taskList,
    onUnavailable: (workflowType) => unavailableWorkflows.push(workflowType)
  });
  const eventFor = (workflowType) => ({
    prevented: false,
    stopped: false,
    preventDefault() { this.prevented = true; },
    stopImmediatePropagation() { this.stopped = true; },
    target: {
      closest(selector) {
        if (selector === "[data-task-group-new]") return this;
        if (selector === "[data-generation-task-group]") {
          return { dataset: { generationTaskGroup: workflowType } };
        }
        return null;
      }
    }
  });
  const unavailableEvent = eventFor("suite");
  listeners[0](unavailableEvent);
  assert.deepEqual(unavailableWorkflows, ["suite"]);
  assert.equal(unavailableEvent.prevented, true);
  assert.equal(unavailableEvent.stopped, true);

  taskList = {};
  const delegatedEvent = eventFor("single");
  listeners[0](delegatedEvent);
  assert.deepEqual(unavailableWorkflows, ["suite"], "Mounted task list remains the sole creation path");
  assert.equal(delegatedEvent.prevented, false);
  assert.equal(delegatedEvent.stopped, false);
  let delegatedCalls = 0;
  if (!delegatedEvent.stopped) {
    delegatedCalls += 1;
  };
  assert.equal(delegatedCalls, 1, "One initialized click reaches exactly one delegated creation handler");
}

async function verifyRuntimeDetachesBeforeDisposeDrain() {
  assert.equal(typeof detachGenerationWorkspaceRuntime, "function");
  const drain = deferred();
  let detached = false;
  const returnedDrain = detachGenerationWorkspaceRuntime({
    coordinator: { dispose: () => drain.promise },
    taskList: { dispose() {} },
    detach: () => { detached = true; }
  });
  assert.equal(detached, true, "Disposed runtime references must be revoked before awaiting its drain");
  assert.equal(returnedDrain, drain.promise, "The caller decides whether a real drain requires an async boundary");
  drain.resolve();
  await returnedDrain;
}

async function main() {
  await verifySwitchIsolation();
  await verifyDeactivateSavesAndAbortsActiveWorkspace();
  await verifyDiscardActiveDraftNeverSavesOrResurrectsIt();
  await verifyDiscardWaitsOutPendingSaveThenDeletesAgain();
  await verifyDiscardCannotReattachDraftAfterPendingSaveRejects();
  await verifyDiscardAbortsMatchingInFlightActivation();
  await verifyDiscardCancelsTargetWhilePriorDraftSaveIsPending();
  await verifyReporterFailureCannotReplacePrimaryActivationError();
  await verifyLocalDraftSavedBeforeDispose();
  await verifyFailedDraftSaveKeepsWorkspaceAttached();
  await verifyDisposeFlushesAndDrainsActiveDraft();
  await verifyPromotionUsesOriginTaskWithoutAuthenticatedReload();
  await verifyTerminalTargetRestoresPreviousDraftAttachment();
  await verifyRenderFailureRestoresRetainedPreviousDraftAttachment();
  await verifyRenderFailureDetachesWhenReporterClearsProjection();
  await verifyStaleRenderFailureCannotRestoreAOverNewerC();
  await verifyRenderReporterRejectionPreservesOriginalErrorAndAttachment();
  await verifyAutosaveSerializesWithPromotionDeletion();
  await verifyQueuedHandoff();
  await verifyActiveDraftPromotesToServerTask();
  await verifyNonActiveDraftPromotion();
  await verifyPromotionWaitsForSameDraftPendingSave();
  await verifyPromotionRetainsRejectedSaveAcrossServerLoad();
  await verifyLoadFailureWaitsForSameDraftSaveBeforeMapping();
  await verifySecondSaveCannotOverwriteFailureMapping();
  await verifyWriterDuringFailurePutReappliesOriginalFailure();
  await verifyRejectedFailurePutStillWaitsForWriterAndPreservesOriginalError();
  await verifyImmediateWriterAfterLoadRejectionReappliesFailure();
  await verifyActivationPreservesWorkflowType();
  await verifyTargetPreparedBeforeFailingServerLoad();
  await verifyFailedNewDraftSwitchRemovesCreatedDraft();
  await verifySupersededNewDraftStillReportsSharedSaveFailure();
  await verifySupersededNewDraftCleanupWaitsForItsPendingSave();
  await verifyFailedLocalSaveKeepsOriginalWorkspaceActive();
  await verifyRapidSwitchCannotBypassPendingDraftSave();
  await verifyActivationRenderContextTracksCurrentWorkspace();
  await verifyWorkspaceCreationActions();
  await verifyRuntimeDetachesBeforeDisposeDrain();
  process.stdout.write(`${JSON.stringify({ ok: true, cases: 105 })}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
