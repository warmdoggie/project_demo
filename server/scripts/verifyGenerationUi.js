const fs = require("fs");
const path = require("path");
const vm = require("vm");
const {
  bindSuiteRevisionSelector,
  captureSuiteRevisionTargets,
  suiteRevisionSelectionState,
  captureWorkspaceOperation,
  createSingleWorkspaceState,
  resetSuiteResultsView,
  resumeSingleAcceptedGeneration,
  resolveCurrentTaskOpen,
  singleRecoveryTarget,
  workspaceOperationOwnsProjection
} = require("../../app");
const lifecycle = require("../../generationLifecycle");
const singleOutput = require("../../singleOutputState");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

function verifyWorkspaceOperationGuard() {
  const operation = captureWorkspaceOperation({ taskId: "task_a", openToken: 7 });
  expect(workspaceOperationOwnsProjection(operation, { taskId: "task_a", openToken: 7 }),
    "An unchanged task projection owns its async completion");
  expect(!workspaceOperationOwnsProjection(operation, { taskId: "task_b", openToken: 8 }),
    "A late task-A completion must not mutate or navigate task B");
}

async function verifySingleTimeoutRecoveryReusesAcceptedTask() {
  const detail = { job: { id: "job_timeout", status: "failed", slots: [{
    id: "slot_timeout", status: "failed", failureCategory: "timeout",
    upstreamTaskId: "task_apimart_accepted", providerStatus: "processing"
  }] } };
  const target = singleRecoveryTarget(detail);
  expect(JSON.stringify(target) === JSON.stringify({
    jobId: "job_timeout", slotId: "slot_timeout", upstreamTaskId: "task_apimart_accepted"
  }), "a timed-out accepted single image exposes its original job and slot");
  const effects = [];
  const completed = { job: { id: "job_timeout", status: "succeeded" }, versions: [{ id: "version_late" }] };
  const result = await resumeSingleAcceptedGeneration({
    target,
    isCurrent: () => true,
    retrySlot: async ({ jobId, slotId }) => effects.push(`retry:${jobId}:${slotId}`),
    pollJob: async ({ jobId, onUpdate }) => {
      effects.push(`poll:${jobId}`);
      onUpdate({ job: { id: jobId, status: "polling" } });
      return completed;
    },
    onUpdate: (next) => effects.push(`update:${next.job.status}`)
  });
  expect(result === completed, "single recovery returns the completed original job");
  expect(JSON.stringify(effects) === JSON.stringify([
    "retry:job_timeout:slot_timeout", "poll:job_timeout", "update:polling"
  ]), "single recovery retries the existing slot and never creates a new generation job");
}

async function verifySingleTimeoutRecoveryCannotMutateNewWorkspace() {
  const retry = deferred();
  let current = true;
  let polls = 0;
  const recovery = resumeSingleAcceptedGeneration({
    target: { jobId: "job_old", slotId: "slot_old", upstreamTaskId: "task_old" },
    isCurrent: () => current,
    retrySlot: () => retry.promise,
    pollJob: async () => { polls += 1; }
  });
  current = false;
  retry.resolve();
  expect(await recovery === null && polls === 0,
    "a superseded recovery cannot poll or mutate the newly opened workspace");
}

function verifySuiteRevisionTargetsKeepSubmittedVersionIdentity() {
  const first = { dataset: { versionId: "version_1" } };
  const second = { dataset: { versionId: "version_2" } };
  const targets = captureSuiteRevisionTargets([first, second]);

  first.dataset.versionId = "version_3";
  second.dataset.versionId = "version_4";

  expect(targets[0].originalVersionId === "version_1" && targets[0].artboard === first,
    "A suite revision must keep the submitted version identity when an async refresh updates its artboard");
  expect(targets[1].originalVersionId === "version_2" && targets[1].artboard === second,
    "Each selected suite artboard must retain its own submitted version identity");
}

async function verifyLatestTaskOpenWins() {
  expect(typeof resolveCurrentTaskOpen === "function", "Task opening exposes its latest-request guard for behavioral verification");
  const taskA = deferred();
  const runtime = { openToken: 0, pollController: null };
  let visibleTaskId = "";
  const open = async (taskId, context = {}) => {
    const opened = await resolveCurrentTaskOpen({
      runtime,
      taskId,
      context,
      load: () => taskA.promise
    });
    if (opened) visibleTaskId = opened.detail.task.id;
  };

  const openA = open("task_a");
  await open("task_b", { detail: { task: { id: "task_b" } } });
  taskA.resolve({ task: { id: "task_a" } });
  await openA;

  expect(visibleTaskId === "task_b", "A delayed task GET must not overwrite the newer task view");
}

async function verifyMissingDetailFetchesAuthoritativeTask() {
  let fetchedTaskId = "";
  const opened = await resolveCurrentTaskOpen({
    runtime: { openToken: 0, pollController: null },
    taskId: "task_fresh",
    context: { detail: null },
    load: async (taskId) => {
      fetchedTaskId = taskId;
      return { task: { id: taskId }, jobs: [{ id: "job_fresh" }] };
    }
  });
  expect(fetchedTaskId === "task_fresh", "Invalidated result detail must fetch the authoritative task");
  expect(opened.detail.jobs[0].id === "job_fresh", "The freshly fetched task detail reaches rendering");
}

function verifySuiteResultResetClearsRealProjectionState() {
  const classes = new Set(["selected", "has-generated-preview", "revised"]);
  const selectorAttributes = new Map([["aria-pressed", "true"]]);
  const version = { textContent: "原版 V3" };
  const artboard = {
    hidden: true,
    dataset: {
      slotStatus: "succeeded", slotLabel: "已完成", slotId: "slot_a", slotInstanceId: "instance_a",
      versionId: "version_a", assetId: "asset_a", imageUrl: "/asset-a.png", verificationStatus: "passed"
    },
    classList: { remove: (...names) => names.forEach((name) => classes.delete(name)) },
    removeAttribute(name) { if (name === "data-revision-instruction") delete this.dataset.revisionInstruction; },
    querySelector(selector) {
      if (selector === ".slot-select") return { setAttribute: (name, value) => selectorAttributes.set(name, value) };
      if (selector === ".artboard-version") return version;
      return null;
    }
  };
  const historyActions = { hidden: false };
  const historyButton = { hidden: false };
  const selectedCount = { textContent: "1" };
  const revisionPrompt = { value: "Change A", disabled: false };
  const applyRevision = { disabled: false };
  const feedbackClasses = new Set(["show"]);
  const feedback = { textContent: "Task A complete", classList: { remove: (name) => feedbackClasses.delete(name) } };
  const resultStatus = { textContent: "已完成" };
  let clearedPreview = false;

  resetSuiteResultsView({
    artboards: [artboard],
    clearGeneratedPreview: () => { clearedPreview = true; },
    historyActions,
    historyButton,
    selectedCount,
    revisionPrompt,
    applyRevision,
    feedback,
    resultStatus
  });

  expect(clearedPreview, "Blank suite rendering must remove generated preview nodes");
  expect(artboard.dataset.slotStatus === "idle" && artboard.dataset.slotLabel === "等待生成", "Blank suite rendering must reset artboard state");
  expect(!("versionId" in artboard.dataset) && !("assetId" in artboard.dataset) && !("imageUrl" in artboard.dataset), "Blank suite rendering must remove generated identity metadata");
  expect(version.textContent === "V1" && artboard.hidden === false, "Blank suite rendering must restore the blank artboard projection");
  expect(!classes.has("selected") && !classes.has("revised") && selectorAttributes.get("aria-pressed") === "false", "Blank suite rendering must clear result selection and revision state");
  expect(historyActions.hidden && historyButton.hidden, "Blank suite rendering must hide history controls");
  expect(selectedCount.textContent === "0" && revisionPrompt.value === "" && revisionPrompt.disabled && applyRevision.disabled, "Blank suite rendering must reset revision controls");
  expect(feedback.textContent === "" && !feedbackClasses.has("show") && resultStatus.textContent === "等待生成", "Blank suite rendering must reset result metadata");
}

