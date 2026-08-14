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
const { dispatchGenerationWorkspace, startNewGenerationWorkflow } = require("../../app");
const lifecycle = require("../../generationLifecycle");
const singleOutput = require("../../singleOutputState");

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

const html = fs.readFileSync(path.join(projectRoot, "index.html"), "utf8");
const styles = fs.readFileSync(path.join(projectRoot, "styles.css"), "utf8");
const app = fs.readFileSync(path.join(projectRoot, "app.js"), "utf8");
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
assert.match(styles, /\.generation-task-unread\s*\{[^}]*background:\s*var\(--danger\)/s);
assert(html.indexOf('<script src="workspaceDraftStore.js"></script>') < html.indexOf('<script src="workspaceResultReadStore.js"></script>'));
assert(html.indexOf('<script src="workspaceResultReadStore.js"></script>') < html.indexOf('<script src="workspaceTaskList.js"></script>'));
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
assert(app.includes("async updateDraft(localDraftId, changes)"));
assert(app.includes("async markQueued(localDraftId, taskId)"));
assert(!app.includes("updateActiveDraft(changes)"));
assert.match(app, /updateDraft\?\.\(localDraftId,/);
assert.match(app, /markQueued\?\.\(localDraftId, task\.id\)/);
const renderWorkspaceSection = app.slice(
  app.indexOf("renderWorkspace: async (workspace, context)"),
  app.indexOf("generationWorkspaceTaskList =", app.indexOf("renderWorkspace: async (workspace, context)"))
);
assert.match(renderWorkspaceSection, /const rendered = await dispatchGenerationWorkspace/);
assert(
  renderWorkspaceSection.indexOf("generationActiveWorkspaceRef = context.workspaceRef")
    > renderWorkspaceSection.indexOf("await dispatchGenerationWorkspace"),
  "The externally visible workspace ref must commit only after rendering"
);
assert.match(
  renderWorkspaceSection,
  /if \(context\.isCurrent\(\)\) generationActiveWorkspaceRef = context\.workspaceRef/,
  "The external workspace ref must use the coordinator activation token"
);
const restoreSingleSection = app.slice(
  app.indexOf("async function restoreSingleDraft"),
  app.indexOf("function openSingleServerTask")
);
assert.match(restoreSingleSection, /disposeSingleTask\(\);\s*const workspaceToken = singleWorkspaceRuntime\.openToken/);
assert(
  restoreSingleSection.indexOf("if (workspaceToken !== singleWorkspaceRuntime.openToken) return")
    > restoreSingleSection.indexOf('apiRequest("/api/reference-assets?limit=200"'),
  "Single draft restoration must reject a late asset response"
);
assert(
  restoreSingleSection.indexOf("if (workspaceToken !== singleWorkspaceRuntime.openToken) return")
    < restoreSingleSection.indexOf("FrameAssetLibrary.replace"),
  "Single draft restoration must validate its token before asset DOM state writes"
);
const generateSingleSection = app.slice(
  app.indexOf("async function generateSingle()"),
  app.indexOf('document.querySelector("#generateSingle").addEventListener')
);
const prePollingSingleSection = generateSingleSection.slice(0, generateSingleSection.indexOf("const polling ="));
assert(
  (prePollingSingleSection.match(/if \(workspaceToken !== singleWorkspaceRuntime\.openToken\) return/g) || []).length >= 7,
  "Single generation must revalidate its workspace after every setup await"
);
assert.match(generateSingleSection, /prepareProductCardSubmission\("single", \(\) => productFacts\)/);
assert.match(generateSingleSection, /const imageType = normalizeImageType[\s\S]*const workspaceToken = singleWorkspaceRuntime\.openToken[\s\S]*await window\.FrameGenerationWorkspace/);
assert.match(generateSingleSection, /const singleSubmissionAssets = workflowAssets\("single", \{ includeProductCard: false \}\)/);
const openTaskSection = app.slice(app.indexOf("async function openTask(taskId"), app.indexOf("function disposeActiveSuiteTask"));
assert.match(openTaskSection, /const detail =[\s\S]*if \(openToken !== suiteWorkspaceRuntime\.openToken \|\| context\.signal\?\.aborted\) return/);
assert.equal(
  (openTaskSection.match(/catch\(\(error\) => \{\s*if \(openToken !== suiteWorkspaceRuntime\.openToken \|\| context\.signal\?\.aborted\) return/g) || []).length,
  2,
  "Both suite polling rejection handlers must reject stale feedback"
);
assert.match(openTaskSection, /catch\(\(error\) => \{\s*if \(singleOpenToken !== singleWorkspaceRuntime\.openToken \|\| context\.signal\?\.aborted\) return/);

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
      resultReadStore: { list: async () => [], markSeen: async () => {} },
      fetchSummaries: () => summaries.promise,
      coordinator: { activate: () => {} }
    });
    const refresh = controller.refresh();
    controller.dispose();
    drafts.resolve([]);
    summaries.resolve({ tasks: [] });
    await refresh;
    assert.equal(renderCount, 0, "a disposed user session must ignore its late summary response");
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
    onDeleted: async () => effects.push("cleaned"),
    refresh: async () => { throw new Error("refresh unavailable"); }
  });
  assert.deepEqual(effects, ["removed", "committed", "cleaned"]);
  assert.equal(result.deleted, true);
  assert.equal(result.syncError.message, "refresh unavailable");
}

function fakeTaskListDom() {
  let clickHandler;
  let rendered = [];
  const listElement = {
    replaceChildren(...children) { rendered = children; }
  };
  const root = {
    querySelector: (selector) => selector === "[data-generation-task-list]" ? listElement : null,
    addEventListener: (_name, handler) => { clickHandler = handler; },
    removeEventListener: () => {},
    contains: () => true
  };
  const document = {
    querySelector: () => null,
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
    click: (entry) => clickHandler({
      preventDefault: () => {},
      stopPropagation: () => {},
      target: {
        closest: (selector) => selector === "[data-workspace-source][data-workspace-id]" ? entry : null
      }
    })
  };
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

(async () => {
  await verifyClickedMarkerWriteFailureIsNotAnActivationError();
  await verifyActiveTaskDoesNotPersistUnrenderedMarker();
  await verifyReadMarkerListFailureStillRendersTasks();
  await verifyNewSkuWaitsForWorkspaceDeactivation();
  await verifySingleGenerationCannotCrossWorkspace();
  await verifyPollingRejectionsCannotCrossWorkspace();
  await verifyDisposedRefreshCannotRender();
  await verifyPartialProgressRendering();
  await verifyNewestRefreshWins();
  await verifyRefreshRequestedDuringApplyLoadsAgain();
  await verifyDeleteSuccessSurvivesRefreshFailure();
  await verifyUnreadClearsOnlyAfterSuccessfulOpen();
  await verifyActiveRefreshDoesNotConsumeNewerResult();
  await verifyClickMarksOnlyTheRenderedMarker();
})()
  .then(() => process.stdout.write(`${JSON.stringify({ ok: true, cases: 44 })}\n`))
  .catch((error) => {
    process.stderr.write(`${error.stack || error.message}\n`);
    process.exitCode = 1;
  });
