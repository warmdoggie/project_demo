const assert = require("assert/strict");
const fs = require("fs");
const path = require("path");
const {
  createLatestRefreshController,
  deleteWorkspaceEntry,
  groupWorkspaceEntries,
  mergeWorkspaceEntries,
  mountWorkspaceTaskList,
  visibleGroupEntries
} = require("../../workspaceTaskList");
const {
  createGenerationActivationErrorReporter,
  createLatestOperationEpoch,
  createGenerationWorkspaceRuntime,
  createGenerationWorkspaceFacade,
  dispatchGenerationWorkspace,
  isTerminalServerTaskLoadError,
  startNewGenerationWorkflow
} = require("../../app");
const lifecycle = require("../../generationLifecycle");
const { createWorkspaceCoordinator } = require("../../workspaceCoordinator");

const projectRoot = path.join(__dirname, "..", "..");
const entries = mergeWorkspaceEntries({
  drafts: [{
    id: "draft_a", title: "Same title", workflowType: "suite", status: "draft",
    updatedAt: "2026-08-07T01:00:00.000Z"
  }],
  tasks: [{
    id: "task_b", title: "Same title", workflowType: "single", state: "generating",
    updatedAt: "2026-08-07T02:00:00.000Z", progress: 40
  }],
  unreadTaskIds: new Set(["task_b"])
});

assert.equal(entries.length, 2, "entries with the same title must remain isolated");
assert.deepEqual(entries.map((entry) => entry.id), ["task_b", "draft_a"]);
assert.equal(entries[0].source, "server-task");
assert.equal(entries[0].unread, true);
assert.equal(mergeWorkspaceEntries({ tasks: [{ id: "owned", workflowType: "single", ownerUserId: "user_a" }] })[0].ownerUserId, "user_a");
assert.equal(entries[1].source, "local-draft");
assert.equal(entries[1].state, "draft");
assert.equal(mergeWorkspaceEntries({
  tasks: [{ id: "task_partial", title: "Partial", workflowType: "suite", state: "partial_completed", progress: 33 }]
})[0].state, "partial_completed");
assert.equal(lifecycle.isTaskSummaryTerminal("completed"), true);
assert.equal(lifecycle.isTaskSummaryTerminal("waiting_review"), true);
assert.equal(lifecycle.isTaskSummaryTerminal("generating"), false);

const grouped = groupWorkspaceEntries([
  { id: "suite_old", workflowType: "suite", updatedAt: "2026-08-01T01:00:00Z" },
  { id: "precision_new", workflowType: "precision", updatedAt: "2026-08-01T03:00:00Z" },
  { id: "suite_new", workflowType: "suite", updatedAt: "2026-08-01T02:00:00Z" },
  { id: "sku_old", workflowType: "sku_image", updatedAt: "2026-08-01T03:30:00Z" },
  { id: "sku_new", workflowType: "sku_image", updatedAt: "2026-08-01T04:00:00Z" }
]);
assert.equal(grouped.suite.count, 2);
assert.equal(grouped.suite.latest.id, "suite_new");
assert.deepEqual(grouped.suite.entries.map((entry) => entry.id), ["suite_new", "suite_old"]);
assert.equal(grouped.single.count, 0);
assert.equal(grouped.single.latest, null);
assert.equal(grouped.precision.latest.id, "precision_new");
assert.equal(grouped.sku_image.count, 2);
assert.equal(grouped.sku_image.latest.id, "sku_new");
assert.deepEqual(grouped.sku_image.entries.map((entry) => entry.id), ["sku_new", "sku_old"]);
assert.deepEqual(visibleGroupEntries(grouped.sku_image, false).map((entry) => entry.id), ["sku_new"]);
assert.deepEqual(visibleGroupEntries(grouped.suite, false).map((entry) => entry.id), ["suite_new"]);
assert.deepEqual(visibleGroupEntries(grouped.suite, true).map((entry) => entry.id), ["suite_new", "suite_old"]);
assert.deepEqual(visibleGroupEntries(grouped.single, false), []);

let dispatchedPrecision = null;
const precisionWorkspace = { task: { id: "precision_task", workflowType: "precision" } };
const precisionContext = { workspaceRef: { source: "server-task", id: "precision_task" } };
dispatchGenerationWorkspace(precisionWorkspace, precisionContext, {
  precision: (workspace, context) => { dispatchedPrecision = { workspace, context }; }
});
assert.deepEqual(dispatchedPrecision, { workspace: precisionWorkspace, context: precisionContext });

async function verifyNewSkuWaitsForWorkspaceDeactivation() {
  const newWorkflowEffects = [];
  await startNewGenerationWorkflow("sku_image", {
    clearActive: async () => newWorkflowEffects.push("clear"),
    createDraft: (workflowType) => newWorkflowEffects.push(`draft:${workflowType}`),
    resetPrecision: () => newWorkflowEffects.push("precision"),
    resetSku: () => newWorkflowEffects.push("sku"),
    showView: (view) => newWorkflowEffects.push(`view:${view}`)
  });
  assert.deepEqual(newWorkflowEffects, ["clear", "sku", "view:skuImage"]);
}