async function verifyAbortedTaskOpenCannotApply() {
  const loading = deferred();
  const controller = new AbortController();
  const opening = resolveCurrentTaskOpen({
    runtime: { openToken: 0, pollController: null },
    taskId: "task_aborted",
    context: { signal: controller.signal },
    load: () => loading.promise
  });
  controller.abort();
  loading.resolve({ task: { id: "task_aborted" } });
  expect(await opening === null, "An aborted task GET cannot apply its detail after await");
}

expect(
  lifecycle.jobProgressCopy({ requestedCount: 6, completedCount: 3, failedCount: 0, progress: 50 }) === "已完成 3/6 · 50%",
  "Progress copy should use exact completed count"
);
expect(
  lifecycle.singleJobProgressCopy({ requestedCount: 1, progress: 0, slots: [{ status: "submitting" }] })
    === "正在向 APIMart 提交图片",
  "A single-image job should expose its submitting stage instead of 0%"
);
expect(
  lifecycle.singleJobProgressCopy({ requestedCount: 1, progress: 0, slots: [{ status: "polling", upstreamTaskId: "task_single_polling" }] })
    === "任务已提交，正在等待 APIMart 生成结果",
  "A single-image job should expose its accepted provider stage"
);
expect(
  lifecycle.singleJobProgressCopy({ requestedCount: 1, progress: 0, slots: [{ status: "waiting_recovery", upstreamTaskId: "task_single_recovery" }] })
    === "APIMart 任务已提交，网络暂时中断，正在恢复查询；不会重复提交",
  "A single-image job should expose interrupted polling recovery"
);
expect(
  lifecycle.singleJobProgressCopy({ requestedCount: 1, progress: 0, slots: [{ status: "saving", upstreamTaskId: "task_single_saving" }] })
    === "正在保存图片",
  "A single-image job should expose its saving stage"
);
expect(
  lifecycle.singleJobProgressCopy({ requestedCount: 1, progress: 0, slots: [{ status: "verifying", upstreamTaskId: "task_legacy_verifying" }] })
    === "正在完成图片",
  "A single-image job must not advertise the paused fidelity stage"
);
expect(
  lifecycle.jobProgressCopy({ requestedCount: 6, completedCount: 5, failedCount: 1, progress: 100 }) === "成功 5/6 · 1 张失败",
  "Partial failure copy should not imply full success"
);
expect(
  lifecycle.slotStatusCopy({ status: "waiting_recovery", upstreamTaskId: "task_1" }).includes("不会重复提交"),
  "Recovery copy should reassure the user about duplicate billing"
);
expect(
  lifecycle.slotStatusCopy({ status: "failed", failureCategory: "proxy_unavailable" }).includes("网络连接暂不可用"),
  "Proxy failures should be actionable"
);
expect(
  lifecycle.slotStatusCopy({
    status: "failed",
    failureCategory: "content_policy",
    errorMessage: "Please try a new call. Your current call may be flagged as containing prohibited words or images."
  }) === "输入图片或描述可能触发供应商内容审核，请调整后重试",
  "Content-policy failures should use stable localized copy"
);
expect(
  lifecycle.slotStatusCopy({ status: "failed", failureCategory: "timeout", errorMessage: "连接 APIMart 超时，请检查代理或网络后重试。" }) === "连接图片生成服务超时，请稍后重试",
  "Short APIMart connection timeouts should not claim that generation exceeded six minutes"
);
expect(
  lifecycle.slotStatusCopy({ status: "failed", failureCategory: "timeout", providerStatus: "timeout", upstreamTaskId: "task_timeout" }) === "生成超过 6 分钟，请重试",
  "Generation timeouts should use the exact six-minute retry copy"
);
expect(lifecycle.slotStatusCopy({ status: "cancelled" }) === "已暂停", "Cancelled slots should show paused copy");
expect(lifecycle.isTaskSummaryTerminal("cancelled"), "Cancelled summaries should stop sidebar polling");
expect(lifecycle.isTaskSummaryTerminal("partial_cancelled"), "Partially cancelled summaries should stop sidebar polling");
expect(lifecycle.fidelityAcceptedForVersion({ verificationStatus: "passed" }, true), "Passed fidelity remains adoptable when verification is enabled");
expect(lifecycle.fidelityAcceptedForVersion({ verificationStatus: "not_required" }, false), "Not-required fidelity is adoptable while verification is paused");
expect(!lifecycle.fidelityAcceptedForVersion({ verificationStatus: "not_required" }, true), "Not-required fidelity is blocked after verification is re-enabled");
expect(!lifecycle.fidelityAcceptedForVersion({ verificationStatus: "manual_review_required" }, false), "Manual review remains blocked while automatic verification is paused");
expect(
  lifecycle.jobProgressCopy({ requestedCount: 6, completedCount: 2, failedCount: 4, terminalCount: 6, progress: 100 }).includes("仍缺少 4 张"),
  "Terminal partial failure should state the missing count"
);
expect(
  lifecycle.jobProgressCopy({ requestedCount: 6, completedCount: 4, manualReviewCount: 2, terminalCount: 6, progress: 100 }).includes("2 张待人工确认"),
  "Terminal fidelity review should not be presented as ordinary completion"
);
expect(lifecycle.revisionSelectionCopy(3).includes("分别生成独立新版本"), "Batch copy should explain independent versions");
expect(!lifecycle.revisionSelectionCopy(1).includes("父版本"), "Public copy must not use forbidden terminology");
expect(!lifecycle.hasGeneratedVersion([]), "An empty suite has no generated image history");
expect(!lifecycle.hasGeneratedVersion([{ status: "deleted" }]), "Deleted suite versions do not expose image history");
expect(lifecycle.hasGeneratedVersion([{ status: "generated" }]), "A generated suite version exposes image history");
expect(singleOutput.stateForJob({}) === "empty", "A new single workspace starts empty");
expect(singleOutput.stateForJob({ job: { status: "running" }, versions: [] }) === "loading", "A running single job shows loading");
expect(singleOutput.stateForJob({ job: { status: "failed" }, versions: [] }) === "empty", "A failed single job returns to empty");
expect(
  singleOutput.stateForJob({ job: { status: "failed" }, versions: [{ id: "version_a", status: "generated" }] }) === "result",
  "A failed job keeps a usable version visible"
);
expect(
  singleOutput.stateForJob({ job: { status: "succeeded" }, versions: [{ id: "version_a", status: "deleted" }] }) === "empty",
  "Deleted single versions do not expose a result"
);
for (const status of ["succeeded", "manual_review_required", "partial_failed", "cancelled", "partial_cancelled"]) {
  expect(
    singleOutput.stateForJob({ job: { status }, versions: [] }) === "empty",
    `An empty ${status} single job does not expose success output`
  );
  expect(
    singleOutput.stateForJob({ job: { status }, versions: [{ id: "version_deleted", status: "deleted" }] }) === "empty",
    `A deleted-only ${status} single job does not expose success output`
  );
}
for (const status of ["cancelled", "partial_cancelled"]) {
  expect(
    singleOutput.stateForJob({ job: { status }, versions: [{ id: "version_usable", status: "generated" }] }) === "result",
    `A usable ${status} single result remains authoritative`
  );
  expect(
    singleOutput.terminalFailureMessage({ job: { status }, versions: [] }) === "生成任务已暂停",
    `An empty ${status} single job exposes stable cancellation copy`
  );
  expect(
    singleOutput.terminalFailureMessage({ job: { status }, versions: [{ id: "version_deleted", status: "deleted" }] }) === "生成任务已暂停",
    `A deleted-only ${status} single job exposes stable cancellation copy`
  );
  expect(
    singleOutput.terminalFailureMessage({ job: { status }, versions: [{ id: "version_usable", status: "generated" }] }) === null,
    `A usable ${status} single result suppresses cancellation copy`
  );
  expect(
    singleOutput.terminalTitle({ status }) === "单张图生成已暂停",
    `The ${status} terminal title must describe cancellation rather than failure`
  );
}
expect(
  singleOutput.latestUsableVersion([
    { id: "version_1", status: "generated", versionNumber: 1 },
    { id: "version_3", status: "deleted", versionNumber: 3 },
    { id: "version_2", status: "generated", versionNumber: 2 }
  ])?.id === "version_2",
  "A mixed single history selects its newest usable version"
);
expect(singleOutput.terminalFailureMessage({
  job: { status: "failed", slots: [{ status: "failed", lastErrorMessage: "Provider rejected image" }] },
  versions: []
}) === "图片生成失败，暂时无法确认原因。请稍后重试；若持续出现，请联系管理员。", "An unclassified terminal failure must not expose raw provider text");
expect(singleOutput.terminalFailureMessage({
  job: { status: "failed", slots: [{ status: "failed", errorMessage: "Provider timed out" }] },
  versions: []
}) === "图片生成失败，暂时无法确认原因。请稍后重试；若持续出现，请联系管理员。", "An unclassified raw error must not invent a timeout diagnosis");
expect(singleOutput.terminalFailureMessage({ job: { status: "failed" }, versions: [] }) === "生成任务未返回可用图片", "A failed terminal single job has fallback copy");
expect(singleOutput.terminalFailureMessage({ job: { status: "failed" }, versions: [{ id: "version_a" }] }) === null, "A usable version suppresses a terminal failure message");
for (const state of ["empty", "loading", "result"]) {
  const outputElements = { empty: {}, loading: {}, result: {} };
  singleOutput.apply(outputElements, state);
  expect(
    Object.values(outputElements).filter((element) => !element.hidden).length === 1,
    `The ${state} output state shows exactly one panel`
  );
}
const succeededRevision = (status = "succeeded", failureCategory) => ({
  status: "fulfilled",
  value: { detail: { job: { status, slots: [{ failureCategory }] } } }
});
const rejectedRevision = (message) => ({ status: "rejected", reason: new Error(message) });
expect(JSON.stringify(lifecycle.summarizeRevisionResults([succeededRevision(), succeededRevision()])) === JSON.stringify({
  succeeded: 2, failed: 0, timedOut: 0,
  message: "修改完成：2 张图片已分别生成独立新版本。"
}), "Successful revisions should report the exact success count");
expect(JSON.stringify(lifecycle.summarizeRevisionResults([succeededRevision(), succeededRevision("failed", "upstream")])) === JSON.stringify({
  succeeded: 1, failed: 1, timedOut: 0,
  message: "部分修改完成：成功 1 张，失败 1 张。"
}), "Partial revision failure should not claim full completion");
expect(lifecycle.summarizeRevisionResults([succeededRevision("failed", "timeout")]).message === "修改超时（已等待10分钟），请重试", "Revision timeout should be actionable");
expect(lifecycle.summarizeRevisionResults([rejectedRevision("network unavailable")]).message === "修改失败：图片生成失败，暂时无法确认原因。请稍后重试；若持续出现，请联系管理员。", "Unclassified revision failures must not expose raw errors");

