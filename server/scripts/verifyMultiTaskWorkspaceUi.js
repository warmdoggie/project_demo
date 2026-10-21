const assert = require("assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const {
  createLatestRefreshController,
  deleteWorkspaceEntry,
  groupWorkspaceEntries,
  mergeWorkspaceEntries,
  mountWorkspaceTaskList,
  taskHasUnreadResult,
  visibleGroupEntries
} = require("../../workspaceTaskList");
const {
  createSuiteSlotAutosaveClickHandler,
  createGenerationWorkflowEntry,
  createGenerationActivationErrorReporter,
  createUnauthorizedSessionTransition,
  createLatestOperationEpoch,
  createGenerationWorkspaceRuntime,
  createGenerationWorkspaceFacade,
  dispatchGenerationWorkspace,
  isTerminalServerTaskLoadError,
  startNewGenerationWorkflow
} = require("../../app");

{
  let currentUser = { id: "user_a" };
  let clearCount = 0;
  let modalCount = 0;
  const transition = createUnauthorizedSessionTransition({
    getCurrentUser: () => currentUser,
    clearCurrentUser: () => {
      clearCount += 1;
      currentUser = null;
    },
    showLogin: () => { modalCount += 1; }
  });
  transition();
  transition();
  assert.equal(clearCount, 1,
    "The first 401 must clear the authenticated runtime and later concurrent 401 responses must be idempotent");
  assert.equal(modalCount, 1,
    "Concurrent 401 responses must not repeatedly reopen the login prompt");
}
const lifecycle = require("../../generationLifecycle");
const singleOutput = require("../../singleOutputState");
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

let suiteSlotAutosaveSchedules = 0;
const scheduleSuiteSlotAutosave = createSuiteSlotAutosaveClickHandler(() => {
  suiteSlotAutosaveSchedules += 1;
});
const mutationSelector = "#temuAddSuiteSlot, [data-suite-slot-remove]";
const mutationTarget = { closest: (selector) => selector === mutationSelector ? {} : null };
const unrelatedTarget = { closest: () => null };

assert.equal(scheduleSuiteSlotAutosave({ target: mutationTarget }), true);
assert.equal(scheduleSuiteSlotAutosave({ target: mutationTarget }), true);
assert.equal(scheduleSuiteSlotAutosave({ target: unrelatedTarget }), false);
assert.equal(scheduleSuiteSlotAutosave({ target: {} }), false);
assert.equal(suiteSlotAutosaveSchedules, 2, "Only add/remove slot clicks schedule draft autosave once each");
assert.equal(mergeWorkspaceEntries({
  tasks: [{ id: "task_partial", title: "Partial", workflowType: "suite", state: "partial_completed", progress: 33 }]
})[0].state, "partial_completed");
assert.equal(lifecycle.isTaskSummaryTerminal("completed"), true);
assert.equal(lifecycle.isTaskSummaryTerminal("waiting_review"), true);
assert.equal(lifecycle.isTaskSummaryTerminal("generating"), false);

const completedTask = {
  id: "task_b",
  state: "completed",
  resultUpdatedAt: "2026-08-12T03:00:00.000Z"
};
assert.equal(taskHasUnreadResult(completedTask, null, { source: "server-task", id: "task_a" }), true);
assert.equal(
  taskHasUnreadResult(completedTask, "2026-08-12T03:00:00.000Z", { source: "server-task", id: "task_a" }),
  false
);
assert.equal(
  taskHasUnreadResult(completedTask, "2026-08-12T02:00:00.000Z", { source: "server-task", id: "task_a" }),
  true,
  "a newer result revision must become unread"
);
assert.equal(taskHasUnreadResult(completedTask, null, { source: "server-task", id: "task_b" }), false);
assert.equal(taskHasUnreadResult({ ...completedTask, state: "generating" }, null, null), true);
assert.equal(taskHasUnreadResult({ ...completedTask, resultUpdatedAt: null }, null, null), false);

const grouped = groupWorkspaceEntries([
  { id: "suite_old", workflowType: "suite", updatedAt: "2026-08-01T01:00:00Z" },
  { id: "precision_new", workflowType: "precision", updatedAt: "2026-08-01T03:00:00Z" },
  { id: "suite_new", workflowType: "suite", updatedAt: "2026-08-01T02:00:00Z" },
  { id: "conversation_new", workflowType: "single_conversation", updatedAt: "2026-08-01T03:15:00Z" },
  { id: "sku_old", workflowType: "sku_image", updatedAt: "2026-08-01T03:30:00Z" },
  { id: "sku_new", workflowType: "sku_image", updatedAt: "2026-08-01T04:00:00Z" }
]);
assert.equal(grouped.suite.count, 2);
assert.equal(grouped.suite.latest.id, "suite_new");
assert.deepEqual(grouped.suite.entries.map((entry) => entry.id), ["suite_new", "suite_old"]);
assert.equal(grouped.single.count, 0);
assert.equal(grouped.single.latest, null);
assert.equal(grouped.precision, undefined, "Retired precision tasks must not receive an active sidebar group");
assert.ok(grouped.single_conversation,
  "The task list must expose a conversational single-image group");
assert.equal(grouped.single_conversation?.latest.id, "conversation_new",
  "Conversational tasks must not be mixed into the legacy single-image group");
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
let dispatchedConversation = null;
dispatchGenerationWorkspace({ workflowType: "single_conversation" }, precisionContext, {
  single_conversation: (workspace) => { dispatchedConversation = workspace; }
});
assert.equal(dispatchedConversation.workflowType, "single_conversation",
  "Conversational tasks must route back to the conversational workspace");

async function verifyNewSkuWaitsForWorkspaceDeactivation() {
  const newWorkflowEffects = [];
  await startNewGenerationWorkflow("sku_image", {
    clearActive: async () => newWorkflowEffects.push("clear"),
    createDraft: (workflowType) => newWorkflowEffects.push(`draft:${workflowType}`),
    resetSku: () => newWorkflowEffects.push("sku"),
    showView: (view) => newWorkflowEffects.push(`view:${view}`)
  });
  assert.deepEqual(newWorkflowEffects, ["clear", "sku", "view:skuImage"]);
}

async function verifyHomepageEntryCreatesIsolatedSuiteAndSingleDrafts() {
  const created = [];
  let refreshes = 0;
  const launch = createGenerationWorkflowEntry({
    getCoordinator: () => ({
      createDraft: async (workflowType) => {
        created.push(workflowType);
        return { id: `draft-${workflowType}`, workflowType };
      }
    }),
    getTaskList: () => ({ refresh: async () => { refreshes += 1; } }),
    clearActive: async () => {},
    resetSku() {},
    showView() {}
  });

  assert.deepEqual(await launch("suite"), { id: "draft-suite", workflowType: "suite" });
  assert.deepEqual(await launch("single"), { id: "draft-single", workflowType: "single" });
  assert.deepEqual(await launch("single_conversation"), {
    id: "draft-single_conversation", workflowType: "single_conversation"
  });
  assert.deepEqual(created, ["suite", "single", "single_conversation"],
    "Homepage entries must create separate workflow-scoped drafts");
  assert.equal(refreshes, 3, "Each created draft must become visible in the task sidebar immediately");

  const unavailable = createGenerationWorkflowEntry({ getCoordinator: () => null });
  await assert.rejects(
    () => unavailable("suite"),
    (error) => error?.code === "GENERATION_WORKSPACE_NOT_READY"
      && /登录后重试/.test(error.message),
    "An unavailable workspace must report an actionable error instead of opening a dead editor"
  );
}