async function verifyPromotionKeepsAnotherDraftActive() {
  let activeRef = { source: "local-draft", id: "draft_b" };
  const promoted = [];
  let refreshCount = 0;
  const workspace = createGenerationWorkspaceFacade({
    getActiveWorkspaceRef: () => activeRef,
    setActiveWorkspaceRef: (nextRef) => { activeRef = nextRef; },
    getCoordinator: () => ({
      promoteDraft: async (draftId, taskId) => {
        promoted.push([draftId, taskId]);
        return { task: { id: taskId } };
      }
    }),
    refresh: async () => { refreshCount += 1; }
  });

  const nonActive = await workspace.promoteDraft({ source: "local-draft", id: "draft_a" }, "task_a");
  assert.deepEqual(promoted, [["draft_a", "task_a"]]);
  assert.deepEqual(activeRef, { source: "local-draft", id: "draft_b" });
  assert.deepEqual(nonActive.workspaceRef, { source: "server-task", id: "task_a" });

  const active = await workspace.promoteDraft({ source: "local-draft", id: "draft_b" }, "task_b");
  assert.deepEqual(active.workspaceRef, { source: "server-task", id: "task_b" });
  assert.deepEqual(activeRef, { source: "server-task", id: "task_b" });

  activeRef = { source: "local-draft", id: "draft_c" };
  await workspace.markQueued("task_c");
  assert.deepEqual(promoted, [["draft_a", "task_a"], ["draft_b", "task_b"], ["draft_c", "task_c"]]);
  assert.deepEqual(activeRef, { source: "server-task", id: "task_c" });
  assert.equal(refreshCount, 3);
}

async function verifyPromotionIdentitySurvivesRefreshFailure() {
  let activeRef = { source: "local-draft", id: "draft_b" };
  const promoted = [];
  const workspace = createGenerationWorkspaceFacade({
    getActiveWorkspaceRef: () => activeRef,
    setActiveWorkspaceRef: (nextRef) => { activeRef = nextRef; },
    getCoordinator: () => ({
      promoteDraft: async (draftId, taskId) => {
        promoted.push([draftId, taskId]);
        return { task: { id: taskId } };
      }
    }),
    refresh: async () => { throw new Error("task list refresh unavailable"); }
  });

  const nonActive = await workspace.promoteDraft({ source: "local-draft", id: "draft_a" }, "task_a");
  assert.deepEqual(nonActive.workspaceRef, { source: "server-task", id: "task_a" });
  assert.equal(nonActive.syncError.message, "task list refresh unavailable");
  assert.deepEqual(activeRef, { source: "local-draft", id: "draft_b" });

  const active = await workspace.promoteDraft({ source: "local-draft", id: "draft_b" }, "task_b");
  assert.deepEqual(active.workspaceRef, { source: "server-task", id: "task_b" });
  assert.equal(active.syncError.message, "task list refresh unavailable");
  assert.deepEqual(activeRef, { source: "server-task", id: "task_b" });

  activeRef = { source: "local-draft", id: "draft_c" };
  const compatible = await workspace.markQueued("task_c");
  assert.deepEqual(compatible.workspaceRef, { source: "server-task", id: "task_c" });
  assert.equal(compatible.syncError.message, "task list refresh unavailable");
  assert.deepEqual(activeRef, { source: "server-task", id: "task_c" });
  assert.deepEqual(promoted, [["draft_a", "task_a"], ["draft_b", "task_b"], ["draft_c", "task_c"]]);
}

async function verifyPromotedActiveTaskRetainsProjectionIdentity() {
  let activeRef = { source: "local-draft", id: "draft_a", workflowType: "single" };
  const projectionEffects = [];
  const workspace = createGenerationWorkspaceFacade({
    getActiveWorkspaceRef: () => activeRef,
    setActiveWorkspaceRef: (nextRef) => { activeRef = nextRef; },
    getCoordinator: () => ({
      promoteDraft: async (_draftId, taskId) => ({ task: { id: taskId, workflowType: "single" } })
    }),
    refresh: async () => {}
  });
  await workspace.promoteDraft({ ...activeRef }, "task_a");
  assert.deepEqual(activeRef, { source: "server-task", id: "task_a", workflowType: "single" },
    "Promotion must preserve the authoritative workflow type on the active server ref");

  const targetB = { source: "server-task", id: "task_b", workflowType: "single" };
  const reportActivationError = createGenerationActivationErrorReporter({
    workspaceRoot: {
      FrameSingleWorkspace: { resetSingleTask: () => projectionEffects.push("single:reset") }
    },
    getTaskList: () => ({ refresh: async () => {} }),
    getActiveWorkspaceRef: () => activeRef,
    getActivatingWorkspaceRef: () => targetB,
    setActiveWorkspaceRef: (nextRef) => { activeRef = nextRef; }
  });
  await reportActivationError(Object.assign(new Error("task B removed"), { status: 404 }), targetB);
  assert.deepEqual(projectionEffects, [],
    "Terminal B must not reset the visible projection owned by promoted task A");
  assert.deepEqual(activeRef, { source: "server-task", id: "task_a", workflowType: "single" });
}