const root = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
const promptWorkspace = fs.readFileSync(path.join(root, "promptOptimizationWorkspace.js"), "utf8");

function verifyFailedPromptSlotWithoutImageCanRetryInPlace() {
  const appended = [];
  const selector = { disabled: false, title: "" };
  const artboard = {
    dataset: {}, hidden: false,
    querySelector: (selectorName) => selectorName === ".slot-select" ? selector : null,
    append: (node) => appended.push(node)
  };
  const elements = new Map([
    [".temu-suite-history-actions", { hidden: false }],
    ["#temuViewHistory", { hidden: false }],
    ["#canvasStatus", { textContent: "" }],
    ["#temuResultStatus", { textContent: "" }]
  ]);
  const source = app.slice(app.indexOf("function legacySuiteArtboardCount()"), app.indexOf("function promptSuiteDetail"));
  const context = {
    activeGenerationReadOnly: false,
    clearGeneratedPreview() {},
    document: {
      createElement: () => ({ addEventListener(type, handler) { this[type] = handler; } }),
      querySelector: (selectorName) => elements.get(selectorName) || null,
      querySelectorAll: (selectorName) => selectorName === ".suite-artboard" ? [artboard] : []
    },
    FrameWorkspaceAccess: { canMutate: () => true },
    GenerationLifecycle: lifecycle
  };
  context.globalThis = context;
  vm.runInNewContext(`${source}\nglobalThis.testRenderSuiteJob = renderSuiteJob;`, context,
    { filename: "failed-prompt-slot-retry.behavior.js" });

  context.testRenderSuiteJob({
    task: { id: "task_failed_prompt_slot", ownerUserId: "designer_1" },
    job: {
      id: "job_failed_prompt_slot", taskId: "task_failed_prompt_slot", requestedCount: 1,
      slots: [{
        id: "slot_failed_prompt_slot", index: 1, status: "failed",
        promptOptimizationItemId: "prompt_item_failed_prompt_slot"
      }]
    },
    versions: [],
    assets: []
  });

  expect(appended.some((node) => node.className === "fidelity-retry-action" && node.textContent === "重新生成此图"),
    "A failed Prompt image slot exposes in-place regeneration even when no image version exists");
}