async function verifyHomepageButtonsUseTheWorkspaceEntryProducer() {
  const entrySource = app.slice(
    app.indexOf('document.querySelectorAll("[data-method]")'),
    app.indexOf('document.querySelectorAll(".choice")')
  );
  const buttons = ["suite", "single", "singleConversation"].map((method) => ({
    dataset: { method },
    listeners: {},
    addEventListener(type, listener) { this.listeners[type] = listener; }
  }));
  const noticeClasses = new Set();
  const notice = {
    textContent: "",
    classList: {
      add(value) { noticeClasses.add(value); },
      remove(value) { noticeClasses.delete(value); }
    }
  };
  const launched = [];
  const shownViews = [];
  let launchError = null;
  const context = {
    document: {
      querySelectorAll: (selector) => selector === "[data-method]" ? buttons : [],
      querySelector: (selector) => selector === "#methodNotice" ? notice : null
    },
    launchGenerationWorkflow: async (workflowType) => {
      launched.push(workflowType);
      if (launchError) throw launchError;
    },
    showView: (view) => shownViews.push(view)
  };
  vm.runInNewContext(entrySource, context, { filename: "generation-entry.behavior.js" });

  buttons[0].listeners.click();
  buttons[1].listeners.click();
  buttons[2].listeners.click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(launched, ["suite", "single", "single_conversation"]);
  assert.deepEqual(shownViews, [], "Homepage generation buttons must not bypass draft activation with showView");

  launchError = new Error("工作区尚未准备好，请登录后重试。");
  buttons[0].listeners.click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(notice.textContent, launchError.message);
  assert.equal(noticeClasses.has("show"), true, "Entry activation failures must be visible instead of silent");
}