async function verifyTerminalActivationEvictionAndTransientRetention() {
  const cached = new Set(["server-task:task_gone", "server-task:task_retry"]);
  const views = [];
  const loadErrors = [];
  const projectionEffects = [];
  let activeRef = { source: "server-task", id: "task_gone", workflowType: "suite" };
  let refreshCount = 0;
  const reportActivationError = createGenerationActivationErrorReporter({
    workspaceRoot: {
      TemuPromptOptimization: {
        async evictWorkspace(ref) { cached.delete(`${ref.source}:${ref.id}`); },
        async setWorkspaceLoadError(ref, error) { loadErrors.push({ ref, error }); }
      },
      FrameSingleWorkspace: { resetSingleTask() { projectionEffects.push("single:reset"); } },
      PrecisionWorkspace: { reset() { projectionEffects.push("precision:reset"); } },
      FrameSkuImageWorkspace: { newTask() { projectionEffects.push("sku:new"); } }
    },
    getTaskList: () => ({
      async refresh() {
        refreshCount += 1;
        throw new Error("sidebar unavailable");
      }
    }),
    getActiveWorkspaceRef: () => activeRef,
    setActiveWorkspaceRef: (ref) => { activeRef = ref; },
    showView: (view) => views.push(view),
    showMessage: () => {}
  });
  const missing = Object.assign(new Error("task was removed"), { status: 404, code: "NOT_FOUND" });
  const evicted = await reportActivationError(missing, activeRef);
  assert.equal(evicted.evicted, true);
  assert.equal(cached.has("server-task:task_gone"), false, "A 404 activation must evict the cached task");
  assert.equal(activeRef, null, "Evicting the active task must clear its global active projection");
  assert.equal(refreshCount, 1, "Terminal eviction attempts a best-effort sidebar refresh");

  activeRef = { source: "server-task", id: "task_retry", workflowType: "suite" };
  const transient = Object.assign(new Error("network unavailable"), { status: 503, code: "UPSTREAM_UNAVAILABLE" });
  const retained = await reportActivationError(transient, activeRef);
  assert.equal(retained.evicted, false);
  assert.equal(cached.has("server-task:task_retry"), true, "Transient activation errors retain cached tasks for retry");
  assert.deepEqual(activeRef, { source: "server-task", id: "task_retry", workflowType: "suite" });
  assert.equal(loadErrors.length, 1, "Transient suite errors must reach the production load-error fallback");
  assert.equal(loadErrors[0].error, transient);

  const terminalWorkflows = [
    ["single", "single:reset"],
    ["precision", "precision:reset"],
    ["sku_image", "sku:new"]
  ];
  for (const [workflowType, expectedEffect] of terminalWorkflows) {
    activeRef = { source: "server-task", id: `task_${workflowType}`, workflowType };
    const terminal = Object.assign(new Error(`${workflowType} removed`), { status: 404, code: "NOT_FOUND" });
    const result = await reportActivationError(terminal, activeRef);
    assert.equal(result.evicted, true);
    assert.equal(projectionEffects.at(-1), expectedEffect, `Terminal ${workflowType} must clear its visible projection`);
    assert.equal(activeRef, null);
  }
  assert.deepEqual(projectionEffects, ["single:reset", "precision:reset", "sku:new"]);
  assert.equal(refreshCount, 4);
  assert.deepEqual(views, ["request", "promptOptimization"],
    "Terminal suite eviction leaves the editor while transient errors retain it for retry");
  assert.equal(isTerminalServerTaskLoadError(Object.assign(new Error(), { status: 403 })), true);
  assert.equal(isTerminalServerTaskLoadError(Object.assign(new Error(), { code: "FORBIDDEN" })), true);
  assert.equal(
    isTerminalServerTaskLoadError(Object.assign(new Error(), { status: 401, code: "UNAUTHORIZED" })),
    false,
    "Session failures must not be mistaken for task eviction"
  );
}