function verifyGeneratedPromptSlotExposesPromptAction() {
  const appended = [];
  const selector = { disabled: false, title: "" };
  const versionLabel = { textContent: "原版 V1" };
  const artboard = {
    dataset: {}, hidden: false,
    querySelector: (selectorName) => selectorName === ".slot-select"
      ? selector
      : selectorName === ".artboard-version" ? versionLabel : null,
    classList: { add() {} },
    prepend() {},
    append: (node) => appended.push(node)
  };
  const elements = new Map([
    [".temu-suite-history-actions", { hidden: false }],
    ["#temuViewHistory", { hidden: false }],
    ["#canvasStatus", { textContent: "" }],
    ["#temuResultStatus", { textContent: "" }]
  ]);
  let focusedSlot = null;
  const source = app.slice(app.indexOf("function legacySuiteArtboardCount()"), app.indexOf("function promptSuiteDetail"));
  const context = {
    activeGenerationReadOnly: false,
    API_BASE_URL: "",
    clearGeneratedPreview() {},
    imageUrlFromAsset: () => "/mock/prompt-action.png",
    document: {
      createElement: () => ({ addEventListener(type, handler) { this[type] = handler; }, setAttribute() {} }),
      querySelector: (selectorName) => elements.get(selectorName) || null,
      querySelectorAll: (selectorName) => selectorName === ".suite-artboard" ? [artboard] : []
    },
    FrameWorkspaceAccess: { canMutate: () => true },
    GenerationLifecycle: lifecycle,
    suiteRevisionSelectionState,
    window: { TemuPromptOptimization: { focusPromptItem: (slotInstanceId) => { focusedSlot = slotInstanceId; } } }
  };
  context.globalThis = context;
  vm.runInNewContext(`${source}\nglobalThis.testRenderSuiteJob = renderSuiteJob;`, context,
    { filename: "generated-prompt-slot-action.behavior.js" });

  context.testRenderSuiteJob({
    task: { id: "task_prompt_action", ownerUserId: "designer_1" },
    job: {
      id: "job_prompt_action", taskId: "task_prompt_action", requestedCount: 1,
      slots: [{ id: "slot_prompt_action", slotInstanceId: "suite_slot_01", index: 1, status: "succeeded", promptOptimizationItemId: "prompt_item_01" }]
    },
    versions: [{ id: "version_prompt_action", slotId: "suite_slot_01", promptOptimizationItemId: "prompt_item_01", assetId: "asset_prompt_action", versionNumber: 1 }],
    assets: [{ id: "asset_prompt_action", url: "/mock/prompt-action.png" }]
  });

  const promptAction = appended.find((node) => node.className === "prompt-view-action");
  expect(promptAction && promptAction.textContent === "查看 Prompt",
    "A generated Prompt image slot exposes a direct view-Prompt action");
  promptAction.click({ preventDefault() {}, stopPropagation() {} });
  expect(focusedSlot === "suite_slot_01",
    "View Prompt focuses the matching persisted Prompt item instead of opening the image lightbox");
}

async function verifySuiteRevisionRefreshCannotBreakAcceptedSubmission() {
  const revisionPrompt = { value: "Keep the product faithful" };
  const button = {
    disabled: false,
    textContent: "",
    addEventListener(_type, handler) { this.click = handler; }
  };
  const versionLabel = { textContent: "Original V1" };
  const artboard = {
    dataset: { versionId: "version_1" },
    classList: { add() {} },
    prepend(image) { this.image = image; },
    querySelector(selector) { return selector === ".artboard-version" ? versionLabel : null; }
  };
  let feedback = "";
  const source = app.slice(
    app.indexOf("document.querySelector(suiteUi.applyRevision).addEventListener"),
    app.indexOf("function setSingleFeedback")
  );
  const context = {
    activeGenerationReadOnly: false,
    apiRequest: async () => {
      artboard.dataset.versionId = "version_from_workspace_refresh";
      return { items: [{ originalVersionId: "version_1", jobId: "job_revision_1" }] };
    },
    captureSuiteRevisionTargets,
    captureSuiteOperation: () => ({ taskId: "task_1", openToken: 1 }),
    clearGeneratedPreview() {},
    document: {
      createElement: () => ({ className: "", src: "" }),
      querySelector: (selector) => selector === "#apply" ? button : revisionPrompt
    },
    GenerationLifecycle: {
      ...lifecycle,
      pollJob: async ({ onUpdate }) => {
        onUpdate({ job: { status: "running" } });
        return {
          job: { status: "succeeded" },
          versions: [{ id: "version_2", versionNumber: 2, assetId: "asset_2" }],
          assets: [{ id: "asset_2", url: "/revision-2.png" }]
        };
      }
    },
    imageUrlFromAsset: (asset) => asset.url,
    loadBackendGeneration: async () => ({}),
    selectedSuiteImages: new Set([artboard]),
    setSuiteFeedback: (message) => { feedback = message; },
    suiteOperationIsCurrent: () => true,
    suiteUi: { applyRevision: "#apply", revisionPrompt: "#prompt" }
  };
  vm.runInNewContext(source, context, { filename: "suite-revision-handler.behavior.js" });

  await button.click();

  expect(feedback.startsWith("修改完成"),
    "An accepted suite revision must not be reported as failed when workspace refresh changes the artboard version ID");
  expect(artboard.dataset.versionId === "version_2" && artboard.image?.src === "/revision-2.png",
    "The accepted revision result must still update the originally submitted artboard");
}

async function verifyRejectedSuiteRevisionRestoresSubmittedArtboard() {
  const revisionPrompt = { value: "Keep the product faithful" };
  const button = {
    disabled: false,
    textContent: "",
    addEventListener(_type, handler) { this.click = handler; }
  };
  const artboard = {
    dataset: {
      versionId: "version_1",
      slotStatus: "succeeded",
      slotLabel: "Generation complete"
    }
  };
  let feedback = "";
  const source = app.slice(
    app.indexOf("document.querySelector(suiteUi.applyRevision).addEventListener"),
    app.indexOf("function setSingleFeedback")
  );
  const context = {
    activeGenerationReadOnly: false,
    apiRequest: async () => { throw new Error("You do not have permission for this action"); },
    captureSuiteRevisionTargets,
    captureSuiteOperation: () => ({ taskId: "task_1", openToken: 1 }),
    document: {
      querySelector: (selector) => selector === "#apply" ? button : revisionPrompt
    },
    GenerationLifecycle: lifecycle,
    selectedSuiteImages: new Set([artboard]),
    setSuiteFeedback: (message) => { feedback = message; },
    suiteOperationIsCurrent: () => true,
    suiteUi: { applyRevision: "#apply", revisionPrompt: "#prompt" }
  };
  vm.runInNewContext(source, context, { filename: "suite-revision-handler.rejection.js" });

  await button.click();

  expect(artboard.dataset.slotStatus === "succeeded" && artboard.dataset.slotLabel === "Generation complete",
    "A revision rejected before acceptance must restore the selected artboard's prior projection");
  expect(feedback.includes("You do not have permission for this action"),
    "A rejected suite revision still exposes its actionable error");
}