async function verifyHomepageEntryRefreshStaysWithOriginSession() {
  const draftStarted = deferred();
  const draftResult = deferred();
  const refreshes = [];
  let currentTaskList = { refresh: async () => { refreshes.push("session-a"); } };
  const launch = createGenerationWorkflowEntry({
    getCoordinator: () => ({
      createDraft: async () => {
        draftStarted.resolve();
        return draftResult.promise;
      }
    }),
    getTaskList: () => currentTaskList
  });

  const pending = launch("suite");
  await draftStarted.promise;
  currentTaskList = { refresh: async () => { refreshes.push("session-b"); } };
  draftResult.resolve({ id: "draft-a", workflowType: "suite" });
  await pending;

  assert.deepEqual(refreshes, ["session-a"], "A delayed session-A draft must never refresh session B's sidebar");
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

async function verifyCopiedServerTaskActivationUsesCoordinator() {
  const previousRef = { source: "server-task", id: "task_foreign", workflowType: "suite" };
  let activeRef = previousRef;
  const activated = [];
  let refreshCount = 0;
  const detail = {
    task: { id: "task_admin_copy", workflowType: "suite", ownerUserId: "user_admin" },
    assets: [],
    jobs: [],
    versions: []
  };
  let activationError = null;
  const workspace = createGenerationWorkspaceFacade({
    getActiveWorkspaceRef: () => activeRef,
    setActiveWorkspaceRef: (nextRef) => { activeRef = nextRef; },
    getCoordinator: () => ({
      async activate(workspaceRef) {
        activated.push(workspaceRef);
        if (activationError) throw activationError;
        return detail;
      }
    }),
    getCurrentUser: () => ({ id: "user_admin", role: "admin" }),
    refresh: async () => { refreshCount += 1; }
  });

  const activatedDetail = await workspace.activateServerTask("task_admin_copy");
  assert.strictEqual(activatedDetail, detail);
  assert.deepEqual(activated, [{ source: "server-task", id: "task_admin_copy", workflowType: "suite" }]);
  assert.deepEqual(activeRef, { source: "server-task", id: "task_admin_copy", workflowType: "suite" });
  assert.equal(refreshCount, 1, "copy activation refreshes task summaries once");

  activeRef = previousRef;
  activationError = new Error("copied detail load failed");
  await assert.rejects(() => workspace.activateServerTask("task_failed_copy"), (error) => error === activationError);
  assert.strictEqual(activeRef, previousRef, "failed copied-task activation retains the foreign task");
  assert.equal(refreshCount, 1, "failed activation does not refresh task summaries");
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
  assert.deepEqual(projectionEffects, ["single:reset", "sku:new"]);
  assert.equal(refreshCount, 3);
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
      resultReadStore: { list: async () => [], markSeen: async () => {} },
      fetchSummaries: async () => ({ tasks: [] }),
      coordinator: { activate: (workspaceRef) => { activatedRef = workspaceRef; return {}; } }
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
      resultReadStore: { list: async () => [], markSeen: async () => {} },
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
      resultReadStore: { list: async () => [], markSeen: async () => {} },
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
const workspaceTaskListSource = fs.readFileSync(path.join(projectRoot, "workspaceTaskList.js"), "utf8");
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
    < prepareWorkspaceSection.indexOf("TemuPromptOptimization?.prepareWorkspace?.(workspaceRef, context)"),
  "Only suites prepare their partition before target loading"
);
assert.equal(
  prepareWorkspaceSection.includes("generationActiveWorkspaceRef = workspaceRef"),
  false,
  "Target preparation must not publish the external active workspace before rendering succeeds"
);
assert(html.includes('id="generationTaskSidebar"'));
assert(html.indexOf('id="generationTaskSidebar"') > html.indexOf('</div>\n\n    <aside class="context-task-sidebar"'),
  "Task groups live outside the bottom dock");
assert(html.includes('id="newSuiteTask"'));
assert(html.includes('id="newSingleTask"'));
assert(html.includes('id="newSkuImageTask"'));
assert(!html.includes('id="newPrecisionTask"'));
for (const workflow of ["suite", "single", "single_conversation", "sku_image"]) {
  assert(html.includes(`data-generation-task-group="${workflow}"`));
  assert(html.includes(`data-task-workflow="${workflow}"`));
}
assert(!html.includes('data-generation-task-group="precision"'));
assert(
  styles.includes('body[data-view="singleConversation"] .context-task-sidebar [data-generation-task-group="single_conversation"]'),
  "The conversational view must reveal its own task group"
);
// Conversation reentry and lazy draft creation are exercised by verifyConversationDraftLifecycle.js.
assert(workspaceTaskListSource.includes("GROUPED_WORKFLOWS.forEach((item) => expanded.set(item, false))"),
  "Opening one task group closes the previously expanded group");
assert(workspaceTaskListSource.includes("setActiveWorkflow"),
  "The task list exposes a current-module isolation control");
assert(html.indexOf('data-generation-task-group="single"') < html.indexOf('data-generation-task-group="sku_image"'));
assert(html.includes('id="generationTaskDeleteDialog"'));
assert.equal((html.match(/data-task-group-delete-all/g) || []).length, 4,
  "Each task module must expose a separate header trash button");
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
assert.match(styles, /\.generation-task-unread\s*\{[^}]*background:\s*var\(--danger\)/s);
assert(html.indexOf('<script src="workspaceDraftStore.js"></script>') < html.indexOf('<script src="workspaceResultReadStore.js"></script>'));
assert(html.indexOf('<script src="workspaceResultReadStore.js"></script>') < html.indexOf('<script src="workspaceTaskList.js"></script>'));
assert(app.includes("intervalMs: 3000"));
assert(app.includes("disposeGenerationWorkspace"));
assert(require("../../workspaceTaskList").STATUS_LABELS.partial_completed === "部分完成");
assert.equal(
  require("../../workspaceTaskList").taskStatusCopy({ workflowType: "single", state: "generating", progress: 0, activeStage: "polling" }),
  "已提交 APIMart，正在生成",
  "Single-image sidebar tasks show their real provider stage instead of 0%"
);
assert.equal(
  require("../../workspaceTaskList").taskStatusCopy({ workflowType: "single", state: "generating", progress: 0, activeStage: "waiting_recovery" }),
  "APIMart 查询中断，正在恢复",
  "Single-image sidebar tasks expose interrupted polling recovery"
);
assert.equal(
  require("../../workspaceTaskList").taskStatusCopy({ workflowType: "single", state: "generating", progress: 0, activeStage: "saving" }),
  "正在保存图片",
  "Single-image sidebar tasks expose the saving stage"
);
assert.equal(
  require("../../workspaceTaskList").taskStatusCopy({ workflowType: "single", state: "generating", progress: 0, activeStage: "verifying" }),
  "正在完成图片",
  "Legacy single-image tasks do not advertise the paused fidelity stage"
);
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
assert(app.includes("window.FrameGenerationWorkspace = createGenerationWorkspaceFacade({"));
assert(app.includes("captureDraftHandle"));
assert.match(app, /workspaceHandle\?\.update\(/);
assert.match(app, /workspaceHandle\?\.promote\(task\.id,/);
const generateSingleSection = app.slice(
  app.indexOf("async function generateSingle()"),
  app.indexOf('document.querySelector("#generateSingle").addEventListener')
);

async function verifySingleGenerationCannotCrossWorkspace() {
  let generateSingleSource = generateSingleSection;
  if (process.env.FRAME_VERIFY_MUTATED_WORKSPACE_GUARDS === "1") {
    generateSingleSource = generateSingleSource.replace(
      /await window\.FrameGenerationWorkspace\?\.markQueued\?\.\(localDraftId, task\.id\);\s*if \(workspaceToken !== singleWorkspaceRuntime\.openToken\) return/,
      "await window.FrameGenerationWorkspace?.markQueued?.(localDraftId, task.id);"
    );
  }
  const elements = new Map();
  const elementFor = (selector) => {
    if (!elements.has(selector)) {
      elements.set(selector, {
        classList: { add() {}, remove() {} },
        disabled: false,
        hidden: false,
        innerHTML: "",
        textContent: "",
        value: "",
        focus() {}
      });
    }
    return elements.get(selector);
  };
  elementFor("#singlePrompt").value = "prompt-a";
  elementFor("#singleProduct").value = "product-a";
  elementFor("#singleImageType").value = "main";
  elementFor("#singleLayout").value = "layout-a";
  const document = {
    querySelector: elementFor,
    querySelectorAll() { return []; }
  };
  const markQueuedStarted = deferred();
  const markQueuedResult = deferred();
  const controllerB = { abortCount: 0, abort() { this.abortCount += 1; } };
  const generationB = { task: { id: "task_b" }, job: { id: "job_b" }, versions: [], assets: [] };
  const singleWorkspaceRuntime = {
    generated: false,
    generation: null,
    openToken: 1,
    pollController: null,
    promptSource: "manual",
    selectedTargets: new Set()
  };
  let factsReads = 0;
  let capturedTaskInput = null;
  let pollStarted = false;
  const singleOutputStates = [];
  const window = {
    FrameGenerationWorkspace: {
      async updateDraft() {},
      markQueued() {
        markQueuedStarted.resolve();
        return markQueuedResult.promise;
      }
    }
  };
  const context = {
    activeGenerationReadOnly: false,
    captureSingleDraft: () => ({
      id: "draft_a", clientSubmissionId: "submission_a", selectedAssets: [], attachments: []
    }),
    collectSingleProductFacts: () => {
      factsReads += 1;
      return { productName: elementFor("#singleProduct").value, claims: [], modelProfile: "audience-a", skuFacts: [] };
    },
    createBackendAssets: async () => [],
    createBackendGeneration: async () => ({ job: { id: "job_a" }, versions: [], assets: [] }),
    createBackendProductCardTask: async () => { throw new Error("atomic path not expected"); },
    createBackendTask: async (_workflow, taskInput) => {
      capturedTaskInput = taskInput;
      return { id: "task_a" };
    },
    crypto: { randomUUID: () => "unused" },
    document,
    FrameProductCardUiAdapters: { appendSkuFactsToPrompt: (prompt) => prompt },
    GenerationLifecycle: {
      pollJob() {
        pollStarted = true;
        return new Promise(() => {});
      }
    },
    normalizeImageType: (value) => value,
    prepareProductCardSubmission: async (_workflow, readFacts) => ({
      productFacts: readFacts(), productCardSource: null
    }),
    renderSingleGeneratedImage() {},
    setSingleFeedback() {},
    setSingleOutputState: (state) => { singleOutputStates.push(state); },
    singleSubmissionRegistry: new Map(),
    singleWorkspaceRuntime,
    updateSingleSaveButton() {},
    window,
    workflowAssets: () => [{ id: "asset_a", type: "product_standard" }]
  };
  context.globalThis = context;
  vm.runInNewContext(`${generateSingleSource}\nglobalThis.testGenerateSingle = generateSingle;`, context, { filename: "generateSingle.behavior.js" });

  const run = context.testGenerateSingle();
  await Promise.race([
    markQueuedStarted.promise,
    run.then(() => { throw new Error("Single generation exited before markQueued"); })
  ]);
  elementFor("#singleProduct").value = "product-b";
  elementFor("#singleImageType").value = "comparison";
  elementFor("#singleLayout").value = "layout-b";
  singleWorkspaceRuntime.openToken += 1;
  singleWorkspaceRuntime.generation = generationB;
  singleWorkspaceRuntime.pollController = controllerB;
  markQueuedResult.resolve({ promoted: true });
  await run;

  assert.deepEqual(singleOutputStates, ["loading"], "Single generation must enter loading through its output-state dependency");
  assert.strictEqual(singleWorkspaceRuntime.generation, generationB, "Late A generation cannot replace B module state");
  assert.strictEqual(singleWorkspaceRuntime.pollController, controllerB, "Late A generation cannot replace B poll controller");
  assert.equal(controllerB.abortCount, 0, "Late A generation cannot abort B polling");
  assert.equal(pollStarted, false, "Late A generation cannot start polling in B");
  assert.equal(factsReads, 1, "A task input must not reread B product facts after awaiting");
  assert.equal(capturedTaskInput.productName, "product-a");
  assert.equal(capturedTaskInput.imageTypes[0], "main");
  assert.equal(capturedTaskInput.layoutRequirement, "layout-a");
}

async function verifyPollingRejectionsCannotCrossWorkspace() {
  const elements = new Map();
  const elementFor = (selector) => {
    if (!elements.has(selector)) {
      elements.set(selector, {
        classList: { add() {}, remove() {} },
        hidden: false,
        querySelector() { return { textContent: "" }; },
        textContent: "",
        value: ""
      });
    }
    return elements.get(selector);
  };
  const suitePoll = {};
  suitePoll.promise = new Promise((_resolve, reject) => { suitePoll.reject = reject; });
  const singlePoll = {};
  singlePoll.promise = new Promise((_resolve, reject) => { singlePoll.reject = reject; });
  const suiteWorkspaceRuntime = { generation: null, openToken: 0, pollController: null };
  const singleWorkspaceRuntime = {
    generated: false, generation: null, openToken: 0, pollController: null, promptSource: "manual"
  };
  let suiteFeedback = "";
  let singleFeedback = "";
  const singleOutputStates = [];
  const context = {
    apiRequest: async () => { throw new Error("unexpected request"); },
    AbortController,
    currentSingleVersion: () => null,
    disposeSingleTask: () => {
      singleWorkspaceRuntime.openToken += 1;
      singleWorkspaceRuntime.pollController?.abort?.();
      singleWorkspaceRuntime.pollController = null;
    },
    document: { querySelector: elementFor },
    GenerationLifecycle: {
      pollJob: () => singlePoll.promise,
      pollPromptSuiteTask: () => suitePoll.promise,
      promptSuiteIsTerminal: () => false
    },
    loadBackendGeneration: async () => ({}),
    promptSuiteDetail: (detail) => detail.promptSuite,
    renderSingleGeneratedImage() {},
    renderSuiteJob() {},
    resetSuiteSelection() {},
    restoreSingleProductFacts() {},
    setGenerationReadOnly() {},
    setSingleJobTerminalState: () => false,
    setSingleOutputState: (state) => { singleOutputStates.push(state); },
    setSingleFeedback: (message) => { singleFeedback = message; },
    setSuiteArtboardCount() {},
    setSuiteFeedback: (message) => { suiteFeedback = message; },
    showView() {},
    singleWorkspaceRuntime,
    suiteGenerated: false,
    suiteWorkspaceRuntime,
    updateSingleSaveButton() {},
    window: {
      FrameSingleOutputState: singleOutput,
      TemuPromptOptimization: { openTask() {}, setStage() {} }
    }
  };
  context.globalThis = context;
  vm.runInNewContext(`${openTaskSection}\nglobalThis.testOpenTask = openTask;`, context, { filename: "openTask.behavior.js" });
  const signal = { aborted: false, addEventListener() {} };

  await context.testOpenTask("suite_a", {
    signal,
    detail: {
      task: { id: "suite_a", workflowType: "suite" },
      jobs: [], versions: [], assets: [],
      promptSuite: { job: { id: "suite_job", requestedCount: 6 }, versions: [], assets: [] }
    }
  });
  suiteWorkspaceRuntime.openToken += 1;
  suiteFeedback = "workspace-b-suite-feedback";
  suitePoll.reject(new Error("late suite failure"));
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(suiteFeedback, "workspace-b-suite-feedback", "Late A suite polling rejection cannot replace B feedback");

  await context.testOpenTask("single_a", {
    signal,
    detail: {
      task: { id: "single_a", workflowType: "single", brief: {} },
      jobs: [{ id: "single_job", status: "running" }], versions: [], assets: []
    }
  });
  assert.deepEqual(singleOutputStates, ["loading"], "Opening a running single task must use its output-state dependency");
  singleWorkspaceRuntime.openToken += 1;
  singleFeedback = "workspace-b-single-feedback";
  singlePoll.reject(new Error("late single failure"));
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(singleFeedback, "workspace-b-single-feedback", "Late A single polling rejection cannot replace B feedback");
}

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
      resultReadStore: { list: async () => [], markSeen: async () => {} },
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
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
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
      resultReadStore: { list: async () => [], markSeen: async () => {} },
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

async function verifyRefreshRequestedDuringApplyLoadsAgain() {
  const applyStarted = deferred();
  const releaseApply = deferred();
  const applied = [];
  let loads = 0;
  const controller = createLatestRefreshController({
    load: async () => ++loads === 1 ? "first" : "second",
    apply: async (value) => {
      applied.push(value);
      if (value === "first") {
        applyStarted.resolve();
        await releaseApply.promise;
      }
    }
  });
  const firstRefresh = controller.refresh();
  await applyStarted.promise;
  const refreshDuringApply = controller.refresh();
  releaseApply.resolve();
  await Promise.all([firstRefresh, refreshDuringApply]);
  assert.equal(loads, 2, "a refresh requested during apply must trigger a second serialized load");
  assert.deepEqual(applied, ["first", "second"]);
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
  assert.deepEqual(effects, ["removed", "discarded", "committed", "cleaned"],
    "Deletion must invalidate coordinator identity before clearing the visible workflow");
  assert.equal(result.deleted, true);
  assert.equal(result.syncError.message, "refresh unavailable");
}

function fakeTaskListDom({ withDeleteDialog = false } = {}) {
  let rootClickHandler;
  let dialogClickHandler;
  let rendered = [];
  let closeCount = 0;
  let showCount = 0;
  let dialogOpen = false;
  const listElement = {
    replaceChildren(...children) { rendered = children; }
  };
  const controls = Object.fromEntries(["confirm", "cancel", "feedback", "title", "message", "name"]
    .map((name) => [name, { disabled: false, textContent: "" }]));
  const dialogSelectors = {
    "[data-confirm-task-delete]": controls.confirm,
    "[data-cancel-task-delete]": controls.cancel,
    "[data-task-delete-feedback]": controls.feedback,
    "[data-task-delete-title]": controls.title,
    "[data-task-delete-message]": controls.message,
    "[data-task-delete-name]": controls.name
  };
  const dialog = withDeleteDialog ? {
    querySelector: (selector) => dialogSelectors[selector] || null,
    get open() { return dialogOpen; },
    showModal: () => {
      if (dialogOpen) throw new Error("InvalidStateError: dialog is already open");
      dialogOpen = true;
      showCount += 1;
    },
    close: () => { dialogOpen = false; closeCount += 1; },
    addEventListener: (name, handler) => { if (name === "click") dialogClickHandler = handler; },
    removeEventListener: () => {}
  } : null;
  const root = {
    querySelector: (selector) => selector === "[data-generation-task-list]" ? listElement : null,
    addEventListener: (_name, handler) => { rootClickHandler = handler; },
    removeEventListener: () => {},
    contains: () => true
  };
  const document = {
    querySelector: (selector) => selector === "#generationTaskDeleteDialog" ? dialog : null,
    createElement: (tagName) => ({
      tagName,
      dataset: {},
      children: [],
      append(...children) { this.children.push(...children); },
      setAttribute(name, value) { this[name] = value; }
    })
  };
  return {
    document,
    root,
    rendered: () => rendered,
    dialog: dialog && { controls, closeCount: () => closeCount, showCount: () => showCount, open: () => dialogOpen },
    openDelete: (entry) => rootClickHandler({
      preventDefault: () => {},
      stopPropagation: () => {},
      target: {
        closest: (selector) => selector === "[data-delete-workspace]"
          ? { closest: () => ({ ...entry, querySelector: () => ({ textContent: entry.children[0].children[0].textContent }) }) }
          : null
      }
    }),
    confirmDelete: () => dialogClickHandler({
      preventDefault: () => {},
      stopPropagation: () => {},
      target: {
        closest: (selector) => selector === "[data-confirm-task-delete]" ? controls.confirm : null
      }
    }),
    openDeleteAll: (workflowType) => rootClickHandler({
      preventDefault: () => {}, stopPropagation: () => {},
      target: { closest: (selector) => {
        if (selector === "[data-task-group-delete-all]") return {};
        if (selector === "[data-generation-task-group]") return { dataset: { generationTaskGroup: workflowType } };
        return null;
      } }
    }),
    cancelDelete: () => {
      dialogClickHandler({ target: { closest: (selector) => selector === "[data-cancel-task-delete]" ? controls.cancel : null } });
      dialog.close();
    },
    click: (entry) => rootClickHandler({
      preventDefault: () => {},
      stopPropagation: () => {},
      target: {
        closest: (selector) => selector === "[data-workspace-source][data-workspace-id]" ? entry : null
      }
    })
  };
}

async function flushDeleteHandler() {
  await new Promise((resolve) => setImmediate(resolve));
}

async function verifyDeleteAllWorkflowTasks() {
  const dom = fakeTaskListDom({ withDeleteDialog: true });
  let tasks = ["older", "latest", "other_user", "other_module"].map((id) => ({
    id, title: id, workflowType: id === "other_module" ? "suite" : "single_conversation",
    ownerUserId: id === "other_user" ? "user_b" : "user_a", state: "completed"
  }));
  let drafts = [{ id: "draft_a", workflowType: "single_conversation", status: "draft" }];
  const removed = [], discarded = [], cleaned = [];
  let failLatest = true;
  const controller = mountWorkspaceTaskList({
    root: dom.root, documentRef: dom.document, userId: "user_a",
    draftStore: { list: async () => drafts, delete: async (_user, id) => { drafts = drafts.filter(d => d.id !== id); } },
    fetchSummaries: async () => ({ tasks }), resultReadStore: { list: async () => [] },
    coordinator: { discard: async (entry) => { discarded.push(entry.id); } },
    canDeleteServerTask: (entry) => entry.ownerUserId === "user_a",
    removeServerTaskFromSidebar: async (id) => {
      removed.push(id);
      if (id === "latest" && failLatest) throw new Error("network unavailable");
      tasks = tasks.filter(t => t.id !== id);
    },
    onDeleted: async (entry) => { cleaned.push(entry.id); },
    setTimer: () => 1, clearTimer: () => {}
  });
  try {
    controller.start();
    await controller.refresh();
    dom.openDeleteAll("single_conversation");
    assert.equal(dom.dialog.open(), true, "Bulk trash must open confirmation before any mutation");
    assert.match(dom.dialog.controls.name.textContent, /3/, "Includes all owned entries and local drafts, excluding other users");
    dom.cancelDelete();
    assert.deepEqual(removed, [], "Cancel must leave all tasks intact");
    dom.openDeleteAll("single_conversation");
    tasks.push({ id: "new_after_confirmation", workflowType: "single_conversation", ownerUserId: "user_a", state: "completed" });
    await controller.refresh();
    dom.confirmDelete();
    dom.confirmDelete();
    await flushDeleteHandler();
    assert.deepEqual(removed.sort(), ["latest", "older"], "Repeated confirmation must not start duplicate batches");
    assert.equal(drafts.length, 0);
    assert.equal(dom.dialog.open(), true, "Partial failures remain visible for retry");
    assert.match(dom.dialog.controls.feedback.textContent, /1/);
    assert.equal(dom.dialog.controls.confirm.disabled, false);
    failLatest = false;
    dom.confirmDelete();
    await flushDeleteHandler();
    assert.equal(dom.dialog.open(), false);
    assert.deepEqual(removed.filter(id => id === "latest").length, 2, "Retry must include only failed entries");
    assert.deepEqual(tasks.map(t => t.id).sort(), ["new_after_confirmation", "other_module", "other_user"]);
    assert.deepEqual(discarded.sort(), ["draft_a", "latest", "older"]);
    assert.deepEqual(cleaned.sort(), ["draft_a", "latest", "older"]);
  } finally { controller.dispose(); }
}

async function verifyBulkDeleteDoesNotFlashBackDuringRefresh() {
  const dom = fakeTaskListDom({ withDeleteDialog: true });
  const second = deferred();
  let tasks = ["task_a", "task_b"].map(id => ({ id, workflowType: "single", ownerUserId: "user_a" }));
  const controller = mountWorkspaceTaskList({
    root: dom.root, documentRef: dom.document, userId: "user_a",
    draftStore: { list: async () => [] }, resultReadStore: { list: async () => [] },
    fetchSummaries: async () => ({ tasks }), coordinator: { discard: async () => {} },
    removeServerTaskFromSidebar: async id => {
      if (id === "task_b") { await second.promise; tasks = []; }
    }, setTimer: () => 1, clearTimer: () => {}
  });
  try {
    controller.start();
    await controller.refresh();
    dom.openDeleteAll("single");
    dom.confirmDelete();
    await flushDeleteHandler();
    await controller.refresh();
    assert(!dom.rendered().some(entry => entry.dataset.workspaceId === "task_a"),
      "Stale polling results must not resurrect entries removed by the running batch");
    second.resolve();
    await flushDeleteHandler();
    assert.equal(dom.rendered().length, 0);
  } finally { second.resolve(); controller.dispose(); }
}

async function verifyBulkDeleteDisposalReleasesDialog() {
  const dom = fakeTaskListDom({ withDeleteDialog: true });
  const removal = deferred();
  const calls = [];
  const options = {
    root: dom.root, documentRef: dom.document, userId: "user_a",
    draftStore: { list: async () => [] }, resultReadStore: { list: async () => [] },
    fetchSummaries: async () => ({ tasks: ["task_a", "task_b"].map(id => ({ id, workflowType: "single", ownerUserId: "user_a" })) }),
    coordinator: { discard: async () => {} },
    removeServerTaskFromSidebar: async id => { calls.push(id); await removal.promise; },
    setTimer: () => 1, clearTimer: () => {}
  };
  const oldController = mountWorkspaceTaskList(options);
  let nextController;
  try {
    oldController.start();
    await oldController.refresh();
    dom.openDeleteAll("single");
    dom.confirmDelete();
    assert.equal(dom.dialog.controls.cancel.disabled, true);
    oldController.dispose();
    assert.equal(dom.dialog.open(), false, "Session disposal must release the blocking bulk-delete modal");
    nextController = mountWorkspaceTaskList(options);
    nextController.start();
    await nextController.refresh();
    dom.openDeleteAll("single");
    removal.resolve();
    await flushDeleteHandler();
    assert.equal(dom.dialog.open(), true, "Old completion must not close a new session's confirmation");
    assert.equal(dom.dialog.controls.confirm.disabled, false);
    assert.equal(calls.length, 1, "A disposed session must not submit the next deletion");
  } finally { removal.resolve(); nextController?.dispose(); oldController.dispose(); }
}

async function verifyDeleteDialogPendingFeedback() {
  async function runScenario({ source, outcome }) {
    const originalDocument = global.document;
    const removal = deferred();
    const dom = fakeTaskListDom({ withDeleteDialog: true });
    global.document = dom.document;
    const draft = {
      id: "draft_pending_delete", title: "Pending draft delete", workflowType: "single",
      status: "draft", updatedAt: "2026-08-15T00:00:00.000Z"
    };
    const task = {
      id: "task_pending_delete", title: "Pending task delete", workflowType: "single",
      state: "generating", updatedAt: "2026-08-15T00:00:00.000Z"
    };
    const controller = mountWorkspaceTaskList({
      root: dom.root,
      userId: "user_a",
      draftStore: {
        list: async () => source === "local-draft" ? [draft] : [],
        delete: () => removal.promise
      },
      resultReadStore: { list: async () => [], markSeen: async () => {} },
      fetchSummaries: async () => ({ tasks: source === "server-task" ? [task] : [] }),
      coordinator: { activate: async () => ({}), discard: async () => {} },
      removeServerTaskFromSidebar: () => removal.promise,
      intervalMs: 60_000
    });
    try {
      controller.start();
      await controller.refresh();
      dom.openDelete(dom.rendered()[0]);
      dom.confirmDelete();

      if (source === "server-task") {
        assert.equal(dom.rendered().length, 0,
          "A server task must disappear immediately while removal continues in the background");
        assert.equal(dom.dialog.closeCount(), 1,
          "A server-task delete confirmation must close immediately");
        await controller.refresh();
        assert.equal(dom.rendered().length, 0,
          "A pending server removal must not flash back during sidebar refresh");
      } else {
      assert.equal(dom.dialog.controls.confirm.textContent,
        source === "local-draft" ? "正在删除…" : "正在移除…");
      assert.equal(dom.dialog.controls.confirm.disabled, true);
      assert.equal(dom.dialog.controls.cancel.disabled, true);
      assert.equal(dom.dialog.closeCount(), 0);
      }

      if (outcome === "failure") {
        removal.reject(new Error("network unavailable"));
        await flushDeleteHandler();
        if (source === "server-task") {
          assert.equal(dom.rendered().length, 1,
            "A failed background server removal must restore the task");
          assert.equal(dom.dialog.showCount(), 2,
            "A failed background server removal must reopen the dialog with feedback");
        } else {
          assert.equal(dom.dialog.closeCount(), 0);
        }
        assert.equal(dom.dialog.controls.confirm.textContent,
          source === "local-draft" ? "删除草稿" : "暂停并移除");
        assert.equal(dom.dialog.controls.confirm.disabled, false);
        assert.equal(dom.dialog.controls.cancel.disabled, false);
        assert.equal(dom.dialog.controls.feedback.textContent,
          `${source === "local-draft" ? "删除" : "移除"}失败：network unavailable`);
      } else {
        removal.resolve();
        await flushDeleteHandler();
        assert.equal(dom.dialog.closeCount(), 1);
        if (source === "server-task") {
          dom.openDelete({
            dataset: { workspaceSource: "server-task", workspaceId: "task_next", workflowType: "single" },
            children: [{ children: [{ textContent: "Next task" }] }]
          });
          assert.equal(dom.dialog.controls.confirm.disabled, false,
            "Reopening the shared dialog after a server removal must enable confirmation");
          assert.equal(dom.dialog.controls.cancel.disabled, false,
            "Reopening the shared dialog after a server removal must enable cancellation");
        }
      }
    } finally {
      controller.dispose();
      global.document = originalDocument;
    }
  }

  await runScenario({ source: "server-task", outcome: "failure" });
  await runScenario({ source: "server-task", outcome: "success" });
  await runScenario({ source: "local-draft", outcome: "success" });
}

async function verifyFailedServerDeleteRefreshesCurrentState() {
  const originalDocument = global.document;
  const removal = deferred();
  const dom = fakeTaskListDom({ withDeleteDialog: true });
  global.document = dom.document;
  const originalTask = {
    id: "task_failed_delete", title: "Failed delete", workflowType: "single",
    state: "generating", updatedAt: "2026-08-15T00:00:00.000Z"
  };
  const newTask = {
    id: "task_created_during_delete", title: "Created during delete", workflowType: "single",
    state: "queued", updatedAt: "2026-08-16T00:00:00.000Z"
  };
  let tasks = [originalTask];
  const controller = mountWorkspaceTaskList({
    root: dom.root,
    userId: "user_a",
    draftStore: { list: async () => [] },
    resultReadStore: { list: async () => [], markSeen: async () => {} },
    fetchSummaries: async () => ({ tasks }),
    coordinator: { activate: async () => ({}), discard: async () => {} },
    removeServerTaskFromSidebar: () => removal.promise,
    intervalMs: 60_000
  });
  try {
    controller.start();
    await controller.refresh();
    dom.openDelete(dom.rendered()[0]);
    dom.confirmDelete();
    tasks = [newTask, originalTask];
    removal.reject(new Error("network unavailable"));
    await flushDeleteHandler();
    await flushDeleteHandler();
    assert.deepEqual(dom.rendered().map((entry) => entry.dataset.workspaceId),
      ["task_created_during_delete", "task_failed_delete"],
      "A failed delete must refresh authority instead of restoring a stale list snapshot");
  } finally {
    controller.dispose();
    global.document = originalDocument;
  }
}

async function verifyOverlappingServerDeleteFailuresDoNotRestoreStaleDialogs() {
  const originalDocument = global.document;
  const removals = new Map([
    ["task_delete_a", deferred()],
    ["task_delete_b", deferred()]
  ]);
  const dom = fakeTaskListDom({ withDeleteDialog: true });
  global.document = dom.document;
  const tasks = [
    { id: "task_delete_a", title: "Delete A", workflowType: "single", state: "queued", updatedAt: "2026-08-16T00:00:00.000Z" },
    { id: "task_delete_b", title: "Delete B", workflowType: "single", state: "queued", updatedAt: "2026-08-15T00:00:00.000Z" }
  ];
  const controller = mountWorkspaceTaskList({
    root: dom.root,
    userId: "user_a",
    draftStore: { list: async () => [] },
    resultReadStore: { list: async () => [], markSeen: async () => {} },
    fetchSummaries: async () => ({ tasks }),
    coordinator: { activate: async () => ({}), discard: async () => {} },
    removeServerTaskFromSidebar: (id) => removals.get(id).promise,
    intervalMs: 60_000
  });
  try {
    controller.start();
    await controller.refresh();
    dom.openDelete(dom.rendered().find((entry) => entry.dataset.workspaceId === "task_delete_a"));
    dom.confirmDelete();
    dom.openDelete(dom.rendered().find((entry) => entry.dataset.workspaceId === "task_delete_b"));
    dom.confirmDelete();

    removals.get("task_delete_a").reject(new Error("first failed"));
    await flushDeleteHandler();
    await flushDeleteHandler();
    assert.equal(dom.dialog.open(), false,
      "An older failed removal must not reopen over a newer removal operation");
    assert.deepEqual(dom.rendered().map((entry) => entry.dataset.workspaceId), ["task_delete_a"],
      "Refreshing an older failure keeps the newer pending task hidden");

    removals.get("task_delete_b").reject(new Error("second failed"));
    await flushDeleteHandler();
    await flushDeleteHandler();
    assert.equal(dom.dialog.open(), true);
    assert.equal(dom.dialog.controls.name.textContent, "Delete B",
      "Only the newest failed removal may reopen its own dialog");
    assert.deepEqual(dom.rendered().map((entry) => entry.dataset.workspaceId), ["task_delete_a", "task_delete_b"]);
  } finally {
    controller.dispose();
    global.document = originalDocument;
  }
}

async function verifyFailedServerDeleteSurvivesRefreshFailure() {
  const originalDocument = global.document;
  const originalConsoleError = console.error;
  const removal = deferred();
  const dom = fakeTaskListDom({ withDeleteDialog: true });
  global.document = dom.document;
  console.error = () => {};
  let refreshFails = false;
  const task = {
    id: "task_delete_refresh_failure", title: "Restore without refresh", workflowType: "single",
    state: "queued", updatedAt: "2026-08-16T00:00:00.000Z"
  };
  const controller = mountWorkspaceTaskList({
    root: dom.root,
    userId: "user_a",
    draftStore: { list: async () => [] },
    resultReadStore: { list: async () => [], markSeen: async () => {} },
    fetchSummaries: async () => {
      if (refreshFails) throw new Error("summaries unavailable");
      return { tasks: [task] };
    },
    coordinator: { activate: async () => ({}), discard: async () => {} },
    removeServerTaskFromSidebar: () => removal.promise,
    intervalMs: 60_000
  });
  try {
    controller.start();
    await controller.refresh();
    dom.openDelete(dom.rendered()[0]);
    dom.confirmDelete();
    refreshFails = true;
    removal.reject(new Error("network unavailable"));
    await flushDeleteHandler();
    await flushDeleteHandler();
    assert.deepEqual(dom.rendered().map((entry) => entry.dataset.workspaceId), ["task_delete_refresh_failure"],
      "A failed removal restores its own entry even when the authority refresh also fails");
    assert.equal(dom.dialog.open(), true);
  } finally {
    controller.dispose();
    console.error = originalConsoleError;
    global.document = originalDocument;
  }
}

function entryHasUnread(entry) {
  return entry.children.some((child) => child.children?.some((nested) => nested.className === "generation-task-unread"));
}

async function verifyReadMarkerListFailureStillRendersTasks() {
  const originalDocument = global.document;
  const dom = fakeTaskListDom();
  global.document = dom.document;
  const activationErrors = [];
  const storageErrors = [];
  const controller = mountWorkspaceTaskList({
    root: dom.root,
    userId: "user_a",
    draftStore: { list: async () => [] },
    fetchSummaries: async () => ({ tasks: [{
      id: "task_storage_list",
      title: "Storage list failure",
      workflowType: "single",
      state: "completed",
      updatedAt: "2026-08-12T07:00:00.000Z",
      resultUpdatedAt: "2026-08-12T07:00:00.000Z"
    }] }),
    resultReadStore: {
      list: async () => { throw new Error("reads unavailable"); },
      markSeen: async () => {}
    },
    coordinator: { activate: async () => ({}) },
    onActivationError: (error) => activationErrors.push(error.message),
    onResultReadError: (error) => storageErrors.push(error.message)
  });
  try {
    await assert.doesNotReject(() => controller.refresh());
    assert.equal(dom.rendered()[0].dataset.workspaceId, "task_storage_list");
    assert.equal(entryHasUnread(dom.rendered()[0]), true, "unknown read state must not hide a background result");
    assert.deepEqual(activationErrors, []);
    assert.deepEqual(storageErrors, ["reads unavailable"]);
  } finally {
    controller.dispose();
    global.document = originalDocument;
  }
}

async function verifyActiveTaskDoesNotPersistUnrenderedMarker() {
  const originalDocument = global.document;
  const dom = fakeTaskListDom();
  global.document = dom.document;
  const activationErrors = [];
  const seen = [];
  const controller = mountWorkspaceTaskList({
    root: dom.root,
    userId: "user_a",
    draftStore: { list: async () => [] },
    fetchSummaries: async () => ({ tasks: [{
      id: "task_storage_mark",
      title: "Storage mark failure",
      workflowType: "single",
      state: "completed",
      updatedAt: "2026-08-12T08:00:00.000Z",
      resultUpdatedAt: "2026-08-12T08:00:00.000Z"
    }] }),
    resultReadStore: {
      list: async () => [],
      markSeen: async (...args) => { seen.push(args); }
    },
    coordinator: { activate: async () => ({}) },
    getActiveWorkspaceRef: () => ({ source: "server-task", id: "task_storage_mark" }),
    onActivationError: (error) => activationErrors.push(error.message)
  });
  try {
    await assert.doesNotReject(() => controller.refresh());
    assert.equal(dom.rendered()[0].dataset.workspaceId, "task_storage_mark");
    assert.equal(entryHasUnread(dom.rendered()[0]), false, "the active task stays visually suppressed");
    assert.deepEqual(seen, [], "periodic refresh must not persist a marker that was never rendered");
    assert.deepEqual(activationErrors, []);
  } finally {
    controller.dispose();
    global.document = originalDocument;
  }
}

async function verifyAdaptiveSummaryPollingLifecycle() {
  const originalDocument = global.document;
  const dom = fakeTaskListDom();
  const visibilityListeners = new Set();
  dom.document.visibilityState = "visible";
  dom.document.addEventListener = (type, listener) => {
    if (type === "visibilitychange") visibilityListeners.add(listener);
  };
  dom.document.removeEventListener = (type, listener) => {
    if (type === "visibilitychange") visibilityListeners.delete(listener);
  };
  global.document = dom.document;
  const timers = new Map();
  let nextTimerId = 0;
  let fetchCount = 0;
  let tasks = [{
    id: "task_polling",
    title: "Polling task",
    workflowType: "single",
    state: "generating",
    updatedAt: "2026-08-29T00:00:00.000Z"
  }];
  const controller = mountWorkspaceTaskList({
    root: dom.root,
    userId: "user_a",
    draftStore: { list: async () => [] },
    resultReadStore: { list: async () => [], markSeen: async () => {} },
    fetchSummaries: async () => { fetchCount += 1; return { tasks }; },
    coordinator: { activate: async () => ({}) },
    intervalMs: 3000,
    idleIntervalMs: 30000,
    setTimer(callback, delay) {
      const id = ++nextTimerId;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimer: (id) => timers.delete(id),
    documentRef: dom.document
  });
  async function runOnlyTimer() {
    assert.equal(timers.size, 1);
    const [id, timer] = [...timers.entries()][0];
    timers.delete(id);
    await timer.callback();
  }
  try {
    controller.start();
    await controller.refresh();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual([...timers.values()].map((timer) => timer.delay), [3000],
      "A running task keeps the compact summary poll interval");

    tasks = [{ ...tasks[0], state: "completed" }];
    await runOnlyTimer();
    assert.deepEqual([...timers.values()].map((timer) => timer.delay), [30000],
      "When no task is running, summary polling must downshift instead of staying at three seconds");

    const fetchesBeforeHide = fetchCount;
    dom.document.visibilityState = "hidden";
    for (const listener of visibilityListeners) listener();
    assert.equal(timers.size, 0, "A hidden page must cancel its scheduled summary poll");
    assert.equal(fetchCount, fetchesBeforeHide, "Hiding the page must not trigger another summary request");

    dom.document.visibilityState = "visible";
    for (const listener of visibilityListeners) listener();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(fetchCount, fetchesBeforeHide + 1, "Returning to the page refreshes summaries once");
    assert.deepEqual([...timers.values()].map((timer) => timer.delay), [30000]);
  } finally {
    controller.dispose();
    assert.equal(visibilityListeners.size, 0, "Disposal removes the visibility listener");
    assert.equal(timers.size, 0, "Disposal cancels adaptive polling");
    global.document = originalDocument;
  }
}

async function verifyClickedMarkerWriteFailureIsNotAnActivationError() {
  const originalDocument = global.document;
  const dom = fakeTaskListDom();
  global.document = dom.document;
  const activationErrors = [];
  const storageErrors = [];
  const controller = mountWorkspaceTaskList({
    root: dom.root,
    userId: "user_a",
    draftStore: { list: async () => [] },
    fetchSummaries: async () => ({ tasks: [{
      id: "task_clicked_storage_mark",
      title: "Clicked storage mark failure",
      workflowType: "single",
      state: "completed",
      updatedAt: "2026-08-12T09:00:00.000Z",
      resultUpdatedAt: "2026-08-12T09:00:00.000Z"
    }] }),
    resultReadStore: {
      list: async () => [],
      markSeen: async () => { throw new Error("clicked write unavailable"); }
    },
    coordinator: { activate: async () => ({ task: { id: "task_clicked_storage_mark" } }) },
    onActivationError: (error) => activationErrors.push(error.message),
    onResultReadError: (error) => storageErrors.push(error.message),
    intervalMs: 60_000
  });
  try {
    controller.start();
    await controller.refresh();
    await dom.click(dom.rendered()[0]);
    assert.deepEqual(activationErrors, [], "marker persistence failure must not be reported as activation failure");
    assert.deepEqual(storageErrors, ["clicked write unavailable"]);
    assert.equal(dom.rendered()[0].dataset.workspaceId, "task_clicked_storage_mark");
  } finally {
    controller.dispose();
    global.document = originalDocument;
  }
}

async function verifyUnreadClearsOnlyAfterSuccessfulOpen() {
  const originalDocument = global.document;
  const dom = fakeTaskListDom();
  global.document = dom.document;
  const task = {
    id: "task_b",
    title: "Background task",
    workflowType: "single",
    state: "completed",
    updatedAt: "2026-08-12T03:00:00.000Z",
    resultUpdatedAt: "2026-08-12T03:00:00.000Z"
  };
  const seen = [];
  const readRecords = [];
  const activationErrors = [];
  let activationOutcome = "reject";
  const controller = mountWorkspaceTaskList({
    root: dom.root,
    userId: "user_a",
    draftStore: { list: async () => [] },
    fetchSummaries: async () => ({ tasks: [task] }),
    resultReadStore: {
      list: async () => readRecords.map((record) => ({ ...record })),
      markSeen: async (...args) => {
        seen.push(args);
        const record = { userId: args[0], taskId: args[1], resultUpdatedAt: args[2] };
        readRecords.splice(0, readRecords.length, record);
        return record;
      }
    },
    coordinator: {
      activate: async () => {
        if (activationOutcome === "reject") throw new Error("detail failed");
        if (activationOutcome === "missing") return null;
        return { task };
      }
    },
    onActivationError: (error) => activationErrors.push(error.message),
    intervalMs: 60_000
  });
  try {
    controller.start();
    await controller.refresh();
    const entry = dom.rendered()[0];
    assert.equal(entryHasUnread(entry), true, "a background result must render an unread dot");

    await dom.click(entry);
    assert.deepEqual(seen, [], "a rejected activation must not move the read marker");
    assert.deepEqual(activationErrors, ["detail failed"]);

    activationOutcome = "missing";
    await dom.click(entry);
    assert.deepEqual(seen, [], "an empty activation must not move the read marker");
    assert.equal(activationErrors.length, 2, "an empty activation must use the activation-error path");

    activationOutcome = "success";
    await dom.click(entry);
    assert.deepEqual(seen, [["user_a", "task_b", "2026-08-12T03:00:00.000Z"]]);
    assert.equal(entryHasUnread(dom.rendered()[0]), false);
  } finally {
    controller.dispose();
    global.document = originalDocument;
  }
}

async function verifyActiveRefreshDoesNotConsumeNewerResult() {
  const originalDocument = global.document;
  const dom = fakeTaskListDom();
  global.document = dom.document;
  let activeRef = { source: "server-task", id: "task_other" };
  let tasks = [{
    id: "task_a",
    title: "Active task",
    workflowType: "single",
    state: "completed",
    updatedAt: "2026-08-12T04:00:00.000Z",
    resultUpdatedAt: "2026-08-12T04:00:00.000Z"
  }];
  const readRecords = [];
  const controller = mountWorkspaceTaskList({
    root: dom.root,
    userId: "user_a",
    draftStore: { list: async () => [] },
    fetchSummaries: async () => ({ tasks }),
    resultReadStore: {
      list: async () => readRecords.map((record) => ({ ...record })),
      markSeen: async (...args) => {
        const record = { userId: args[0], taskId: args[1], resultUpdatedAt: args[2] };
        readRecords.splice(0, readRecords.length, record);
        return record;
      }
    },
    coordinator: {
      activate: async () => {
        activeRef = { source: "server-task", id: "task_a" };
        return { task: tasks[0] };
      }
    },
    getActiveWorkspaceRef: () => activeRef,
    intervalMs: 60_000
  });
  try {
    controller.start();
    await controller.refresh();
    await dom.click(dom.rendered()[0]);
    assert.equal(readRecords[0].resultUpdatedAt, "2026-08-12T04:00:00.000Z",
      "Successful activation records the marker that was rendered");

    tasks = [{
      ...tasks[0],
      updatedAt: "2026-08-12T04:01:00.000Z",
      resultUpdatedAt: "2026-08-12T04:01:00.000Z"
    }];
    await controller.refresh();
    assert.equal(entryHasUnread(dom.rendered()[0]), false);
    activeRef = { source: "server-task", id: "task_other" };
    await controller.refresh();
    assert.equal(readRecords[0].resultUpdatedAt, "2026-08-12T04:00:00.000Z",
      "Periodic refresh must not mark a newer active result as rendered");
    assert.equal(entryHasUnread(dom.rendered()[0]), true,
      "A newer result received while active must become unread after switching away");
  } finally {
    controller.dispose();
    global.document = originalDocument;
  }
}

async function verifyClickMarksOnlyTheRenderedMarker() {
  const originalDocument = global.document;
  const dom = fakeTaskListDom();
  global.document = dom.document;
  let tasks = [{
    id: "task_race",
    title: "Race task",
    workflowType: "single",
    state: "completed",
    updatedAt: "2026-08-12T05:00:00.000Z",
    resultUpdatedAt: "2026-08-12T05:00:00.000Z"
  }];
  const activation = deferred();
  const seen = [];
  const controller = mountWorkspaceTaskList({
    root: dom.root,
    userId: "user_a",
    draftStore: { list: async () => [] },
    fetchSummaries: async () => ({ tasks }),
    resultReadStore: {
      list: async () => [],
      markSeen: async (...args) => {
        seen.push(args);
        return { userId: args[0], taskId: args[1], resultUpdatedAt: args[2] };
      }
    },
    coordinator: { activate: async () => activation.promise },
    intervalMs: 60_000
  });
  try {
    controller.start();
    await controller.refresh();
    const clickedEntry = dom.rendered()[0];
    const clickPromise = dom.click(clickedEntry);
    tasks = [{ ...tasks[0], updatedAt: "2026-08-12T06:00:00.000Z", resultUpdatedAt: "2026-08-12T06:00:00.000Z" }];
    await controller.refresh();
    activation.resolve({ task: tasks[0] });
    await clickPromise;
    assert.deepEqual(seen, [["user_a", "task_race", "2026-08-12T05:00:00.000Z"]]);
  } finally {
    controller.dispose();
    global.document = originalDocument;
  }
}

async function verifyTaskClickShowsActivatingThenActiveState() {
  const originalDocument = global.document;
  const dom = fakeTaskListDom();
  global.document = dom.document;
  const activation = deferred();
  let activeRef = { source: "server-task", id: "task_other", workflowType: "sku_image" };
  const task = {
    id: "task_visual_feedback", title: "Visual feedback task", workflowType: "sku_image",
    state: "generating", updatedAt: "2026-08-20T03:00:00.000Z"
  };
  const previousTask = {
    id: "task_other", title: "Previously active task", workflowType: "sku_image",
    state: "generating", updatedAt: "2026-08-20T02:59:00.000Z"
  };
  const controller = mountWorkspaceTaskList({
    root: dom.root,
    userId: "user_a",
    draftStore: { list: async () => [] },
    fetchSummaries: async () => ({ tasks: [task, previousTask] }),
    resultReadStore: { list: async () => [], markSeen: async () => {} },
    coordinator: {
      activate: async (workspaceRef) => {
        await activation.promise;
        activeRef = workspaceRef;
        return { task };
      }
    },
    getActiveWorkspaceRef: () => activeRef,
    intervalMs: 60_000
  });
  try {
    controller.start();
    await controller.refresh();
    assert.match(dom.rendered()[1].className, /is-active/, "The previously opened task starts selected");
    const opening = dom.click(dom.rendered()[0]);
    const [activatingEntry, previousEntry] = dom.rendered();
    assert.match(activatingEntry.className, /is-activating/, "A clicked task acknowledges activation before its detail loads");
    assert.match(activatingEntry.className, /is-active/, "The clicked task becomes the sole visual selection immediately");
    assert.equal(activatingEntry.children[0]["aria-busy"], "true");
    assert.equal(activatingEntry.children[0]["aria-current"], "true");
    assert.doesNotMatch(previousEntry.className, /is-active/, "The previous task loses its selected border immediately");
    assert.equal(previousEntry.children[0]["aria-current"], undefined);

    activation.resolve();
    await opening;
    const activeEntry = dom.rendered()[0];
    assert.match(activeEntry.className, /is-active/, "The opened task remains visibly selected");
    assert.doesNotMatch(activeEntry.className, /is-activating/);
    assert.equal(activeEntry.children[0]["aria-current"], "true");
  } finally {
    controller.dispose();
    global.document = originalDocument;
  }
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
  await verifyClickedMarkerWriteFailureIsNotAnActivationError();
  await verifyActiveTaskDoesNotPersistUnrenderedMarker();
  await verifyAdaptiveSummaryPollingLifecycle();
  await verifyReadMarkerListFailureStillRendersTasks();
  await verifyNewSkuWaitsForWorkspaceDeactivation();
  await verifyHomepageEntryCreatesIsolatedSuiteAndSingleDrafts();
  await verifyHomepageButtonsUseTheWorkspaceEntryProducer();
  await verifyHomepageEntryRefreshStaysWithOriginSession();
  await verifyPromotionKeepsAnotherDraftActive();
  await verifyPromotionIdentitySurvivesRefreshFailure();
  await verifyCopiedServerTaskActivationUsesCoordinator();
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
  await verifyRefreshRequestedDuringApplyLoadsAgain();
  await verifyDeleteSuccessSurvivesRefreshFailure();
  await verifyDeleteDialogPendingFeedback();
  await verifyDeleteAllWorkflowTasks();
  await verifyBulkDeleteDoesNotFlashBackDuringRefresh();
  await verifyBulkDeleteDisposalReleasesDialog();
  await verifyFailedServerDeleteRefreshesCurrentState();
  await verifyOverlappingServerDeleteFailuresDoNotRestoreStaleDialogs();
  await verifyFailedServerDeleteSurvivesRefreshFailure();
  await verifyUnreadClearsOnlyAfterSuccessfulOpen();
  await verifyActiveRefreshDoesNotConsumeNewerResult();
  await verifyClickMarksOnlyTheRenderedMarker();
  await verifyTaskClickShowsActivatingThenActiveState();
  await verifyCapturedPromotionHandleStaysInOriginSession();
  await verifyCapturedDraftHandleNeverMutatesNewSession();
  verifyLatestSessionEpochRejectsStaleInitializer();
})()
  .then(() => process.stdout.write(`${JSON.stringify({ ok: true, cases: 162 })}\n`))
  .catch((error) => {
    process.stderr.write(`${error.stack || error.message}\n`);
    process.exitCode = 1;
  });