async function verifyTerminalCleanupCannotEraseNewerActivation() {
  const cleanupStarted = deferred();
  const cleanupGate = deferred();
  let cleanupError = null;
  let waitForCleanup = false;
  let cleanupCount = 0;
  let refreshCount = 0;
  let activeRef = { source: "server-task", id: "task_a", workflowType: "single" };
  let activatingRef = { source: "server-task", id: "task_b", workflowType: "single" };
  const reportActivationError = createGenerationActivationErrorReporter({
    workspaceRoot: {
      FrameSingleWorkspace: {
        async resetSingleTask() {
          cleanupCount += 1;
          cleanupStarted.resolve();
          if (waitForCleanup) await cleanupGate.promise;
          if (cleanupError) throw cleanupError;
        }
      }
    },
    getTaskList: () => ({ refresh: async () => { refreshCount += 1; } }),
    getActiveWorkspaceRef: () => activeRef,
    getActivatingWorkspaceRef: () => activatingRef,
    setActiveWorkspaceRef: (ref) => { activeRef = ref; }
  });
  const targetB = { source: "server-task", id: "task_b", workflowType: "single" };
  const terminalB = Object.assign(new Error("task B removed"), { status: 404 });
  const inactiveResultB = await reportActivationError(terminalB, targetB);
  assert.equal(inactiveResultB.evicted, true);
  assert.deepEqual(activeRef, { source: "server-task", id: "task_a", workflowType: "single" },
    "Terminal activation failure for B must preserve the valid active projection A");
  assert.equal(cleanupCount, 0, "An inactive failed target must not reset the active workflow projection");
  assert.equal(refreshCount, 1);

  waitForCleanup = true;
  activeRef = targetB;
  activatingRef = targetB;
  const reportingB = reportActivationError(Object.assign(new Error("active task B removed"), { status: 404 }), targetB);
  await cleanupStarted.promise;
  activeRef = { source: "server-task", id: "task_c", workflowType: "single" };
  activatingRef = null;
  cleanupGate.resolve();
  const resultB = await reportingB;

  assert.equal(resultB.evicted, true);
  assert.deepEqual(activeRef, { source: "server-task", id: "task_c", workflowType: "single" },
    "Terminal cleanup for B must not erase a newer successful activation C");
  assert.equal(cleanupCount, 1);
  assert.equal(refreshCount, 2);

  waitForCleanup = false;
  cleanupError = new Error("projection cleanup failed");
  activeRef = { source: "server-task", id: "task_a2", workflowType: "single" };
  activatingRef = { source: "server-task", id: "task_b2", workflowType: "single" };
  const targetB2 = { source: "server-task", id: "task_b2", workflowType: "single" };
  const terminalB2 = Object.assign(new Error("task B2 removed"), { status: 403 });
  const resultB2 = await reportActivationError(terminalB2, targetB2);
  assert.equal(resultB2.evicted, true, "Terminal inactive cleanup must preserve the terminal activation result");
  assert.deepEqual(activeRef, { source: "server-task", id: "task_a2", workflowType: "single" },
    "Terminal failure for inactive B2 must preserve active A2");
  assert.equal(refreshCount, 3, "Inactive terminal cleanup must not skip sidebar synchronization");
}

async function verifyProductionRuntimeInstallsOneActivationReporter() {
  const reporterCalls = [];
  const reporter = async (error, ref) => { reporterCalls.push({ error, ref }); };
  let capturedReporterOptions = null;
  let coordinatorOptions = null;
  let taskListOptions = null;
  const activatingRef = { source: "server-task", id: "task_loading", workflowType: "single" };
  const coordinator = { activate() {}, getActivatingRef: () => activatingRef };
  const taskList = { start() {} };
  const runtime = createGenerationWorkspaceRuntime({
    createActivationReporter(options) {
      capturedReporterOptions = options;
      return reporter;
    },
    reporterOptions: { workspaceRoot: { name: "production-root" } },
    createCoordinator(options) {
      coordinatorOptions = options;
      return coordinator;
    },
    coordinatorOptions: { currentUserId: "user_a" },
    mountTaskList(options) {
      taskListOptions = options;
      return taskList;
    },
    taskListOptions: { userId: "user_a" }
  });

  assert.deepEqual(capturedReporterOptions.workspaceRoot, { name: "production-root" });
  assert.equal(typeof capturedReporterOptions.getActivatingWorkspaceRef, "function");
  assert.strictEqual(capturedReporterOptions.getActivatingWorkspaceRef(), activatingRef,
    "Runtime assembly must connect the production reporter to the coordinator activation attempt");
  assert.strictEqual(runtime.coordinator, coordinator);
  assert.strictEqual(runtime.taskList, taskList);
  assert.strictEqual(coordinatorOptions.onActivationError, reporter);
  assert.strictEqual(taskListOptions.onActivationError, reporter);
  assert.strictEqual(taskListOptions.coordinator, coordinator);
  const error = new Error("activation failed");
  const ref = { source: "server-task", id: "task_a", workflowType: "suite" };
  await coordinatorOptions.onActivationError(error, ref);
  await taskListOptions.onActivationError(error, ref);
  assert.deepEqual(reporterCalls, [{ error, ref }, { error, ref }]);
}