function verifySuiteRevisionSelectionReasons() {
  expect(typeof suiteRevisionSelectionState === "function",
    "Suite revision selection exposes one tested availability decision");
  expect(suiteRevisionSelectionState({ readOnly: false, slotStatus: "succeeded", fidelityAccepted: true }).disabled === false,
    "An accepted generated image owned by the current user is selectable");
  expect(suiteRevisionSelectionState({ readOnly: false, slotStatus: "succeeded", fidelityAccepted: false }).disabled === false,
    "A succeeded historical image remains selectable for revision when its fidelity status was not required");
  expect(suiteRevisionSelectionState({ readOnly: true, slotStatus: "succeeded", fidelityAccepted: true }).title === "该任务为只读，只有创建者可以修改",
    "A foreign task explains its ownership restriction");
  expect(suiteRevisionSelectionState({ readOnly: false, slotStatus: "running", fidelityAccepted: true }).title === "图片生成完成后才能修改",
    "An unfinished image explains its generation restriction");
  expect(suiteRevisionSelectionState({ readOnly: false, slotStatus: "manual_review_required", fidelityAccepted: false }).disabled === true,
    "An image awaiting manual fidelity review cannot be revised before review completes");
}

function verifySuiteRevisionSelectorHandlesItsOwnClick() {
  const selectedImages = new Set();
  const classes = new Set();
  const attributes = new Map();
  const selector = {
    disabled: false,
    addEventListener(type, handler) { if (type === "click") this.click = handler; },
    setAttribute(name, value) { attributes.set(name, value); }
  };
  const artboard = {
    classList: {
      add(name) { classes.add(name); },
      remove(name) { classes.delete(name); }
    }
  };
  const sizes = [];
  bindSuiteRevisionSelector({
    artboard,
    selector,
    selectedImages,
    onChange: ({ selectedImages: nextSelection }) => sizes.push(nextSelection.size)
  });
  const event = { preventDefault() {}, stopPropagation() {} };

  selector.click(event);
  expect(selectedImages.has(artboard) && classes.has("selected") && attributes.get("aria-pressed") === "true",
    "The revision checkmark directly selects its artboard without relying on the outer card click");

  selector.click(event);
  expect(!selectedImages.has(artboard) && !classes.has("selected") && attributes.get("aria-pressed") === "false",
    "The revision checkmark directly deselects its artboard on a second click");
  expect(JSON.stringify(sizes) === JSON.stringify([1, 0]),
    "Each direct revision checkmark click projects the updated selection count");
}

function verifyCancelledTerminalClearsStaleSingleUi() {
  const elements = new Map();
  const elementFor = (selector) => {
    if (!elements.has(selector)) {
      elements.set(selector, {
        classList: { remove() {} },
        dataset: {},
        disabled: false,
        hidden: false,
        textContent: "stale result copy"
      });
    }
    return elements.get(selector);
  };
  const singleWorkspaceRuntime = { generated: true };
  const feedback = [];
  const source = app.slice(
    app.indexOf("function setSingleOutputState(state)"),
    app.indexOf("function createEmptyWorkflowData()")
  );
  const context = {
    document: { querySelector: elementFor },
    activeGenerationReadOnly: false,
    singleRecoveryTarget: () => null,
    setSingleFeedback: (message) => feedback.push(message),
    singleWorkspaceRuntime,
    updateSingleSaveButton() {},
    window: { FrameSingleOutputState: singleOutput }
  };
  context.globalThis = context;
  vm.runInNewContext(`${source}\nglobalThis.testSetSingleJobTerminalState = setSingleJobTerminalState;`, context,
    { filename: "single-terminal-state.behavior.js" });

  for (const status of ["cancelled", "partial_cancelled"]) {
    elementFor("#singleOutputEmpty").hidden = true;
    elementFor("#singleOutputLoading").hidden = true;
    elementFor("#singleGeneratedArt").hidden = false;
    elementFor("#singleAssistantText").textContent = "stale result copy";
    elementFor("#singleAssistantTitle").textContent = "stale result title";
    singleWorkspaceRuntime.generated = true;
    const applied = context.testSetSingleJobTerminalState({ job: { status }, versions: [] });
    expect(applied === true, `${status} must use the empty-terminal UI path`);
    expect(singleWorkspaceRuntime.generated === false, `${status} must clear stale generated state`);
    expect(elementFor("#singleOutputEmpty").hidden === false, `${status} must show the empty terminal panel`);
    expect(elementFor("#singleGeneratedArt").hidden === true, `${status} must hide stale result UI`);
    expect(elementFor("#singleAssistantText").textContent === "生成任务已暂停", `${status} must replace stale result copy`);
    expect(elementFor("#singleAssistantTitle").textContent === "单张图生成已暂停", `${status} must show a cancellation title`);
    expect(feedback.at(-1) === "生成任务已暂停", `${status} must reset feedback through the terminal path`);
  }
}