async function verifyRuntimeReporterRejectionPreservesPrimaryError() {
  const primaryError = new Error("runtime activation failed");
  const reported = [];
  const runtime = createGenerationWorkspaceRuntime({
    createActivationReporter: () => async (error, ref) => {
      reported.push({ error, ref });
      throw new Error("runtime reporter unavailable");
    },
    createCoordinator: (options) => createWorkspaceCoordinator(options),
    coordinatorOptions: {
      currentUserId: "user_a",
      draftStore: { get: async () => null, put: async () => {}, delete: async () => {} },
      saveActiveView: async () => {},
      loadServerTask: async () => { throw primaryError; },
      renderWorkspace: async () => {}
    },
    mountTaskList: () => ({ dispose() {} }),
    taskListOptions: {}
  });
  const target = { source: "server-task", id: "task_runtime_reporter", workflowType: "suite" };

  await assert.rejects(() => runtime.coordinator.activate(target), (error) => error === primaryError,
    "The real runtime coordinator must preserve the primary activation error");
  assert.deepEqual(reported, [{ error: primaryError, ref: target }]);
  runtime.coordinator.dispose();
}

async function verifySidebarActivationPreservesWorkflowType() {
  let activatedRef = null;
  let clickListener = null;
  const originalDocument = global.document;
  global.document = {
    querySelector: () => null,
    createElement: () => ({ dataset: {}, append: () => {}, setAttribute: () => {} })
  };
  try {
    const root = {
      querySelector: () => ({ replaceChildren: () => {} }),
      addEventListener: (_event, listener) => { clickListener = listener; },
      removeEventListener: () => {}
    };
    const controller = mountWorkspaceTaskList({
      root,
      userId: "user_a",
      draftStore: { list: async () => [] },
      fetchSummaries: async () => ({ tasks: [] }),
      coordinator: { activate: (workspaceRef) => { activatedRef = workspaceRef; } }
    });
    controller.start();
    await controller.refresh();
    const entry = {
      dataset: { workspaceSource: "server-task", workspaceId: "task_a", workflowType: "suite" }
    };
    clickListener({
      preventDefault: () => {},
      stopPropagation: () => {},
      target: {
        closest: (selector) => selector === "[data-workspace-source][data-workspace-id]" ? entry : null
      }
    });
    assert.deepEqual(activatedRef, {
      source: "server-task",
      id: "task_a",
      workflowType: "suite"
    });
    controller.dispose();
  } finally {
    global.document = originalDocument;
  }
}

async function verifySidebarHandlesRejectedActivation() {
  let clickListener = null;
  let controller = null;
  const errors = [];
  let unhandledRejection = null;
  const primaryError = new Error("activation failed");
  const originalDocument = global.document;
  const captureUnhandled = (error) => { unhandledRejection = error; };
  process.on("unhandledRejection", captureUnhandled);
  global.document = {
    querySelector: () => null,
    createElement: () => ({ dataset: {}, append: () => {}, setAttribute: () => {} })
  };
  try {
    const root = {
      querySelector: () => ({ replaceChildren: () => {} }),
      addEventListener: (_event, listener) => { clickListener = listener; },
      removeEventListener: () => {}
    };
    controller = mountWorkspaceTaskList({
      root,
      userId: "user_a",
      draftStore: { list: async () => [] },
      fetchSummaries: async () => ({ tasks: [] }),
      coordinator: { activate: async () => { throw primaryError; } },
      onActivationError: async (error, ref) => {
        errors.push({ error, ref });
        throw new Error("entry error reporter unavailable");
      }
    });
    controller.start();
    await controller.refresh();
    const entry = {
      dataset: { workspaceSource: "server-task", workspaceId: "task_a", workflowType: "suite" }
    };
    clickListener({
      preventDefault: () => {}, stopPropagation: () => {},
      target: { closest: (selector) => selector === "[data-workspace-source][data-workspace-id]" ? entry : null }
    });
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(errors, [{
      error: primaryError,
      ref: { source: "server-task", id: "task_a", workflowType: "suite" }
    }]);
    assert.equal(errors[0].error.message, "activation failed", "The reporter must receive the primary activation error");
    assert.equal(unhandledRejection, null,
      "A rejecting entry activation reporter must not create an unhandled rejection");
  } finally {
    controller?.dispose();
    process.off("unhandledRejection", captureUnhandled);
    global.document = originalDocument;
  }
}

async function verifySidebarHandlesRejectedWorkflowCreation() {
  let clickListener = null;
  let controller = null;
  const errors = [];
  let unhandledRejection = null;
  const activeRef = { source: "local-draft", id: "draft_a", workflowType: "suite" };
  const originalDocument = global.document;
  const captureUnhandled = (error) => { unhandledRejection = error; };
  process.on("unhandledRejection", captureUnhandled);
  global.document = {
    querySelector: () => null,
    createElement: () => ({ dataset: {}, append: () => {}, setAttribute: () => {} })
  };
  try {
    const root = {
      querySelector: () => ({ replaceChildren: () => {} }),
      addEventListener: (_event, listener) => { clickListener = listener; },
      removeEventListener: () => {}
    };
    controller = mountWorkspaceTaskList({
      root,
      userId: "user_a",
      draftStore: { list: async () => [] },
      fetchSummaries: async () => ({ tasks: [] }),
      coordinator: { activate: async () => {} },
      getActiveWorkspaceRef: () => activeRef,
      createWorkflow: async () => { throw new Error("new suite failed"); },
      onActivationError: async (error, ref) => {
        errors.push({ message: error.message, ref });
        throw new Error("error channel unavailable");
      }
    });
    controller.start();
    await controller.refresh();
    const group = { dataset: { generationTaskGroup: "suite" } };
    clickListener({
      preventDefault: () => {}, stopPropagation: () => {},
      target: {
        closest: (selector) => {
          if (selector === "[data-generation-task-group]") return group;
          if (selector === "[data-task-group-new]") return {};
          return null;
        }
      }
    });
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(errors, [{ message: "new suite failed", ref: activeRef }],
      "A rejected new-workflow click must report through the existing activation error channel");
    assert.equal(unhandledRejection, null,
      "A rejected activation error channel must not turn a handled new-workflow failure into an unhandled rejection");
  } finally {
    controller?.dispose();
    process.off("unhandledRejection", captureUnhandled);
    global.document = originalDocument;
  }
}