verifyCancelledTerminalClearsStaleSingleUi();
const singleA = createSingleWorkspaceState();
const singleB = createSingleWorkspaceState();
singleA.restore({ productFacts: { productName: "A" }, prompt: "Prompt A", selectedTargets: ["background"] });
singleB.restore({ productFacts: { productName: "B" }, prompt: "Prompt B", selectedTargets: ["copy"] });
expect(singleA.capture().productFacts.productName === "A", "Single workspace A retains its own facts");
expect(singleB.capture().productFacts.productName === "B", "Single workspace B retains its own facts");
expect(singleA.capture().prompt === "Prompt A", "Single workspace A retains its own prompt");
expect(singleB.capture().selectedTargets[0] === "copy", "Single workspace B retains its own revision targets");
const styles = fs.readFileSync(path.join(root, "styles.css"), "utf8");
expect(!html.includes('data-view="suite"'), "Standalone suite navigation is removed");
expect(!html.includes('id="suiteView"'), "Standalone suite view is removed");
expect(app.includes('requestedName === "suite" ? "promptOptimization" : requestedName'), "Legacy suite navigation redirects to the unified workspace");
expect(html.includes('id="temuSuiteRevisionPrompt"'), "Unified result stage exposes revision input");
expect(!html.includes('id="temuSaveSelectedSuite"'), "Auto-saved suite results do not expose a redundant save button");
expect(app.includes('revisionPrompt: "#temuSuiteRevisionPrompt"'), "Suite interactions use the unified revision control");
expect(!app.includes('saveSelection: "#temuSaveSelectedSuite"'), "Suite UI config no longer references the removed save button");
expect(!html.includes('id="suiteCandidateCount"'), "Suite UI must not describe six outputs as candidates");
expect(!html.includes('id="suitePlatform"') && !html.includes('id="singlePlatform"') && !html.includes('id="platform"'), "Platform selectors must be removed");
expect(app.includes('method === "singleConversation" ? "single_conversation" : method')
  && app.includes("void launchGenerationWorkflow(workflowType).catch"),
"Primary suite, single, and conversational entries must activate isolated drafts before opening their workbenches");
expect(!app.includes("selectedSuiteCandidateCount"), "Legacy candidate-count semantics must be removed");
expect(!app.includes("requestedCount: 6,"), "Suite submission should not hard-code six candidates");
expect(styles.includes(".assistant-message"), "Assistant status card should have an explicit visual treatment");
expect(styles.includes("border-radius: var(--control-radius)"), "Assistant status card should use the rounded control language");
expect(!html.includes("<span>72%</span>"), "The hard-coded 72 percent must be removed");
expect(!/generated:\s*85/.test(app), "Generated tasks must not be fixed at 85 percent");
expect((html.match(/class="suite-artboard generation-slot/g) || []).length === 6, "Suite canvas should contain six pending generation slots");
expect(html.includes("data-slot-status=\"idle\""), "Generation slots should expose a truthful status state");
expect(html.includes("保存当前单张"), "Single-image save action remains available");
expect(app.includes("data-task-id"), "Workspace actions should carry a task ID");
expect(app.includes("async function openTask(taskId, context = {})"), "Workspace should open a specific persisted task in coordinator context");
expect(app.includes("function promptSuiteDetail"), "Suite canvas should adapt independent Prompt jobs into its render contract");
expect(app.includes("detail.promptSuite"), "Suite canvas should consume the persisted Prompt-suite projection");
const openTaskSection = app.slice(app.indexOf("async function openTask(taskId, context = {})"), app.indexOf("window.FrameSuiteWorkspace"));
expect(openTaskSection.includes('showView("promptOptimization")'), "Suite tasks open in the unified workspace");
expect(!openTaskSection.includes('window.TemuPromptOptimization?.setStage("results")'), "Reopened suite tasks keep their snapshot-derived stage");
expect(!openTaskSection.includes('showView("suite")'), "No task opens the removed standalone suite view");
const suiteRenderSection = app.slice(app.indexOf("function renderSuiteJob"), app.indexOf("function promptSuiteDetail"));
expect(
  /id="temuViewHistory"[^>]*data-view-target="history"[^>]*\bhidden\b/.test(html),
  "Suite history shortcut starts hidden and targets saved history"
);
expect(
  suiteRenderSection.includes("GenerationLifecycle.hasGeneratedVersion(detail.versions)"),
  "Suite history shortcut appears after the first generated version"
);
expect(styles.includes(".temu-suite-history-actions"), "Suite history shortcut has a dedicated result-panel layout");
expect(suiteRenderSection.includes("artboard.dataset.slotInstanceId"), "Rendered suite slots retain Prompt slot identity");
expect(suiteRenderSection.includes("GenerationLifecycle.versionForSlot"), "Suite rendering resolves output versions by persistent slot identity");
expect(!suiteRenderSection.includes("candidateIndex === slot.index"), "Suite rendering must not collapse independent jobs through their local candidate index");
const suiteClickSection = app.slice(
  app.indexOf('artboard.addEventListener("click"'),
  app.indexOf('artboard.addEventListener("dblclick"')
);
expect(suiteClickSection.includes("showImageLightbox(url, suiteArtboardTitle(artboard))"), "Single-clicking a suite image opens the zoomable lightbox");
expect(!suiteClickSection.includes("openFidelityReview"), "Single-clicking a suite image does not request a fidelity report");
expect(!app.includes('artboard.addEventListener("dblclick"'), "Suite image preview has no legacy double-click listener");
expect(suiteRenderSection.includes("openFidelityReview"), "Manual-review action still opens the fidelity report");
expect(app.includes("window.FrameSuiteWorkspace"), "Suite canvas should expose a narrow task-opening bridge");
expect(app.includes("GenerationLifecycle.pollJob"), "Generation should poll persisted job state");
expect(typeof lifecycle.pollPromptSuiteTask === "function", "Prompt suites should expose task-level polling");
expect(typeof lifecycle.versionForSlot === "function", "Suite rendering should expose one identity-based version resolver");
const independentPromptSlots = Array.from({ length: 6 }, (_, index) => ({
  id: `job_${index + 1}_slot_1`,
  slotInstanceId: `suite_slot_0${index + 1}`,
  promptOptimizationItemId: `prompt_item_${index + 1}`,
  index: index + 1
}));
const independentPromptVersions = independentPromptSlots.map((slot, index) => ({
  id: `version_${index + 1}`,
  slotId: slot.slotInstanceId,
  promptOptimizationItemId: slot.promptOptimizationItemId,
  candidateIndex: 1,
  versionNumber: 1
}));
expect(
  independentPromptSlots.map((slot) => lifecycle.versionForSlot(independentPromptVersions, slot)?.id).join(",")
    === "version_1,version_2,version_3,version_4,version_5,version_6",
  "Six independent Prompt jobs must map to six distinct suite slots even though every candidateIndex is 1"
);
expect(lifecycle.promptSuiteIsTerminal({ promptSuite: { entries: [{ status: "succeeded" }, { status: "failed" }] } }), "Succeeded and failed Prompt slots should finish suite polling");
expect(!lifecycle.promptSuiteIsTerminal({ promptSuite: { entries: [{ status: "succeeded" }, { status: "running" }] } }), "Running Prompt slots should keep suite polling active");
expect(app.includes("GenerationLifecycle.pollPromptSuiteTask"), "Prompt suite canvas should poll the persisted task projection");
expect(app.includes("verificationStatus: entry.verificationStatus"), "Prompt suite canvas should retain projected fidelity state");
expect(app.includes("fidelity-review-action"), "Manual review slots expose a review action");
expect(app.includes("fidelity-retry-action"), "Failed fidelity slots should expose a targeted regeneration action");
expect(app.includes("prompt-view-action"), "Generated suite slots should expose a direct Prompt-view action");
expect(styles.includes(".prompt-view-action"), "The Prompt-view action should have dedicated result-card styling");
expect(promptWorkspace.includes("item.renderedPromptText"), "Prompt view should expose the actual execution Prompt when it exists");
expect(promptWorkspace.includes("实际执行 Prompt"), "Prompt view should label the actual execution Prompt clearly");
expect(app.includes("async function reuseLibraryAssets"), "Generation should convert library selections to task assets");
expect(app.includes("/assets/from-reference-library"), "Generation should reuse library files without uploading them again");
expect(!app.includes("suiteOpenToken"), "Suite polling should not retain the legacy global token");
expect(app.includes("openToken !== suiteWorkspaceRuntime.openToken"), "Suite polling should guard against cross-task rerenders");
expect(app.includes("context.signal?.aborted"), "Suite polling should reject stale coordinator contexts");
expect(app.includes("suiteGenerated = detail.versions.length > 0;"), "Partially generated suite images should become previewable before the job finishes");
expect(app.includes("/api/revision-batches"), "AI repair should use persisted revision batches");
expect(app.includes("/selection"), "Adopted versions should be persisted through the API");
expect(app.includes("selectedSuiteImages"), "Suite repair should support selecting multiple images");
const suiteRevisionHandler = app.slice(
  app.indexOf('document.querySelector(suiteUi.applyRevision).addEventListener'),
  app.indexOf("function setSingleFeedback")
);
expect(suiteRevisionHandler.includes("const settled = await Promise.allSettled"), "Suite revision handler should retain every terminal result");
expect(suiteRevisionHandler.includes("GenerationLifecycle.summarizeRevisionResults(settled)"), "Suite revision handler should summarize success and failure truthfully");
expect(suiteRevisionHandler.includes('artboard.dataset.slotStatus = "failed"'), "Rejected revision polling should mark its own artboard failed");
expect(app.includes("slot-select"), "Suite cards should expose a separate selection control");
expect(html.includes("slot-preview"), "Suite cards should keep preview separate from selection");
expect(app.includes("imageLightboxScale"), "Image preview should support zoom state");
expect(app.includes('document.querySelector("#imageLightboxImage")?.addEventListener("wheel"'), "Image preview keeps wheel zoom");
expect(app.includes('event.target.id === "imageLightbox"'), "Image preview keeps backdrop close");
expect(app.includes("task, job: latestJob, versions, assets, fidelityVerificationEnabled: detail.fidelityVerificationEnabled"), "Reopened single tasks should restore their persisted version and fidelity policy");
expect(!html.includes("前端交互演示 · 暂未调用真实模型"), "Suite page should not claim the real task flow is only a front-end demo");
expect(!html.includes("在线 · 前端模拟"), "AI assistant should not claim revisions are simulated");
expect(!app.includes('button.textContent = isSaved ? "已保存" : "保存"'), "Adoption control should not revert to save terminology");
expect(app.includes("data-task-description-toggle"), "Root workspace should expose a task-description toggle");
expect(app.includes("task-description"), "Root workspace should mark task descriptions");
expect(app.includes("is-expanded"), "Root workspace should toggle expanded task descriptions");
expect(styles.includes("-webkit-line-clamp: 3"), "Root styles should clamp task descriptions to three lines");
expect(styles.includes(".task-row.is-expanded .task-description"), "Root styles should release the description clamp when expanded");
expect(!html.includes('id="saveSuiteDraft"'), "Suite page must not expose a draft-save action");
expect(!html.includes('id="saveSingleDraft"'), "Single page must not expose a draft-save action");
expect(!app.includes('document.querySelector("#saveSuiteDraft")'), "Suite draft-save handler must be removed");
expect(!app.includes('document.querySelector("#saveSingleDraft")'), "Single draft-save handler must be removed");
expect(/id="assistantActions"(?![^>]*\bhidden\b)/.test(html), "Suite save action must remain visible before a candidate is selected");
expect(!app.includes('document.querySelector("#assistantActions").hidden'), "Suite save action must not be hidden by generation state");
expect(!app.includes("function selectedUnsavedSuiteArtboards()"), "Removed suite save state has no orphan helper");
expect(!suiteRevisionHandler.includes('apiRequest("/api/versions/selection"'), "Removed suite save control has no click request");
expect(html.includes("保存历史"), "Navigation should name the page saved history");
expect(!html.includes("生成历史"), "Navigation and page copy should no longer call saved results generation history");
expect(app.includes('eyebrow: "保存历史"') && app.includes('title: "保存历史"'), "History page metadata should use saved history");
expect(!html.includes("先上传参考方向"), "Single assistant should not show the initial reference-direction card");
expect(/id="singleAssistantMessage"[^>]*\bhidden\b/.test(html), "Single assistant status card should start hidden");
expect(/id="singleAssistantActions"(?![^>]*\bhidden\b)/.test(html), "Single save action must remain visible before generation");
expect(html.includes('id="singlePackageText"') && html.includes('id="singleSkus"'), "Single workflow collects retained product facts before generation");
expect(html.includes('id="singleUsageAdvice"') && html.includes('id="singleModelProfile"'), "Single workflow retains usage advice and model requirements");
expect(
  !["singleIngredients", "singleAccessories", "singleCraft", "singleAfterSales"]
    .some((id) => html.includes(`id="${id}"`) || app.includes(`"${id}"`) || app.includes(`#${id}`)),
  "Single workflow removes the four retired product fact fields and references"
);
expect(!html.includes('id="singleAssistScopes"') && !html.includes("需要 AI 辅助的部分"), "Single workflow should not expose the redundant AI assist scope controls");
expect(!html.includes('name="singlePromptSource"'), "Single prompt source is inferred without redundant radio controls");
expect(!html.includes('id="singlePromptReviewed"'), "Generating the current image implicitly confirms the edited prompt");
expect(html.includes('class="single-prompt-toolbar"') && html.includes('id="generateSinglePromptDraft">AI 优化提示词</button>'), "Single prompt editor exposes one lightweight AI optimization action");
expect(/id="singlePrompt"[^>]*placeholder="输入简单想法或完整提示词/.test(html), "Single prompt editor explains that AI can expand a simple description");
expect(!app.includes('document.querySelector("#singlePromptReviewed")'), "Single generation has no redundant manual-review checkbox dependency");
expect(app.includes('requestedCount: 1'), "Single workflow always requests exactly one image");
const singleDraftSection = app.slice(app.indexOf('document.querySelector("#generateSinglePromptDraft").addEventListener'), app.indexOf('function currentSingleVersion()'));
expect(
  singleDraftSection.includes('const creativeDirection = document.querySelector("#singlePrompt").value.trim()')
    && /body:\s*\{[\s\S]*?creativeDirection[\s\S]*?\}/.test(singleDraftSection),
  "AI optimization uses the user's current description as its creative direction"
);
expect(singleDraftSection.includes('singleWorkspaceRuntime.promptSource = "ai"'), "AI optimization records the inferred AI prompt source");
expect(singleDraftSection.includes('apiRequest("/api/single-prompt-drafts"'), "The existing AI draft action still uses the prompt draft API");
const singleGenerationSection = app.slice(app.indexOf("async function generateSingle()"), app.indexOf('document.querySelector("#generateSingle").addEventListener'));
expect(html.includes('<script src="singleOutputState.js"></script>'), "Single output state loads before the application");
expect(app.includes("function setSingleOutputState(state)"), "Single output panels use one state application wrapper");
expect(!/singleOutput(?:Empty|Loading|GeneratedArt)"\)\.hidden\s*=/.test(app), "Single output panels are not toggled independently");
expect(singleGenerationSection.includes("FrameSingleOutputState.stateForJob(completed)"), "Single completion derives output state from the terminal payload");
expect(singleGenerationSection.includes("setSingleJobTerminalState(completed)"), "Single completion routes terminal jobs through the shared empty-state path");
expect(!singleGenerationSection.includes('setSingleOutputState("result")'), "Failed single completion is never forced into a result panel");
expect(singleGenerationSection.includes('if (completedOutputState !== "result")'), "Empty terminal completion exits before the success UI");
expect(singleGenerationSection.includes("setSingleJobTerminalState(completed)"), "Terminal completion clears stale output UI before returning");
expect(singleGenerationSection.includes('const promptSource = singleWorkspaceRuntime.promptSource;'), "Single generation snapshots the prompt source before awaits");
expect(singleGenerationSection.includes("promptSource,"), "Single task creation uses the captured prompt source");
const singleTaskOpenSection = app.slice(app.indexOf("async function openTask(taskId, context = {})"), app.indexOf("function disposeActiveSuiteTask"));
expect(singleTaskOpenSection.includes("setSingleJobTerminalState({ job: latestJob, versions })"), "Opening a terminal task clears stale result UI through the shared path");
expect(app.includes("FrameSingleOutputState.latestUsableVersion"), "Opening or polling a single task selects a usable version");
const singlePollingSection = singleGenerationSection.slice(singleGenerationSection.indexOf("const polling = GenerationLifecycle.pollJob"), singleGenerationSection.indexOf("const completed = await polling"));
expect(singlePollingSection.includes("FrameSingleOutputState.stateForJob(detail)"), "Fresh single polling derives output state on every update");
expect(singlePollingSection.includes("setSingleOutputState(outputState)"), "Fresh single polling routes output changes through the shared wrapper");
expect(singlePollingSection.includes("version?.assetId"), "Fresh single polling renders the selected usable version asset");
expect(singleGenerationSection.includes("setSingleEmptyTerminalState(`生成失败：${error.message}`"), "Request failure clears generating copy and controls");
expect(!singleGenerationSection.includes("singlePromptReviewed"), "Single generation does not block on a duplicate review action");
expect(singleGenerationSection.includes("promptReviewed: true"), "Clicking generate is persisted as prompt confirmation");
expect(singleGenerationSection.includes("const promptSource = singleWorkspaceRuntime.promptSource;") && singleGenerationSection.includes("promptSource,"), "Single generation uses the inferred prompt source snapshot");
expect(singleGenerationSection.includes("createBackendGeneration(task, assets"), "The existing single-image generation flow remains connected");
expect(singleGenerationSection.includes("clientSubmissionId"), "Single generation reuses the local draft submission ID");
expect(singleGenerationSection.includes('`${clientSubmissionId}:generation:single`'), "Single generation uses a stable job idempotency key");
expect(singleGenerationSection.includes("workspaceHandle?.promote(task.id, { task })"), "Single draft is handed off through its captured origin only after its job is queued");
expect(singleGenerationSection.indexOf("workspaceHandle?.promote(task.id, { task })") < singleGenerationSection.indexOf("GenerationLifecycle.pollJob"), "Single draft handoff precedes detail polling");
expect(singleGenerationSection.includes("signal: singleWorkspaceRuntime.pollController.signal"), "Single detail polling is cancellable after workspace handoff");
expect(singleGenerationSection.includes('if (error.name === "AbortError") return undefined'), "Leaving a single workspace ignores its polling abort");
expect(app.includes("captureSingleDraft") && app.includes("restoreSingleDraft") && app.includes("openSingleServerTask") && app.includes("disposeSingleTask"), "Single workspace exposes capture, restore, server-open, and dispose adapters");
expect(
  app.includes("formState: projection?.formState || projection"),
  "Draft autosave stores the conversational capture payload at the same formState depth used by restore"
);
expect(
  /workspaceRef\.source !== "local-draft"[\s\S]*?workspaceRef\.workflowType === "single_conversation"[\s\S]*?disposeActiveTask/.test(app),
  "Leaving a server-backed conversational workspace deactivates its renderer while background work continues"
);
expect(!app.includes("currentSingleGeneration") && !app.includes("selectedSingleTargets"), "Single workspace no longer uses legacy singleton generation state");
expect(app.includes('singleWorkspaceRuntime.generation?.fidelityVerificationEnabled === false'), "Single save accepts not-required versions only while fidelity remains paused");
expect(app.includes('version?.verificationStatus === "not_required" && fidelityVerificationPaused'), "Single result copy distinguishes currently paused fidelity");
expect(app.includes('document.querySelector("#singleFidelityReport").hidden = !version?.verificationReportId'), "Single fidelity report is hidden when no report exists");
expect(app.includes('fidelityVerificationEnabled: detail.fidelityVerificationEnabled'), "Prompt-suite and task reopen adapters retain the backend fidelity policy");
expect(html.includes('id="singleFidelityReport"'), "Single workflow exposes its fidelity report");
expect(
  app.includes('asset.type === "product_white_bg" || asset.type === "product_standard"'),
  "Single generation accepts uploaded white-background products and standard product assets"
);
expect(/id="approveSingle"[^>]*\bdisabled\b/.test(html), "Single save action should be disabled until a candidate exists");
expect(app.includes("function updateSingleSaveButton()"), "Single save state should be derived from the current version");
expect(app.includes("function removeReferenceAssetFromSelections"), "Deleted references have one shared local cleanup path");
expect(app.includes("assetLibrarySelection.removeAsset(assetId)"), "Deleted references are removed from every confirmed input selection");
expect(
  app.includes("remove: (inputId, assetId) => assetLibrarySelection.replace(") &&
    app.includes("assetLibrarySelection.get(inputId).filter((asset) => asset.id !== assetId)"),
  "Asset library facade removes one selected asset without deleting the library file"
);
expect(app.includes("if (error.status !== 404) throw error"), "Already-deleted reference cleanup tolerates only NOT_FOUND");
expect(app.includes("async function reconcileWorkflowLibraryAssets"), "Task creation preflights selected reference IDs");
expect(app.includes("await reconcileWorkflowLibraryAssets(assets)"), "Task asset creation uses the preflight result");
expect(app.includes("所选参考素材已被删除，请重新选择后再试"), "Stale-only inputs receive an actionable message");

(async () => {
  verifyWorkspaceOperationGuard();
  await verifySingleTimeoutRecoveryReusesAcceptedTask();
  await verifySingleTimeoutRecoveryCannotMutateNewWorkspace();
  verifySuiteRevisionTargetsKeepSubmittedVersionIdentity();
  await verifyLatestTaskOpenWins();
  await verifyMissingDetailFetchesAuthoritativeTask();
  await verifyAbortedTaskOpenCannotApply();
  verifyFailedPromptSlotWithoutImageCanRetryInPlace();
  verifyGeneratedPromptSlotExposesPromptAction();
  await verifySuiteRevisionRefreshCannotBreakAcceptedSubmission();
  await verifyRejectedSuiteRevisionRestoresSubmittedArtboard();
  verifySuiteRevisionSelectionReasons();
  verifySuiteRevisionSelectorHandlesItsOwnClick();
  verifySuiteResultResetClearsRealProjectionState();
  console.log(JSON.stringify({ ok: true, cases: 129 }, null, 2));
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
expect(html.includes('id="singleCancelGeneration"') && html.includes('取消生成'), "Single workspace exposes a cancel-generation action");
expect(app.includes('/generation-cancellation') && app.includes('singleWorkspaceRuntime.pollController?.abort()'), "Single cancellation stops polling and requests server cancellation");
expect(html.includes('id="singleResumeUpstream"') && html.includes('继续查询原任务（不重复提交）'),
  "single workspace exposes an explicit accepted-task recovery action");
expect(app.includes('/slots/${slotId}/retry') && app.includes('resumeSingleAcceptedGeneration({'),
  "single recovery retries the persisted slot and polls the existing job");