const html = fs.readFileSync(path.join(projectRoot, "index.html"), "utf8");
const styles = fs.readFileSync(path.join(projectRoot, "styles.css"), "utf8");
const app = fs.readFileSync(path.join(projectRoot, "app.js"), "utf8");
function generationInitializationUsesRuntime(source) {
  const initializationStart = source.indexOf("async function initializeGenerationWorkspace(");
  const initializationEnd = source.indexOf("window.FrameGenerationWorkspace =", initializationStart);
  if (initializationStart < 0 || initializationEnd < 0) return false;
  return source.slice(initializationStart, initializationEnd)
    .includes("const runtime = createGenerationWorkspaceRuntime({");
}
const appWithoutRuntimeInvocation = app.replace(
  "const runtime = createGenerationWorkspaceRuntime({",
  "const runtime = removedGenerationWorkspaceRuntime({"
);
assert(
  app.includes("workspaceRoot: window"),
  "Production activation reporting must pass the real workspace root into tested dependency assembly"
);
assert(
  generationInitializationUsesRuntime(app),
  "Generation workspace initialization must use the behavior-tested runtime assembly"
);
assert(app.includes("generationWorkspaceSessionEpoch.isCurrent(sessionToken)"),
  "Generation initialization publishes only the latest auth session");
assert(app.includes("const draftStore = window.FrameWorkspaceDraftStore.create({ indexedDB })"),
  "Generation runtime callbacks capture their own session draft store");
assert.equal(
  generationInitializationUsesRuntime(appWithoutRuntimeInvocation),
  false,
  "Deleting only the production runtime invocation must fail initialization coverage"
);
const suitePromptWorkspace = fs.readFileSync(path.join(projectRoot, "promptOptimizationWorkspace.js"), "utf8");
assert(
  suitePromptWorkspace.includes("operation.promoteDraft(operation.workspaceRef, task.id, { task })"),
  "Suite planning promotes its captured origin through a session-bound handle"
);
assert.equal(
  suitePromptWorkspace.includes("FrameGenerationWorkspace?.markQueued"),
  false,
  "Suite operations leave the active-ref markQueued compatibility API to non-suite callers"
);
const prepareWorkspaceSection = app.slice(
  app.indexOf("prepareWorkspace: async (workspaceRef, context)"),
  app.indexOf("renderWorkspace: async", app.indexOf("prepareWorkspace: async (workspaceRef, context)"))
);
assert(
  prepareWorkspaceSection.indexOf('if (workspaceRef.workflowType === "suite")')
    < prepareWorkspaceSection.indexOf("generationActiveWorkspaceRef = workspaceRef"),
  "Only suites move the active UI reference during target preparation"
);
assert(html.includes('id="generationTaskSidebar"'));
assert(html.includes('id="newSuiteTask"'));
assert(html.includes('id="newSingleTask"'));
assert(html.includes('id="newSkuImageTask"'));
assert(html.includes('id="newPrecisionTask"'));
for (const workflow of ["suite", "single", "sku_image", "precision"]) {
  assert(html.includes(`data-generation-task-group="${workflow}"`));
  assert(html.includes(`data-task-workflow="${workflow}"`));
}
assert(html.indexOf('data-generation-task-group="single"') < html.indexOf('data-generation-task-group="sku_image"'));
assert(html.indexOf('data-generation-task-group="sku_image"') < html.indexOf('data-generation-task-group="precision"'));
assert(html.includes('id="generationTaskDeleteDialog"'));
assert(html.includes("data-confirm-task-delete"));
assert(html.includes("data-task-delete-title"));
assert(html.includes("data-task-delete-message"));
assert(app.includes('/sidebar-removal`, { method: "POST" }'));
assert.equal(
  /api\/tasks\/\$\{encodeURIComponent\(taskId\)\}`[^\n]*method: "DELETE"/.test(app),
  false,
  "Sidebar tasks must not use destructive DELETE"
);
assert(html.includes("暂停并从侧栏移除？"));
assert(html.includes("未开始的图片将取消；正在生成的图片可能继续完成并保留到保存历史。"));
assert(html.includes("暂停并移除"));
assert.equal(html.includes('class="generation-task-actions"'), false);
assert(styles.includes('.generation-task-entry[data-state="generating"]'));
assert(styles.includes(".generation-task-unread"));
assert(app.includes("intervalMs: 3000"));
assert(app.includes("disposeGenerationWorkspace"));
assert(require("../../workspaceTaskList").STATUS_LABELS.partial_completed === "部分完成");
const promptWorkspace = fs.readFileSync(path.join(projectRoot, "promptOptimizationWorkspace.js"), "utf8");
assert(promptWorkspace.includes("createPromptOptimizationWorkspaceState"));
assert(promptWorkspace.includes("captureDraft"));
assert(promptWorkspace.includes("restoreDraft"));
assert(promptWorkspace.includes("openServerTask"));
assert(promptWorkspace.includes("disposeActiveTask"));
assert(!app.includes("currentSuiteGeneration"));
assert(!app.includes("suiteTaskPollController"));
assert(app.includes("captureSingleDraft"));
assert(app.includes("restoreSingleDraft"));
assert(app.includes("openSingleServerTask"));
assert(app.includes("disposeSingleTask"));
assert(!app.includes("currentSingleGeneration"));

async function verifyPartialProgressRendering() {
  const renderedStatuses = [];
  const originalDocument = global.document;
  global.document = {
    createDocumentFragment: () => ({ append: () => {} }),
    createElement: (tag) => {
      const element = {
        dataset: {},
        append: (...children) => {
          if (tag === "button") renderedStatuses.push(children[1]?.textContent);
        },
        setAttribute: () => {}
      };
      return element;
    }
  };
  try {
    const controller = mountWorkspaceTaskList({
      root: {
        querySelector: () => ({ replaceChildren: () => {} }),
        addEventListener: () => {},
        removeEventListener: () => {},
        contains: () => true
      },
      userId: "user_a",
      draftStore: { list: async () => [] },
      fetchSummaries: async () => ({
        tasks: [{ id: "task_partial", title: "Partial", workflowType: "suite", state: "partial_completed", progress: 33 }]
      }),
      coordinator: { activate: () => {} }
    });
    await controller.refresh();
    assert.match(renderedStatuses[0], /33%/, "A partially completed task should show its exact progress");
  } finally {
    global.document = originalDocument;
  }
}

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

async function verifyDisposedRefreshCannotRender() {
  const drafts = deferred();
  const summaries = deferred();
  let renderCount = 0;
  const listElement = { replaceChildren: () => { renderCount += 1; } };
  const root = {
    querySelector: () => listElement,
    addEventListener: () => {},
    removeEventListener: () => {},
    contains: () => true
  };
  const originalDocument = global.document;
  global.document = {
    createDocumentFragment: () => ({ append: () => {} }),
    createElement: () => ({ dataset: {}, append: () => {}, setAttribute: () => {} })
  };
  try {
    const controller = mountWorkspaceTaskList({
      root,
      userId: "user_a",
      draftStore: { list: () => drafts.promise },
      fetchSummaries: () => summaries.promise,
      coordinator: { activate: () => {} }
    });
    const refresh = controller.refresh();
    controller.dispose();
    assert.equal(renderCount, 1, "disposing a user task list must clear stale sidebar entry markup immediately");
    drafts.resolve([]);
    summaries.resolve({ tasks: [] });
    await refresh;
    assert.equal(renderCount, 1, "a disposed user session must ignore its late summary response");
  } finally {
    global.document = originalDocument;
  }
}

async function verifyNewestRefreshWins() {
  const first = deferred();
  const second = deferred();
  const applied = [];
  let calls = 0;
  const controller = createLatestRefreshController({
    load: () => (++calls === 1 ? first.promise : second.promise),
    apply: (value) => applied.push(value)
  });
  const oldRefresh = controller.refresh();
  const newRefresh = controller.refresh();
  first.resolve("old");
  await Promise.resolve();
  second.resolve("new");
  await Promise.all([oldRefresh, newRefresh]);
  assert.deepEqual(applied, ["new"], "a stale poll cannot restore a deleted task");
}

async function verifyDeleteSuccessSurvivesRefreshFailure() {
  const effects = [];
  const result = await deleteWorkspaceEntry({
    remove: async () => effects.push("removed"),
    commit: async () => effects.push("committed"),
    discard: async () => effects.push("discarded"),
    onDeleted: async () => effects.push("cleaned"),
    refresh: async () => { throw new Error("refresh unavailable"); }
  });
  assert.deepEqual(effects, ["removed", "committed", "discarded", "cleaned"],
    "Deletion must invalidate coordinator identity before clearing the visible workflow");
  assert.equal(result.deleted, true);
  assert.equal(result.syncError.message, "refresh unavailable");
}

async function verifyCapturedPromotionHandleStaysInOriginSession() {
  let activeRef = { source: "local-draft", id: "draft_a", workflowType: "suite" };
  let currentUser = { id: "user_a" };
  const calls = [];
  let refreshCount = 0;
  let coordinator = {
    async promoteDraft(draftId, taskId) {
      calls.push(["a", draftId, taskId]);
      return { task: { id: taskId, workflowType: "suite" } };
    }
  };
  const workspace = createGenerationWorkspaceFacade({
    getActiveWorkspaceRef: () => activeRef,
    setActiveWorkspaceRef: (nextRef) => { activeRef = nextRef; },
    getDraftStore: () => null,
    getCoordinator: () => coordinator,
    getCurrentUser: () => currentUser,
    refresh: async () => { refreshCount += 1; }
  });
  const promoteFromA = workspace.capturePromotionHandle();
  coordinator = {
    async promoteDraft(draftId, taskId) {
      calls.push(["b", draftId, taskId]);
      return { task: { id: taskId, workflowType: "suite" } };
    }
  };
  currentUser = { id: "user_b" };
  activeRef = { source: "local-draft", id: "draft_b", workflowType: "suite" };

  const result = await promoteFromA({ source: "local-draft", id: "draft_a", workflowType: "suite" }, "task_a");

  assert.deepEqual(calls, [["a", "draft_a", "task_a"]]);
  assert.deepEqual(activeRef, { source: "local-draft", id: "draft_b", workflowType: "suite" });
  assert.equal(refreshCount, 0);
  assert.equal(result.sessionExpired, true);
}

async function verifyCapturedDraftHandleNeverMutatesNewSession() {
  let activeRef = { source: "local-draft", id: "draft_a", workflowType: "single" };
  let currentUser = { id: "user_a" };
  const storeAMap = new Map([["draft_a", { id: "draft_a", userId: "user_a", workflowType: "single" }]]);
  let draftStore = storeAMap;
  let coordinator = {
    promoteDraft: async (_draftId, taskId) => ({ task: { id: taskId, workflowType: "single" } }),
    updateDraft: async (draftId, changes) => {
      const draft = storeAMap.get(draftId);
      const updated = { ...draft, ...changes };
      storeAMap.set(draftId, updated);
      return updated;
    }
  };
  const storeA = {
    get: async (_userId, id) => storeAMap.get(id),
    put: async (_userId, draft) => storeAMap.set(draft.id, draft)
  };
  const workspace = createGenerationWorkspaceFacade({
    getActiveWorkspaceRef: () => activeRef,
    setActiveWorkspaceRef: (ref) => { activeRef = ref; },
    getDraftStore: () => storeA,
    getCoordinator: () => coordinator,
    getCurrentUser: () => currentUser,
    refresh: async () => {}
  });
  const handleA = workspace.captureDraftHandle(activeRef);
  currentUser = { id: "user_b" };
  activeRef = { source: "local-draft", id: "draft_b", workflowType: "single" };
  draftStore = new Map([["draft_b", { id: "draft_b", userId: "user_b", workflowType: "single" }]]);
  coordinator = { promoteDraft: async () => { throw new Error("B coordinator must not be used"); } };

  await handleA.update({ status: "creating", serverTaskId: "task_a" });

  assert.equal(storeAMap.get("draft_a").serverTaskId, "task_a");
  assert.equal(draftStore.get("draft_b").serverTaskId, undefined);
}

function verifyLatestSessionEpochRejectsStaleInitializer() {
  const epoch = createLatestOperationEpoch();
  const sessionA = epoch.begin();
  const sessionB = epoch.begin();
  assert.equal(epoch.isCurrent(sessionA), false);
  assert.equal(epoch.isCurrent(sessionB), true);
}

(async () => {
  await verifyNewSkuWaitsForWorkspaceDeactivation();
  await verifyPromotionKeepsAnotherDraftActive();
  await verifyPromotionIdentitySurvivesRefreshFailure();
  await verifyPromotedActiveTaskRetainsProjectionIdentity();
  await verifyTerminalActivationEvictionAndTransientRetention();
  await verifyTerminalCleanupCannotEraseNewerActivation();
  await verifyProductionRuntimeInstallsOneActivationReporter();
  await verifyRuntimeReporterRejectionPreservesPrimaryError();
  await verifySidebarActivationPreservesWorkflowType();
  await verifySidebarHandlesRejectedActivation();
  await verifySidebarHandlesRejectedWorkflowCreation();
  await verifyDisposedRefreshCannotRender();
  await verifyPartialProgressRendering();
  await verifyNewestRefreshWins();
  await verifyDeleteSuccessSurvivesRefreshFailure();
  await verifyCapturedPromotionHandleStaysInOriginSession();
  await verifyCapturedDraftHandleNeverMutatesNewSession();
  verifyLatestSessionEpochRejectsStaleInitializer();
})()
  .then(() => process.stdout.write(`${JSON.stringify({ ok: true, cases: 89 })}\n`))
  .catch((error) => {
    process.stderr.write(`${error.stack || error.message}\n`);
    process.exitCode = 1;
  });
