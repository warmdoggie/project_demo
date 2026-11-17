const PRODUCT_STANDARDIZATION_UNAVAILABLE = "\u5546\u54c1\u56fe\u6807\u51c6\u5316\u6682\u672a\u5f00\u653e";

function createSingleWorkspaceState(initial = {}) {
  let value = {};
  function restore(draft = {}) {
    const source = draft.formState && typeof draft.formState === "object"
      ? {
          ...draft.formState,
          id: draft.id,
          clientSubmissionId: draft.clientSubmissionId || draft.formState.clientSubmissionId,
          selectedAssets: draft.selectedAssets,
          attachments: draft.attachments
        }
      : draft;
    value = {
      ...source,
      productFacts: { ...(source.productFacts || {}) },
      prompt: String(source.prompt || ""),
      selectedTargets: Array.isArray(source.selectedTargets) ? [...source.selectedTargets] : [],
      selectedAssets: Array.isArray(source.selectedAssets) ? [...source.selectedAssets] : [],
      attachments: Array.isArray(source.attachments) ? [...source.attachments] : []
    };
  }
  function capture() {
    return {
      ...value,
      productFacts: { ...value.productFacts },
      selectedTargets: [...value.selectedTargets],
      selectedAssets: [...value.selectedAssets],
      attachments: [...value.attachments]
    };
  }
  restore(initial);
  return { capture, restore };
}

function createProductStandardizationAvailability({ request, statusElement, open }) {
  const triggers = new Set();
  let enabled = false;

  function render() {
    for (const trigger of triggers) trigger.hidden = !enabled;
    statusElement.hidden = enabled;
    statusElement.textContent = enabled ? "" : PRODUCT_STANDARDIZATION_UNAVAILABLE;
  }

  render();

  return {
    clearTriggers() {
      triggers.clear();
    },
    registerTrigger(trigger) {
      triggers.add(trigger);
      trigger.hidden = !enabled;
    },
    async initialize() {
      try {
        const availability = await request("/api/image-processing/availability", { method: "GET" });
        enabled = availability?.enabled === true;
      } catch {
        enabled = false;
      }
      render();
      return enabled;
    },
    async tryOpen(asset, trigger) {
      if (!enabled) {
        render();
        return false;
      }
      await open(asset, trigger);
      return true;
    }
  };
}

function dispatchGenerationWorkspace(workspace, context, handlers = {}) {
  const workflowType = workspace?.workflowType || workspace?.task?.workflowType;
  const handler = handlers[workflowType];
  if (typeof handler !== "function") {
    throw new Error(`Unsupported generation workflow type: ${workflowType || "unknown"}`);
  }
  return handler(workspace, context);
}

async function saveLocalDraftBeforeDispose({ userId, draft, capture, dispose = () => {}, put, now = () => new Date().toISOString() }) {
  const captured = capture?.();
  if (!captured) {
    dispose();
    return null;
  }
  const timestamp = now();
  const updated = {
    ...draft,
    title: captured.title ?? draft.title,
    formState: captured.formState || captured,
    selectedAssets: captured.selectedAssets || draft.selectedAssets,
    attachments: captured.attachments || draft.attachments,
    updatedAt: timestamp,
    lastViewedAt: timestamp
  };
  await put(userId, updated);
  dispose();
  return updated;
}

async function startNewGenerationWorkflow(workflowType, {
  clearActive = () => {}, createDraft, resetSku = () => {}, showView: showTargetView = () => {}
}) {
  if (workflowType === "sku_image") {
    await clearActive();
    resetSku();
    showTargetView("skuImage");
    return;
  }
  return createDraft(workflowType);
}

function createConversationNavigation({ getCoordinator, getActiveRef, listEntries, showEmpty }) {
  return async () => {
    if (getActiveRef()?.workflowType === "single_conversation") return;
    const coordinator = getCoordinator();
    if (!coordinator) throw new Error("工作区尚未准备好，请登录后重试。");
    const entries = (await listEntries()).filter((entry) => entry.workflowType === "single_conversation")
      .sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
    if (getCoordinator() !== coordinator) return;
    if (entries[0]) return coordinator.activate(entries[0]);
    await showEmpty();
  };
}

function createGenerationWorkflowEntry({
  getCoordinator = () => null,
  getTaskList = () => null,
  clearActive = async () => {},
  resetSku = () => {},
  showView: showTargetView = () => {}
} = {}) {
  return async (workflowType) => {
    const coordinator = getCoordinator();
    const taskList = getTaskList();
    if (!coordinator || typeof coordinator.createDraft !== "function") {
      const error = new Error("工作区尚未准备好，请登录后重试。");
      error.code = "GENERATION_WORKSPACE_NOT_READY";
      throw error;
    }
    const result = await startNewGenerationWorkflow(workflowType, {
      clearActive,
      createDraft: (nextWorkflowType) => coordinator.createDraft(nextWorkflowType),
      resetSku,
      showView: showTargetView
    });
    await taskList?.refresh?.();
    return result;
  };
}

function createGenerationWorkspaceFacade({
  getActiveWorkspaceRef,
  setActiveWorkspaceRef,
  getDraftStore,
  getCoordinator,
  getCurrentUser = () => null,
  refresh
}) {
  async function updateActiveDraft(changes) {
    const localRef = getActiveWorkspaceRef();
    const draftStore = getDraftStore();
    const user = getCurrentUser();
    if (!draftStore || !user || localRef?.source !== "local-draft") return null;
    const draft = await draftStore.get(user.id, localRef.id);
    if (!draft) return null;
    const updated = {
      ...draft,
      ...changes,
      updatedAt: new Date().toISOString()
    };
    await draftStore.put(user.id, updated);
    await refresh();
    return updated;
  }

  async function promoteDraftWith(coordinator, sessionUserId, workspaceRef, taskId, taskDetail = null) {
    if (!coordinator || workspaceRef?.source !== "local-draft") return null;
    const detail = await coordinator.promoteDraft(workspaceRef.id, taskId, taskDetail);
    const workflowType = detail?.task?.workflowType || detail?.workflowType || workspaceRef.workflowType;
    const nextRef = {
      source: "server-task", id: taskId,
      ...(workflowType ? { workflowType } : {})
    };
    const sessionExpired = getCurrentUser()?.id !== sessionUserId;
    const activeRef = getActiveWorkspaceRef();
    if (!sessionExpired && activeRef?.source === workspaceRef.source && activeRef?.id === workspaceRef.id) {
      setActiveWorkspaceRef(nextRef);
    }
    let syncError = null;
    if (!sessionExpired) {
      try {
        await refresh();
      } catch (error) {
        syncError = error;
      }
    }
    return { workspaceRef: nextRef, detail, syncError, sessionExpired };
  }

  async function promoteDraft(workspaceRef, taskId) {
    return promoteDraftWith(getCoordinator(), getCurrentUser()?.id, workspaceRef, taskId);
  }

  function capturePromotionHandle() {
    const coordinator = getCoordinator();
    const sessionUserId = getCurrentUser()?.id;
    return (workspaceRef, taskId, taskDetail) => promoteDraftWith(coordinator, sessionUserId, workspaceRef, taskId, taskDetail);
  }

  function captureDraftHandle(workspaceRef) {
    const ref = workspaceRef ? { ...workspaceRef } : null;
    const coordinator = getCoordinator();
    const promote = capturePromotionHandle();
    return {
      ref,
      async update(changes) {
        if (!coordinator || ref?.source !== "local-draft") return null;
        return coordinator.updateDraft(ref.id, changes);
      },
      promote(taskId, taskDetail) {
        return promote(ref, taskId, taskDetail);
      }
    };
  }

  async function markQueued(taskId) {
    const localRef = getActiveWorkspaceRef();
    if (localRef?.source !== "local-draft") return null;
    return promoteDraft({ ...localRef }, taskId);
  }

  async function activateServerTask(taskId) {
    const coordinator = getCoordinator();
    const sessionUserId = getCurrentUser()?.id;
    const normalizedTaskId = String(taskId || "").trim();
    if (!coordinator || !normalizedTaskId) {
      throw Object.assign(new Error("Generation workspace is not ready"), {
        code: "GENERATION_WORKSPACE_NOT_READY"
      });
    }
    const workspaceRef = { source: "server-task", id: normalizedTaskId, workflowType: "suite" };
    const detail = await coordinator.activate(workspaceRef);
    if (!detail || getCurrentUser()?.id !== sessionUserId) return detail;
    setActiveWorkspaceRef(workspaceRef);
    await refresh();
    return detail;
  }

  return {
    updateActiveDraft,
    promoteDraft,
    captureDraftHandle,
    capturePromotionHandle,
    markQueued,
    activateServerTask
  };
}

function resetSuiteResultsView({
  artboards = [], clearGeneratedPreview = () => {}, historyActions, historyButton,
  selectedCount, revisionPrompt, applyRevision, feedback, resultStatus
} = {}) {
  artboards.forEach((artboard) => {
    clearGeneratedPreview(artboard);
    artboard.hidden = false;
    artboard.classList?.remove("selected", "revised");
    artboard.removeAttribute?.("data-revision-instruction");
    artboard.dataset.slotStatus = "idle";
    artboard.dataset.slotLabel = "等待生成";
    delete artboard.dataset.slotId;
    delete artboard.dataset.slotInstanceId;
    delete artboard.dataset.versionId;
    delete artboard.dataset.assetId;
    delete artboard.dataset.imageUrl;
    delete artboard.dataset.verificationStatus;
    const selector = artboard.querySelector?.(".slot-select");
    if (selector) {
      selector.disabled = true;
      selector.setAttribute("aria-pressed", "false");
    }
    const version = artboard.querySelector?.(".artboard-version");
    if (version) version.textContent = "V1";
  });
  if (historyActions) historyActions.hidden = true;
  if (historyButton) historyButton.hidden = true;
  if (selectedCount) selectedCount.textContent = "0";
  if (revisionPrompt) {
    revisionPrompt.value = "";
    revisionPrompt.disabled = true;
  }
  if (applyRevision) applyRevision.disabled = true;
  if (feedback) {
    feedback.textContent = "";
    feedback.classList?.remove("show");
  }
  if (resultStatus) resultStatus.textContent = "等待生成";
}

async function resolveCurrentTaskOpen({ runtime, taskId, context = {}, load }) {
  runtime.pollController?.abort();
  const openToken = ++runtime.openToken;
  const detail = context.detail || await load(taskId, context);
  if (openToken !== runtime.openToken || context.signal?.aborted) return null;
  return { detail, openToken };
}

function captureWorkspaceOperation(identity = {}) {
  return Object.freeze({ taskId: identity.taskId || null, openToken: Number(identity.openToken || 0) });
}

function captureSuiteRevisionTargets(artboards = []) {
  return [...artboards]
    .map((artboard) => ({ artboard, originalVersionId: artboard?.dataset?.versionId || "" }))
    .filter((target) => target.originalVersionId);
}

function suiteRevisionSelectionState({ readOnly = false, slotStatus = "" } = {}) {
  if (readOnly) return { disabled: true, title: "该任务为只读，只有创建者可以修改" };
  if (slotStatus !== "succeeded") return { disabled: true, title: "图片生成完成后才能修改" };
  return { disabled: false, title: "选择此图" };
}

function bindSuiteRevisionSelector({ artboard, selector, selectedImages, onChange = () => {} } = {}) {
  selector.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (selector.disabled) return;
    if (selectedImages.has(artboard)) {
      selectedImages.delete(artboard);
      artboard.classList.remove("selected");
      selector.setAttribute("aria-pressed", "false");
    } else {
      selectedImages.add(artboard);
      artboard.classList.add("selected");
      selector.setAttribute("aria-pressed", "true");
    }
    onChange({ selectedImages, selectedArtboard: [...selectedImages].at(-1) || null });
  });
}

function workspaceOperationOwnsProjection(operation, identity = {}) {
  return Boolean(operation)
    && operation.taskId === (identity.taskId || null)
    && operation.openToken === Number(identity.openToken || 0);
}

function createProductCardWorkspaceState({ getAuthEpoch = () => 0, getWorkspaceRef = () => null } = {}) {
  const selections = new Map();
  const emptySelection = () => ({ controller: null, result: null, needsReview: false });
  function keyFor(workflow) {
    const ref = getWorkspaceRef();
    return `${getAuthEpoch()}:${ref?.source || "blank"}:${ref?.id || "blank"}:${workflow}`;
  }
  function get(workflow) {
    return selections.get(keyFor(workflow)) || emptySelection();
  }
  function set(workflow, selection, key = keyFor(workflow)) {
    selections.set(key, selection);
    return selection;
  }
  function isCurrent(key, workflow) {
    return key === keyFor(workflow);
  }
  function clear() {
    selections.clear();
  }
  return { clear, get, isCurrent, keyFor, set };
}

function createLatestOperationEpoch() {
  let current = 0;
  return {
    begin() { current += 1; return current; },
    current() { return current; },
    isCurrent(token) { return token === current; }
  };
}

function captureProductCardSelection(getSelection, getStateKey = () => null) {
  return Object.freeze({ selection: getSelection(), stateKey: getStateKey() });
}

function createCapturedProductCardReviewHandler({ captured, isCurrent = () => true, showReview = () => {} } = {}) {
  return (message, step) => {
    if (captured?.stateKey && !isCurrent(captured.stateKey)) return false;
    return showReview(message, step, captured);
  };
}

function createDraftAutosaveController({ delayMs = 300, setTimer = setTimeout, clearTimer = clearTimeout, isCurrent = () => true } = {}) {
  let pending = null;
  let timer = null;
  let writeTail = null;
  function commit(operation = pending) {
    if (!operation) return writeTail;
    if (timer !== null) clearTimer(timer);
    timer = null;
    pending = null;
    if (!isCurrent(operation.workspaceRef)) return writeTail;
    const projection = operation.capture();
    const write = () => operation.write(projection);
    const result = writeTail
      ? writeTail.catch(() => undefined).then(write)
      : Promise.resolve(write());
    writeTail = result;
    const clear = () => {
      if (writeTail === result) writeTail = null;
    };
    result.then(clear, clear);
    return result;
  }
  function schedule(operation) {
    pending = operation;
    if (timer !== null) clearTimer(timer);
    timer = setTimer(() => commit(operation), delayMs);
  }
  function flush(operation = pending) {
    return commit(operation);
  }
  return { flush, schedule };
}

function createSuiteSlotAutosaveClickHandler(schedule = () => {}) {
  return (event) => {
    if (!event?.target?.closest?.("#temuAddSuiteSlot, [data-suite-slot-remove]")) return false;
    schedule();
    return true;
  };
}

function mergeReferenceLibrarySelection(currentSelection = [], availableAssets = [], selectedIds = new Set()) {
  const taskOwned = currentSelection.filter((asset) => asset.workspaceAssetSource === "task");
  const selectedReferences = availableAssets.filter((asset) => selectedIds.has(asset.id));
  return [...taskOwned, ...selectedReferences];
}

function isTerminalServerTaskLoadError(error) {
  return [403, 404].includes(Number(error?.status))
    || ["NOT_FOUND", "FORBIDDEN"].includes(String(error?.code || "").toUpperCase());
}

async function handleGenerationActivationError(error, workspaceRef, {
  suiteWorkspace,
  taskList,
  getActiveWorkspaceRef = () => null,
  getActivatingWorkspaceRef = () => null,
  setActiveWorkspaceRef = () => {},
  clearActiveProjection = () => {},
  showView: showTargetView = () => {}
} = {}) {
  if (workspaceRef?.source !== "server-task" || !isTerminalServerTaskLoadError(error)) {
    return { evicted: false };
  }
  if (workspaceRef.workflowType === "suite") {
    try {
      showTargetView("request");
    } catch {
      // Continue terminal cleanup when the view adapter cannot switch surfaces.
    }
    try {
      await suiteWorkspace?.evictWorkspace?.(workspaceRef);
    } catch {
      // Terminal identity cleanup must preserve the original activation error.
    }
  }
  const activeRef = getActiveWorkspaceRef();
  const activeIsTarget = activeRef?.source === workspaceRef.source && activeRef?.id === workspaceRef.id;
  if (activeIsTarget) {
    const projectionRef = activeRef;
    try {
      if (!(workspaceRef.workflowType === "suite" && activeIsTarget)) await clearActiveProjection(projectionRef);
    } catch {
      // Continue clearing identity and refreshing the sidebar after adapter cleanup failure.
    } finally {
      const currentActiveRef = getActiveWorkspaceRef();
      const projectionStillActive = currentActiveRef?.source === projectionRef.source
        && currentActiveRef?.id === projectionRef.id;
      if (projectionStillActive) setActiveWorkspaceRef(null);
    }
  }
  try {
    await taskList?.refresh?.();
  } catch {
    // Sidebar synchronization is best-effort after terminal eviction.
  }
  const retainedRef = getActiveWorkspaceRef();
  const retainPreviousAttachment = Boolean(
    retainedRef && !(retainedRef.source === workspaceRef.source && retainedRef.id === workspaceRef.id)
  );
  return { evicted: true, retainPreviousAttachment };
}

function createGenerationActivationErrorReporter({
  workspaceRoot = {},
  getTaskList = () => null,
  getActiveWorkspaceRef = () => null,
  getActivatingWorkspaceRef = () => null,
  setActiveWorkspaceRef = () => {},
  showView: showTargetView = () => {},
  showMessage = () => {}
} = {}) {
  const reportedErrors = new WeakSet();
  return async function reportActivationError(error, workspaceRef) {
    if (error && typeof error === "object") {
      if (reportedErrors.has(error)) return { evicted: false, duplicate: true };
      reportedErrors.add(error);
    }
    const suiteWorkspace = workspaceRoot.TemuPromptOptimization;
    const terminalResult = await handleGenerationActivationError(error, workspaceRef, {
      suiteWorkspace,
      taskList: getTaskList(),
      getActiveWorkspaceRef,
      getActivatingWorkspaceRef,
      setActiveWorkspaceRef,
      showView: showTargetView,
      clearActiveProjection(ref) {
        if (ref.workflowType === "suite") return suiteWorkspace?.evictWorkspace?.(ref);
        if (ref.workflowType === "single") return workspaceRoot.FrameSingleWorkspace?.resetSingleTask?.();
        if (ref.workflowType === "sku_image") return workspaceRoot.FrameSkuImageWorkspace?.newTask?.();
      }
    });
    if (terminalResult.evicted) return terminalResult;
    if (workspaceRef.workflowType === "suite") {
      showTargetView("promptOptimization");
      const displayedError = workspaceRef.source === "local-draft"
        ? new Error(`草稿未保存：${error.message || error}`)
        : error;
      await suiteWorkspace?.setWorkspaceLoadError?.(workspaceRef, displayedError);
    } else {
      showMessage(error, workspaceRef);
    }
    const retainedRef = getActiveWorkspaceRef();
    return {
      ...terminalResult,
      retainPreviousAttachment: Boolean(
        retainedRef && !(retainedRef.source === workspaceRef.source && retainedRef.id === workspaceRef.id)
      )
    };
  };
}

function createGenerationWorkspaceRuntime({
  createActivationReporter = createGenerationActivationErrorReporter,
  reporterOptions = {},
  createCoordinator,
  coordinatorOptions = {},
  mountTaskList,
  taskListOptions = {}
}) {
  let coordinator;
  const reportActivationError = createActivationReporter({
    ...reporterOptions,
    getActivatingWorkspaceRef: reporterOptions.getActivatingWorkspaceRef
      || (() => coordinator?.getActivatingRef?.())
  });
  coordinator = createCoordinator({ ...coordinatorOptions, onActivationError: reportActivationError });
  const taskList = mountTaskList({ ...taskListOptions, coordinator, onActivationError: reportActivationError });
  return { coordinator, taskList, reportActivationError };
}

function detachGenerationWorkspaceRuntime({ coordinator, taskList, detach }) {
  detach();
  const drain = coordinator?.dispose();
  taskList?.dispose();
  return drain;
}

function createUnauthorizedSessionTransition({
  getCurrentUser = () => null,
  clearCurrentUser = () => {},
  showLogin = () => {}
} = {}) {
  let promptedWithoutUser = false;
  return function transition() {
    const authenticated = Boolean(getCurrentUser());
    if (!authenticated && promptedWithoutUser) return false;
    if (authenticated) clearCurrentUser();
    promptedWithoutUser = true;
    showLogin();
    return authenticated;
  };
}

function singleRecoveryTarget(detail = {}) {
  const slot = detail.job?.slots?.find((item) => (
    item.status === "failed"
    && item.failureCategory === "timeout"
    && item.upstreamTaskId
    && item.providerStatus !== "failed"
  ));
  if (!detail.job?.id || !slot?.id) return null;
  return { jobId: detail.job.id, slotId: slot.id, upstreamTaskId: slot.upstreamTaskId };
}

async function resumeSingleAcceptedGeneration({ target, retrySlot, pollJob, isCurrent, onUpdate }) {
  if (!target || typeof retrySlot !== "function" || typeof pollJob !== "function") return null;
  await retrySlot(target);
  if (!isCurrent()) return null;
  return pollJob({
    jobId: target.jobId,
    onUpdate: (detail) => {
      if (isCurrent()) onUpdate?.(detail);
    }
  });
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    bindSuiteRevisionSelector,
    createGenerationActivationErrorReporter,
    createGenerationWorkspaceRuntime,
    createUnauthorizedSessionTransition,
    detachGenerationWorkspaceRuntime,
    captureSuiteRevisionTargets,
    suiteRevisionSelectionState,
    captureWorkspaceOperation,
    captureProductCardSelection,
    createCapturedProductCardReviewHandler,
    createProductCardWorkspaceState,
    createLatestOperationEpoch,
    createDraftAutosaveController,
    createSuiteSlotAutosaveClickHandler,
    mergeReferenceLibrarySelection,
    createGenerationWorkspaceFacade,
    createGenerationWorkflowEntry,
    createConversationNavigation,
    createProductStandardizationAvailability,
    createSingleWorkspaceState,
    dispatchGenerationWorkspace,
    handleGenerationActivationError,
    isTerminalServerTaskLoadError,
    resetSuiteResultsView,
    resumeSingleAcceptedGeneration,
    resolveCurrentTaskOpen,
    saveLocalDraftBeforeDispose,
    startNewGenerationWorkflow,
    singleRecoveryTarget,
    workspaceOperationOwnsProjection
  };
}

if (typeof document !== "undefined") {
const views = {
  request: {
    el: document.querySelector("#requestView"),
    eyebrow: "制作方式",
    title: "选择制作方式"
  },
  suiteStudio: {
    el: document.querySelector("#suiteStudioView"),
    eyebrow: "独立套图链路",
    title: "新套图生成"
  },
  templateApply: {
    el: document.querySelector("#templateApplyView"),
    eyebrow: "固定排版套用",
    title: "模板套用"
  },
  promptOptimization: {
    el: document.querySelector("#promptOptimizationView"),
    eyebrow: "TEMU 彩妆套图",
    title: "智能优化 Prompt"
  },
  single: {
    el: document.querySelector("#singleView"),
    eyebrow: "单张制作",
    title: "手工 AI 单张制作"
  },
  singleConversation: {
    el: document.querySelector("#singleConversationView"),
    eyebrow: "可选新模式",
    title: "对话式单图"
  },
  productLibrary: {
    el: document.querySelector("#productLibraryView"),
    eyebrow: "商品资料",
    title: "商品库管理"
  },
  commerce: {
    el: document.querySelector("#commerceView"),
    eyebrow: "Temu 经营数据",
    title: "商品图与经营表现"
  },
  skuImage: {
    el: document.querySelector("#skuImageView"),
    eyebrow: "商品工具",
    title: "AI SKU 图"
  },
  history: {
    el: document.querySelector("#historyView"),
    eyebrow: "保存历史",
    title: "保存历史"
  },
  result: {
    el: document.querySelector("#resultView"),
    eyebrow: "方案结果",
    title: "智能分流结果"
  },
  workspace: {
    el: document.querySelector("#workspaceView"),
    eyebrow: "美工工作台",
    title: "美工工作台"
  },
  review: {
    el: document.querySelector("#reviewView"),
    eyebrow: "审核返修",
    title: "审核与返修"
  },
  visualResearch: {
    el: document.querySelector("#visualResearchView"),
    eyebrow: "视觉研究",
    title: "AI 视觉研究"
  },
  visualAnnotation: {
    el: document.querySelector("#visualAnnotationView"),
    eyebrow: "视觉本体",
    title: "严格标注模式"
  }
};

let selectedLayout = "reference";
let suiteStudioWorkspace = null;
let templateApplyWorkspace = null;
let templateApplyWorkspaceMarkup = null;
let singleConversationWorkspace = null;
let singleConversationTemplateDock = null;
let hasReferenceFile = false;
let currentResult = null;
let currentData = null;
let currentPromptTab = "model";
let selectedSuiteImage = null;
const selectedSuiteImages = new Set();
let suiteGenerated = false;
const suiteWorkspaceRuntime = { generation: null, openToken: 0, pollController: null };
function captureSuiteOperation(taskId = suiteWorkspaceRuntime.generation?.task?.id) {
  return captureWorkspaceOperation({ taskId, openToken: suiteWorkspaceRuntime.openToken });
}
function suiteOperationIsCurrent(operation) {
  return workspaceOperationOwnsProjection(operation, {
    taskId: suiteWorkspaceRuntime.generation?.task?.id,
    openToken: suiteWorkspaceRuntime.openToken
  });
}
const suiteUi = Object.freeze({
  revisionPrompt: "#temuSuiteRevisionPrompt",
  applyRevision: "#temuApplySuiteRevision",
  feedback: "#temuSuiteFeedback",
  selectedCount: "#temuSelectedCount",
  resultStatus: "#temuResultStatus"
});
const singleWorkspaceRuntime = {
  generated: false,
  generation: null,
  selectedTargets: new Set(),
  promptSource: "manual",
  openToken: 0,
  pollController: null,
  state: createSingleWorkspaceState()
};
const singleSubmissionRegistry = new Map();
const suiteRevisionDrafts = new Map();
let currentHistoryFilter = "all";
let currentHistoryAdoptionFilter = "all";
const historySelectionState = window.HistorySelection.createState();
let currentHistoryRecords = new Map();
let currentHistorySource = "backend";
let visibleHistoryRecords = [];
let historyDownloadInProgress = false;
let historyRecordDeletionInProgress = false;
let historyRenderGeneration = 0;
let historyPage = 1;
let historyPageLoading = false;
let historyHasBackendPage = false;
let historyPagination = window.HistoryPagination.normalize();
const uploadPreviewUrls = new Map();
const uploadAssetUrls = new Map();
const uploadAssetFiles = new Map();
const selectedUploadFiles = new Map();
const savedLibraryFileIdentities = new Map();
const assetLibrarySelection = FrameAssetLibrarySelection.createSelectionStore();
let referenceLibraryTargetId = null;
let referenceLibraryAssets = [];
let referenceLibrarySelectedIds = new Set();
let productStandardizationController = null;
let productStandardizationTrigger = null;
const productLibraryState = {
  query: "",
  includeArchived: false,
  cards: [],
  nextCursor: null,
  detail: null,
  saving: false,
  refreshRetry: null
};
productLibraryState.unsavedDraft = null;
productLibraryState.openToken = 0;
productLibraryState.listToken = 0;
productLibraryState.editorGeneration = 0;

const PRODUCT_FACT_FIELD_MAPS = {
  promptOptimization: {
    productName: "temuProductName",
    brand: "temuBrand",
    dimensions: "temuDimensions",
    packageText: "temuPackageText",
    skus: "temuSkus",
    claims: "temuClaims",
    usageAdvice: "temuUsageAdvice"
  },
  single: {
    productName: "singleProduct",
    brand: "singleBrand",
    dimensions: "singleDimensions",
    packageText: "singlePackageText",
    skus: "singleSkus",
    claims: "singleSellingPoint",
    usageAdvice: "singleUsageAdvice"
  }
};
const PRODUCT_CARD_ARRAY_FIELDS = new Set([
  "packageText", "skus", "claims", "ingredients", "accessories", "craft", "usageAdvice", "afterSales"
]);
const PRODUCT_CARD_ASSET_TYPES = {
  primary: "product_white_bg",
  angle: "product_angle",
  detail: "product_angle"
};
let generationWorkspaceAuthEpoch = 0;
const generationWorkspaceSessionEpoch = createLatestOperationEpoch();
const productCardWorkspaceState = createProductCardWorkspaceState({
  getAuthEpoch: () => generationWorkspaceAuthEpoch,
  getWorkspaceRef: () => generationActiveWorkspaceRef
});
const productCardWorkflowState = new Proxy({}, {
  get: (_target, workflow) => productCardWorkspaceState.get(workflow),
  set: (_target, workflow, selection) => {
    productCardWorkspaceState.set(workflow, selection);
    return true;
  }
});
let productCardChooserWorkflow = null;
let productCardChooserStateKey = null;
let productCardChooserController = null;
let productCardChooserTrigger = null;
let productCardChooserSearchToken = 0;
let productCardChooserOpenToken = 0;
let productStandardizationAvailability = null;

const HISTORY_STORAGE_KEY = "frame-generation-history-v1";
const WORKFLOW_STORAGE_KEY = "frame-workflow-data-v1";
const API_BASE_URL = window.FRAME_API_BASE_URL
  || localStorage.getItem("frame-api-base-url")
  || (window.location.protocol.startsWith("http") ? window.location.origin : "http://localhost:3000");
let currentUser = null;
let imageModelSelection = null;
let visualAnnotationWorkspace = null;
let commerceDashboard = null;
const workspaceRefreshCoordinator = window.FrameWorkspaceRefreshCoordinator.createWorkspaceRefreshCoordinator({
  getIdentityKey: () => currentUser?.id && currentUser?.role ? `${currentUser.id}:${currentUser.role}` : "guest",
  resetMetrics: () => {
    setText("#workspaceGeneratedImageCount", "0");
    setText("#workspaceAdoptedImageCount", "0");
    setText("#workspaceAdoptionRate", "0.0%");
    setText("#workspaceFirstGenerationAdoptionRate", "--");
  }
});
let directVisualAnalysisWorkspace = null;
let generationDraftStore = null;
let generationWorkspaceCoordinator = null;
let generationWorkspaceTaskList = null;
let generationActiveWorkspaceRef = null;
const launchGenerationWorkflow = createGenerationWorkflowEntry({
  getCoordinator: () => generationWorkspaceCoordinator,
  getTaskList: () => generationWorkspaceTaskList,
  clearActive: async () => {
    await generationWorkspaceCoordinator.deactivate();
    generationActiveWorkspaceRef = null;
  },
  resetSku: () => window.FrameSkuImageWorkspace?.newTask?.(),
  showView
});
const openConversationWorkflow = createConversationNavigation({
  getCoordinator: () => generationWorkspaceCoordinator,
  getActiveRef: () => generationActiveWorkspaceRef,
  listEntries: async () => {
    const [drafts, response] = await Promise.all([
      generationDraftStore.list(currentUser.id),
      apiRequest("/api/tasks/summaries", { method: "GET" })
    ]);
    return window.FrameWorkspaceTaskList.mergeWorkspaceEntries({ drafts, tasks: response.tasks || [] });
  },
  showEmpty: async () => {
    const coordinator = generationWorkspaceCoordinator;
    await coordinator.deactivate();
    if (coordinator !== generationWorkspaceCoordinator) return;
    generationActiveWorkspaceRef = null;
    singleConversationWorkspace?.openEmpty?.();
  }
});
const generationDraftAutosave = createDraftAutosaveController({
  isCurrent: (ref) => generationActiveWorkspaceRef?.source === ref?.source && generationActiveWorkspaceRef?.id === ref?.id
});

function activeGenerationDraftAutosaveOperation() {
  const workspaceRef = generationActiveWorkspaceRef ? { ...generationActiveWorkspaceRef } : null;
  if (workspaceRef?.source !== "local-draft") return null;
  const handle = window.FrameGenerationWorkspace?.captureDraftHandle?.(workspaceRef);
  const capture = workspaceRef.workflowType === "suite"
    ? () => window.TemuPromptOptimization?.captureDraft?.()
    : workspaceRef.workflowType === "single_conversation"
      ? () => singleConversationWorkspace?.captureDraft?.()
      : () => window.FrameSingleWorkspace?.captureSingleDraft?.();
  return {
    workspaceRef,
    capture,
    write: (projection) => handle?.update({
      title: projection?.title,
      formState: projection?.formState || projection,
      selectedAssets: projection?.selectedAssets || [],
      attachments: projection?.attachments || []
    })
  };
}

function scheduleActiveGenerationDraftAutosave() {
  const operation = activeGenerationDraftAutosaveOperation();
  if (operation) generationDraftAutosave.schedule(operation);
}

function flushActiveGenerationDraftAutosave() {
  return generationDraftAutosave.flush(activeGenerationDraftAutosaveOperation() || undefined);
}

async function disposeGenerationWorkspace() {
  const autosaveDrain = flushActiveGenerationDraftAutosave();
  generationWorkspaceAuthEpoch += 1;
  productCardWorkspaceState.clear();
  productCardChooserOpenToken += 1;
  syncProductCardWorkspaceUi();
  productCardChooserStateKey = null;
  const coordinator = generationWorkspaceCoordinator;
  const taskList = generationWorkspaceTaskList;
  const drain = detachGenerationWorkspaceRuntime({
    coordinator,
    taskList,
    detach: () => {
      generationWorkspaceTaskList = null;
      generationWorkspaceCoordinator = null;
      generationDraftStore = null;
      generationActiveWorkspaceRef = null;
    }
  });
  const pendingDrains = [autosaveDrain, drain].filter(Boolean);
  if (pendingDrains.length) await Promise.allSettled(pendingDrains);
  if (generationWorkspaceCoordinator || generationWorkspaceTaskList) return;
  Promise.resolve(window.TemuPromptOptimization?.purgeWorkspaces?.()).catch((error) => {
    console.error("[generation-workspace-purge]", error);
  });
  Promise.resolve(window.FrameSingleWorkspace?.resetSingleTask?.()).catch((error) => {
    console.error("[single-workspace-purge]", error);
  });
  singleConversationWorkspace?.reset?.();
  window.FrameSkuImageWorkspace?.newTask?.();
}

async function initializeGenerationWorkspace(user, sessionToken = generationWorkspaceSessionEpoch.current()) {
  await disposeGenerationWorkspace();
  if (!generationWorkspaceSessionEpoch.isCurrent(sessionToken)) return;
  const root = document.querySelector("#generationTaskSidebar");
  if (!root || !window.FrameWorkspaceDraftStore || !window.FrameWorkspaceCoordinator || !window.FrameWorkspaceTaskList) return;

  const userId = user.id;
  const draftStore = window.FrameWorkspaceDraftStore.create({ indexedDB });
  const reporterOptions = {
    workspaceRoot: window,
    getTaskList: () => generationWorkspaceTaskList,
    getActiveWorkspaceRef: () => generationActiveWorkspaceRef,
    setActiveWorkspaceRef: (ref) => { generationActiveWorkspaceRef = ref; },
    showView,
    showMessage(error) {
      const message = document.querySelector("#workspaceMessage");
      if (message) message.textContent = `打开任务失败：${error.message || error}`;
    }
  };
  const coordinatorOptions = {
    draftStore,
    currentUserId: userId,
    loadServerTask: (taskId, { signal } = {}) => apiRequest(`/api/tasks/${taskId}`, { method: "GET", signal }),
    saveActiveView: async (workspaceRef) => {
      if (workspaceRef.source !== "local-draft") {
        if (workspaceRef.workflowType === "single_conversation") {
          singleConversationWorkspace?.disposeActiveTask?.();
        }
        return;
      }
      const capture = workspaceRef.workflowType === "suite"
        ? () => window.TemuPromptOptimization?.captureDraft?.()
        : workspaceRef.workflowType === "single_conversation"
          ? () => singleConversationWorkspace?.captureDraft?.()
          : () => window.FrameSingleWorkspace?.captureSingleDraft?.();
      const captured = capture();
      const draft = await draftStore.get(userId, workspaceRef.id);
      if (!draft) return;
      const dispose = draft.workflowType === "suite"
        ? () => window.TemuPromptOptimization?.disposeActiveTask?.()
        : draft.workflowType === "single_conversation"
          ? () => singleConversationWorkspace?.disposeActiveTask?.()
          : () => window.FrameSingleWorkspace?.disposeSingleTask?.();
      await saveLocalDraftBeforeDispose({
        userId,
        draft,
        capture: () => captured,
        dispose,
        put: (ownerId, updated) => draftStore.put(ownerId, updated)
      });
    },
    prepareWorkspace: async (workspaceRef, context) => {
      if (workspaceRef.workflowType === "suite") {
        syncProductCardWorkspaceUi(workspaceRef.workflowType);
        showView("promptOptimization");
        await window.TemuPromptOptimization?.prepareWorkspace?.(workspaceRef, context);
      }
    },
    renderWorkspace: async (workspace, context) => {
      syncProductCardWorkspaceUi(context.workspaceRef.workflowType);
      const rendered = await dispatchGenerationWorkspace(workspace, context, {
        suite: async () => {
          showView("promptOptimization");
          if (context.workspaceRef.source === "local-draft") await window.TemuPromptOptimization?.restoreDraft?.(workspace, context);
          else await (window.TemuPromptOptimization?.openServerTask || window.TemuPromptOptimization?.openTask)?.(workspace, context);
        },
        single: async () => {
          showView("single");
          if (context.workspaceRef.source === "local-draft") await window.FrameSingleWorkspace?.restoreSingleDraft?.(workspace, context);
          else await window.FrameSingleWorkspace?.openSingleServerTask?.(workspace, context);
        },
        single_conversation: async () => {
          showView("singleConversation");
          if (context.workspaceRef.source === "local-draft") {
            await singleConversationWorkspace?.restoreDraft?.(workspace, context);
          } else {
            await singleConversationWorkspace?.openServerTask?.(workspace, context);
          }
        },
        sku_image: async () => {
          showView("skuImage");
          await window.FrameSkuImageWorkspace?.openServerTask?.(workspace, context);
        }
      });
      if (context.isCurrent()) generationActiveWorkspaceRef = context.workspaceRef;
      return rendered;
    }
  };
  const taskListOptions = {
    root,
    userId,
    draftStore,
    fetchSummaries: () => apiRequest("/api/tasks/summaries", { method: "GET" }),
    getActiveWorkspaceRef: () => generationActiveWorkspaceRef,
    getActiveWorkflowType: () => ({
      promptOptimization: "suite",
      single: "single",
      singleConversation: "single_conversation",
      skuImage: "sku_image"
    })[document.body.dataset.view] || null,
    createWorkflow: launchGenerationWorkflow,
    removeServerTaskFromSidebar: (taskId) => apiRequest(`/api/tasks/${encodeURIComponent(taskId)}/sidebar-removal`, { method: "POST" }),
    canDeleteServerTask: (entry) => FrameWorkspaceAccess.canMutate(entry.ownerUserId),
    onDeleted: async (deleted) => {
      const targetStillActive = () => generationActiveWorkspaceRef?.source === deleted.source
        && generationActiveWorkspaceRef?.id === deleted.id;
      const wasActive = targetStillActive();
      if (deleted.workflowType === "suite") await window.TemuPromptOptimization?.evictWorkspace?.(deleted);
      if (deleted.workflowType === "single_conversation") singleConversationWorkspace?.evictWorkspace?.(deleted);
      if (!wasActive || !targetStillActive()) return;
      if (deleted.workflowType === "single") await window.FrameSingleWorkspace?.resetSingleTask?.();
      if (deleted.workflowType === "sku_image") window.FrameSkuImageWorkspace?.newTask?.();
      if (!targetStillActive()) return;
      generationActiveWorkspaceRef = null;
      if (deleted.workflowType === "single_conversation") {
        singleConversationWorkspace?.openEmpty?.();
        showView("singleConversation");
        return;
      }
      showView("request");
    },
    intervalMs: 3000
  };
  const runtime = createGenerationWorkspaceRuntime({
    reporterOptions,
    createCoordinator: (options) => window.FrameWorkspaceCoordinator.createWorkspaceCoordinator(options),
    coordinatorOptions,
    mountTaskList: (options) => window.FrameWorkspaceTaskList.mountWorkspaceTaskList(options),
    taskListOptions
  });
  if (!generationWorkspaceSessionEpoch.isCurrent(sessionToken)) {
    runtime.taskList.dispose?.();
    await runtime.coordinator.dispose?.();
    return;
  }
  generationDraftStore = draftStore;
  generationWorkspaceCoordinator = runtime.coordinator;
  generationWorkspaceTaskList = runtime.taskList;
  generationWorkspaceTaskList.start();
}

window.FrameGenerationWorkspace = createGenerationWorkspaceFacade({
  getActiveWorkspaceRef: () => generationActiveWorkspaceRef,
  setActiveWorkspaceRef: (workspaceRef) => { generationActiveWorkspaceRef = workspaceRef; },
  getDraftStore: () => generationDraftStore,
  getCoordinator: () => generationWorkspaceCoordinator,
  getCurrentUser: () => currentUser,
  refresh: () => generationWorkspaceTaskList?.refresh()
});
document.addEventListener("input", scheduleActiveGenerationDraftAutosave);
document.addEventListener("change", scheduleActiveGenerationDraftAutosave);
document.addEventListener(
  "click",
  createSuiteSlotAutosaveClickHandler(scheduleActiveGenerationDraftAutosave)
);
window.addEventListener("pagehide", () => flushActiveGenerationDraftAutosave());
window.FrameWorkspaceCoordinator?.bindWorkspaceCreationFallback({
  root: document.querySelector("#generationTaskSidebar"),
  getTaskList: () => generationWorkspaceTaskList,
  onUnavailable: () => {
    if (!currentUser) showAuthModal("请先登录后再创建任务。");
    else window.alert("任务工作区初始化失败，请刷新页面重试。");
  }
});
const FrameWorkspaceAccess = {
  getIdentityKey() {
    return currentUser?.id && currentUser?.role ? `${currentUser.id}:${currentUser.role}` : "guest";
  },
  canRead(ownerUserId) {
    return Boolean(
      currentUser?.id
      && (currentUser.role === "admin" || ownerUserId && currentUser.id === ownerUserId)
    );
  },
  canMutate(ownerUserId) {
    return Boolean(currentUser?.id && ownerUserId && currentUser.id === ownerUserId);
  },
  isForeignAdmin(ownerUserId) {
    return Boolean(
      currentUser?.role === "admin"
      && ownerUserId
      && ownerUserId !== currentUser.id
    );
  }
};
window.FrameWorkspaceAccess = FrameWorkspaceAccess;
const historyAdoptionController = window.HistorySelection.createBatchAdoptionController({
  getIdentityKey: () => currentUser?.id && currentUser?.role ? `${currentUser.id}:${currentUser.role}` : "guest",
  getContextKey: () => historyRenderGeneration,
  getRecords: () => [...currentHistoryRecords.values()],
  getSelectedIds: () => historySelectionState.selectedIds,
  canMutate: (record) => FrameWorkspaceAccess.canMutate(record.ownerUserId),
  submitVersionIds: (versionIds) => apiRequest("/api/versions/selection", {
    method: "PATCH",
    body: { versionIds }
  }),
  removeSelected: (id) => historySelectionState.remove(id)
});
const historyDeletionController = window.HistorySelection.createBatchDeletionController({
  getIdentityKey: () => currentUser?.id && currentUser?.role ? `${currentUser.id}:${currentUser.role}` : "guest",
  getContextKey: () => historyRenderGeneration,
  getRecords: () => [...currentHistoryRecords.values()],
  getSelectedIds: () => historySelectionState.selectedIds,
  canMutate: (record) => FrameWorkspaceAccess.canMutate(record.ownerUserId),
  submitVersionIds: (versionIds) => apiRequest("/api/versions", {
    method: "DELETE",
    body: { versionIds }
  }),
  removeSelected: (id) => historySelectionState.remove(id)
});
let activeGenerationReadOnly = false;
const generationMutationControlIds = [
  "temuSuiteRevisionPrompt", "temuApplySuiteRevision", "temuSaveSelectedSuite",
  "singleProduct", "singleBrand", "singleDimensions", "singlePackageText", "singleSkus",
  "singleImageType", "singleSellingPoint", "singleUsageAdvice", "singleModelProfile", "singleAudience",
  "singleProductFile", "singleReferenceFile", "generateSinglePromptDraft", "singlePrompt",
  "singlePromptReviewed", "generateSingle", "singleRevisionPrompt", "applySingleRevision", "approveSingle",
  "singleResumeUpstream"
];

function setGenerationReadOnly(ownerUserId) {
  activeGenerationReadOnly = !FrameWorkspaceAccess.canMutate(ownerUserId);
  generationMutationControlIds
    .map((id) => document.querySelector(`#${id}`))
    .filter(Boolean)
    .forEach((control) => {
      if (activeGenerationReadOnly) {
        if (control.dataset.workspacePreviousDisabled === undefined) {
          control.dataset.workspacePreviousDisabled = control.disabled ? "true" : "false";
        }
        control.disabled = true;
      } else if (control.dataset.workspacePreviousDisabled !== undefined) {
        control.disabled = control.dataset.workspacePreviousDisabled === "true";
        delete control.dataset.workspacePreviousDisabled;
      }
    });
}
const appShell = document.querySelector(".app-shell");
const workflowDefinitions = {
  method1: {
    number: "01",
    name: "\u0041\u0049 \u4e00\u952e\u751f\u6210\u5957\u56fe",
    reason: "\u9700\u6c42\u6ca1\u6709\u660e\u786e\u6392\u7248\u548c\u7cbe\u7ec6\u5361\u4f4d\u8981\u6c42\uff0c\u9002\u5408\u5148\u7531 \u0041\u0049 \u6279\u91cf\u751f\u6210\uff0c\u518d\u7531\u7f8e\u5de5\u7b5b\u9009\u548c\u5c0f\u6539\u3002",
    confidence: "95%",
    time: "50-90 \u5206\u949f",
    risk: "\u8f83\u4f4e",
    human: "\u8f7b\u5ea6",
    steps: [
      ["\u6574\u7406\u5546\u54c1\u4fe1\u606f", "\u786e\u8ba4\u4ea7\u54c1\u3001\u5356\u70b9\u3001\u4eba\u7fa4\u548c\u6295\u653e\u5e73\u53f0"],
      ["\u5904\u7406\u767d\u5e95\u4ea7\u54c1\u56fe", "\u6e05\u7406\u7455\u75b5\u5e76\u4fdd\u6301\u5305\u88c5\u4fe1\u606f\u771f\u5b9e"],
      ["\u751f\u6210\u98ce\u683c\u65b9\u6848", "\u6839\u636e\u5e73\u53f0\u548c\u4eba\u7fa4\u786e\u5b9a\u89c6\u89c9\u65b9\u5411"],
      ["\u6279\u91cf\u751f\u6210\u5957\u56fe", "\u4f7f\u7528\u7edf\u4e00\u63d0\u793a\u8bcd\u751f\u6210\u591a\u4e2a\u5019\u9009\u7248\u672c"],
      ["\u7f8e\u5de5\u7b5b\u9009\u5c0f\u6539", "\u9009\u62e9\u53ef\u7528\u7ed3\u679c\u5e76\u8c03\u6574\u7ec6\u8282"],
      ["\u63d0\u4ea4\u8fd0\u8425\u5ba1\u6838", "\u4fdd\u5b58\u7248\u672c\u5e76\u6536\u96c6\u53cd\u9988"]
    ]
  },
  method2: {
    number: "02",
    name: "\u624b\u5de5 \u0041\u0049 \u5355\u5f20\u5236\u4f5c",
    reason: "\u6709\u53c2\u8003\u56fe\u6216\u5927\u81f4\u6392\u7248\u65b9\u5411\uff0c\u4f46\u4e0d\u8981\u6c42\u5b8c\u5168\u5361\u4f4d\uff0c\u9002\u5408 \u0041\u0049 \u751f\u6210\u5c40\u90e8\u7d20\u6750\u540e\u7531\u7f8e\u5de5\u5408\u6210\u3002",
    confidence: "92%",
    time: "1-2 \u5c0f\u65f6",
    risk: "\u4e2d\u7b49",
    human: "\u5fc5\u8981",
    steps: [
      ["\u62c6\u5206\u5355\u5f20\u4efb\u52a1", "\u6309\u4e3b\u56fe\u3001\u5356\u70b9\u56fe\u62c6\u89e3\u5236\u4f5c\u76ee\u6807"],
      ["\u5904\u7406\u771f\u5b9e\u4ea7\u54c1\u56fe", "\u4fdd\u7559\u539f\u59cb\u4ea7\u54c1\u3001\u004c\u006f\u0067\u006f\u3001\u989c\u8272\u548c\u6587\u5b57"],
      ["\u5206\u6790\u53c2\u8003\u65b9\u5411", "\u63d0\u53d6\u6784\u56fe\u3001\u5149\u5f71\u4e0e\u98ce\u683c\u7279\u5f81"],
      ["\u751f\u6210\u8f85\u52a9\u7d20\u6750", "\u0041\u0049 \u8d1f\u8d23\u80cc\u666f\u3001\u6a21\u7279\u6216\u5c40\u90e8\u5143\u7d20"],
      ["\u7f8e\u5de5\u5408\u6210\u8c03\u6574", "\u4eba\u5de5\u5b8c\u6210\u6392\u7248\u5e76\u4fee\u6b63\u7ec6\u8282"],
      ["\u4e00\u81f4\u6027\u68c0\u67e5", "\u6838\u5bf9\u4ea7\u54c1\u3001\u6587\u5b57\u4e0e\u5e73\u53f0\u89c4\u8303"]
    ]
  },
  method3: {
    number: "03",
    name: "\u7cbe\u786e\u9700\u6c42\u5236\u4f5c + \u0041\u0049 \u8f85\u52a9",
    reason: "\u9700\u6c42\u5305\u542b\u7cbe\u786e\u6392\u7248\u6216\u4ea7\u54c1\u89d2\u5ea6\u7ea6\u675f\uff0c\u5e94\u7531\u7f8e\u5de5\u4e3b\u5bfc\uff0c\u0041\u0049 \u4ec5\u7528\u4e8e\u80cc\u666f\u3001\u6a21\u7279\u548c\u5c40\u90e8\u7d20\u6750\u8f85\u52a9\u3002",
    confidence: "97%",
    time: "3-5 \u5c0f\u65f6",
    risk: "\u8f83\u9ad8",
    human: "\u4e3b\u5bfc",
    steps: [
      ["\u786e\u8ba4\u5b8c\u6574\u9700\u6c42", "\u9501\u5b9a\u7248\u5f0f\u3001\u6587\u6848\u3001\u6a21\u7279\u4e0e\u4ea7\u54c1\u89d2\u5ea6"],
      ["\u5236\u5b9a\u62cd\u6444\u6e05\u5355", "\u8865\u9f50\u6307\u5b9a\u89d2\u5ea6\u548c\u6bd4\u4f8b\u7684\u4ea7\u54c1\u7d20\u6750"],
      ["\u5efa\u7acb\u7cbe\u786e\u7248\u5f0f", "\u6309\u8981\u6c42\u786e\u5b9a\u6587\u5b57\u4e0e\u4ea7\u54c1\u4f4d\u7f6e"],
      ["\u0041\u0049 \u8f85\u52a9\u7d20\u6750", "\u4ec5\u751f\u6210\u80cc\u666f\u3001\u6a21\u7279\u548c\u5c40\u90e8\u6548\u679c"],
      ["\u4eba\u5de5\u7cbe\u4fee\u5408\u6210", "\u7f8e\u5de5\u4e3b\u5bfc\u5ba1\u7f8e\u4e0e\u4ea7\u54c1\u771f\u5b9e\u6027"],
      ["\u9010\u9879\u5ba1\u6838\u4ea4\u4ed8", "\u68c0\u67e5\u7ec6\u8282\u3001\u7248\u672c\u548c\u4e0a\u7ebf\u8868\u73b0"]
    ]
  }
};
function showView(requestedName) {
  const name = requestedName === "suite" ? "promptOptimization" : requestedName;
  if (name === "visualAnnotation" && !window.FrameVisualAnnotationWorkspace?.isStrictModeAllowed(currentUser)) {
    showView("visualResearch");
    return;
  }
  if (name !== "visualResearch") directVisualAnalysisWorkspace?.hide();
  document.body.dataset.view = name;
  const activeWorkflow = ({
    promptOptimization: "suite", single: "single", singleConversation: "single_conversation", skuImage: "sku_image"
  })[name] || null;
  generationWorkspaceTaskList?.setActiveWorkflow?.(activeWorkflow);
  Object.entries(views).forEach(([key, view]) => {
    view.el.classList.toggle("active", key === name);
  });
  document.querySelectorAll(".nav-item").forEach((item) => {
    item.classList.toggle("active", item.dataset.view === name);
  });
  document.querySelector("#pageEyebrow").textContent = views[name].eyebrow;
  document.querySelector("#pageTitle").textContent = views[name].title;
  document.querySelector(".main").classList.toggle("canvas-mode", name === "single" || name === "singleConversation");
  if (name === "singleConversation") document.querySelector(".main").scrollTop = 0;
  if (name === "suiteStudio" && !suiteStudioWorkspace) {
    suiteStudioWorkspace = window.FrameSuiteStudio.mount({
      root: views.suiteStudio.el,
      imageModelSelection,
      ownerKey: currentUser?.id || "guest"
    });
  }
  if (name === "templateApply" && !templateApplyWorkspace) {
    templateApplyWorkspaceMarkup ??= views.templateApply.el.innerHTML;
    templateApplyWorkspace = window.FrameTemplateApply?.mount({
      root: views.templateApply.el,
      ownerKey: currentUser?.id || "guest",
      imageModelSelection,
      generationApi: {
        createTask: (input) => createBackendTask("single", input),
        createAssets: (taskId, assets) => createBackendAssets(taskId, assets),
        createGeneration: (task, assets, input) => createBackendGeneration(task, assets, input),
        pollJob: ({ jobId, onUpdate }) => GenerationLifecycle.pollJob({
          jobId,
          fetchJob: loadBackendGeneration,
          onUpdate,
          intervalMs: 1000
        }),
        assetUrl: backendAssetUrl
      },
      libraryApi: {
        list: () => apiRequest("/api/template-apply/library", { method: "GET" }),
        refresh: () => apiRequest("/api/template-apply/refresh", { method: "POST" })
      }
    });
  }
  if (name === "history") renderHistory();
  if (name === "workspace") renderWorkspace();
  if (name === "productLibrary") loadProductCards();
  if (name === "commerce" && !commerceDashboard) {
    commerceDashboard = window.FrameCommerceDashboard.mount({
      root: views.commerce.el,
      request: apiRequest,
      getCurrentUser: () => currentUser
    });
  }
  if (name === "commerce") void commerceDashboard.open();
  if (name === "skuImage") window.FrameSkuImageWorkspace?.open();
  if (name === "singleConversation" && !singleConversationWorkspace) {
    singleConversationWorkspace = window.FrameSingleConversationWorkspace.mount({
      root: views.singleConversation.el,
      request: apiRequest,
      openImage: showImageLightbox,
      imageModelSelection,
      downloadImages: (versionIds) => window.HistorySelection.downloadSequential(
        versionIds.map((id) => ({ id, title: "generated-image" })),
        {
          fetchDownload: fetchHistoryDownload,
          saveBlob: saveHistoryBlob,
          wait: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))
        }
      ),
      getDraftHandle: (workspaceRef) => window.FrameGenerationWorkspace?.captureDraftHandle?.(workspaceRef),
      ensureDraft: async (projection, { signal } = {}) => {
        if (generationActiveWorkspaceRef?.workflowType === "single_conversation") return;
        if (!generationWorkspaceCoordinator) throw new Error("工作区尚未准备好，请登录后重试。");
        const draft = await generationWorkspaceCoordinator.createDraft("single_conversation", projection, { signal });
        if (signal?.aborted) return null;
        await generationWorkspaceTaskList?.refresh();
        return draft;
      },
      pollJob: ({ jobId, onUpdate, signal }) => GenerationLifecycle.pollJob({
        jobId,
        onUpdate,
        signal,
        fetchJob: loadBackendGeneration,
        intervalMs: 1000
      })
    });
    if (!singleConversationTemplateDock) {
      singleConversationTemplateDock = window.FrameTemplateDock?.mount({
        containerId: "singleConversationTemplateDock",
        onPick: async (template, adding) => {
          const state = singleConversationWorkspace?.getState?.();
          if (!state) return false;
          if (adding) {
            const response = await fetch(template.url);
            if (!response.ok) throw new Error(`模板下载失败（${response.status}）`);
            const blob = await response.blob();
            const file = new File([blob], `垫图模板-${template.id}.webp`, { type: blob.type || "image/webp" });
            singleConversationWorkspace.addFiles([file]);
          } else {
            const entry = [...state.fixedFiles].reverse().find((item) => item.name === `垫图模板-${template.id}.webp`);
            if (entry) singleConversationWorkspace.removeFile(entry.id);
          }
          return true;
        }
      });
    }
  }
  if (name === "visualResearch" && !directVisualAnalysisWorkspace) {
    directVisualAnalysisWorkspace = window.DirectVisualAnalysisWorkspace.createController({
      request: apiRequest,
      root: views.visualResearch.el
    });
  }
  if (name === "visualResearch") directVisualAnalysisWorkspace.show();
  if (name === "visualAnnotation" && !visualAnnotationWorkspace) {
    visualAnnotationWorkspace = window.FrameVisualAnnotationWorkspace.create({
      request: apiRequest,
      getCurrentUser: () => currentUser,
      root: views.visualAnnotation.el
    });
  }
  if (name === "visualAnnotation") visualAnnotationWorkspace.activate();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

document.querySelectorAll(".nav-item").forEach((item) => {
  item.addEventListener("click", () => {
    if (item.dataset.view === "singleConversation") {
      showView("singleConversation");
      void openConversationWorkflow().catch((error) => {
        const message = document.querySelector("#workspaceMessage");
        if (message) message.textContent = error.message || "新建任务失败，请重试。";
      });
      return;
    }
    showView(item.dataset.view);
  });
});

document.querySelectorAll("[data-back]").forEach((button) => {
  button.addEventListener("click", () => showView(button.dataset.back));
});

document.querySelectorAll("[data-view-target]").forEach((button) => {
  button.addEventListener("click", () => showView(button.dataset.viewTarget));
});

document.querySelectorAll("[data-method]").forEach((button) => {
  button.addEventListener("click", () => {
    const method = button.dataset.method;
    const notice = document.querySelector("#methodNotice");
    if (method === "productLibrary" || method === "skuImage" || method === "suiteStudio" || method === "templateApply") {
      notice.classList.remove("show");
      showView(method);
      return;
    }
    if (method === "suite" || method === "single" || method === "singleConversation") {
      notice.classList.remove("show");
      const workflowType = method === "singleConversation" ? "single_conversation" : method;
      void launchGenerationWorkflow(workflowType).catch((error) => {
        notice.textContent = error.message || "新建任务失败，请重试。";
        notice.classList.add("show");
      });
      return;
    }
    notice.textContent = "暂不支持这种制作方式。";
    notice.classList.add("show");
  });
});

document.querySelectorAll(".choice").forEach((button) => {
  button.addEventListener("click", () => button.classList.toggle("active"));
});

document.querySelectorAll("#layoutLevel button").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelectorAll("#layoutLevel button").forEach((item) => item.classList.remove("active"));
    button.classList.add("active");
    selectedLayout = button.dataset.value;
  });
});

function clearUploadPreview(input) {
  const previousUrls = uploadPreviewUrls.get(input) || [];
  previousUrls.forEach((url) => URL.revokeObjectURL(url));
  uploadPreviewUrls.set(input, []);
}

function clearUploadedAssets(input) {
  const previousUrls = uploadAssetUrls.get(input.id) || [];
  previousUrls.forEach((url) => URL.revokeObjectURL(url));
  uploadAssetUrls.set(input.id, []);
  uploadAssetFiles.delete(input.id);
}

function uploadAssetContext(inputId) {
  const contexts = {
    referenceFile: {
      taskId: "draft-request",
      workflowType: "precision",
      type: "reference_layout"
    },
    suiteProductFile: {
      taskId: "draft-suite",
      workflowType: "suite",
      type: "product_white_bg"
    },
    suiteReferenceFile: {
      taskId: "draft-suite",
      workflowType: "suite",
      type: "reference_layout"
    },
    singleProductFile: {
      taskId: "draft-single",
      workflowType: "single",
      type: "product_white_bg"
    },
    singleReferenceFile: {
      taskId: "draft-single",
      workflowType: "single",
      type: "reference_layout"
    }
  };
  return contexts[inputId] || {
    taskId: "draft-upload",
    workflowType: "single",
    type: "reference_layout"
  };
}

function persistUploadedAssets(input, files, options = {}) {
  if (!input?.id) return [];
  clearUploadedAssets(input);
  const data = loadWorkflowData();
  const context = uploadAssetContext(input.id);
  const visibleFiles = options.single ? files.slice(0, 1) : files.slice(0, 8);
  const createdAt = new Date().toISOString();
  const urls = [];
  const fileEntries = new Map();
  const assets = visibleFiles.map((file, index) => {
    const previewUrl = URL.createObjectURL(file);
    const assetId = createId("asset");
    urls.push(previewUrl);
    fileEntries.set(assetId, file);
    return {
      id: assetId,
      taskId: context.taskId,
      workflowType: context.workflowType,
      type: context.type,
      sourceInputId: input.id,
      fileName: file.name || "upload-image",
      mimeType: file.type || "application/octet-stream",
      size: file.size || 0,
      url: previewUrl,
      thumbnailUrl: previewUrl,
      isLocalPreview: true,
      sortOrder: index,
      createdAt
    };
  });
  uploadAssetUrls.set(input.id, urls);
  uploadAssetFiles.set(input.id, fileEntries);
  data.assets = data.assets.filter((asset) => asset.sourceInputId !== input.id);
  data.assets.push(...assets);
  persistWorkflowData(data);
  return assets;
}

function renderUploadPreview(input, zone, files, options = {}) {
  if (!zone) return;
  clearUploadPreview(input);
  let preview = zone.querySelector(".upload-preview-grid");
  if (!preview) {
    preview = document.createElement("div");
    preview.className = "upload-preview-grid";
    zone.append(preview);
  }

  const visibleFiles = options.single ? files.slice(0, 1) : files.slice(0, 8);
  zone.classList.toggle("has-upload-preview", visibleFiles.length > 0);
  preview.innerHTML = "";

  visibleFiles.forEach((file) => {
    const url = URL.createObjectURL(file);
    uploadPreviewUrls.get(input).push(url);
    const item = document.createElement("span");
    item.className = "upload-preview-thumb";
    const image = document.createElement("img");
    image.src = url;
    image.alt = file.name || "upload preview";
    const name = document.createElement("em");
    name.textContent = file.name || "image";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "upload-preview-remove";
    remove.dataset.uploadRemove = FrameUploadFiles.fileIdentity(file);
    remove.setAttribute("aria-label", `删除 ${file.name || "图片"}`);
    remove.textContent = "×";
    remove.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const next = FrameUploadFiles.removeImageFile(
        selectedUploadFiles.get(input) || [],
        remove.dataset.uploadRemove
      );
      selectedUploadFiles.set(input, next);
      if (input.id === "referenceFile") hasReferenceFile = next.length > 0;
      renderUploadPreview(input, zone, next, options);
      updateUploadLabel(input, next);
    });
    item.append(image, name, remove);
    preview.append(item);
  });

  if (visibleFiles.length && visibleFiles.length < 8) {
    const add = document.createElement("span");
    add.className = "upload-add-thumb";
    add.textContent = "+";
    preview.append(add);
  }
  persistUploadedAssets(input, visibleFiles, options);
  updateLibrarySaveButton(input);
}

function uploadSelectionFeedback(result) {
  const messages = [];
  if (result.duplicateCount) messages.push(`已忽略 ${result.duplicateCount} 张重复图片`);
  if (result.overflowCount) messages.push(`最多保留 8 张，已忽略 ${result.overflowCount} 张`);
  return messages.join("；");
}

function updateUploadLabel(input, files, feedback = "") {
  const names = files.map((file) => file.name).join("、");
  const labelText = feedback || (files.length ? `${files.length} 个文件 · ${names}` : "");

  if (input.id === "referenceFile") {
    document.querySelector("#uploadTitle").textContent = files.length ? `${files.length} 个本地参考图` : "上传产品图或参考图";
    document.querySelector("#uploadHint").textContent = labelText || "支持 JPG、PNG，单张不超过 10 MB";
    return;
  }

  const labels = {
    suiteProductFile: ["#productFileLabel", "白底图、细节图、不同角度"],
    suiteReferenceFile: ["#referenceFileLabel", "参考图、排版或品牌规范"]
  };
  const config = labels[input.id];
  if (config) {
    document.querySelector(config[0]).textContent = labelText || config[1];
    return;
  }
}

function savedIdentitiesForInput(input) {
  if (!savedLibraryFileIdentities.has(input.id)) savedLibraryFileIdentities.set(input.id, new Set());
  return savedLibraryFileIdentities.get(input.id);
}

function updateLibrarySaveButton(input) {
  const button = document.querySelector(`[data-save-upload="${input.id}"]`);
  if (!button) return;
  const files = selectedUploadFiles.get(input) || [];
  const pending = FrameUploadFiles.filesPendingLibrarySave(files, savedIdentitiesForInput(input));
  button.disabled = pending.length === 0;
  button.classList.toggle("is-saved", files.length > 0 && pending.length === 0);
  button.textContent = files.length > 0 && pending.length === 0 ? "已保存" : "保存到素材库";
}

async function saveUploadFilesToLibrary(input, button) {
  const savedIdentities = savedIdentitiesForInput(input);
  const pending = FrameUploadFiles.filesPendingLibrarySave(selectedUploadFiles.get(input) || [], savedIdentities);
  if (!pending.length) return;

  const formData = new FormData();
  pending.forEach((file) => formData.append("files", file));
  button.disabled = true;
  button.classList.remove("is-error", "is-saved");
  button.textContent = "保存中…";

  try {
    const data = await apiRequest("/api/reference-assets/upload", { method: "POST", body: formData });
    const successfulCounts = new Map();
    (data.assets || []).forEach((asset) => {
      const key = `${asset.fileName || ""}::${Number(asset.size) || 0}`;
      successfulCounts.set(key, (successfulCounts.get(key) || 0) + 1);
    });
    let savedCount = 0;
    pending.forEach((file) => {
      const key = `${file.name || ""}::${Number(file.size) || 0}`;
      const remaining = successfulCounts.get(key) || 0;
      if (!remaining) return;
      successfulCounts.set(key, remaining - 1);
      savedIdentities.add(FrameUploadFiles.fileIdentity(file));
      savedCount += 1;
    });
    await refreshReferenceLibrary();
    updateUploadLabel(input, selectedUploadFiles.get(input) || [], `已保存 ${savedCount} 张到素材库`);
  } catch (error) {
    button.classList.add("is-error");
    updateUploadLabel(input, selectedUploadFiles.get(input) || [], error.message || "保存失败，请重试");
  } finally {
    updateLibrarySaveButton(input);
  }
}

function handleUploadSelection(input, zone, incoming, options = {}) {
  const current = selectedUploadFiles.get(input) || [];
  const result = FrameUploadFiles.mergeImageFiles(current, incoming, 8);
  selectedUploadFiles.set(input, result.files);
  input.value = "";
  if (input.id === "referenceFile") hasReferenceFile = result.files.length > 0;
  renderUploadPreview(input, zone, result.files, options);
  updateUploadLabel(input, result.files, uploadSelectionFeedback(result));
}

function setupMiniUpload(inputId) {
  const input = document.querySelector(inputId);
  input.addEventListener("change", () => {
    handleUploadSelection(input, input.closest(".mini-upload"), [...input.files]);
  });
}

setupMiniUpload("#suiteProductFile");
setupMiniUpload("#suiteReferenceFile");

const requestReferenceInput = document.querySelector("#referenceFile");
requestReferenceInput.addEventListener("change", () => {
  handleUploadSelection(requestReferenceInput, document.querySelector("#uploadBox"), [...requestReferenceInput.files]);
});

document.querySelectorAll("[data-save-upload]").forEach((button) => {
  const input = document.querySelector(`#${button.dataset.saveUpload}`);
  button.addEventListener("click", () => saveUploadFilesToLibrary(input, button));
});

let fallbackWorkflowData = createEmptyWorkflowData();

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

const unauthorizedSessionTransition = createUnauthorizedSessionTransition({
  getCurrentUser: () => currentUser,
  clearCurrentUser: () => updateAuthUI(null),
  showLogin: () => showAuthModal("请先登录后再继续操作。")
});

async function apiRequest(path, options = {}) {
  const sessionToken = generationWorkspaceSessionEpoch.current();
  const isFormData = typeof FormData !== "undefined" && options.body instanceof FormData;
  const response = await fetch(`${API_BASE_URL}${path}`, {
    credentials: "include",
    headers: isFormData
      ? { ...(options.headers || {}) }
      : {
          "Content-Type": "application/json",
          ...(options.headers || {})
        },
    ...options,
    body: isFormData
      ? options.body
      : options.body ? JSON.stringify(options.body) : undefined
  }).catch((cause) => {
    if (cause.name === "AbortError") throw cause;
    const error = new Error("网络连接中断，未能确认本次操作结果。请检查网络，刷新页面确认结果后再试。", { cause });
    error.code = "NETWORK_ERROR";
    throw error;
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.success) {
    const fallbackMessage = response.status === 413
      ? "上传内容太大，请压缩图片或减少图片数量后重新上传。"
      : response.status === 401 ? "登录状态已失效，请重新登录后继续。"
        : response.status === 429 ? "请求过于频繁，请稍后重试。"
          : response.status >= 500 ? "服务暂时无法连接，请稍后重试；若持续出现，请联系管理员。"
            : "本次操作未能完成，请刷新页面确认结果后再试。";
    const error = new Error(payload?.error?.message || fallbackMessage);
    error.status = response.status;
    error.code = payload?.error?.code;
    error.details = payload?.error?.details;
    if (error.status === 401 && generationWorkspaceSessionEpoch.isCurrent(sessionToken)) {
      unauthorizedSessionTransition();
    }
    throw error;
  }
  return payload.data;
}

const errorEventConsole = window.FrameErrorEventConsoleUi.mountErrorEventConsole({
  root: document.querySelector("#errorEventConsole"),
  toggle: document.querySelector("#errorConsoleToggle"),
  streamUrl: `${API_BASE_URL}/api/error-events/stream`,
  apiRequest
});

const productLibraryArrayFields = [
  "packageText", "claims", "ingredients", "accessories", "craft", "usageAdvice", "afterSales"
];

function productLibraryLines(value) {
  return Array.isArray(value) ? value.join("\n") : "";
}

function productLibraryValues(form) {
  const values = Object.fromEntries(new FormData(form).entries());
  for (const field of productLibraryArrayFields) {
    if (Object.prototype.hasOwnProperty.call(values, field)) {
      values[field] = String(values[field]).split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
    }
  }
  return values;
}

const productSkuFactLabels = {
  dimensions: "尺寸 / 规格",
  packageText: "包装与标签原文",
  claims: "已确认卖点",
  ingredients: "成分 / 材质",
  accessories: "包装内物品 / 配件",
  craft: "工艺事实",
  usageAdvice: "使用方法与注意事项",
  afterSales: "售后政策"
};

function skuOverrideValue(sku, field) {
  const value = sku[field];
  return FrameProductCardUiAdapters.ARRAY_FACT_FIELDS.includes(field)
    ? productLibraryLines(value)
    : String(value || "");
}

function skuOverrideMarkup(sku, field) {
  const draftMode = sku[`${field}__mode`];
  const mode = draftMode || (Object.prototype.hasOwnProperty.call(sku, field) ? "override" : "inherit");
  const control = FrameProductCardUiAdapters.ARRAY_FACT_FIELDS.includes(field)
    ? `<textarea name="${field}" rows="2">${escapeHtml(skuOverrideValue(sku, field))}</textarea>`
    : `<input name="${field}" value="${escapeHtml(skuOverrideValue(sku, field))}">`;
  return `<fieldset class="product-sku-override" data-sku-override="${field}">
    <legend>${escapeHtml(productSkuFactLabels[field] || field)}</legend>
    <label><span>取值方式</span><select name="${field}__mode" data-sku-override-mode>
      <option value="inherit"${mode === "inherit" ? " selected" : ""}>继承系列值</option>
      <option value="override"${mode === "override" ? " selected" : ""}>使用 SKU 覆盖（留空表示显式清空）</option>
    </select></label>
    <label><span>SKU 覆盖值</span>${control}</label>
  </fieldset>`;
}

function setProductLibraryStatus(message, tone = "") {
  const status = document.querySelector("#productLibraryStatus");
  status.textContent = message;
  status.dataset.tone = tone;
}

function setProductCardFeedback(message, tone = "") {
  const feedback = document.querySelector("#productCardFeedback");
  feedback.textContent = message;
  feedback.dataset.tone = tone;
}

function clearProductCardRefreshRetry() {
  productLibraryState.refreshRetry = null;
  document.querySelector("#reloadProductCardAfterRefreshFailure").hidden = true;
}

function reportCommittedRefreshFailure(label, outcome, mutationContext) {
  if (!productMutationContextIsCurrent(mutationContext)) return;
  productLibraryState.refreshRetry = outcome.reload;
  document.querySelector("#reloadProductCardAfterRefreshFailure").hidden = false;
  setProductCardFeedback(`${label}已保存；详情刷新失败：${outcome.refreshError.message}。可只重新加载详情，不会再次提交保存。`, "warning");
}

function renderProductCardList() {
  const list = document.querySelector("#productCardList");
  list.innerHTML = productLibraryState.cards.length
    ? productLibraryState.cards.map((card) => `
      <button type="button" class="product-card-list-item${productLibraryState.detail?.id === card.id ? " active" : ""}" data-product-card-id="${escapeHtml(card.id)}">
        <strong>${escapeHtml(card.productName)}</strong>
        <span>${escapeHtml(card.brand || "未填写品牌")}</span>
        <small>${Number(card.skuCount || 0)} 个 SKU</small>
      </button>`).join("")
    : '<div class="product-library-empty compact">没有匹配的商品。</div>';
  const loadMore = document.querySelector("#productCardLoadMore");
  loadMore.hidden = !productLibraryState.nextCursor;
  loadMore.disabled = false;
}

async function loadProductCards({ append = false } = {}) {
  const token = ++productLibraryState.listToken;
  const status = document.querySelector("#productLibraryStatus");
  status.textContent = "正在加载商品…";
  const params = new URLSearchParams({
    query: productLibraryState.query,
    status: productLibraryState.includeArchived ? "archived" : "active",
    limit: "30",
    cursor: append ? productLibraryState.nextCursor || "" : ""
  });
  try {
    const result = await apiRequest(`/api/product-cards?${params}`);
    const cards = await Promise.all(result.productCards.map(async (card) => {
      try {
        const detailResult = await apiRequest(`/api/product-cards/${encodeURIComponent(card.id)}`);
        return { ...card, skuCount: detailResult.productCard.skus.length };
      } catch (error) {
        return { ...card, skuCount: 0 };
      }
    }));
    if (token !== productLibraryState.listToken) return;
    productLibraryState.cards = append ? [...productLibraryState.cards, ...cards] : cards;
    productLibraryState.nextCursor = result.nextCursor;
    renderProductCardList();
    setProductLibraryStatus(`已加载 ${productLibraryState.cards.length} 个商品。`);
  } catch (error) {
    if (token !== productLibraryState.listToken) return;
    setProductLibraryStatus(`商品加载失败：${error.message}`, "error");
  }
}

function fillProductCardForm(detail, draft) {
  const form = document.querySelector("#productCardForm");
  for (const field of ["productName", "brand", "category", "dimensions", ...productLibraryArrayFields]) {
    const control = form.elements.namedItem(field);
    const serverValue = productLibraryArrayFields.includes(field) ? productLibraryLines(detail[field]) : detail[field] || "";
    control.value = draft?.card?.[field] ?? serverValue;
  }
}

function skuFormMarkup(sku = {}) {
  const formId = sku.id || "new";
  return `<form class="product-sku-card" data-sku-id="${escapeHtml(sku.id || "")}" data-sku-updated-at="${escapeHtml(sku.updatedAt || "")}">
    <div class="product-sku-fields">
      <label><span>SKU 编码</span><input name="skuCode" value="${escapeHtml(sku.skuCode || "")}" required></label>
      <label><span>SKU 名称</span><input name="label" value="${escapeHtml(sku.label || "")}"></label>
      <label><span>颜色</span><input name="color" value="${escapeHtml(sku.color || "")}"></label>
      <label><span>规格</span><input name="specification" value="${escapeHtml(sku.specification || "")}"></label>
    </div>
    <div class="product-sku-overrides">
      ${[...FrameProductCardUiAdapters.TEXT_FACT_FIELDS, ...FrameProductCardUiAdapters.ARRAY_FACT_FIELDS]
        .map((field) => skuOverrideMarkup(sku, field)).join("")}
    </div>
    <div class="product-sku-actions">
      <span id="productSkuStatus-${escapeHtml(formId)}" aria-live="polite"></span>
      ${sku.id ? '<button type="button" class="danger-button" data-archive-sku>归档</button>' : '<button type="button" class="secondary-button" data-cancel-sku>取消</button>'}
      <button type="submit" class="primary-button">保存 SKU</button>
    </div>
  </form>`;
}

function renderProductSkus(detail, draft) {
  const list = document.querySelector("#productSkuList");
  list.innerHTML = detail.skus.length
    ? detail.skus.map((sku) => skuFormMarkup(sku)).join("")
    : '<div class="product-library-empty compact">尚未添加 SKU。</div>';
  for (const skuDraft of draft?.skus || []) {
    let form = [...list.querySelectorAll(".product-sku-card")]
      .find((item) => item.dataset.skuId === skuDraft.id);
    if (!form && !skuDraft.id) {
      if (!detail.skus.length) list.innerHTML = "";
      list.insertAdjacentHTML("afterbegin", skuFormMarkup());
      form = list.querySelector('.product-sku-card[data-sku-id=""]');
    }
    if (!form && skuDraft.id) {
      const values = skuDraft.values || {};
      list.insertAdjacentHTML("beforeend", skuFormMarkup({
        id: skuDraft.id,
        updatedAt: skuDraft.updatedAt,
        ...values
      }));
      form = [...list.querySelectorAll(".product-sku-card")]
        .find((item) => item.dataset.skuId === skuDraft.id);
      form.dataset.conflictOrphan = "sku";
      form.classList.add("conflict-orphan");
      form.querySelectorAll("button").forEach((button) => { button.disabled = true; });
      form.querySelector("[aria-live]").textContent = "服务器已归档；草稿仅保留供对照。";
    }
    if (!form) continue;
    for (const [field, value] of Object.entries(skuDraft.values)) {
      if (form.elements.namedItem(field)) form.elements.namedItem(field).value = value;
    }
  }
}

function imageRoleOptions(selected) {
  return [["primary", "主图"], ["angle", "角度图"], ["detail", "细节图"]]
    .map(([value, label]) => `<option value="${value}"${selected === value ? " selected" : ""}>${label}</option>`).join("");
}

function imageOwnerOptions(detail, selected) {
  return [`<option value="card"${!selected ? " selected" : ""}>商品共有</option>`, ...detail.skus.map((sku) =>
    `<option value="${escapeHtml(sku.id)}"${selected === sku.id ? " selected" : ""}>SKU · ${escapeHtml(sku.skuCode)}</option>`
  )].join("");
}

function renderProductImages(detail) {
  const grid = document.querySelector("#productImageGrid");
  grid.innerHTML = detail.images.length ? detail.images.map((image) => {
    const canDefault = image.role === "primary" && image.productSkuId;
    return `<article class="product-image-card" data-image-id="${escapeHtml(image.id)}" data-image-updated-at="${escapeHtml(image.updatedAt)}">
      <img src="${escapeHtml(image.thumbnailUrl || image.url)}" alt="${escapeHtml(image.fileName || "商品图片")}">
      <div class="product-image-fields">
        <label><span>图片角色</span><select data-image-role>${imageRoleOptions(image.role)}</select></label>
        <label><span>图片归属</span><select data-image-owner>${imageOwnerOptions(detail, image.productSkuId)}</select></label>
      </div>
      <small>${escapeHtml(image.fileName || "未命名图片")}${image.isDefault ? " · 默认图" : ""}</small>
      <div class="product-image-actions">
        <button type="button" class="secondary-button small" data-update-image>保存分类</button>
        ${canDefault && !image.isDefault ? '<button type="button" class="secondary-button small" data-default-image>设为默认</button>' : ""}
        <button type="button" class="danger-button" data-archive-image>归档</button>
      </div>
    </article>`;
  }).join("") : '<div class="product-library-empty compact">尚未上传商品图片。</div>';
}

function restoreProductSelectValue(select, value) {
  if (value && ![...select.options].some((option) => option.value === value)) {
    select.insertAdjacentHTML("beforeend", `<option value="${escapeHtml(value)}">已归档 SKU · 草稿归属</option>`);
  }
  select.value = value;
}

function renderProductCardDetail(detail, draft = null) {
  document.querySelector("#productCardEmpty").hidden = true;
  document.querySelector("#productCardDetail").hidden = false;
  document.querySelector("#productCardEditorTitle").textContent = detail.id ? detail.productName : "新建商品";
  document.querySelector("#archiveProductCard").hidden = !detail.id || detail.status === "archived";
  document.querySelector("#newProductSku").disabled = !detail.id || detail.status === "archived";
  document.querySelector("#productImageUpload").disabled = !detail.id || detail.status === "archived";
  fillProductCardForm(detail, draft);
  renderProductSkus(detail, draft);
  renderProductImages(detail);
  renderProductImageUploadDrafts();
  for (const imageDraft of draft?.images || []) {
    let card = [...document.querySelectorAll(".product-image-card")]
      .find((item) => item.dataset.imageId === imageDraft.id);
    if (!card) {
      const grid = document.querySelector("#productImageGrid");
      if (!detail.images.length) grid.innerHTML = "";
      grid.insertAdjacentHTML("beforeend", `<article class="product-image-card conflict-orphan" data-image-id="${escapeHtml(imageDraft.id)}" data-conflict-orphan="image">
        <img src="${escapeHtml(imageDraft.src || "")}" alt="${escapeHtml(imageDraft.fileName || "商品图片草稿")}">
        <div class="product-image-fields">
          <label><span>图片角色</span><select data-image-role>${imageRoleOptions(imageDraft.role)}</select></label>
          <label><span>图片归属</span><select data-image-owner>${imageOwnerOptions(detail, imageDraft.owner === "card" ? null : imageDraft.owner)}</select></label>
        </div>
        <small>${escapeHtml(imageDraft.fileName || "商品图片草稿")} · 服务器已归档，草稿仅保留供对照</small>
      </article>`);
      card = [...grid.querySelectorAll(".product-image-card")]
        .find((item) => item.dataset.imageId === imageDraft.id);
    }
    card.querySelector("[data-image-role]").value = imageDraft.role;
    restoreProductSelectValue(card.querySelector("[data-image-owner]"), imageDraft.owner);
  }
  for (const uploadDraft of draft?.uploads || []) {
    const row = document.querySelector(`.product-image-upload-draft[data-upload-index="${uploadDraft.index}"]`);
    if (!row) continue;
    row.querySelector("[data-upload-role]").value = uploadDraft.role;
    restoreProductSelectValue(row.querySelector("[data-upload-owner]"), uploadDraft.owner);
  }
  renderProductCardList();
}

function beginProductEditorGeneration() {
  productLibraryState.openToken += 1;
  productLibraryState.editorGeneration += 1;
  return {
    openToken: productLibraryState.openToken,
    editorGeneration: productLibraryState.editorGeneration
  };
}

async function openProductCard(id) {
  const navigation = beginProductEditorGeneration();
  setProductCardFeedback("正在加载商品详情…");
  try {
    const result = await apiRequest(`/api/product-cards/${encodeURIComponent(id)}`);
    if (navigation.openToken !== productLibraryState.openToken
      || navigation.editorGeneration !== productLibraryState.editorGeneration) return;
    productLibraryState.detail = result.productCard;
    productLibraryState.unsavedDraft = null;
    renderProductCardDetail(result.productCard);
    setProductCardFeedback("");
  } catch (error) {
    if (navigation.openToken !== productLibraryState.openToken
      || navigation.editorGeneration !== productLibraryState.editorGeneration) return;
    setProductLibraryStatus(`商品详情加载失败：${error.message}`, "error");
  }
}

function captureProductLibraryDraft() {
  const form = document.querySelector("#productCardForm");
  return {
    card: Object.fromEntries(new FormData(form).entries()),
    skus: [...document.querySelectorAll(".product-sku-card")].map((skuForm) => ({
      id: skuForm.dataset.skuId,
      updatedAt: skuForm.dataset.skuUpdatedAt,
      values: Object.fromEntries(new FormData(skuForm).entries())
    })),
    images: [...document.querySelectorAll(".product-image-card")].map((card) => ({
      id: card.dataset.imageId,
      role: card.querySelector("[data-image-role]").value,
      owner: card.querySelector("[data-image-owner]").value,
      src: card.querySelector("img").src,
      fileName: card.querySelector("img").alt
    })),
    uploads: [...document.querySelectorAll(".product-image-upload-draft")].map((row) => ({
      index: row.dataset.uploadIndex,
      role: row.querySelector("[data-upload-role]").value,
      owner: row.querySelector("[data-upload-owner]").value
    }))
  };
}

function captureProductMutationContext() {
  return {
    originatingCardId: productLibraryState.detail?.id || null,
    editorGeneration: productLibraryState.editorGeneration
  };
}

function productMutationContextIsCurrent(mutationContext) {
  return mutationContext.editorGeneration === productLibraryState.editorGeneration
    && mutationContext.originatingCardId === (productLibraryState.detail?.id || null);
}

async function refreshProductCardForMutation(mutationContext, draft, targetCardId = mutationContext.originatingCardId) {
  if (!productMutationContextIsCurrent(mutationContext) || !targetCardId) return false;
  const result = await apiRequest(`/api/product-cards/${encodeURIComponent(targetCardId)}`);
  if (!productMutationContextIsCurrent(mutationContext)) return false;
  productLibraryState.detail = result.productCard;
  productLibraryState.unsavedDraft = draft;
  renderProductCardDetail(result.productCard, draft);
  return true;
}

async function handleProductLibraryStale(mutationContext, draft) {
  if (!productMutationContextIsCurrent(mutationContext)) return false;
  productLibraryState.unsavedDraft = draft;
  try {
    const refreshed = await refreshProductCardForMutation(mutationContext, draft);
    if (!refreshed) return false;
    setProductCardFeedback(
      `检测到其他人已更新服务器版本（${productLibraryState.detail.updatedAt}）。你的未保存值已保留，请对照后再次保存；系统未自动重试。`,
      "conflict"
    );
    return true;
  } catch (error) {
    if (!productMutationContextIsCurrent(mutationContext)) return false;
    setProductCardFeedback(`冲突后刷新失败：${error.message}。你的未保存值仍保留在内存中。`, "error");
    return false;
  }
}

async function saveProductCard() {
  if (productLibraryState.saving) return;
  const form = document.querySelector("#productCardForm");
  if (!form.reportValidity()) return;
  const current = productLibraryState.detail;
  const mutationContext = captureProductMutationContext();
  const draft = captureProductLibraryDraft();
  const body = productLibraryValues(form);
  const button = document.querySelector("#saveProductCardButton");
  productLibraryState.saving = true;
  button.disabled = true;
  clearProductCardRefreshRetry();
  setProductCardFeedback("正在保存商品…");
  try {
    if (current.id) body.expectedUpdatedAt = current.updatedAt;
    let refreshContext = mutationContext;
    const outcome = await FrameProductCardUiAdapters.runCommittedMutation({
      mutate: () => apiRequest(current.id ? `/api/product-cards/${encodeURIComponent(current.id)}` : "/api/product-cards", {
        method: current.id ? "PATCH" : "POST",
        body
      }),
      onCommitted: (result) => {
        if (!productMutationContextIsCurrent(mutationContext)) return;
        productLibraryState.detail = FrameProductCardUiAdapters.mergeCommittedProductCardDetail(current, result.productCard);
        productLibraryState.unsavedDraft = draft;
        refreshContext = {
          ...mutationContext,
          originatingCardId: result.productCard.id
        };
        renderProductCardDetail(productLibraryState.detail, draft);
      },
      refresh: async (result) => {
        if (!productMutationContextIsCurrent(refreshContext)) return false;
        await loadProductCards();
        return refreshProductCardForMutation(refreshContext, draft, result.productCard.id);
      }
    });
    if (!productMutationContextIsCurrent(refreshContext)) return;
    if (outcome.refreshed) {
      clearProductCardRefreshRetry();
      setProductCardFeedback("商品已保存。");
    } else if (outcome.refreshError) {
      reportCommittedRefreshFailure("商品", outcome, refreshContext);
    }
  } catch (error) {
    if (error.code === "PRODUCT_CARD_STALE") await handleProductLibraryStale(mutationContext, draft);
    else if (productMutationContextIsCurrent(mutationContext)) {
      setProductCardFeedback(`商品保存失败：${error.message}`, "error");
    }
  } finally {
    productLibraryState.saving = false;
    button.disabled = false;
  }
}

async function archiveProductCard() {
  const detail = productLibraryState.detail;
  if (!detail?.id || !window.confirm(`归档商品“${detail.productName}”？关联 SKU 与图片也会归档。`)) return;
  const mutationContext = captureProductMutationContext();
  const draft = captureProductLibraryDraft();
  try {
    await apiRequest(`/api/product-cards/${encodeURIComponent(detail.id)}/archive`, {
      method: "POST",
      body: { expectedUpdatedAt: detail.updatedAt }
    });
    if (productMutationContextIsCurrent(mutationContext)) {
      beginProductEditorGeneration();
      productLibraryState.detail = null;
      document.querySelector("#productCardDetail").hidden = true;
      document.querySelector("#productCardEmpty").hidden = false;
    }
    await loadProductCards();
  } catch (error) {
    if (error.code === "PRODUCT_CARD_STALE") await handleProductLibraryStale(mutationContext, draft);
    else if (productMutationContextIsCurrent(mutationContext)) {
      setProductCardFeedback(`商品归档失败：${error.message}`, "error");
    }
  }
}

async function saveProductSku(form) {
  if (!form.reportValidity()) return;
  const id = form.dataset.skuId;
  const mutationContext = captureProductMutationContext();
  const draft = captureProductLibraryDraft();
  const body = FrameProductCardUiAdapters.serializeSkuFormEntries(Object.fromEntries(new FormData(form).entries()));
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  clearProductCardRefreshRetry();
  try {
    if (id) body.expectedUpdatedAt = form.dataset.skuUpdatedAt;
    let committedDraft = draft;
    const outcome = await FrameProductCardUiAdapters.runCommittedMutation({
      mutate: () => apiRequest(id ? `/api/product-skus/${encodeURIComponent(id)}` : `/api/product-cards/${encodeURIComponent(mutationContext.originatingCardId)}/skus`, {
        method: id ? "PATCH" : "POST",
        body
      }),
      onCommitted: (result) => {
        if (!productMutationContextIsCurrent(mutationContext)) return;
        const savedSku = result.productSku;
        const existingSkus = productLibraryState.detail?.skus || [];
        const skus = existingSkus.some((sku) => sku.id === savedSku.id)
          ? existingSkus.map((sku) => sku.id === savedSku.id ? savedSku : sku)
          : [savedSku, ...existingSkus];
        committedDraft = {
          ...draft,
          skus: draft.skus.filter((skuDraft) => skuDraft.id && skuDraft.id !== savedSku.id)
        };
        productLibraryState.detail = { ...productLibraryState.detail, skus };
        productLibraryState.unsavedDraft = committedDraft;
        renderProductCardDetail(productLibraryState.detail, committedDraft);
      },
      refresh: async () => {
        if (!productMutationContextIsCurrent(mutationContext)) return false;
        await loadProductCards();
        return refreshProductCardForMutation(mutationContext, committedDraft);
      }
    });
    if (!productMutationContextIsCurrent(mutationContext)) return;
    if (outcome.refreshed) {
      clearProductCardRefreshRetry();
      setProductCardFeedback("SKU 已保存。");
    } else if (outcome.refreshError) {
      reportCommittedRefreshFailure("SKU", outcome, mutationContext);
    }
  } catch (error) {
    if (error.code === "PRODUCT_CARD_STALE") await handleProductLibraryStale(mutationContext, draft);
    else if (productMutationContextIsCurrent(mutationContext)) {
      setProductCardFeedback(`SKU 保存失败：${error.message}`, "error");
    }
  } finally {
    submit.disabled = false;
  }
}

async function archiveProductSku(form) {
  if (!window.confirm(`归档 SKU“${form.elements.namedItem("skuCode").value}”？`)) return;
  const mutationContext = captureProductMutationContext();
  const draft = captureProductLibraryDraft();
  try {
    await apiRequest(`/api/product-skus/${encodeURIComponent(form.dataset.skuId)}/archive`, {
      method: "POST",
      body: { expectedUpdatedAt: form.dataset.skuUpdatedAt }
    });
    const refreshDraft = { ...draft, skus: draft.skus.filter((sku) => sku.id !== form.dataset.skuId) };
    await loadProductCards();
    await refreshProductCardForMutation(mutationContext, refreshDraft);
  } catch (error) {
    if (error.code === "PRODUCT_CARD_STALE") await handleProductLibraryStale(mutationContext, draft);
    else if (productMutationContextIsCurrent(mutationContext)) {
      setProductCardFeedback(`SKU 归档失败：${error.message}`, "error");
    }
  }
}

function renderProductImageUploadDrafts() {
  const files = [...(document.querySelector("#productImageUpload").files || [])];
  const drafts = document.querySelector("#productImageUploadDrafts");
  const detail = productLibraryState.detail;
  drafts.innerHTML = files.map((file, index) => `<article class="product-image-upload-draft" data-upload-index="${index}">
    <strong>${escapeHtml(file.name)}</strong>
    <label><span>图片角色</span><select data-upload-role required><option value="">请选择角色</option>${imageRoleOptions("")}</select></label>
    <label><span>图片归属</span><select data-upload-owner required><option value="">请选择归属</option><option value="card">商品共有</option>${(detail?.skus || []).map((sku) => `<option value="${escapeHtml(sku.id)}">SKU · ${escapeHtml(sku.skuCode)}</option>`).join("")}</select></label>
    <small data-upload-result></small>
  </article>`).join("");
  document.querySelector("#uploadProductImagesButton").disabled = !files.length;
  document.querySelector("#productImageUploadStatus").textContent = files.length ? `待分类 ${files.length} 个文件。` : "";
}

async function uploadProductImages() {
  const input = document.querySelector("#productImageUpload");
  const files = [...input.files];
  const rows = [...document.querySelectorAll(".product-image-upload-draft")];
  const mutationContext = captureProductMutationContext();
  const draft = captureProductLibraryDraft();
  const metadata = rows.map((row) => ({
    role: row.querySelector("[data-upload-role]").value,
    owner: row.querySelector("[data-upload-owner]").value
  }));
  if (!files.length || metadata.length !== files.length || metadata.some((item) => !item.role || !item.owner)) {
    document.querySelector("#productImageUploadStatus").textContent = "请为每个文件选择图片角色与归属。";
    return;
  }
  const formData = new FormData();
  files.forEach((file) => formData.append("files", file));
  formData.append("metadata", JSON.stringify(metadata.map((item) => ({
    role: item.role,
    productSkuId: item.owner === "card" ? null : item.owner
  }))));
  const button = document.querySelector("#uploadProductImagesButton");
  const renderCommittedUploadFeedback = (result) => {
    const feedback = FrameProductCardUiAdapters.buildUploadFeedback(result, files.map((file) => file.name));
    if (feedback.clearInput) {
      input.value = "";
      renderProductImageUploadDrafts();
    }
    const resultRows = [...document.querySelectorAll(".product-image-upload-draft")];
    feedback.rows.forEach((rowResult, index) => {
      const row = resultRows[index];
      if (!row) return;
      row.querySelector("[data-upload-role]").value = metadata[index].role;
      row.querySelector("[data-upload-owner]").value = metadata[index].owner;
      row.classList.add(rowResult.status);
      row.querySelector("[data-upload-result]").textContent = rowResult.message;
    });
    document.querySelector("#productImageUploadStatus").textContent = feedback.summary;
    button.disabled = feedback.disableSubmit;
  };
  button.disabled = true;
  clearProductCardRefreshRetry();
  try {
    const outcome = await FrameProductCardUiAdapters.runCommittedMutation({
      mutate: () => apiRequest(`/api/product-cards/${encodeURIComponent(mutationContext.originatingCardId)}/images`, {
        method: "POST",
        body: formData
      }),
      onCommitted: (result) => {
        if (!productMutationContextIsCurrent(mutationContext)) return;
        productLibraryState.detail = {
          ...productLibraryState.detail,
          images: [...(result.images || []), ...(productLibraryState.detail?.images || [])]
        };
        renderProductImages(productLibraryState.detail);
        renderCommittedUploadFeedback(result);
      },
      refresh: async () => {
        if (!productMutationContextIsCurrent(mutationContext)) return false;
        await loadProductCards();
        return refreshProductCardForMutation(mutationContext, draft);
      }
    });
    if (!productMutationContextIsCurrent(mutationContext)) return;
    if (outcome.refreshed) {
      renderCommittedUploadFeedback(outcome.value);
    } else if (outcome.refreshError) {
      reportCommittedRefreshFailure("图片", outcome, mutationContext);
    }
  } catch (error) {
    if (productMutationContextIsCurrent(mutationContext)) {
      document.querySelector("#productImageUploadStatus").textContent = `上传失败：${error.message}`;
      button.disabled = false;
    }
  }
}

async function updateProductImageRole(card) {
  const mutationContext = captureProductMutationContext();
  const draft = captureProductLibraryDraft();
  const owner = card.querySelector("[data-image-owner]").value;
  try {
    await apiRequest(`/api/product-images/${encodeURIComponent(card.dataset.imageId)}`, {
      method: "PATCH",
      body: {
        role: card.querySelector("[data-image-role]").value,
        productSkuId: owner === "card" ? null : owner,
        expectedUpdatedAt: card.dataset.imageUpdatedAt
      }
    });
    const refreshed = await refreshProductCardForMutation(mutationContext, draft);
    if (refreshed) setProductCardFeedback("图片分类已保存。");
  } catch (error) {
    if (error.code === "PRODUCT_CARD_STALE") await handleProductLibraryStale(mutationContext, draft);
    else if (productMutationContextIsCurrent(mutationContext)) {
      setProductCardFeedback(`图片分类保存失败：${error.message}`, "error");
    }
  }
}

async function setDefaultProductImage(card) {
  const mutationContext = captureProductMutationContext();
  const draft = captureProductLibraryDraft();
  try {
    await apiRequest(`/api/product-images/${encodeURIComponent(card.dataset.imageId)}/default`, {
      method: "POST",
      body: { expectedUpdatedAt: card.dataset.imageUpdatedAt }
    });
    const refreshed = await refreshProductCardForMutation(mutationContext, draft);
    if (refreshed) setProductCardFeedback("默认图片已更新。");
  } catch (error) {
    if (error.code === "PRODUCT_CARD_STALE") await handleProductLibraryStale(mutationContext, draft);
    else if (productMutationContextIsCurrent(mutationContext)) {
      setProductCardFeedback(`默认图片更新失败：${error.message}`, "error");
    }
  }
}

async function archiveProductImage(card) {
  if (!window.confirm("归档这张商品图片？")) return;
  const mutationContext = captureProductMutationContext();
  const draft = captureProductLibraryDraft();
  try {
    await apiRequest(`/api/product-images/${encodeURIComponent(card.dataset.imageId)}/archive`, {
      method: "POST",
      body: { expectedUpdatedAt: card.dataset.imageUpdatedAt }
    });
    const refreshDraft = { ...draft, images: draft.images.filter((image) => image.id !== card.dataset.imageId) };
    await refreshProductCardForMutation(mutationContext, refreshDraft);
  } catch (error) {
    if (error.code === "PRODUCT_CARD_STALE") await handleProductLibraryStale(mutationContext, draft);
    else if (productMutationContextIsCurrent(mutationContext)) {
      setProductCardFeedback(`图片归档失败：${error.message}`, "error");
    }
  }
}

function initProductLibrary() {
  let searchTimer = null;
  document.querySelector("#reloadProductCardAfterRefreshFailure").addEventListener("click", async (event) => {
    const retry = productLibraryState.refreshRetry;
    if (!retry) return;
    event.currentTarget.disabled = true;
    try {
      const refreshed = await retry();
      if (refreshed !== false) {
        clearProductCardRefreshRetry();
        setProductCardFeedback("已重新加载服务器中的已保存详情。");
      }
    } catch (error) {
      setProductCardFeedback(`详情重新加载失败：${error.message}。保存操作不会重复提交。`, "warning");
    } finally {
      event.currentTarget.disabled = false;
    }
  });
  document.querySelector("#productCardSearch").addEventListener("input", (event) => {
    productLibraryState.query = event.target.value.trim();
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => loadProductCards(), 250);
  });
  document.querySelector("#productCardArchived").addEventListener("change", (event) => {
    beginProductEditorGeneration();
    productLibraryState.includeArchived = event.target.checked;
    productLibraryState.detail = null;
    document.querySelector("#productCardDetail").hidden = true;
    document.querySelector("#productCardEmpty").hidden = false;
    loadProductCards();
  });
  document.querySelector("#productCardList").addEventListener("click", (event) => {
    const button = event.target.closest("[data-product-card-id]");
    if (button) openProductCard(button.dataset.productCardId);
  });
  document.querySelector("#productCardLoadMore").addEventListener("click", (event) => {
    event.currentTarget.disabled = true;
    loadProductCards({ append: true });
  });
  document.querySelector("#newProductCard").addEventListener("click", () => {
    beginProductEditorGeneration();
    productLibraryState.detail = { id: null, status: "active", skus: [], images: [] };
    renderProductCardDetail(productLibraryState.detail);
    setProductCardFeedback("填写商品事实后保存，再添加 SKU 与图片。");
  });
  document.querySelector("#productCardForm").addEventListener("submit", (event) => {
    event.preventDefault();
    saveProductCard();
  });
  document.querySelector("#archiveProductCard").addEventListener("click", archiveProductCard);
  document.querySelector("#newProductSku").addEventListener("click", () => {
    const list = document.querySelector("#productSkuList");
    if (list.querySelector('.product-sku-card[data-sku-id=""]')) return;
    list.insertAdjacentHTML("afterbegin", skuFormMarkup());
  });
  document.querySelector("#productSkuList").addEventListener("submit", (event) => {
    event.preventDefault();
    saveProductSku(event.target);
  });
  document.querySelector("#productSkuList").addEventListener("click", (event) => {
    const form = event.target.closest(".product-sku-card");
    if (event.target.closest("[data-cancel-sku]")) form.remove();
    if (event.target.closest("[data-archive-sku]")) archiveProductSku(form);
  });
  document.querySelector("#productImageUpload").addEventListener("change", renderProductImageUploadDrafts);
  document.querySelector("#uploadProductImagesButton").addEventListener("click", uploadProductImages);
  document.querySelector("#productImageGrid").addEventListener("click", (event) => {
    const card = event.target.closest(".product-image-card");
    if (!card) return;
    if (event.target.closest("[data-update-image]")) updateProductImageRole(card);
    if (event.target.closest("[data-default-image]")) setDefaultProductImage(card);
    if (event.target.closest("[data-archive-image]")) archiveProductImage(card);
  });
}

function productCardChooserStatus(message, tone = "") {
  const status = document.querySelector("#productCardChooserStatus");
  status.textContent = message;
  status.dataset.tone = tone;
}

function setProductCardChooserStep(step) {
  document.querySelectorAll("[data-product-card-step]").forEach((panel) => {
    panel.hidden = panel.dataset.productCardStep !== step;
  });
}

function productCardSkuLines(result) {
  return (result.skuFacts || []).map((sku) => [sku.skuCode, sku.label].filter(Boolean).join(" | "));
}

async function resolveProductCardChooserSelection(productCardId, selection) {
  const result = await apiRequest(`/api/product-cards/${encodeURIComponent(productCardId)}/resolve-selection`, {
    method: "POST",
    body: selection
  });
  return {
    ...result,
    productFacts: {
      ...(result.productFacts || {}),
      skus: productCardSkuLines(result)
    }
  };
}

function createProductCardChooserController() {
  return FrameProductCardSelection.createController({
    getCard: async (productCardId) => {
      const result = await apiRequest(`/api/product-cards/${encodeURIComponent(productCardId)}`);
      return result.productCard;
    },
    resolveSelection: resolveProductCardChooserSelection
  });
}

function collectProductCardFieldValues(workflow) {
  const fieldMap = PRODUCT_FACT_FIELD_MAPS[workflow];
  return Object.fromEntries(Object.entries(fieldMap).map(([field, id]) => {
    const value = document.getElementById(id)?.value || "";
    return [field, PRODUCT_CARD_ARRAY_FIELDS.has(field)
      ? value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      : value.trim()];
  }));
}

function productCardValueText(value) {
  return Array.isArray(value) ? value.join("\n") : String(value || "");
}

function renderProductCardChooserCards(cards) {
  const target = document.querySelector("#productCardChooserCards");
  target.innerHTML = cards.length ? cards.map((card) => `
    <button type="button" class="product-card-chooser-card" data-product-card-chooser-card="${escapeHtml(card.id)}">
      <strong>${escapeHtml(card.productName)}</strong>
      <span>${escapeHtml(card.brand || "未填写品牌")}</span>
      <small>更新于 ${escapeHtml(card.updatedAt || "-")}</small>
    </button>
  `).join("") : '<div class="product-library-empty compact">没有匹配的商品卡。</div>';
}

async function searchProductCardChooser() {
  const token = ++productCardChooserSearchToken;
  const query = document.querySelector("#productCardChooserSearch").value.trim();
  productCardChooserStatus("正在加载商品卡…");
  try {
    const params = new URLSearchParams({ query, status: "active", limit: "30", cursor: "" });
    const result = await apiRequest(`/api/product-cards?${params}`);
    if (token !== productCardChooserSearchToken) return;
    renderProductCardChooserCards(result.productCards || []);
    productCardChooserStatus(`已找到 ${(result.productCards || []).length} 个商品。`);
  } catch (error) {
    if (token !== productCardChooserSearchToken) return;
    productCardChooserStatus(`商品卡加载失败：${error.message}`, "error");
  }
}

function renderProductCardChooserSkus() {
  const state = productCardChooserController?.getState();
  const target = document.querySelector("#productCardChooserSkus");
  const skus = (state?.card?.skus || []).filter((sku) => sku.status === "active");
  target.innerHTML = skus.length ? skus.map((sku) => `
    <label class="product-card-chooser-option">
      <input type="checkbox" data-product-card-chooser-sku="${escapeHtml(sku.id)}"${state.selectedSkuIds.includes(sku.id) ? " checked" : ""}>
      <span><strong>${escapeHtml(sku.skuCode)}</strong><br><small>${escapeHtml(sku.label || "未填写标签")}</small></span>
    </label>
  `).join("") : '<div class="product-library-empty compact">此商品卡没有可用 SKU；请先在商品库添加至少一个可用 SKU。</div>';
}

function renderProductCardChooserImages() {
  const state = productCardChooserController?.getState();
  const selectedSkuIds = new Set(state?.selectedSkuIds || []);
  const skuById = new Map((state?.card?.skus || []).map((sku) => [sku.id, sku]));
  const images = (state?.card?.images || []).filter((image) => image.status === "active"
    && (!image.productSkuId || selectedSkuIds.has(image.productSkuId)));
  const roleLabels = { primary: "主图", angle: "角度图", detail: "详情图" };
  document.querySelector("#productCardChooserImages").innerHTML = images.length ? images.map((image) => {
    const owner = image.productSkuId ? skuById.get(image.productSkuId) : null;
    const ownerLabel = owner ? `${owner.skuCode} · ${owner.label || "未填写标签"}` : "通用图片";
    return `
      <label class="product-card-chooser-image">
        <img src="${escapeHtml(image.thumbnailUrl || image.url)}" alt="${escapeHtml(`${roleLabels[image.role] || image.role} · ${ownerLabel}`)}">
        <span><input type="checkbox" data-product-card-chooser-image="${escapeHtml(image.id)}"${state.selectedImageIds.includes(image.id) ? " checked" : ""}><b>${escapeHtml(roleLabels[image.role] || image.role)}</b></span>
        <small>${escapeHtml(ownerLabel)}</small>
      </label>`;
  }).join("") : '<div class="product-library-empty compact">当前选择没有可用图片。</div>';
}

function renderProductCardConflictReview() {
  const state = productCardChooserController?.getState();
  const plan = state?.fillPlan;
  const target = document.querySelector("#productCardConflictList");
  const labels = {
    productName: "产品名", brand: "品牌", dimensions: "尺寸 / 规格", packageText: "包装与标签原文",
    skus: "SKU / 色号", claims: "已确认卖点", ingredients: "成分 / 材质", accessories: "包装内物品 / 配件",
    craft: "工艺事实", usageAdvice: "使用方法与注意事项", afterSales: "售后政策"
  };
  if (!plan) {
    target.innerHTML = '<div class="product-library-empty compact">当前商品卡或选择已失效，请返回搜索并重新选择。</div>';
    document.querySelector("#productCardChooserConfirm").disabled = true;
    return;
  }
  document.querySelector("#productCardChooserConfirm").disabled = false;
  const direct = Object.entries(plan.direct).filter(([field]) => PRODUCT_FACT_FIELD_MAPS[productCardChooserWorkflow]?.[field]);
  const conflicts = Object.entries(plan.conflicts).filter(([field]) => PRODUCT_FACT_FIELD_MAPS[productCardChooserWorkflow]?.[field]);
  const directMarkup = direct.map(([field, value]) => `
    <article class="product-card-conflict">
      <strong>${escapeHtml(labels[field] || field)}</strong>
      <small>当前为空，将填入商品卡内容</small>
      <code>${escapeHtml(productCardValueText(value))}</code>
    </article>`).join("");
  const conflictMarkup = conflicts.map(([field, values]) => `
    <article class="product-card-conflict">
      <strong>${escapeHtml(labels[field] || field)}</strong>
      <div class="product-card-conflict-values">
        <label><input type="radio" name="product-card-conflict-${escapeHtml(field)}" value="current" data-product-card-conflict-field="${escapeHtml(field)}"><span><small>保留当前值</small><br><code>${escapeHtml(productCardValueText(values.current))}</code></span></label>
        <label><input type="radio" name="product-card-conflict-${escapeHtml(field)}" value="incoming" data-product-card-conflict-field="${escapeHtml(field)}"><span><small>使用商品卡值</small><br><code>${escapeHtml(productCardValueText(values.incoming))}</code></span></label>
      </div>
    </article>`).join("");
  const skuReviewRows = FrameProductCardUiAdapters.buildSkuReviewRows(plan.skuGroups);
  const skuGroupMarkup = skuReviewRows.length ? `<section class="product-card-sku-review-groups">
    <h4>SKU 差异事实（不会合并到公共字段）</h4>
    ${skuReviewRows.map((group) => `<article class="product-card-sku-review-group">
      <strong>${escapeHtml(group.identity)}</strong>
      ${group.fields.map((entry) => `<div><small>${escapeHtml(labels[entry.field] || entry.field)}</small><code>${escapeHtml(entry.displayValue)}</code></div>`).join("")}
    </article>`).join("")}
  </section>` : "";
  const selectedImageIds = new Set(state?.selectedImageIds || []);
  const imageReviewMarkup = `<section class="product-card-image-review">
    <h4>本次复制的商品图片</h4>
    ${(state?.card?.images || []).filter((image) => selectedImageIds.has(image.id)).map((image) => `
      <article><img src="${escapeHtml(image.thumbnailUrl || image.url)}" alt="${escapeHtml(image.fileName || image.role)}"><span>${escapeHtml(image.role)} · ${escapeHtml(image.fileName || image.id)}</span></article>`).join("") || "<p>未选择图片</p>"}
  </section>`;
  target.innerHTML = directMarkup + conflictMarkup + skuGroupMarkup + imageReviewMarkup
    || '<div class="product-library-empty compact">当前字段已经与商品卡一致；可以直接确认图片与来源快照。</div>';
}

function updateProductCardSourceBadge(workflow, result) {
  const badge = document.querySelector(`#${workflow}ProductCardSource`);
  if (!badge) return;
  const labels = (result?.skuFacts || []).map((sku) => sku.label || sku.skuCode).filter(Boolean);
  badge.textContent = `来自商品卡 · ${labels.length ? labels.join("、") : "通用商品事实"}`;
  badge.hidden = !result;
}

function applyProductCardFill(workflow, result) {
  const fieldMap = PRODUCT_FACT_FIELD_MAPS[workflow];
  Object.entries(fieldMap).forEach(([field, id]) => {
    const input = document.getElementById(id);
    if (!input || !Object.prototype.hasOwnProperty.call(result.fieldValues, field)) return;
    input.value = productCardValueText(result.fieldValues[field]);
  });
  updateProductCardSourceBadge(workflow, result);
  const feedback = FrameProductCardUiAdapters.buildProductCardMaterialFeedback(workflow, result);
  if (feedback.inputId) renderLibrarySelectionSummary(feedback.inputId);
}

function productCardAssetsForWorkflow(workflow) {
  const result = productCardWorkflowState[workflow]?.result;
  if (!result) return [];
  const skuById = new Map((result.skuFacts || []).map((sku) => [sku.skuId, sku]));
  return (result.images || []).map((image, index) => ({
    id: `product-card-${image.id}`,
    productImageId: image.id,
    productCardId: result.productCardSource.productCardId,
    productCardSource: result.productCardSource,
    workflowType: workflow === "promptOptimization" ? "suite" : workflow,
    type: PRODUCT_CARD_ASSET_TYPES[image.role] || "product_angle",
    fileName: image.fileName,
    mimeType: image.mimeType,
    size: image.size,
    url: image.url,
    thumbnailUrl: image.thumbnailUrl || image.url,
    storageType: image.storageType,
    sortOrder: index,
    metadata: {
      productImageId: image.id,
      productImageRole: image.role,
      previewUrl: image.thumbnailUrl || image.url,
      skuOwner: image.productSkuId ? (skuById.get(image.productSkuId)?.label || skuById.get(image.productSkuId)?.skuCode || "") : ""
    }
  }));
}

function syncProductCardWorkspaceUi(workflowType = null) {
  const chooserWorkflow = workflowType === "suite" ? "promptOptimization" : workflowType;
  if (productCardChooserStateKey
    && (!chooserWorkflow || !productCardWorkspaceState.isCurrent(productCardChooserStateKey, chooserWorkflow))) {
    closeProductCardChooser();
  }
  if (!workflowType || workflowType === "suite") {
    updateProductCardSourceBadge("promptOptimization", productCardWorkflowState.promptOptimization.result);
  }
  if (!workflowType || workflowType === "single") {
    updateProductCardSourceBadge("single", productCardWorkflowState.single.result);
  }
  if (!workflowType || workflowType === "suite") renderLibrarySelectionSummary("temuProductIdentityFiles");
  if (!workflowType || workflowType === "single") renderLibrarySelectionSummary("singleProductFile");
}

function showProductCardReview(workflow, message, requestedStep = null, captured = null) {
  if (captured?.stateKey && !productCardWorkspaceState.isCurrent(captured.stateKey, workflow)) return false;
  const selection = captured?.selection || productCardWorkflowState[workflow];
  productCardChooserWorkflow = workflow;
  productCardChooserStateKey = captured?.stateKey || productCardWorkspaceState.keyFor(workflow);
  productCardChooserController = selection.controller;
  productCardChooserTrigger = document.querySelector(`[data-product-card-workflow="${workflow}"]`);
  productCardChooserOpenToken += 1;
  document.querySelector("#productCardChooserModal").hidden = false;
  const step = requestedStep || (selection.controller?.getState().fillPlan ? "review" : "search");
  if (step === "review") renderProductCardConflictReview();
  if (step === "skus") renderProductCardChooserSkus();
  if (step === "images") renderProductCardChooserImages();
  setProductCardChooserStep(step);
  productCardChooserStatus(message, "error");
  if (step === "review") document.querySelector("#productCardChooserConfirm")?.focus();
  else if (step === "skus") document.querySelector("#productCardChooserSkus input")?.focus();
  else if (step === "images") document.querySelector("#productCardChooserImages input")?.focus();
  else {
    document.querySelector("#productCardChooserSearch").value = "";
    searchProductCardChooser();
    document.querySelector("#productCardChooserSearch").focus();
  }
  return true;
}

async function prepareProductCardSubmission(workflow, currentProductFacts, capturedSelection = null) {
  const captured = capturedSelection || captureProductCardSelection(
    () => productCardWorkflowState[workflow],
    () => productCardWorkspaceState.keyFor(workflow)
  );
  const onReviewRequired = createCapturedProductCardReviewHandler({
    captured,
    isCurrent: (stateKey) => productCardWorkspaceState.isCurrent(stateKey, workflow),
    showReview: (message, step, owner) => showProductCardReview(workflow, message, step, owner)
  });
  return FrameProductCardUiAdapters.prepareReviewedProductCardSubmission({
    selection: captured.selection,
    currentProductFacts,
    onReviewRequired
  });
}

function closeProductCardChooser() {
  const modal = document.querySelector("#productCardChooserModal");
  modal.hidden = true;
  document.querySelector("#productCardChooserToReview").disabled = false;
  document.querySelector("#productCardChooserConfirm").disabled = false;
  productCardChooserOpenToken += 1;
  productCardChooserController = null;
  productCardChooserWorkflow = null;
  productCardChooserStateKey = null;
  const trigger = productCardChooserTrigger;
  productCardChooserTrigger = null;
  trigger?.focus();
}

async function openProductCardChooser(workflow, trigger) {
  if (!PRODUCT_FACT_FIELD_MAPS[workflow]) return;
  const token = ++productCardChooserOpenToken;
  productCardChooserWorkflow = workflow;
  productCardChooserStateKey = productCardWorkspaceState.keyFor(workflow);
  productCardChooserController = null;
  productCardChooserTrigger = trigger || document.querySelector(`[data-product-card-workflow="${workflow}"]`);
  document.querySelector("#productCardChooserModal").hidden = false;
  document.querySelector("#productCardChooserSearch").value = "";
  document.querySelector("#productCardChooserCards").innerHTML = "";
  document.querySelector("#productCardChooserToReview").disabled = false;
  document.querySelector("#productCardChooserConfirm").disabled = false;
  setProductCardChooserStep("search");
  await searchProductCardChooser();
  if (token !== productCardChooserOpenToken || document.querySelector("#productCardChooserModal").hidden) return;
  document.querySelector("#productCardChooserSearch").focus();
}

function productCardChooserRequestIsCurrent(token, workflow, controller) {
  const modal = document.querySelector("#productCardChooserModal");
  return FrameProductCardUiAdapters.chooserOwnerIsCurrent(
    { token, workflow, controller },
    {
      token: productCardChooserOpenToken,
      workflow: productCardChooserWorkflow,
      controller: productCardChooserController,
      visible: !modal.hidden
    }
  );
}

function productCardChooserOwnerIsCurrent(owner) {
  return productCardWorkspaceState.isCurrent(owner.stateKey, owner.workflow)
    && owner.stateKey === productCardChooserStateKey
    && productCardChooserRequestIsCurrent(owner.token, owner.workflow, owner.controller);
}

function showProductCardChooserRefreshFallback(outcome) {
  if (outcome.step === "search") {
    productCardChooserController = null;
    setProductCardChooserStep("search");
    searchProductCardChooser();
    document.querySelector("#productCardChooserSearch").focus();
  } else if (outcome.step === "skus") {
    renderProductCardChooserSkus();
    setProductCardChooserStep("skus");
    document.querySelector("#productCardChooserSkus input")?.focus();
  } else {
    renderProductCardChooserImages();
    setProductCardChooserStep("images");
    document.querySelector("#productCardChooserImages input")?.focus();
  }
  productCardChooserStatus(outcome.message, "error");
}

async function openProductCardChooserCard(productCardId) {
  const token = productCardChooserOpenToken;
  const workflow = productCardChooserWorkflow;
  const controller = createProductCardChooserController();
  FrameProductCardUiAdapters.resetChooserOperationControls(document.querySelectorAll(
    "#productCardChooserToReview, #productCardChooserConfirm"
  ));
  productCardChooserController = controller;
  productCardChooserStatus("正在读取商品卡…");
  try {
    await controller.open(productCardId);
    if (!productCardChooserRequestIsCurrent(token, workflow, controller)) return;
    renderProductCardChooserSkus();
    setProductCardChooserStep("skus");
    productCardChooserStatus("请选择需要填充的 SKU。");
    document.querySelector("#productCardChooserSkus input")?.focus();
  } catch (error) {
    if (!productCardChooserRequestIsCurrent(token, workflow, controller)) return;
    productCardChooserController = null;
    productCardChooserStatus(`商品卡读取失败：${error.message}`, "error");
  }
}

function initProductCardChooser() {
  let searchTimer = null;
  document.querySelectorAll("[data-product-card-workflow]").forEach((button) => {
    button.addEventListener("click", () => openProductCardChooser(button.dataset.productCardWorkflow, button));
  });
  document.querySelector("#productCardChooserSearch").addEventListener("input", () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(searchProductCardChooser, 250);
  });
  document.querySelector("#productCardChooserCards").addEventListener("click", (event) => {
    const button = event.target.closest("[data-product-card-chooser-card]");
    if (button) openProductCardChooserCard(button.dataset.productCardChooserCard);
  });
  document.querySelector("#productCardChooserSkus").addEventListener("change", (event) => {
    const input = event.target.closest("[data-product-card-chooser-sku]");
    if (!input || !productCardChooserController) return;
    productCardChooserController.toggleSku(input.dataset.productCardChooserSku);
    renderProductCardChooserSkus();
  });
  document.querySelector("#productCardChooserImages").addEventListener("change", (event) => {
    const input = event.target.closest("[data-product-card-chooser-image]");
    if (!input || !productCardChooserController) return;
    productCardChooserController.toggleImage(input.dataset.productCardChooserImage);
    renderProductCardChooserImages();
  });
  document.querySelector("#productCardChooserToImages").addEventListener("click", () => {
    if (!productCardChooserController) return;
    renderProductCardChooserImages();
    setProductCardChooserStep("images");
    productCardChooserStatus("请选择要复制到任务中的商品图。");
    document.querySelector("#productCardChooserImages input")?.focus();
  });
  document.querySelector("#productCardChooserToReview").addEventListener("click", async () => {
    if (!productCardChooserController) return;
    const button = document.querySelector("#productCardChooserToReview");
    const owner = {
      token: productCardChooserOpenToken,
      workflow: productCardChooserWorkflow,
      stateKey: productCardChooserStateKey,
      controller: productCardChooserController
    };
    button.disabled = true;
    try {
      await FrameProductCardUiAdapters.runOwnedChooserReview({
        owner,
        isCurrent: productCardChooserOwnerIsCurrent,
        controller: owner.controller,
        currentFields: collectProductCardFieldValues(owner.workflow),
        onFallback: showProductCardChooserRefreshFallback,
        onReview: (outcome) => {
          renderProductCardConflictReview();
          setProductCardChooserStep("review");
          productCardChooserStatus(outcome.message || "请审核所有冲突后确认填充。", outcome.message ? "error" : "");
          document.querySelector("#productCardChooserConfirm").focus();
        }
      });
    } catch (error) {
      if (productCardChooserOwnerIsCurrent(owner)) {
        productCardChooserStatus(`选择解析失败：${error.message}`, "error");
      }
    } finally {
      if (productCardChooserOwnerIsCurrent(owner)) button.disabled = false;
    }
  });
  document.querySelector("#productCardConflictList").addEventListener("change", (event) => {
    const input = event.target.closest("[data-product-card-conflict-field]");
    if (!input || !productCardChooserController) return;
    productCardChooserController.resolveConflict(input.dataset.productCardConflictField, input.value);
  });
  document.querySelector("#productCardChooserConfirm").addEventListener("click", async () => {
    if (!productCardChooserController || !productCardChooserWorkflow) return;
    const button = document.querySelector("#productCardChooserConfirm");
    const owner = {
      token: productCardChooserOpenToken,
      workflow: productCardChooserWorkflow,
      stateKey: productCardChooserStateKey,
      controller: productCardChooserController
    };
    button.disabled = true;
    try {
      await FrameProductCardUiAdapters.runOwnedChooserConfirm({
        owner,
        isCurrent: productCardChooserOwnerIsCurrent,
        controller: owner.controller,
        currentFields: collectProductCardFieldValues(owner.workflow),
        onFallback: showProductCardChooserRefreshFallback,
        onReview: (outcome) => {
          renderProductCardConflictReview();
          setProductCardChooserStep("review");
          productCardChooserStatus(outcome.message, "error");
        },
        onConfirmed: (result) => {
          productCardWorkspaceState.set(owner.workflow, {
            controller: owner.controller,
            result,
            needsReview: false
          }, owner.stateKey);
          applyProductCardFill(owner.workflow, result);
          closeProductCardChooser();
        }
      });
    } catch (error) {
      if (productCardChooserOwnerIsCurrent(owner)) productCardChooserStatus(error.message, "error");
    } finally {
      if (productCardChooserOwnerIsCurrent(owner)) button.disabled = false;
    }
  });
  document.querySelectorAll("[data-product-card-back]").forEach((button) => {
    button.addEventListener("click", () => {
      const step = button.dataset.productCardBack;
      if (step === "skus") renderProductCardChooserSkus();
      if (step === "images") renderProductCardChooserImages();
      setProductCardChooserStep(step);
    });
  });
  document.querySelector("#productCardChooserClose").addEventListener("click", closeProductCardChooser);
  document.querySelector("#productCardChooserModal").addEventListener("click", (event) => {
    if (event.target.id === "productCardChooserModal") closeProductCardChooser();
  });
  document.querySelector("#productCardChooserModal").addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      closeProductCardChooser();
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = [...event.currentTarget.querySelectorAll("button:not([disabled]), input:not([disabled])")]
      .filter((element) => !element.closest("[hidden]"));
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });
}

window.FrameProductCardChooser = {
  createBackendAssets: (...args) => createBackendAssets(...args),
  createBackendProductCardTask: (...args) => createBackendProductCardTask(...args),
  createBackendTask: (...args) => createBackendTask(...args),
  prepareProductCardSubmission,
  productCardAssetsForWorkflow
};

function librarySelectionForInput(inputId) {
  return assetLibrarySelection.get(inputId);
}

function renderTemuLibrarySelectionSummary(inputId, summaryId, defaultHint) {
  const libraryAssets = librarySelectionForInput(inputId);
  const productCardFeedback = FrameProductCardUiAdapters.buildProductCardMaterialFeedback(
    "promptOptimization",
    productCardWorkflowState.promptOptimization?.result
  );
  const productCardItems = productCardFeedback.inputId === inputId ? productCardFeedback.items : [];
  const summary = document.querySelector(`#${summaryId}`);
  const field = document.querySelector(`#${inputId}`)?.closest(".temu-upload-field");
  const hint = field?.querySelector("small");
  const button = document.querySelector(`[data-reference-library-target="${inputId}"]`);
  if (!summary || !hint || !button) return;
  button.dataset.defaultLabel ||= button.textContent;
  hint.textContent = libraryAssets.length ? `已从素材库选择 ${libraryAssets.length} 张` : defaultHint;
  button.textContent = libraryAssets.length ? `已从素材库选择 ${libraryAssets.length} 张` : button.dataset.defaultLabel;
  summary.hidden = !libraryAssets.length && !productCardItems.length;
  summary.innerHTML = [
    ...libraryAssets.map((asset) => `<span class="temu-library-selection-item"><img src="${escapeHtml(backendAssetUrl(asset.thumbnailUrl || asset.url))}" alt="${escapeHtml(asset.fileName)}"><span>${escapeHtml(asset.fileName)}</span><button type="button" class="temu-library-selection-remove" data-temu-library-remove="${escapeHtml(asset.id)}" aria-label="删除 ${escapeHtml(asset.fileName)}">×</button></span>`),
    ...productCardItems.map((item) => `
      <span class="temu-library-selection-item from-product-card">
        <img src="${escapeHtml(item.thumbnailUrl)}" alt="${escapeHtml(`${item.fileName}，${item.sourceLabel}`)}">
        <span>${escapeHtml(item.fileName)}<small class="product-card-material-source">${escapeHtml(item.sourceLabel)}</small></span>
      </span>`)
  ].join("");
  summary.querySelectorAll("[data-temu-library-remove]").forEach((remove) => {
    remove.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      FrameAssetLibrary.remove(inputId, remove.dataset.temuLibraryRemove);
    });
  });
}

function renderSingleMaterialSelection(inputId) {
  const selectionList = document.querySelector(`[data-single-material-list="${inputId}"]`);
  if (!selectionList) return;
  selectionList.innerHTML = "";
  const productCardFeedback = FrameProductCardUiAdapters.buildProductCardMaterialFeedback(
    "single",
    productCardWorkflowState.single?.result
  );
  const productCardItems = productCardFeedback.inputId === inputId ? productCardFeedback.items : [];
  const items = FrameProductCardUiAdapters.mergeProductCardMaterialFeedback(
    librarySelectionForInput(inputId),
    productCardItems
  );
  items.forEach((asset) => {
    const item = document.createElement("span");
    item.className = `single-material-selection-item${asset.origin === "productCard" ? " from-product-card" : ""}`;

    const image = document.createElement("img");
    image.src = backendAssetUrl(asset.thumbnailUrl);
    image.alt = `${asset.fileName}，${asset.sourceLabel}`;

    item.append(image);

    if (asset.removable) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "single-material-selection-remove";
      remove.setAttribute("aria-label", `删除 ${asset.fileName}`);
      remove.textContent = "×";
      remove.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        FrameAssetLibrary.remove(inputId, asset.id);
      });
      item.append(remove);
    } else {
      const source = document.createElement("small");
      source.className = "product-card-material-source";
      source.textContent = "商品卡";
      item.append(source);
    }

    selectionList.append(item);
  });
}

function renderLibrarySelectionSummary(inputId) {
  const count = librarySelectionForInput(inputId).length;
  if (inputId === "referenceFile") {
    document.querySelector("#uploadTitle").textContent = count ? `${count} 个素材库参考图已选` : "上传产品图或参考图";
    document.querySelector("#uploadHint").textContent = count ? "素材库引用不会重复上传或占用存储" : "支持 JPG、PNG，单张不超过 10 MB";
  }
  if (inputId === "suiteReferenceFile") {
    document.querySelector("#referenceFileLabel").textContent = count ? `${count} 个素材库参考图已选` : "参考图、排版或品牌规范";
  }
  if (inputId === "singleReferenceFile") {
    document.querySelector("#singleReferenceFileLabel").textContent = count
      ? `已从素材库选择 ${count} 张`
      : "从素材库选择";
    renderSingleMaterialSelection(inputId);
  }
  if (inputId === "singleProductFile") {
    document.querySelector("#singleProductFileLabel").textContent = count
      ? `已从素材库选择 ${count} 张`
      : "从素材库选择";
    renderSingleMaterialSelection(inputId);
  }
  if (inputId === "temuProductIdentityFiles") {
    renderTemuLibrarySelectionSummary(inputId, "temuProductIdentityLibrarySummary", "正面包装、Logo、色号与标签需清晰可读");
  }
  if (inputId === "temuCreativeReferenceFiles") {
    renderTemuLibrarySelectionSummary(inputId, "temuCreativeReferenceLibrarySummary", "只影响构图、光影和氛围，不改变产品");
  }
}

const productStandardizationRiskLabels = Object.freeze({
  EMPTY_FOREGROUND: "未识别到有效商品主体",
  FULL_FRAME_FOREGROUND: "商品主体几乎占满整张图片",
  SEMITRANSPARENT_BOUNDARY: "检测到半透明边缘，请检查玻璃、反光或柔边区域",
  TOUCHES_IMAGE_EDGE: "商品接触图片边缘，可能存在裁切"
});

function productStandardizationAsset(job, type) {
  return (job?.outputAssets || []).find((asset) => asset.type === type);
}

function renderProductStandardization(state) {
  const status = document.querySelector("#productStandardizationStatus");
  const previews = document.querySelector("#productStandardizationPreviews");
  const risks = document.querySelector("#productStandardizationRisks");
  const retry = document.querySelector("#productStandardizationRetry");
  const confirm = document.querySelector("#productStandardizationConfirm");
  const phaseMessages = {
    idle: "准备处理",
    starting: "正在创建产品图标准化任务…",
    polling: state.job?.status === "processing" ? "正在识别商品主体并生成标准资产…" : "任务已排队，等待处理…",
    review: "处理完成，请重点检查透明边缘后确认。",
    confirming: "正在确认标准化结果…",
    confirmed: "标准化结果已确认，可用于后续商品身份流程。",
    failed: state.message || "产品图标准化失败"
  };
  status.textContent = phaseMessages[state.phase] || "正在处理…";
  status.dataset.phase = state.phase;

  const cutout = productStandardizationAsset(state.job, "product_cutout_rgba");
  const white = productStandardizationAsset(state.job, "product_standard_white");
  previews.hidden = !cutout || !white;
  if (cutout && white) {
    document.querySelector("#productStandardizationCheckerboard").src = backendAssetUrl(cutout.url);
    document.querySelector("#productStandardizationBlack").src = backendAssetUrl(cutout.url);
    document.querySelector("#productStandardizationWhite").src = backendAssetUrl(white.url);
  }

  const riskFlags = state.job?.riskFlags || [];
  risks.hidden = !riskFlags.length;
  risks.querySelector("ul").innerHTML = riskFlags.map((code) => (
    `<li data-risk-code="${escapeHtml(code)}">${escapeHtml(productStandardizationRiskLabels[code] || code)}</li>`
  )).join("");
  retry.hidden = !["failed", "review"].includes(state.phase);
  retry.disabled = ["starting", "polling", "confirming"].includes(state.phase);
  confirm.hidden = state.phase !== "review";
  confirm.disabled = state.phase !== "review";
}

function closeProductStandardization() {
  productStandardizationController?.dispose();
  productStandardizationController = null;
  document.querySelector("#productStandardizationModal").hidden = true;
  for (const id of ["productStandardizationCheckerboard", "productStandardizationWhite", "productStandardizationBlack"]) {
    document.getElementById(id).removeAttribute("src");
  }
  const trigger = productStandardizationTrigger;
  productStandardizationTrigger = null;
  trigger?.focus();
}

async function openProductStandardization(asset, trigger) {
  productStandardizationController?.dispose();
  productStandardizationTrigger = trigger;
  document.querySelector("#productStandardizationModal").hidden = false;
  productStandardizationController = FrameProductImageStandardization.createStandardizationController({
    request: apiRequest,
    pollIntervalMs: 1000
  });
  productStandardizationController.subscribe(renderProductStandardization);
  await productStandardizationController.start(asset.id);
}

productStandardizationAvailability = createProductStandardizationAvailability({
  request: apiRequest,
  statusElement: document.querySelector("#productStandardizationAvailabilityStatus"),
  open: openProductStandardization
});

function renderReferenceLibrary(assets = referenceLibraryAssets) {
  const grid = document.querySelector("#referenceLibraryGrid");
  productStandardizationAvailability.clearTriggers();
  grid.innerHTML = "";
  if (!assets.length) {
    grid.innerHTML = '<p class="reference-library-empty">素材库还是空的。点击上方“上传图片”添加第一张素材。</p>';
  }
  assets.forEach((asset) => {
    const card = document.createElement("article");
    card.className = "reference-library-card";
    card.classList.toggle("selected", referenceLibrarySelectedIds.has(asset.id));
    const canSelect = FrameWorkspaceAccess.canRead(asset.ownerUserId);
    const canMutate = FrameWorkspaceAccess.canMutate(asset.ownerUserId);
    const ownerLabel = currentUser?.role === "admin" && asset.owner
      ? `<small class="workspace-owner">${escapeHtml(asset.owner.name || asset.owner.email || asset.owner.id)}${asset.owner.email ? ` · ${escapeHtml(asset.owner.email)}` : ""}</small>`
      : "";
    const readOnlyBadge = currentUser?.role === "admin" && !FrameWorkspaceAccess.canMutate(asset.ownerUserId)
      ? '<span class="workspace-read-only">\u53ea\u8bfb</span>'
      : "";
    const deleteControl = canMutate
      ? `<button type="button" class="reference-library-delete" aria-label="删除 ${escapeHtml(asset.fileName)}">×</button>`
      : "";
    card.innerHTML = `<button type="button" class="reference-library-select"${canSelect ? "" : " disabled"}><img src="${escapeHtml(asset.thumbnailUrl || asset.url)}" alt="${escapeHtml(asset.fileName)}"><span>${escapeHtml(asset.fileName)}</span>${ownerLabel}${readOnlyBadge}</button>${deleteControl}`;
    if (canSelect) {
      card.querySelector(".reference-library-select").addEventListener("click", () => {
        if (referenceLibrarySelectedIds.has(asset.id)) referenceLibrarySelectedIds.delete(asset.id);
        else {
          const input = document.getElementById(referenceLibraryTargetId);
          if (input && !input.multiple) referenceLibrarySelectedIds.clear();
          referenceLibrarySelectedIds.add(asset.id);
        }
        renderReferenceLibrary();
      });
    }
    card.querySelector(".reference-library-delete")?.addEventListener("click", async () => {
      if (!window.confirm(`从素材库删除“${asset.fileName}”？已用于历史任务的文件会保留。`)) return;
      try {
        await apiRequest(`/api/reference-assets/${asset.id}`, { method: "DELETE" });
      } catch (error) {
        if (error.status !== 404) throw error;
      }
      removeReferenceAssetFromSelections(asset.id);
      await refreshReferenceLibrary();
    });
    grid.append(card);
  });
  document.querySelector("#referenceLibrarySelectionCount").textContent = referenceLibrarySelectedIds.size
    ? `已选择 ${referenceLibrarySelectedIds.size} 个素材`
    : "未选择素材";
}

function removeReferenceAssetFromSelections(assetId) {
  referenceLibrarySelectedIds.delete(assetId);
  assetLibrarySelection.removeAsset(assetId);
}

async function refreshReferenceLibrary() {
  const data = await apiRequest("/api/reference-assets?limit=100", { method: "GET" });
  referenceLibraryAssets = data.assets || [];
  const availableIds = new Set(referenceLibraryAssets.map((asset) => asset.id));
  referenceLibrarySelectedIds = new Set([...referenceLibrarySelectedIds].filter((id) => availableIds.has(id)));
  renderReferenceLibrary();
}

function closeReferenceLibrary() {
  document.querySelector("#referenceLibraryModal").hidden = true;
  referenceLibraryTargetId = null;
}

async function openReferenceLibrary(inputId) {
    referenceLibraryTargetId = inputId;
    referenceLibrarySelectedIds = new Set(librarySelectionForInput(referenceLibraryTargetId).map((asset) => asset.id));
    document.querySelector("#referenceLibraryModal").hidden = false;
    try {
      await refreshReferenceLibrary();
    } catch (error) {
      document.querySelector("#referenceLibraryGrid").innerHTML = `<p class="reference-library-empty">无法读取素材库：${escapeHtml(error.message)}</p>`;
    }
}

document.querySelectorAll("[data-reference-library-target]").forEach((button) => {
  const input = document.getElementById(button.dataset.referenceLibraryTarget);
  assetLibrarySelection.configure(input.id, { multiple: input.multiple });
  button.addEventListener("click", async () => {
    await openReferenceLibrary(button.dataset.referenceLibraryTarget);
  });
});

document.querySelector("#referenceLibraryClose").addEventListener("click", closeReferenceLibrary);
document.querySelector("#referenceLibraryCancel").addEventListener("click", closeReferenceLibrary);
document.querySelector("#referenceLibraryModal").addEventListener("click", (event) => {
  if (event.target.id === "referenceLibraryModal") closeReferenceLibrary();
});
document.querySelector("#referenceLibraryConfirm").addEventListener("click", () => {
  if (!referenceLibraryTargetId) return;
  assetLibrarySelection.replace(referenceLibraryTargetId, mergeReferenceLibrarySelection(
    librarySelectionForInput(referenceLibraryTargetId),
    referenceLibraryAssets,
    referenceLibrarySelectedIds
  ));
  hasReferenceFile = hasReferenceFile || referenceLibraryTargetId === "referenceFile" && referenceLibrarySelectedIds.size > 0;
  closeReferenceLibrary();
});

document.querySelector("#productStandardizationClose").addEventListener("click", closeProductStandardization);
document.querySelector("#productStandardizationModal").addEventListener("click", (event) => {
  if (event.target.id === "productStandardizationModal") closeProductStandardization();
});
document.querySelector("#productStandardizationRetry").addEventListener("click", async () => {
  await productStandardizationController?.retry();
});
document.querySelector("#productStandardizationConfirm").addEventListener("click", async () => {
  await productStandardizationController?.confirm();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !document.querySelector("#productStandardizationModal").hidden) {
    closeProductStandardization();
  }
});
document.querySelector("#referenceLibraryUpload").addEventListener("change", async (event) => {
  const files = [...event.target.files];
  if (!files.length) return;
  const feedback = document.querySelector("#referenceLibraryUploadFeedback");
  const formData = new FormData();
  files.forEach((file) => formData.append("files", file));
  event.target.value = "";
  feedback.textContent = "正在上传…";
  try {
    await apiRequest("/api/reference-assets/upload", { method: "POST", body: formData });
    await refreshReferenceLibrary();
    feedback.textContent = `已上传 ${files.length} 张图片，可直接选择使用`;
  } catch (error) {
    feedback.textContent = error.message || "上传失败，请重试";
  }
});

assetLibrarySelection.subscribe(renderLibrarySelectionSummary);

window.FrameAssetLibrary = {
  get: (inputId) => assetLibrarySelection.get(inputId),
  replace: (inputId, assets) => assetLibrarySelection.replace(inputId, assets),
  remove: (inputId, assetId) => assetLibrarySelection.replace(
    inputId,
    assetLibrarySelection.get(inputId).filter((asset) => asset.id !== assetId)
  ),
  subscribe: (listener) => assetLibrarySelection.subscribe(listener),
  open: openReferenceLibrary
};

function roleLabel(role) {
  const labels = {
    admin: "管理员",
    operator: "运营",
    designer: "设计师",
    reviewer: "审核员"
  };
  return labels[role] || "成员";
}

function updateAuthUI(user) {
  const generationSessionToken = generationWorkspaceSessionEpoch.begin();
  const previousIdentityKey = currentUser?.id && currentUser?.role ? `${currentUser.id}:${currentUser.role}` : "guest";
  currentUser = user || null;
  errorEventConsole.setUser(currentUser);
  imageModelSelection?.load().catch((error) => console.error("[image-model-selection]", error));
  const nextIdentityKey = currentUser?.id && currentUser?.role ? `${currentUser.id}:${currentUser.role}` : "guest";
  if (previousIdentityKey !== nextIdentityKey) {
    workspaceRefreshCoordinator.invalidate();
    historyRenderGeneration += 1;
    historyAdoptionController.invalidate();
    historyDeletionController.invalidate();
    historySelectionState.clear();
    historyPage = 1;
    historyHasBackendPage = false;
    historyPagination = window.HistoryPagination.normalize();
    // 新套图工作区的草稿按用户保存在浏览器内存/IndexedDB 中。身份切换时必须销毁旧实例，
    // 否则新用户会短暂看到上一个用户的内存态；showView 会用新的 ownerKey 重新挂载。
    if (suiteStudioWorkspace) {
      suiteStudioWorkspace.destroy();
      suiteStudioWorkspace = null;
      views.suiteStudio.el.replaceChildren();
      if (views.suiteStudio.el.classList.contains("active")) showView("suiteStudio");
    }
    if (templateApplyWorkspace) {
      templateApplyWorkspace.destroy();
      templateApplyWorkspace = null;
      views.templateApply.el.innerHTML = templateApplyWorkspaceMarkup;
      views.templateApply.el.classList.remove("is-set-workspace");
      if (views.templateApply.el.classList.contains("active")) showView("templateApply");
    }
  }
  visualAnnotationWorkspace?.onCurrentUserChanged(currentUser);
  if (previousIdentityKey !== nextIdentityKey) {
    directVisualAnalysisWorkspace?.destroy();
    directVisualAnalysisWorkspace = null;
    if (views.visualAnnotation.el.classList.contains("active") || views.visualResearch.el.classList.contains("active")) showView("workspace");
  }
  const strictAnnotationNavigation = document.querySelector("[data-admin-visual-annotation]");
  if (strictAnnotationNavigation) {
    strictAnnotationNavigation.hidden = !window.FrameVisualAnnotationWorkspace?.isStrictModeAllowed(currentUser);
  }
  const avatar = document.querySelector("#authAvatar");
  const name = document.querySelector("#authUserName");
  const role = document.querySelector("#authUserRole");
  const toggle = document.querySelector("#authToggle");

  if (!avatar || !name || !role || !toggle) return;

  if (currentUser) {
    avatar.textContent = currentUser.name?.trim()?.[0] || "U";
    name.textContent = currentUser.name || currentUser.email || "已登录";
    role.textContent = roleLabel(currentUser.role);
    toggle.textContent = "退出";
    toggle.setAttribute("aria-label", "退出登录");
    if (views.workspace.el.classList.contains("active")) renderWorkspace();
    if (views.history.el.classList.contains("active")) renderHistory();
    initializeGenerationWorkspace(currentUser, generationSessionToken).catch((error) => console.error("[generation-workspace]", error));
    return;
  }

  avatar.textContent = "访";
  name.textContent = "未登录";
  role.textContent = "访客模式";
  toggle.textContent = "登录";
  toggle.setAttribute("aria-label", "登录");
  if (views.workspace.el.classList.contains("active")) renderWorkspace();
  if (views.history.el.classList.contains("active")) renderHistory();
  disposeGenerationWorkspace().catch((error) => console.error("[generation-workspace-dispose]", error));
}

function showAuthModal(message = "") {
  const modal = document.querySelector("#authModal");
  const messageEl = document.querySelector("#authMessage");
  if (!modal) return;
  if (messageEl) {
    messageEl.textContent = message;
    messageEl.classList.toggle("error", Boolean(message));
  }
  modal.hidden = false;
  document.querySelector("#authEmail")?.focus();
}

function hideAuthModal() {
  const modal = document.querySelector("#authModal");
  const messageEl = document.querySelector("#authMessage");
  if (messageEl) {
    messageEl.textContent = "";
    messageEl.classList.remove("error");
  }
  if (modal) modal.hidden = true;
}

async function loadCurrentUser() {
  const sessionToken = generationWorkspaceSessionEpoch.current();
  try {
    const data = await apiRequest("/api/auth/me", { method: "GET" });
    if (!generationWorkspaceSessionEpoch.isCurrent(sessionToken)) return;
    updateAuthUI(data.user);
  } catch {
    if (!generationWorkspaceSessionEpoch.isCurrent(sessionToken)) return;
    updateAuthUI(null);
  }
}

async function loginUser(email, password) {
  const data = await apiRequest("/api/auth/login", {
    method: "POST",
    body: { email, password }
  });
  updateAuthUI(data.user);
  hideAuthModal();
}

async function logoutUser() {
  try {
    await apiRequest("/api/auth/logout", { method: "POST" });
  } finally {
    updateAuthUI(null);
  }
}

function initAuthControls() {
  const toggle = document.querySelector("#authToggle");
  const userCard = document.querySelector(".user-card");
  const close = document.querySelector("#authClose");
  const form = document.querySelector("#authForm");
  const message = document.querySelector("#authMessage");
  const refreshWorkspace = document.querySelector("#refreshWorkspace");

  const handleAuthToggle = async () => {
    if (currentUser) {
      await logoutUser();
      return;
    }
    showAuthModal();
  };

  toggle?.addEventListener("click", async (event) => {
    event.stopPropagation();
    await handleAuthToggle();
  });

  userCard?.addEventListener("click", async () => {
    await handleAuthToggle();
  });

  close?.addEventListener("click", hideAuthModal);

  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const submit = form.querySelector("button[type='submit']");
    if (message) {
      message.textContent = "";
      message.classList.remove("error");
    }
    if (submit) {
      submit.disabled = true;
      submit.textContent = "登录中";
    }

    try {
      await loginUser(
        document.querySelector("#authEmail").value.trim(),
        document.querySelector("#authPassword").value
      );
    } catch (error) {
      if (message) {
        message.textContent = error.message || "登录失败";
        message.classList.add("error");
      }
    } finally {
      if (submit) {
        submit.disabled = false;
        submit.textContent = "登录";
      }
    }
  });

  refreshWorkspace?.addEventListener("click", renderWorkspace);

  loadCurrentUser();
}

function workflowAssets(workflowType, { includeProductCard = true } = {}) {
  const fileEntries = new Map();
  uploadAssetFiles.forEach((entries) => {
    entries.forEach((file, assetId) => fileEntries.set(assetId, file));
  });

  const uploadedAssets = loadWorkflowData().assets
    .filter((asset) => asset.workflowType === workflowType && asset.type !== "generated_output")
    .map((asset) => ({
      ...asset,
      localFile: fileEntries.get(asset.id) || null
    }));
  const libraryAssets = [...document.querySelectorAll("[data-reference-library-target]")]
    .map((button) => button.dataset.referenceLibraryTarget)
    .filter((inputId, index, inputIds) => inputIds.indexOf(inputId) === index)
    .map((inputId) => [inputId, librarySelectionForInput(inputId)])
    .filter(([inputId, assets]) => assets.length && uploadAssetContext(inputId).workflowType === workflowType)
    .flatMap(([inputId, assets]) => assets.map((asset, index) => ({
      ...asset,
      id: `library-${asset.id}`,
      libraryAssetId: asset.id,
      sourceInputId: inputId,
      workflowType,
      type: uploadAssetContext(inputId).type,
      sortOrder: index,
      isLibraryReference: true,
      localFile: null
    })));
  const chooserWorkflow = workflowType === "suite" ? "promptOptimization" : workflowType;
  const productCardAssets = includeProductCard ? productCardAssetsForWorkflow(chooserWorkflow) : [];
  const otherAssets = [...uploadedAssets, ...libraryAssets]
    .slice(0, Math.max(0, 8 - productCardAssets.length));
  return [...productCardAssets, ...otherAssets];
}

function backendTaskInput(workflowType, input) {
  const productName = input.productName || "\u672a\u547d\u540d\u4ea7\u54c1";
  return {
    clientSubmissionId: input.clientSubmissionId,
    title: input.title || productName,
    productName,
    sku: input.sku || "",
    platform: "TEMU",
    workflowType,
    imageTypes: input.imageTypes || ["main"],
    brief: {
      sellingPoints: input.sellingPoints || "",
      targetAudience: input.targetAudience || "",
      visualStyle: input.visualStyle || "",
      layoutRequirement: input.layoutRequirement || "none",
      promptText: input.prompt || "",
      notes: input.notes || "",
      productFacts: input.productFacts || null,
      productCardSource: input.productCardSource || null,
      promptSource: input.promptSource || "manual",
      promptReviewed: Boolean(input.promptReviewed)
    },
    constraints: input.constraints || ["product_shape", "product_color", "logo_text"]
  };
}

async function createBackendTask(workflowType, input) {
  const data = await apiRequest("/api/tasks", {
    method: "POST",
    body: backendTaskInput(workflowType, input)
  });
  return data.task;
}

async function createBackendProductCardTask(workflowType, input, submission, captured = null) {
  try {
    return await apiRequest("/api/tasks/from-product-card", {
      method: "POST",
      body: {
        task: backendTaskInput(workflowType, {
          ...input,
          productFacts: submission.productFacts,
          productCardSource: submission.productCardSource
        }),
        expectedSelection: submission.expectedSelection
      }
    });
  } catch (error) {
    if (error.code === "PRODUCT_CARD_SELECTION_STALE") {
      const workflow = workflowType === "suite" ? "promptOptimization" : workflowType;
      if (captured) {
        captured.selection.needsReview = true;
        if (productCardWorkspaceState.isCurrent(captured.stateKey, workflow)) {
          showProductCardReview(workflow, error.message, "review", captured);
        }
        throw error;
      }
      productCardWorkflowState[workflow].needsReview = true;
      showProductCardReview(workflow, "商品卡内容已变化，请重新审核后再创建任务。");
    }
    throw error;
  }
}

async function reconcileWorkflowLibraryAssets(assets) {
  const libraryAssets = assets.filter((asset) => asset.libraryAssetId);
  if (!libraryAssets.length) return assets;

  const data = await apiRequest("/api/reference-assets?limit=200", { method: "GET" });
  referenceLibraryAssets = data.assets || [];
  const availableIds = new Set(referenceLibraryAssets.map((asset) => asset.id));
  const unavailableIds = new Set(
    libraryAssets.map((asset) => asset.libraryAssetId).filter((id) => !availableIds.has(id))
  );
  unavailableIds.forEach(removeReferenceAssetFromSelections);

  const validLibraryInputIds = new Set(
    libraryAssets.filter((asset) => availableIds.has(asset.libraryAssetId)).map((asset) => asset.sourceInputId)
  );
  const invalidInput = libraryAssets.find(
    (asset) => unavailableIds.has(asset.libraryAssetId) && !validLibraryInputIds.has(asset.sourceInputId)
  );
  if (invalidInput) throw new Error("所选参考素材已被删除，请重新选择后再试");

  return assets.filter((asset) => !asset.libraryAssetId || availableIds.has(asset.libraryAssetId));
}

async function createBackendAssets(taskId, assets) {
  const createdAssets = [];
  const reconciledAssets = await reconcileWorkflowLibraryAssets(assets);
  for (const asset of reconciledAssets) {
    if (asset.libraryAssetId) {
      createdAssets.push(...await reuseLibraryAssets(taskId, asset.sourceInputId, asset.type, {}, [asset.libraryAssetId]));
      continue;
    }
    if (asset.localFile) {
      const formData = new FormData();
      formData.append("files", asset.localFile);
      formData.append("type", asset.type || "reference_layout");
      formData.append("sortOrder", String(asset.sortOrder || 0));

      const data = await apiRequest(`/api/tasks/${taskId}/assets/upload`, {
        method: "POST",
        body: formData
      });
      createdAssets.push(...(data.assets || []));
      continue;
    }

    const data = await apiRequest(`/api/tasks/${taskId}/assets`, {
      method: "POST",
      body: {
        type: asset.type || "reference_layout",
        fileName: asset.fileName || "local-preview.png",
        mimeType: asset.mimeType || "image/mock",
        size: asset.size || 0,
        url: asset.url || "/uploads/local-preview.png",
        thumbnailUrl: asset.thumbnailUrl || asset.url || "/uploads/local-preview.png",
        storageType: asset.isLocalPreview ? "external" : asset.storageType || "local",
        sortOrder: asset.sortOrder || 0
      }
    });
    createdAssets.push(data.asset);
  }
  return createdAssets;
}

async function reuseLibraryAssets(taskId, inputId, type, metadata = {}, selectedIds) {
  const referenceAssetIds = selectedIds || FrameAssetLibrary.get(inputId).map((asset) => asset.id);
  if (!referenceAssetIds.length) return [];
  const input = document.getElementById(inputId);
  const data = await apiRequest(`/api/tasks/${taskId}/assets/from-reference-library`, {
    method: "POST",
    body: {
      referenceAssetIds,
      type,
      metadata,
      selectionMode: input?.multiple ? "multiple" : "single"
    }
  });
  return data.assets || [];
}

async function createBackendGeneration(task, assets, input) {
  const selectedModel = input.modelConfig?.model
    ? { ...input.modelConfig }
    : selectedImageModelConfig("singleImageModelSelect");
  const transparentBackground = input.transparentBackground === true
    ? window.FrameImageModelSelection?.supportsTransparentBackground?.(selectedModel.model) === true
    : document.querySelector("#singleTransparentBackground")?.checked === true;
  const data = await apiRequest(`/api/tasks/${task.id}/generation-jobs`, {
    method: "POST",
    body: {
      prompt: {
        userPrompt: input.prompt,
        negativePrompt: input.negativePrompt || "",
        preservedElements: input.preservedElements || ["product_shape", "product_color", "logo_text"],
        assistScopes: input.assistScopes || ["background"]
      },
      inputAssetIds: assets.map((asset) => asset.id),
      modelConfig: {
        ...selectedModel,
        size: input.size || "1:1",
        quality: "high",
        ...(transparentBackground
          ? { outputFormat: "png", background: "transparent" }
          : {})
      },
      requestedCount: input.requestedCount || 1,
      imageType: input.imageType || "main",
      idempotencyKey: input.idempotencyKey || crypto.randomUUID()
    }
  });
  return data;
}

async function loadBackendGeneration(jobId, options = {}) {
  return apiRequest(`/api/generation-jobs/${jobId}`, { method: "GET", ...options });
}

function legacySuiteArtboardCount() {
  return 6;
}

function updateSuiteCandidateCopy() {
  const count = legacySuiteArtboardCount();
  const hint = document.querySelector("#suiteCandidateHint");
  const button = document.querySelector("#generateSuite");
  if (hint) hint.textContent = `在下方描述想要的套图，AI 将一次生成 ${count} 张候选图片。`;
  if (button && !button.disabled) button.innerHTML = `生成 ${count} 张套图 <b>✦</b>`;
}

function setSuiteArtboardCount(count) {
  document.querySelectorAll(".suite-artboard").forEach((artboard, index) => {
    artboard.hidden = index >= count;
  });
}

function renderSuiteJob(detail) {
  const job = detail.job;
  const historyShortcutHidden = !GenerationLifecycle.hasGeneratedVersion(detail.versions);
  document.querySelector(".temu-suite-history-actions").hidden = historyShortcutHidden;
  document.querySelector("#temuViewHistory").hidden = historyShortcutHidden;
  const readOnly = detail.task
    ? !FrameWorkspaceAccess.canMutate(detail.task.ownerUserId)
    : activeGenerationReadOnly;
  setSuiteArtboardCount(Number(job.requestedCount || job.slots?.length || 0));
  const assetsById = new Map((detail.assets || []).map((asset) => [asset.id, asset]));
  document.querySelectorAll(".suite-artboard").forEach((artboard, index) => {
    const slot = job.slots[index];
    if (!slot) return;
    clearGeneratedPreview(artboard);
    delete artboard.dataset.versionId;
    delete artboard.dataset.assetId;
    delete artboard.dataset.imageUrl;
    artboard.dataset.slotId = slot.id;
    artboard.dataset.slotInstanceId = slot.slotInstanceId || "";
    artboard.dataset.slotStatus = slot.status;
    artboard.dataset.slotLabel = GenerationLifecycle.slotStatusCopy(slot);
    artboard.dataset.verificationStatus = slot.verificationStatus || "";
    const selector = artboard.querySelector(".slot-select");
    if (selector) {
      selector.disabled = true;
      selector.title = readOnly ? "该任务为只读，只有创建者可以修改" : "图片生成完成后才能修改";
    }
    const version = GenerationLifecycle.versionForSlot(detail.versions || [], slot);
    const asset = version ? assetsById.get(version.assetId) : null;
    if (!readOnly && slot.status === "failed" && slot.promptOptimizationItemId) {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "fidelity-retry-action";
      retry.textContent = "重新生成此图";
      retry.addEventListener("click", async (event) => {
        event.preventDefault();
        event.stopPropagation();
        const operation = captureSuiteOperation(job.taskId);
        retry.disabled = true;
        retry.textContent = "正在重新启动…";
        try {
          await apiRequest(`/api/prompt-optimization-items/${slot.promptOptimizationItemId}/regenerate`, {
            method: "POST",
            body: { modelConfig: { ...selectedImageModelConfig("temuImageModelSelect", job.pipelineVersion), size: document.querySelector("#temuSuiteRatio")?.value || "1:1", quality: "high" } }
          });
          Promise.resolve(generationWorkspaceTaskList?.refresh?.()).catch(() => {});
          if (!suiteOperationIsCurrent(operation)) return;
          await openTask(job.taskId);
        } catch (error) {
          if (!suiteOperationIsCurrent(operation)) return;
          retry.disabled = false;
          retry.textContent = "重新生成此图";
          setSuiteFeedback(`重新生成失败：${error.message}`);
        }
      });
      artboard.append(retry);
    }
    if (!asset || !version) return;
    if (selector) {
      const selection = suiteRevisionSelectionState({ readOnly, slotStatus: slot.status });
      selector.disabled = selection.disabled;
      selector.title = selection.title;
    }
    const url = imageUrlFromAsset(asset);
    artboard.dataset.versionId = version.id;
    artboard.dataset.assetId = asset.id;
    artboard.dataset.imageUrl = url;
    artboard.querySelector(".artboard-version").textContent = version.parentVersionId ? `新版本 V${version.versionNumber}` : `原版 V${version.versionNumber}`;
    const image = document.createElement("img");
    image.className = "generated-preview-image";
    image.src = url;
    image.alt = `Generated candidate ${slot.index}`;
    artboard.prepend(image);
    artboard.classList.add("has-generated-preview");
    if (!readOnly) {
    const deleteAction = document.createElement("button");
    deleteAction.type = "button";
    deleteAction.className = "generated-delete-action";
    deleteAction.setAttribute("aria-label", `删除第 ${slot.index} 张生成图`);
    deleteAction.title = "删除这张生成图";
    deleteAction.textContent = "×";
    deleteAction.addEventListener("click", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!window.confirm("删除这张生成图？删除后仍可重新生成。")) return;
      const operation = captureSuiteOperation(job.taskId);
      deleteAction.disabled = true;
      try {
        await deleteBackendVersion(version.id);
        Promise.resolve(generationWorkspaceTaskList?.refresh?.()).catch(() => {});
        if (!suiteOperationIsCurrent(operation)) return;
        selectedSuiteImages.delete(artboard);
        await openTask(job.taskId);
        if (suiteWorkspaceRuntime.generation?.task?.id !== job.taskId) return;
        setSuiteFeedback("图片已删除，可回到 Prompt 阶段重新生成此图。");
      } catch (error) {
        if (!suiteOperationIsCurrent(operation)) return;
        deleteAction.disabled = false;
        setSuiteFeedback(`删除失败：${error.message}`);
      }
    });
    artboard.append(deleteAction);
    }
    if (slot.promptOptimizationItemId) {
      const promptAction = document.createElement("button");
      promptAction.type = "button";
      promptAction.className = "prompt-view-action";
      promptAction.setAttribute("aria-label", `查看第 ${slot.index} 张图片的 Prompt`);
      promptAction.title = "查看本次实际执行的 Prompt";
      promptAction.textContent = "查看 Prompt";
      promptAction.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        window.TemuPromptOptimization?.focusPromptItem?.(slot.slotInstanceId);
      });
      artboard.append(promptAction);
    }
    if (slot.status === "manual_review_required") {
      const badge = document.createElement("span");
      badge.className = "suite-fidelity-badge";
      badge.textContent = "待保真确认";
      artboard.append(badge);
      const review = document.createElement("button");
      review.type = "button";
      review.className = "fidelity-review-action";
      review.textContent = "查看并确认";
      review.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        window.TemuPromptOptimization?.openFidelityReview?.({
          versionId: version.id,
          slotInstanceId: slot.slotInstanceId
        });
      });
      artboard.append(review);
    }
  });
  const progressCopy = GenerationLifecycle.jobProgressCopy(job);
  const canvasStatus = document.querySelector("#canvasStatus");
  const resultStatus = document.querySelector("#temuResultStatus");
  if (canvasStatus) canvasStatus.textContent = progressCopy;
  if (resultStatus) resultStatus.textContent = progressCopy;
}

function promptSuiteDetail(detail) {
  const entries = detail.promptSuite?.entries || [];
  if (!entries.length) return null;
  const jobsById = new Map((detail.jobs || []).map((job) => [job.id, job]));
  const versionIds = new Set(entries.map((entry) => entry.versionId).filter(Boolean));
  const slots = entries.map((entry) => {
    const source = jobsById.get(entry.jobId)?.slots?.find((slot) => slot.id === entry.slotId) || {};
    return {
      ...source,
      id: entry.slotId || `prompt-suite-slot-${entry.slotIndex}`,
      index: entry.slotIndex,
      slotInstanceId: entry.slotInstanceId,
      slotType: entry.slotType,
      status: entry.status,
      failureCategory: entry.failureCategory || source.failureCategory,
      errorMessage: entry.errorMessage || source.errorMessage,
      verificationStatus: entry.verificationStatus,
      verificationScore: entry.verificationScore,
      verificationReportId: entry.verificationReportId,
      promptOptimizationItemId: entry.promptOptimizationItemId
    };
  });
  const completedCount = entries.filter((entry) => entry.status === "succeeded").length;
  const manualReviewCount = entries.filter((entry) => entry.status === "manual_review_required").length;
  const failedCount = entries.filter((entry) => entry.status === "failed").length;
  const terminalCount = entries.filter((entry) => ["succeeded", "manual_review_required", "failed"].includes(entry.status)).length;
  const status = terminalCount === entries.length
    ? failedCount > 0
      ? completedCount > 0 || manualReviewCount > 0 ? "partial_failed" : "failed"
      : manualReviewCount > 0 ? "manual_review_required" : "succeeded"
    : "running";
  return {
    job: {
      id: `prompt-suite-${detail.task.id}`,
      taskId: detail.task.id,
      requestedCount: entries.length,
      completedCount,
      failedCount,
      manualReviewCount,
      terminalCount,
      progress: Math.round((terminalCount / entries.length) * 100),
      status,
      slots,
      prompt: jobsById.get(entries[0]?.jobId)?.prompt || {}
    },
    versions: (detail.versions || []).filter((version) => versionIds.has(version.id) && version.status !== "deleted"),
    assets: detail.assets || [],
    fidelityVerificationEnabled: detail.fidelityVerificationEnabled
  };
}

function normalizeImageType(value) {
  const imageTypeAliases = {
    "主图": "main",
    "卖点图": "selling_point",
    "场景图": "scene",
    "模特图": "model",
    "详情页图": "detail",
    "SKU图": "sku"
  };
  const normalized = String(value || "").trim();
  return imageTypeAliases[normalized] || normalized || "main";
}

async function deleteBackendVersion(versionId) {
  return apiRequest(`/api/versions/${versionId}`, {
    method: "DELETE"
  });
}

function backendAssetUrl(url) {
  if (!url) return "";
  if (/^https?:\/\//i.test(url) || url.startsWith("data:") || url.startsWith("blob:")) {
    return url;
  }
  return `${API_BASE_URL}${url.startsWith("/") ? url : `/${url}`}`;
}

let imageLightboxScale = 1;

function applyImageLightboxScale() {
  const image = document.querySelector("#imageLightboxImage");
  if (image) image.style.transform = `scale(${imageLightboxScale})`;
}

function showImageLightbox(url, caption = "") {
  const modal = document.querySelector("#imageLightbox");
  const image = document.querySelector("#imageLightboxImage");
  const captionEl = document.querySelector("#imageLightboxCaption");
  if (!modal || !image) return;

  image.src = url;
  imageLightboxScale = 1;
  applyImageLightboxScale();
  captionEl.textContent = caption;
  modal.hidden = false;
}

function hideImageLightbox() {
  const modal = document.querySelector("#imageLightbox");
  const image = document.querySelector("#imageLightboxImage");
  if (image) image.removeAttribute("src");
  if (modal) modal.hidden = true;
}

document.querySelector("#imageLightboxClose")?.addEventListener("click", hideImageLightbox);
document.querySelector("#imageLightbox")?.addEventListener("click", (event) => {
  if (event.target.id === "imageLightbox") hideImageLightbox();
});
document.querySelector("#imageLightboxImage")?.addEventListener("wheel", (event) => {
  event.preventDefault();
  imageLightboxScale = Math.min(3, Math.max(1, imageLightboxScale + (event.deltaY < 0 ? .2 : -.2)));
  applyImageLightboxScale();
}, { passive: false });

function imageUrlFromAsset(asset) {
  return backendAssetUrl(asset?.thumbnailUrl || asset?.url || "");
}

function clearGeneratedPreview(container) {
  container?.querySelectorAll(".generated-preview-image").forEach((image) => image.remove());
  container?.querySelectorAll(".generated-preview-action").forEach((item) => item.remove());
  container?.querySelectorAll(".generated-missing").forEach((item) => item.remove());
  container?.querySelectorAll(".fidelity-retry-action").forEach((item) => item.remove());
  container?.querySelectorAll(".suite-fidelity-badge").forEach((item) => item.remove());
  container?.querySelectorAll(".fidelity-review-action").forEach((item) => item.remove());
  container?.querySelectorAll(".generated-delete-action").forEach((item) => item.remove());
  container?.querySelectorAll(".prompt-view-action").forEach((item) => item.remove());
  container?.classList.remove("has-generated-preview", "missing-generated-preview");
}

function suiteArtboardTitle(artboard) {
  return artboard?.querySelector(".artboard-order")?.textContent?.trim() || "候选图";
}

function renderSuiteGeneratedImages(assets = [], versions = []) {
  const artboards = [...document.querySelectorAll(".suite-artboard")];
  artboards.forEach((artboard, index) => {
    clearGeneratedPreview(artboard);
    delete artboard.dataset.versionId;
    delete artboard.dataset.assetId;
    delete artboard.dataset.imageUrl;
    const url = imageUrlFromAsset(assets[index]);
    if (!url) {
      const missing = document.createElement("span");
      missing.className = "generated-missing";
      missing.textContent = "未返回图片";
      artboard.prepend(missing);
      artboard.classList.add("missing-generated-preview");
      return;
    }

    if (versions[index]?.id) artboard.dataset.versionId = versions[index].id;
    if (assets[index]?.id) artboard.dataset.assetId = assets[index].id;
    artboard.dataset.imageUrl = url;
    const image = document.createElement("img");
    image.className = "generated-preview-image";
    image.src = url;
    image.alt = `Generated candidate ${index + 1}`;
    image.title = "点击放大预览";
    const action = document.createElement("span");
    action.className = "generated-preview-action";
    action.textContent = "点击预览";
    artboard.prepend(image);
    artboard.prepend(action);
    artboard.classList.add("has-generated-preview");
  });
}

function resetSuiteGeneratedPreviews() {
  document.querySelectorAll(".suite-artboard").forEach((artboard) => {
    clearGeneratedPreview(artboard);
    artboard.dataset.slotStatus = "idle";
    artboard.dataset.slotLabel = "等待生成";
    delete artboard.dataset.slotId;
    delete artboard.dataset.versionId;
    delete artboard.dataset.assetId;
    delete artboard.dataset.imageUrl;
  });
  suiteWorkspaceRuntime.generation = null;
}

function renderSingleGeneratedImage(assets = []) {
  const container = document.querySelector("#singleGeneratedArt");
  clearGeneratedPreview(container);
  const url = imageUrlFromAsset(assets[0]);
  if (!url) return;

  const image = document.createElement("img");
  image.className = "generated-preview-image";
  image.src = url;
  image.alt = "Generated image";
  image.title = "点击放大预览";
  image.addEventListener("click", () => showImageLightbox(url, "生成图片"));
  container.prepend(image);
  container.classList.add("has-generated-preview");
}

function setSingleOutputState(state) {
  return window.FrameSingleOutputState.apply({
    empty: document.querySelector("#singleOutputEmpty"),
    loading: document.querySelector("#singleOutputLoading"),
    result: document.querySelector("#singleGeneratedArt")
  }, state);
}

function setSingleEmptyTerminalState(message, title = "单张图未生成可用图片") {
  singleWorkspaceRuntime.generated = false;
  setSingleOutputState("empty");
  document.querySelector(".single-creator-shell").classList.remove("revision-open");
  document.querySelector("#singleVersion").textContent = "未生成可用图片";
  document.querySelector("#singleCanvasStatus").textContent = "未生成可用图片";
  document.querySelector("#singleAssistantMessage").hidden = false;
  document.querySelector("#singleAssistantTitle").textContent = title;
  document.querySelector("#singleAssistantText").textContent = message;
  document.querySelector("#singleResultMeta").hidden = true;
  document.querySelector("#singleRevisionPrompt").disabled = true;
  document.querySelector("#applySingleRevision").disabled = true;
  const recovery = document.querySelector("#singleResumeUpstream");
  recovery.hidden = true;
  recovery.disabled = false;
  delete recovery.dataset.jobId;
  delete recovery.dataset.slotId;
  updateSingleSaveButton();
  setSingleFeedback(message);
}

function setSingleJobTerminalState(detail) {
  const recovery = document.querySelector("#singleResumeUpstream");
  recovery.hidden = true;
  recovery.disabled = false;
  recovery.textContent = "继续查询原任务（不重复提交）";
  delete recovery.dataset.jobId;
  delete recovery.dataset.slotId;
  const message = window.FrameSingleOutputState.terminalFailureMessage(detail);
  if (!message) return false;
  setSingleEmptyTerminalState(message, window.FrameSingleOutputState.terminalTitle(detail?.job));
  const target = singleRecoveryTarget(detail);
  if (target && !activeGenerationReadOnly) {
    recovery.dataset.jobId = target.jobId;
    recovery.dataset.slotId = target.slotId;
    recovery.hidden = false;
  }
  return true;
}

function createEmptyWorkflowData() {
  return {
    tasks: [],
    assets: [],
    jobs: [],
    versions: [],
    revisions: [],
    reviews: []
  };
}

function createId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function normalizeWorkflowData(data) {
  return {
    tasks: Array.isArray(data?.tasks) ? data.tasks : [],
    assets: Array.isArray(data?.assets) ? data.assets : [],
    jobs: Array.isArray(data?.jobs) ? data.jobs : [],
    versions: Array.isArray(data?.versions) ? data.versions : [],
    revisions: Array.isArray(data?.revisions) ? data.revisions : [],
    reviews: Array.isArray(data?.reviews) ? data.reviews : []
  };
}

function legacyRecordToWorkflow(record) {
  const createdAt = record.createdAt || new Date().toISOString();
  const workflowType = record.sourceMode === "suite" || record.mode === "suite" ? "suite" : "single";
  const taskId = record.taskId || createId("task");
  const jobId = record.jobId || createId("job");
  const versionId = record.versionId || record.id || createId("version");
  const task = {
    id: taskId,
    title: record.title || "Untitled task",
    sku: "",
    productName: record.title || "Untitled product",
    platform: "TEMU",
    workflowType,
    imageTypes: [record.mode === "suite" ? "main" : "selling_point"],
    status: record.mode === "revision" ? "revision_needed" : "generated",
    brief: {
      sellingPoints: "",
      targetAudience: "",
      visualStyle: "",
      layoutRequirement: workflowType === "single" ? "reference" : "none",
      promptText: record.prompt || "",
      notes: ""
    },
    constraints: ["product_shape", "product_color", "logo_text", "package_text"],
    createdBy: "local-user",
    createdAt,
    updatedAt: createdAt
  };
  const job = {
    id: jobId,
    taskId,
    workflowType,
    status: "succeeded",
    inputAssetIds: [],
    prompt: {
      userPrompt: record.prompt || "",
      preservedElements: task.constraints,
      assistScopes: workflowType === "single" ? ["background", "local_effect"] : []
    },
    modelConfig: {
      provider: "mock",
      size: "1:1",
      quality: "draft"
    },
    requestedCount: workflowType === "suite" ? legacySuiteArtboardCount() : 1,
    completedAt: createdAt,
    createdAt
  };
  const version = {
    id: versionId,
    legacyId: record.id || versionId,
    taskId,
    jobId,
    parentVersionId: record.parentVersionId,
    versionNumber: Number(String(record.version || "V1").replace(/\D/g, "")) || 1,
    imageType: record.mode === "suite" ? "main" : "selling_point",
    assetId: record.assetId || createId("asset"),
    status: record.mode === "revision" ? "revision_needed" : "candidate",
    isSelected: Boolean(record.isSelected),
    title: record.title || "Untitled result",
    promptSnapshot: job.prompt,
    mode: record.mode || workflowType,
    sourceMode: record.sourceMode || workflowType,
    previewType: record.previewType || (workflowType === "single" ? "single" : "artboard"),
    artClass: record.artClass,
    versionLabel: record.version || `V${Number(String(record.version || "V1").replace(/\D/g, "")) || 1}`,
    createdAt
  };
  return { task, job, version };
}

function migrateLegacyHistory(records) {
  const data = createEmptyWorkflowData();
  records.forEach((record) => {
    const { task, job, version } = legacyRecordToWorkflow(record);
    if (!data.tasks.some((item) => item.id === task.id)) data.tasks.push(task);
    if (!data.jobs.some((item) => item.id === job.id)) data.jobs.push(job);
    data.versions.push(version);
  });
  return data;
}

function loadWorkflowData() {
  try {
    const saved = JSON.parse(localStorage.getItem(WORKFLOW_STORAGE_KEY) || "null");
    if (saved) return normalizeWorkflowData(saved);
    const legacyRecords = JSON.parse(localStorage.getItem(HISTORY_STORAGE_KEY) || "[]");
    if (Array.isArray(legacyRecords) && legacyRecords.length) {
      const migrated = migrateLegacyHistory(legacyRecords);
      persistWorkflowData(migrated);
      return migrated;
    }
    return createEmptyWorkflowData();
  } catch {
    return fallbackWorkflowData;
  }
}

function persistWorkflowData(data) {
  const normalized = normalizeWorkflowData(data);
  fallbackWorkflowData = normalized;
  try {
    localStorage.setItem(WORKFLOW_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // File previews or privacy settings may block localStorage; session memory remains available.
  }
}

function versionToHistoryRecord(version, data) {
  const task = data.tasks.find((item) => item.id === version.taskId);
  const prompt = version.promptSnapshot?.userPrompt || task?.brief?.promptText || "";
  const workflowType = task?.workflowType || version.sourceMode || "single";
  return {
    id: version.id,
    taskId: version.taskId,
    jobId: version.jobId,
    versionId: version.id,
    createdAt: version.createdAt,
    mode: workflowType === "sku_image" ? "sku_image" : version.mode || (workflowType === "suite" ? "suite" : "single"),
    sourceMode: workflowType === "sku_image" ? "sku_image" : version.sourceMode || workflowType,
    imageType: version.imageType,
    previewType: version.previewType || (["single", "sku_image"].includes(workflowType) ? "single" : "artboard"),
    artClass: version.artClass,
    version: version.versionLabel || `V${version.versionNumber || 1}`,
    title: version.title || task?.title || "Untitled result",
    prompt,
    imageUrl: version.imageUrl || "",
    ownerUserId: task?.ownerUserId || null,
    hasEverBeenAdopted: Boolean(version.isSelected || Number(version.selectionCount) > 0),
    downloadCount: Number(version.downloadCount) || 0,
    adoptionEligible: false,
    adoptionBlockedReason: "仅后端历史支持采纳"
  };
}

function loadHistoryRecords() {
  const data = loadWorkflowData();
  return data.versions
    .map((version) => versionToHistoryRecord(version, data))
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

function backendHistoryItemToRecord(item) {
  const workflowType = item.workflowType === "sku_image"
    ? "sku_image"
    : item.workflowType === "suite" ? "suite" : "single";
  const isRevision = Boolean(item.parentVersionId);
  const candidateIndex = item.candidateIndex || 1;
  const artIndex = ((candidateIndex - 1) % 6) + 1;
  return {
    id: item.versionId,
    taskId: item.taskId,
    jobId: item.jobId,
    versionId: item.versionId,
    createdAt: item.createdAt,
    mode: isRevision ? "revision" : workflowType,
    sourceMode: workflowType,
    imageType: item.imageType,
    previewType: ["single", "sku_image"].includes(workflowType) ? "single" : "artboard",
    artClass: `artboard-${String.fromCharCode(96 + artIndex)}`,
    version: `V${item.versionNumber || 1}-${candidateIndex}`,
    title: item.title || item.productName || "Untitled result",
    prompt: item.prompt || "",
    imageUrl: item.thumbnailUrl || item.url || "",
    status: item.status,
    deletionBatchId: item.deletionBatchId,
    deletionBatchVersionIds: item.deletionBatchVersionIds,
    isRemote: true,
    hasEverBeenAdopted: Boolean(item.hasEverBeenAdopted),
    adoptionEligible: Boolean(item.adoptionEligible),
    adoptionBlockedReason: item.adoptionBlockedReason || "",
    downloadCount: Number(item.downloadCount) || 0,
    ownerUserId: item.ownerUserId,
    owner: item.owner
  };
}

async function loadBackendHistoryRecords({ page = historyPage } = {}) {
  const params = window.HistoryPagination.buildSearchParams({
    page,
    pageSize: 50,
    workflow: currentHistoryFilter,
    adoption: currentHistoryAdoptionFilter
  });
  const response = await fetch(`${API_BASE_URL}/api/history?${params}`, {
    credentials: "include"
  });
  if (!response.ok) {
    throw new Error(`History API failed with ${response.status}`);
  }
  const payload = await response.json();
  if (!payload.success) {
    throw new Error(payload.error?.message || "History API returned an error");
  }
  return {
    records: (payload.data?.items || [])
      .map(backendHistoryItemToRecord)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)),
    pagination: window.HistoryPagination.normalize(payload.data?.pagination)
  };
}

async function loadBackendTasks() {
  const data = await apiRequest("/api/tasks?limit=20", { method: "GET" });
  return data.tasks || [];
}

async function loadBackendHealth() {
  const data = await apiRequest("/api/health", { method: "GET" });
  return data;
}

async function loadGenerationAdoptionMetrics() {
  const data = await apiRequest("/api/metrics/generation-adoption", { method: "GET" });
  return data.metrics;
}

function taskStatusLabel(status) {
  const labels = {
    draft: "草稿",
    asset_uploaded: "已上传素材",
    generating: "生成中",
    generation_failed: "生成失败",
    generated: "已生成",
    revision_needed: "需返修",
    approved: "已通过",
    rejected: "已驳回",
    archived: "已归档"
  };
  return labels[status] || status || "未知";
}

function taskProgress(task) {
  const job = task.latestJob;
  if (job) return Number(job.progress || 0);
  const status = task.status;
  const values = {
    draft: 20,
    asset_uploaded: 45,
    generating: 70,
    generation_failed: 45,
    generated: 100,
    revision_needed: 75,
    approved: 100,
    rejected: 100,
    archived: 100
  };
  return values[status] || 30;
}

function workflowLabel(workflowType) {
  const labels = {
    suite: "AI 套图",
    single: "AI 单张",
    precision: "精确需求",
    sku_image: "AI SKU 图"
  };
  return labels[workflowType] || workflowType || "未分类";
}

function taskTagClass(status) {
  if (status === "draft" || status === "asset_uploaded" || status === "generation_failed") return "amber";
  if (status === "generated" || status === "approved") return "coral-tag";
  return "";
}

function taskInitials(task) {
  const sku = task.sku || task.productName || task.title || "TASK";
  return sku
    .replace(/[^\w\u4e00-\u9fa5]/g, "")
    .slice(0, 3)
    .toUpperCase() || "T";
}

function renderTaskRows(tasks) {
  const list = document.querySelector("#taskList");
  if (!list) return;

  if (!tasks.length) {
    list.innerHTML = `
      <div class="workspace-empty">
        <strong>还没有后端任务</strong>
        <p>从“选择制作方式”创建一次任务后，这里会显示真实队列。</p>
      </div>
    `;
    return;
  }

  list.innerHTML = tasks.map((task, index) => {
    const progress = taskProgress(task);
    const ownerLabel = currentUser?.role === "admin" && task.owner
      ? `<small class="workspace-owner">${escapeHtml(task.owner.name || task.owner.email || task.owner.id)}${task.owner.email ? ` · ${escapeHtml(task.owner.email)}` : ""}</small>`
      : "";
    const readOnlyBadge = currentUser?.role === "admin" && !FrameWorkspaceAccess.canMutate(task.ownerUserId)
      ? '<span class="workspace-read-only">\u53ea\u8bfb</span>'
      : "";
    const imageTypes = Array.isArray(task.imageTypes) && task.imageTypes.length
      ? task.imageTypes.join(" / ")
      : "未指定图片类型";
    const date = task.updatedAt
      ? new Date(task.updatedAt).toLocaleString("zh-CN", {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit"
        })
      : "";
    return `
      <article class="task-row${index === 0 ? " featured" : ""}">
        <span class="task-thumb">${escapeHtml(taskInitials(task))}</span>
        <div class="task-main">
          <div>
            <span class="tag ${taskTagClass(task.status)}">${escapeHtml(taskStatusLabel(task.status))}</span>
            ${readOnlyBadge}
            <small>${escapeHtml(task.platform || "未指定平台")} · ${escapeHtml(imageTypes)} · ${escapeHtml(date)}</small>
            ${ownerLabel}
          </div>
          <h3>${escapeHtml(task.productName || task.title || "未命名任务")}</h3>
          <p class="task-description">${escapeHtml(workflowLabel(task.workflowType))} · ${escapeHtml(task.brief?.promptText || task.title || "未记录 Prompt")}</p>
          <button class="task-description-toggle" type="button" data-task-description-toggle aria-expanded="false" hidden>展开全文</button>
        </div>
        <div class="progress-block"><span><b>任务进度</b><em>${progress}%</em></span><i><b style="width:${progress}%"></b></i></div>
        <button class="row-action" data-task-id="${escapeHtml(task.id)}">打开任务</button>
      </article>
    `;
  }).join("");
  requestAnimationFrame(() => {
    list.querySelectorAll("[data-task-description-toggle]").forEach((button) => {
      const description = button.parentElement?.querySelector(".task-description");
      if (!description) return;
      button.hidden = description.scrollHeight <= description.clientHeight + 1;
    });
  });
}

async function openTask(taskId, context = {}) {
  const opened = await resolveCurrentTaskOpen({
    runtime: suiteWorkspaceRuntime,
    taskId,
    context,
    load: (id, openContext) => apiRequest(`/api/tasks/${id}`, { method: "GET", signal: openContext.signal })
  });
  if (!opened) return;
  const { detail, openToken } = opened;
  const { task, jobs = [], versions = [], assets = [] } = detail;
  setGenerationReadOnly(task.ownerUserId);
  const latestJob = task.workflowType === "suite"
    ? jobs.find((job) => !job.parentVersionId && Number(job.requestedCount) > 1) || jobs[0]
    : jobs[0];
  if (task.workflowType === "suite") {
    const promptSuite = promptSuiteDetail(detail);
    const suiteDetail = promptSuite || {
      job: latestJob, versions, assets, fidelityVerificationEnabled: detail.fidelityVerificationEnabled
    };
    const suiteJob = suiteDetail.job;
    resetSuiteSelection();
    setSuiteArtboardCount(Number(suiteJob?.requestedCount || 6));
    showView("promptOptimization");
    window.TemuPromptOptimization?.openTask?.(detail);
    document.querySelector("#suiteArtboards").hidden = false;
    suiteWorkspaceRuntime.generation = { task, ...suiteDetail };
    suiteGenerated = suiteDetail.versions.length > 0;
    renderSuiteJob({ ...suiteDetail, task });
    if (promptSuite && !GenerationLifecycle.promptSuiteIsTerminal(detail)) {
      suiteWorkspaceRuntime.pollController = new AbortController();
      context.signal?.addEventListener("abort", () => suiteWorkspaceRuntime.pollController?.abort(), { once: true });
      GenerationLifecycle.pollPromptSuiteTask({
        taskId,
        signal: suiteWorkspaceRuntime.pollController.signal,
        intervalMs: 1000,
        fetchTask: (id) => apiRequest(`/api/tasks/${id}`, { method: "GET" }),
        onUpdate: (taskDetail) => {
          if (openToken !== suiteWorkspaceRuntime.openToken || context.signal?.aborted) return;
          const refreshedSuite = promptSuiteDetail(taskDetail);
          if (!refreshedSuite) return;
          suiteWorkspaceRuntime.generation = { task: taskDetail.task, ...refreshedSuite };
          suiteGenerated = refreshedSuite.versions.length > 0;
          renderSuiteJob({ ...refreshedSuite, task: taskDetail.task });
        }
      }).catch((error) => {
        if (openToken !== suiteWorkspaceRuntime.openToken || context.signal?.aborted) return;
        if (error.name !== "AbortError") setSuiteFeedback(`同步失败：${error.message}`);
      });
    }
    if (!promptSuite && latestJob && !["succeeded", "manual_review_required", "partial_failed", "failed"].includes(latestJob.status)) {
      suiteWorkspaceRuntime.pollController = new AbortController();
      context.signal?.addEventListener("abort", () => suiteWorkspaceRuntime.pollController?.abort(), { once: true });
      GenerationLifecycle.pollJob({
        jobId: latestJob.id,
        fetchJob: loadBackendGeneration,
        signal: suiteWorkspaceRuntime.pollController.signal,
        intervalMs: 1000,
        onUpdate: (jobDetail) => {
          if (openToken !== suiteWorkspaceRuntime.openToken || context.signal?.aborted) return;
          suiteWorkspaceRuntime.generation = { task, ...jobDetail };
          suiteGenerated = jobDetail.versions.length > 0;
          renderSuiteJob({ ...jobDetail, task });
        }
      }).catch((error) => {
        if (openToken !== suiteWorkspaceRuntime.openToken || context.signal?.aborted) return;
        if (error.name !== "AbortError") setSuiteFeedback(`同步失败：${error.message}`);
      });
    }
    return;
  }
  disposeSingleTask();
  const singleOpenToken = singleWorkspaceRuntime.openToken;
  context.signal?.addEventListener("abort", disposeSingleTask, { once: true });
  document.querySelector("#singleProduct").value = task.productName || task.title || "";
  document.querySelector("#singlePrompt").value = latestJob?.prompt?.userPrompt || task.brief?.promptText || "";
  restoreSingleProductFacts(task.brief?.productFacts || {});
  singleWorkspaceRuntime.promptSource = task.brief?.promptSource === "ai" ? "ai" : "manual";
  showView("single");
  singleWorkspaceRuntime.generation = {
    task, job: latestJob, versions, assets, fidelityVerificationEnabled: detail.fidelityVerificationEnabled
  };
  const outputState = window.FrameSingleOutputState.stateForJob({ job: latestJob, versions });
  singleWorkspaceRuntime.generated = outputState === "result";
  setSingleOutputState(outputState);
  setSingleJobTerminalState({ job: latestJob, versions });
  if (outputState === "result") {
    const version = currentSingleVersion();
    renderSingleGeneratedImage(assets.filter((asset) => asset.id === version?.assetId));
    document.querySelector(".single-creator-shell").classList.add("revision-open");
    document.querySelector("#singleAssistantMessage").hidden = false;
    document.querySelector("#singleAssistantTitle").textContent = version?.isSaved || version?.isSelected ? "已加载保存的单张" : "已加载尚未保存的候选图";
    document.querySelector("#singleAssistantText").textContent = version?.isSaved || version?.isSelected ? "这张图片已在保存历史中。" : "确认使用后，请点击“保存当前单张”。";
    document.querySelector("#singleResultMeta").hidden = false;
    document.querySelector("#singleResultMeta").querySelector("b").textContent = `V${version?.versionNumber || 1}`;
    document.querySelector("#singleVersion").textContent = `版本 V${version?.versionNumber || 1} · 单张方案`;
    document.querySelector("#singleCanvasStatus").textContent = version?.isSaved || version?.isSelected ? "已保存 · 可在保存历史查看" : "候选图 · 尚未保存";
    document.querySelector("#singleRevisionPrompt").disabled = false;
    document.querySelector("#applySingleRevision").disabled = false;
    updateSingleSaveButton();
  }
  if (latestJob && !["succeeded", "manual_review_required", "partial_failed", "failed"].includes(latestJob.status)) {
    singleWorkspaceRuntime.pollController = new AbortController();
    GenerationLifecycle.pollJob({
      jobId: latestJob.id,
      fetchJob: loadBackendGeneration,
      signal: singleWorkspaceRuntime.pollController.signal,
      intervalMs: 1000,
      onUpdate: (jobDetail) => {
        if (singleOpenToken !== singleWorkspaceRuntime.openToken || context.signal?.aborted) return;
        singleWorkspaceRuntime.generation = { task, ...jobDetail };
        const outputState = window.FrameSingleOutputState.stateForJob(jobDetail);
        singleWorkspaceRuntime.generated = outputState === "result";
        if (outputState === "result") {
          const version = currentSingleVersion();
          renderSingleGeneratedImage((jobDetail.assets || []).filter((asset) => asset.id === version?.assetId));
        }
        setSingleOutputState(outputState);
        if (setSingleJobTerminalState(jobDetail)) return;
        document.querySelector("#singleCanvasStatus").textContent = GenerationLifecycle.singleJobProgressCopy(jobDetail.job);
      }
    }).catch((error) => {
      if (singleOpenToken !== singleWorkspaceRuntime.openToken || context.signal?.aborted) return;
      if (error.name !== "AbortError") setSingleFeedback(error.message);
    });
  }
  setGenerationReadOnly(task.ownerUserId);
}

function disposeActiveSuiteTask() {
  suiteWorkspaceRuntime.openToken += 1;
  suiteWorkspaceRuntime.pollController?.abort();
  suiteWorkspaceRuntime.pollController = null;
  suiteWorkspaceRuntime.generation = null;
  suiteGenerated = false;
  selectedSuiteImage = null;
  selectedSuiteImages.clear();
  suiteRevisionDrafts.clear();
  resetSuiteResultsView({
    artboards: [...document.querySelectorAll(".suite-artboard")],
    clearGeneratedPreview,
    historyActions: document.querySelector(".temu-suite-history-actions"),
    historyButton: document.querySelector("#temuViewHistory"),
    selectedCount: document.querySelector(suiteUi.selectedCount),
    revisionPrompt: document.querySelector(suiteUi.revisionPrompt),
    applyRevision: document.querySelector(suiteUi.applyRevision),
    feedback: document.querySelector(suiteUi.feedback),
    resultStatus: document.querySelector(suiteUi.resultStatus)
  });
}

window.FrameSuiteWorkspace = { openTask, disposeActiveTask: disposeActiveSuiteTask };

document.querySelector("#taskList")?.addEventListener("click", (event) => {
  const descriptionToggle = event.target.closest("[data-task-description-toggle]");
  if (descriptionToggle) {
    const row = descriptionToggle.closest(".task-row");
    const isExpanded = row?.classList.toggle("is-expanded");
    descriptionToggle.setAttribute("aria-expanded", String(Boolean(isExpanded)));
    descriptionToggle.textContent = isExpanded ? "收起" : "展开全文";
    return;
  }
  const button = event.target.closest("[data-task-id]");
  if (button) openTask(button.dataset.taskId).catch((error) => {
    const message = document.querySelector("#workspaceMessage");
    if (message) message.textContent = `打开任务失败：${error.message}`;
  });
});

function setText(selector, value) {
  const el = document.querySelector(selector);
  if (el) el.textContent = value;
}

function formatAdoptionRate(value) {
  const rate = Number(value);
  const normalized = Number.isFinite(rate) ? Math.min(Math.max(rate, 0), 1) : 0;
  return `${(normalized * 100).toFixed(1)}%`;
}

function formatOptionalRate(value) {
  return value === null || value === undefined ? "--" : formatAdoptionRate(value);
}

async function renderWorkspace() {
  const message = document.querySelector("#workspaceMessage");
  if (message) {
    message.textContent = "正在同步后端数据...";
    message.classList.remove("error");
  }

  return workspaceRefreshCoordinator.run({
    load: () => Promise.all([
      loadBackendHealth(),
      loadBackendTasks(),
      loadGenerationAdoptionMetrics()
    ]),
    onSuccess: ([health, tasks, metrics]) => {
      const storage = health.storage || {};

      setText("#workspaceTaskCount", String(storage.tasks ?? tasks.length));
      setText("#workspaceGeneratedImageCount", String(metrics.generatedImageCount));
      setText("#workspaceAdoptedImageCount", String(metrics.adoptedImageCount));
      setText("#workspaceAdoptionRate", formatAdoptionRate(metrics.adoptionRate));
      setText("#workspaceFirstGenerationAdoptionRate", formatOptionalRate(metrics.firstGenerationAdoptionRate));
      setText("#workspaceTaskHint", tasks.length ? `最近 ${tasks.length} 条` : "暂无任务");
      setText("#systemUser", currentUser ? `${currentUser.name || currentUser.email} · ${roleLabel(currentUser.role)}` : "未登录");
      setText("#systemAuth", health.authRequired ? "已开启" : "未开启");
      setText("#systemStorage", storage.type || "未知");
      setText("#systemJobs", String(storage.generationJobs || 0));
      setText("#workspaceTaskSubtitle", `后端任务 ${storage.tasks ?? tasks.length} 条 · 素材 ${storage.assets || 0} 个`);

      renderTaskRows(tasks);
      if (message) message.textContent = `已同步：${new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`;
    },
    onFailure: (error) => {
      renderTaskRows([]);
      if (message) {
        message.textContent = `同步失败：${error.message}`;
        message.classList.add("error");
      }
    }
  });
}

function latestVersionForWorkflow(workflowType) {
  const data = loadWorkflowData();
  return data.versions
    .filter((version) => version.sourceMode === workflowType || version.mode === workflowType)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0] || null;
}

function revisionTargetScopes(targets = []) {
  const scopeMap = {
    "背景": "background",
    "排版": "layout",
    "模特/妆效": "model_makeup",
    "\u5c40\u90e8\u6548\u679c": "local_effect"
  };
  return targets.map((target) => scopeMap[target] || "local_effect");
}

function addHistoryRecords(entries) {
  const data = loadWorkflowData();
  entries.forEach((entry, index) => {
    const createdAt = new Date(Date.now() + index).toISOString();
    const workflowType = entry.sourceMode === "suite" || entry.mode === "suite" ? "suite" : "single";
    const parentVersion = entry.parentVersionId
      ? data.versions.find((version) => version.id === entry.parentVersionId)
      : null;
    const taskId = entry.taskId || parentVersion?.taskId || createId("task");
    const jobId = entry.jobId || createId("job");
    let task = data.tasks.find((item) => item.id === taskId);
    if (!task) {
      task = {
      id: taskId,
      title: entry.title || "Untitled task",
      sku: "",
      productName: entry.title || "Untitled product",
      platform: "TEMU",
      workflowType,
      imageTypes: [entry.mode === "suite" ? "main" : "selling_point"],
      status: entry.mode === "revision" ? "revision_needed" : "generated",
      brief: {
        sellingPoints: "",
        targetAudience: "",
        visualStyle: "",
        layoutRequirement: workflowType === "single" ? "reference" : "none",
        promptText: entry.prompt || "",
        notes: ""
      },
      constraints: ["product_shape", "product_color", "logo_text", "package_text"],
      createdBy: "local-user",
      createdAt,
      updatedAt: createdAt
      };
      data.tasks.push(task);
    } else {
      task.status = entry.mode === "revision" ? "revision_needed" : task.status;
      task.updatedAt = createdAt;
    }
    const inputAssetIds = data.assets
      .filter((asset) => asset.workflowType === workflowType && asset.type !== "generated_output")
      .map((asset) => asset.id);
    const job = {
      id: jobId,
      taskId,
      workflowType,
      status: "succeeded",
      inputAssetIds,
      prompt: {
        userPrompt: entry.prompt || "",
        preservedElements: task.constraints,
        assistScopes: workflowType === "single" ? ["background", "local_effect"] : []
      },
      modelConfig: {
        provider: "mock",
        size: workflowType === "suite" ? document.querySelector("#suiteRatio")?.value || "1:1" : "1:1",
        quality: "draft"
      },
      requestedCount: workflowType === "suite" ? legacySuiteArtboardCount() : 1,
      completedAt: createdAt,
      createdAt
    };
    const outputAssetId = entry.assetId || createId("asset");
    const version = {
      id: entry.id || createId("version"),
      taskId,
      jobId,
      parentVersionId: entry.parentVersionId,
      versionNumber: Number(String(entry.version || "V1").replace(/\D/g, "")) || 1,
      imageType: entry.mode === "suite" ? "main" : "selling_point",
      assetId: outputAssetId,
      status: "candidate",
      isSelected: Boolean(entry.isSelected),
      title: entry.title || "Untitled result",
      promptSnapshot: job.prompt,
      mode: entry.mode || workflowType,
      sourceMode: entry.sourceMode || workflowType,
      previewType: entry.previewType || (workflowType === "single" ? "single" : "artboard"),
      artClass: entry.artClass,
      versionLabel: entry.version || `V${Number(String(entry.version || "V1").replace(/\D/g, "")) || 1}`,
      createdAt
    };
    const generatedAsset = {
      id: outputAssetId,
      taskId,
      workflowType,
      type: "generated_output",
      fileName: `${version.title || "generated"}-${version.versionLabel}.png`,
      mimeType: "image/mock",
      size: 0,
      url: "",
      thumbnailUrl: "",
      isLocalPreview: false,
      sortOrder: index,
      createdAt
    };
    if (entry.revisionInstruction) {
      data.revisions.unshift({
        id: createId("revision"),
        taskId,
        versionId: entry.parentVersionId || version.id,
        targetScopes: entry.targetScopes || [],
        instruction: entry.revisionInstruction,
        status: "done",
        resultVersionId: version.id,
        createdBy: "local-user",
        createdAt,
        completedAt: createdAt
      });
    }
    data.assets.push(generatedAsset);
    data.jobs.push(job);
    data.versions.unshift(version);
  });
  data.versions = data.versions.slice(0, 120);
  persistWorkflowData(data);
  if (views.history.el.classList.contains("active")) renderHistory();
}

async function deleteHistoryRecord(id, isRemote = false) {
  if (isRemote) {
    await deleteBackendVersion(id);
    await renderHistory();
    return;
  }

  const data = loadWorkflowData();
  const removedAssetIds = data.versions
    .filter((version) => version.id === id || version.legacyId === id)
    .map((version) => version.assetId)
    .filter(Boolean);
  data.versions = data.versions.filter((version) => version.id !== id && version.legacyId !== id);
  data.assets = data.assets.filter((asset) => !removedAssetIds.includes(asset.id));
  data.revisions = data.revisions.filter((revision) => revision.versionId !== id && revision.resultVersionId !== id);
  data.reviews = data.reviews.filter((review) => review.versionId !== id);
  persistWorkflowData(data);
  await renderHistory();
}

function historyLabel(mode, imageType) {
  if (mode === "suite") return "AI 套图";
  if (mode === "single") return "单张制作";
  if (mode === "sku_image" && imageType === "sku") return "AI SKU 图 · 产品质地";
  if (mode === "sku_image" && imageType === "model") return "AI SKU 图 · 模特妆效";
  if (mode === "sku_image") return "AI SKU 图";
  return "修改版本";
}

function updateHistorySelectionControls() {
  const selectedIds = historySelectionState.selectedIds;
  const visibleDownloadable = visibleHistoryRecords.filter((record) => record.imageUrl);
  const selectedVisibleCount = visibleDownloadable.filter((record) => selectedIds.has(record.id)).length;
  const adoptableRecords = historyAdoptionController.candidates();
  const adoptionInProgress = historyAdoptionController.isBusy();
  const deletableRecords = historyDeletionController.candidates();
  const deletableCount = historyDeletionController.submissionIds(deletableRecords).length;
  const deletionInProgress = historyDeletionController.isBusy();
  const operationInProgress = historyDownloadInProgress || historyRecordDeletionInProgress || adoptionInProgress || deletionInProgress || historyPageLoading;
  const selectVisible = document.querySelector("#historySelectVisible");
  const selectedCount = document.querySelector("#historySelectedCount");
  const adoptableCount = document.querySelector("#historyAdoptableCount");
  const downloadButton = document.querySelector("#historyDownloadSelected");
  const adoptButton = document.querySelector("#historyAdoptSelected");
  const deleteButton = document.querySelector("#historyDeleteSelected");

  selectVisible.checked = visibleDownloadable.length > 0 && selectedVisibleCount === visibleDownloadable.length;
  selectVisible.indeterminate = selectedVisibleCount > 0 && selectedVisibleCount < visibleDownloadable.length;
  selectVisible.disabled = operationInProgress || visibleDownloadable.length === 0;
  selectedCount.textContent = `已选 ${selectedIds.size} 张`;
  adoptableCount.textContent = `其中 ${adoptableRecords.length} 张可采纳`;
  downloadButton.disabled = operationInProgress || selectedIds.size === 0;
  downloadButton.textContent = historyDownloadInProgress ? `正在发起 ${selectedIds.size} 张下载` : "保存到本地";
  adoptButton.disabled = operationInProgress || adoptableRecords.length === 0;
  adoptButton.textContent = adoptionInProgress ? `正在采纳 ${adoptableRecords.length} 张…` : "采纳选中图片";
  deleteButton.disabled = operationInProgress || deletableCount === 0;
  deleteButton.textContent = deletionInProgress
    ? `正在删除 ${deletableCount} 张…`
    : deletableCount > 0 ? `永久删除可删除的 ${deletableCount} 张` : "永久删除选中图片";
  document.querySelectorAll("[data-history-filter], [data-history-adoption-filter]")
    .forEach((button) => { button.disabled = operationInProgress; });
  const paginationControls = window.HistoryPagination.controlState(historyPagination, operationInProgress);
  document.querySelectorAll("[data-history-page]").forEach((button) => {
    button.disabled = button.dataset.historyStep === "previous"
      ? paginationControls.previousDisabled
      : button.dataset.historyStep === "next"
        ? paginationControls.nextDisabled
        : paginationControls.pageDisabled;
  });

  document.querySelectorAll("[data-history-id]").forEach((card) => {
    const selected = selectedIds.has(card.dataset.historyId);
    card.classList.toggle("is-selected", selected);
    const checkbox = card.querySelector("[data-select-history]");
    if (checkbox) {
      checkbox.checked = selected;
      checkbox.disabled = operationInProgress || checkbox.dataset.downloadable !== "true";
    }
    const deleteButton = card.querySelector("[data-delete-history]");
    if (deleteButton) deleteButton.disabled = operationInProgress;
  });
}

function renderHistoryPagination(meta = historyPagination) {
  const pagination = window.HistoryPagination.normalize(meta);
  const container = document.querySelector("#historyPagination");
  if (!container) return;
  container.hidden = pagination.totalPages <= 1;
  if (container.hidden) {
    container.innerHTML = "";
    return;
  }

  const controls = window.HistoryPagination.controlState(pagination, historyPageLoading);
  const tokens = window.HistoryPagination.pageTokens(pagination.page, pagination.totalPages)
    .map((token) => token === "ellipsis"
      ? '<span class="history-pagination-ellipsis" aria-hidden="true">…</span>'
      : `<button type="button" data-history-page="${token}"${token === pagination.page ? ' aria-current="page"' : ""}${controls.pageDisabled ? " disabled" : ""}>${token}</button>`)
    .join("");
  container.innerHTML = `
    <button type="button" data-history-page="${pagination.page - 1}" data-history-step="previous"${controls.previousDisabled ? " disabled" : ""}>上一页</button>
    ${tokens}
    <button type="button" data-history-page="${pagination.page + 1}" data-history-step="next"${controls.nextDisabled ? " disabled" : ""}>下一页</button>
    <span class="history-pagination-total">共 ${pagination.totalItems} 张</span>
  `;
}

async function renderHistory({ page = historyPage } = {}) {
  const generation = ++historyRenderGeneration;
  const identityKey = currentUser?.id && currentUser?.role ? `${currentUser.id}:${currentUser.role}` : "guest";
  const hadBackendPage = historyHasBackendPage;
  historyPageLoading = true;
  renderHistoryPagination();
  updateHistorySelectionControls();
  const [historyResult, metricsResult] = await Promise.allSettled([
    loadBackendHistoryRecords({ page }),
    loadGenerationAdoptionMetrics()
  ]);
  const currentIdentityKey = currentUser?.id && currentUser?.role ? `${currentUser.id}:${currentUser.role}` : "guest";
  if (generation !== historyRenderGeneration || identityKey !== currentIdentityKey) return;

  const metrics = metricsResult.status === "fulfilled"
    ? metricsResult.value
    : { generatedImageCount: 0, adoptedImageCount: 0, adoptionRate: 0, downloadAdoptionRate: 0 };
  setText("#historyGeneratedImageCount", String(metrics.generatedImageCount));
  setText("#historyAdoptedImageCount", String(metrics.adoptedImageCount));
  setText("#historyAdoptionRate", formatAdoptionRate(metrics.adoptionRate));
  setText("#historyDownloadAdoptionRate", formatAdoptionRate(metrics.downloadAdoptionRate));

  if (historyResult.status === "fulfilled") {
    historyPage = historyResult.value.pagination.page;
    historyPagination = historyResult.value.pagination;
    historyHasBackendPage = true;
    renderHistoryRecords(historyResult.value.records, "backend");
  } else if (!hadBackendPage) {
    historyPage = 1;
    historyPagination = window.HistoryPagination.normalize();
    renderHistoryRecords(loadHistoryRecords(), "local");
  } else {
    setHistoryDownloadFeedback(`加载历史失败：${historyResult.reason?.message || "请稍后重试"}`);
  }

  historyPageLoading = false;
  renderHistoryPagination();
  updateHistorySelectionControls();
}

function renderHistoryRecords(allRecords, historySource = "backend") {
  const records = historySource === "backend"
    ? allRecords
    : window.HistorySelection.filterRecords(allRecords, {
      workflow: currentHistoryFilter,
      adoption: currentHistoryAdoptionFilter
    });
  currentHistoryRecords = new Map(records.map((record) => [record.id, record]));
  currentHistorySource = historySource;
  visibleHistoryRecords = records;
  historySelectionState.reconcile(records);
  const grid = document.querySelector("#historyGrid");
  const empty = document.querySelector("#historyEmpty");
  const allowedArtClasses = new Set([
    "artboard-a", "artboard-b", "artboard-c",
    "artboard-d", "artboard-e", "artboard-f"
  ]);

  const sourceLabel = document.querySelector("#historySourceLabel");
  if (sourceLabel) {
    sourceLabel.textContent = historySource === "backend"
      ? "后端数据 · Demo"
      : "\u672c\u5730\u7f13\u5b58 \u00b7 \u540e\u7aef\u672a\u8fde\u63a5";
  }

  empty.style.display = records.length ? "none" : "flex";
  grid.style.display = records.length ? "grid" : "none";
  grid.innerHTML = records.map((record) => {
    const artClass = allowedArtClasses.has(record.artClass) ? record.artClass : "artboard-a";
    const previewClass = record.previewType === "single" ? "single" : artClass;
    const selected = historySelectionState.selectedIds.has(record.id);
    const downloadable = Boolean(record.imageUrl);
    const date = new Date(record.createdAt).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit"
    });
    const canDelete = historySource === "local" || FrameWorkspaceAccess.canMutate(record.ownerUserId);
    const deleteControl = canDelete
      ? `<button type="button" class="history-delete" data-delete-history="${escapeHtml(record.id)}" data-delete-remote="${record.isRemote ? "true" : "false"}" aria-label="\u5220\u9664\u5386\u53f2\u8bb0\u5f55">\u5220\u9664</button>`
      : "";
    const selectControl = `
      <label class="history-select-control" title="${downloadable ? "选择图片" : "暂无可下载原图"}">
        <input type="checkbox" data-select-history="${escapeHtml(record.id)}" data-downloadable="${downloadable ? "true" : "false"}" aria-label="选择 ${escapeHtml(record.title || "生成结果")}"${selected ? " checked" : ""}${downloadable ? "" : " disabled"}>
        <span>${downloadable ? "选择" : "不可下载"}</span>
      </label>`;
    const ownerLabel = currentUser?.role === "admin" && record.owner
      ? `<small class="workspace-owner">${escapeHtml(record.owner.name || record.owner.email || record.owner.id)}${record.owner.email ? ` · ${escapeHtml(record.owner.email)}` : ""}</small>`
      : "";
    const readOnlyBadge = currentUser?.role === "admin" && !FrameWorkspaceAccess.canMutate(record.ownerUserId)
      ? '<span class="workspace-read-only">\u53ea\u8bfb</span>'
      : "";
    const adoptionStatus = record.status === "deletion_pending"
      ? '<span class="history-adoption-status is-blocked">待继续删除</span>'
      : record.adoptionEligible !== true
      ? `<span class="history-adoption-status is-blocked" title="${escapeHtml(record.adoptionBlockedReason || "\u4ec5\u771f\u5b9e\u751f\u6210\u56fe\u7247\u53ef\u91c7\u7eb3")}">\u4e0d\u53ef\u91c7\u7eb3</span>`
      : record.hasEverBeenAdopted
        ? '<span class="history-adoption-status is-adopted">\u5df2\u91c7\u7eb3</span>'
        : '<span class="history-adoption-status">\u672a\u91c7\u7eb3</span>';
    const imagePreview = record.imageUrl
      ? `<img src="${escapeHtml(backendAssetUrl(record.imageUrl))}" alt="${escapeHtml(record.title || "\u751f\u6210\u7ed3\u679c")}">`
      : "";

    return `
      <article class="history-card${selected ? " is-selected" : ""}" data-history-id="${escapeHtml(record.id)}">
        ${selectControl}
        ${deleteControl}
        <div class="history-thumb ${previewClass}${record.imageUrl ? " remote" : ""}"${record.imageUrl ? ` data-preview-history="${escapeHtml(record.id)}"` : ""}>
          ${imagePreview}
          <span class="history-version">${escapeHtml(record.version || "V1")}</span>
        </div>
        <div class="history-card-body">
          <div class="history-card-meta">
            <span>${historyLabel(record.mode, record.imageType)}</span>
            <time>${date}</time>
          </div>
          ${ownerLabel}${readOnlyBadge}${adoptionStatus}
          <span class="history-download-count">下载 ${Number(record.downloadCount) || 0} 次</span>
          <h3>${escapeHtml(record.title || "\u672a\u547d\u540d\u7ed3\u679c")}</h3>
          <p>${escapeHtml(record.prompt || "\u672a\u8bb0\u5f55 Prompt")}</p>
        </div>
      </article>
    `;
  }).join("");
  updateHistorySelectionControls();
}

window.FrameWorkspaceUi = {
  renderHistoryRecords,
  renderHistoryPagination,
  renderReferenceLibrary,
  renderTaskRows,
  setGenerationReadOnly,
  setCurrentUser: updateAuthUI
};

function clearHistorySelectionForNavigation() {
  historySelectionState.clear();
  setHistoryDownloadFeedback("");
  updateHistorySelectionControls();
}

document.querySelectorAll("[data-history-filter]").forEach((button) => {
  button.addEventListener("click", () => {
    if (historyPageLoading || historyDownloadInProgress || historyAdoptionController.isBusy() || historyDeletionController.isBusy()) return;
    document.querySelectorAll("[data-history-filter]").forEach((item) => item.classList.remove("active"));
    button.classList.add("active");
    currentHistoryFilter = button.dataset.historyFilter;
    clearHistorySelectionForNavigation();
    renderHistory({ page: 1 });
  });
});

document.querySelectorAll("[data-history-adoption-filter]").forEach((button) => {
  button.addEventListener("click", () => {
    if (historyPageLoading || historyDownloadInProgress || historyAdoptionController.isBusy() || historyDeletionController.isBusy()) return;
    document.querySelectorAll("[data-history-adoption-filter]").forEach((item) => item.classList.remove("active"));
    button.classList.add("active");
    currentHistoryAdoptionFilter = button.dataset.historyAdoptionFilter;
    clearHistorySelectionForNavigation();
    renderHistory({ page: 1 });
  });
});

document.querySelector("#historyPagination").addEventListener("click", (event) => {
  const button = event.target.closest("[data-history-page]");
  if (!button || button.disabled || historyPageLoading || historyDownloadInProgress || historyAdoptionController.isBusy() || historyDeletionController.isBusy()) return;
  const targetPage = Number(button.dataset.historyPage);
  if (!Number.isInteger(targetPage) || targetPage < 1 || targetPage === historyPage) return;
  clearHistorySelectionForNavigation();
  renderHistory({ page: targetPage });
});

document.querySelector("#historyGrid").addEventListener("click", async (event) => {
  const selectInput = event.target.closest("[data-select-history]");
  if (selectInput) {
    if (!selectInput.disabled && !historyDownloadInProgress && !historyAdoptionController.isBusy() && !historyDeletionController.isBusy()) {
      historySelectionState.toggle(selectInput.dataset.selectHistory);
      updateHistorySelectionControls();
    }
    return;
  }

  const deleteButton = event.target.closest("[data-delete-history]");
  if (deleteButton) {
    if (deleteButton.disabled || historyDownloadInProgress || historyRecordDeletionInProgress || historyAdoptionController.isBusy() || historyDeletionController.isBusy()) return;
    historyRecordDeletionInProgress = true;
    deleteButton.disabled = true;
    deleteButton.textContent = "\u5220\u9664\u4e2d";
    updateHistorySelectionControls();
    try {
      await deleteHistoryRecord(deleteButton.dataset.deleteHistory, deleteButton.dataset.deleteRemote === "true");
      historySelectionState.remove(deleteButton.dataset.deleteHistory);
      updateHistorySelectionControls();
    } catch (error) {
      deleteButton.disabled = false;
      deleteButton.textContent = "\u5220\u9664";
      alert(`\u5220\u9664\u5931\u8d25\uff1a${error.message}`);
    } finally {
      historyRecordDeletionInProgress = false;
      updateHistorySelectionControls();
    }
    return;
  }

  const preview = event.target.closest("[data-preview-history]");
  if (preview) {
    const record = currentHistoryRecords.get(preview.dataset.previewHistory);
    if (record?.imageUrl) showImageLightbox(backendAssetUrl(record.imageUrl), record.title || "生成结果");
  }
});

document.querySelector("#historySelectVisible").addEventListener("change", () => {
  if (historyDownloadInProgress || historyAdoptionController.isBusy() || historyDeletionController.isBusy()) return;
  historySelectionState.toggleVisible(visibleHistoryRecords);
  updateHistorySelectionControls();
});

function setHistoryDownloadFeedback(message) {
  document.querySelector("#historyDownloadFeedback").textContent = message;
}

function historyDownloadUrl(record) {
  return `${API_BASE_URL}/api/history/${encodeURIComponent(record.id)}/download`;
}

function historyDownloadFileName(response, record) {
  const disposition = response.headers.get("content-disposition") || "";
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  const plain = disposition.match(/filename="?([^";]+)"?/i)?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded);
    } catch {
      // Fall through to the plain or generated filename.
    }
  }
  return plain || `${record.title || "generated-image"}.png`;
}

async function fetchHistoryDownload(record) {
  const response = await fetch(historyDownloadUrl(record), {
    credentials: "include"
  });
  if (!response.ok) {
    const error = new Error(response.status === 401 ? "登录已失效，请重新登录" : `图片下载失败（${response.status}）`);
    error.status = response.status;
    throw error;
  }
  return {
    blob: await response.blob(),
    fileName: historyDownloadFileName(response, record)
  };
}

function saveHistoryBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  try {
    link.href = url;
    link.download = fileName;
    link.hidden = true;
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

document.querySelector("#historyAdoptSelected").addEventListener("click", async () => {
  if (historyDownloadInProgress || historyRecordDeletionInProgress || historyAdoptionController.isBusy() || historyDeletionController.isBusy()) return;
  const pendingCount = historyAdoptionController.candidates().length;
  if (!pendingCount) return;
  setHistoryDownloadFeedback(`正在采纳 ${pendingCount} 张…`);
  const adoption = historyAdoptionController.adopt();
  updateHistorySelectionControls();
  const result = await adoption;
  if (result.status === "stale") return;
  if (result.status === "failed") {
    setHistoryDownloadFeedback(`采纳失败：${result.error?.message || "请稍后重试"}`);
    updateHistorySelectionControls();
    return;
  }
  if (result.status === "succeeded") {
    setHistoryDownloadFeedback(`成功采纳 ${result.count} 张，采纳率已更新。`);
    await renderHistory();
  }
  updateHistorySelectionControls();
});

document.querySelector("#historyDeleteSelected").addEventListener("click", async () => {
  if (historyDownloadInProgress || historyRecordDeletionInProgress || historyAdoptionController.isBusy() || historyDeletionController.isBusy()) return;
  const pendingCount = historyDeletionController.submissionIds().length;
  if (!pendingCount) return;
  if (!window.confirm(`永久删除选中的 ${pendingCount} 张未采纳图片？将从数据库移除记录，并删除未被其他记录共享的 OSS 文件；已采纳图片会自动保留。此操作不可恢复。`)) return;

  setHistoryDownloadFeedback(`正在永久删除 ${pendingCount} 张图片…`);
  const deletion = historyDeletionController.remove();
  updateHistorySelectionControls();
  const outcome = await deletion;
  if (outcome.status === "stale") {
    if (outcome.identityMatches) {
      setHistoryDownloadFeedback(outcome.error
        ? `批量删除未完成：${outcome.error.message || "请重试"}，正在刷新待处理记录。`
        : `已永久删除 ${outcome.count} 条记录，正在刷新历史。`);
      await renderHistory();
    }
    return;
  }
  if (outcome.status === "failed") {
    setHistoryDownloadFeedback(`批量删除失败：${outcome.error?.message || "请稍后重试"}`);
    updateHistorySelectionControls();
    return;
  }
  if (outcome.status === "succeeded") {
    const cleanupFailures = Number(outcome.result?.storageCleanupFailedCount || 0);
    const storageDeleted = Number(outcome.result?.storageDeletedCount || 0);
    setHistoryDownloadFeedback(cleanupFailures
      ? `已删除 ${outcome.count} 条数据库记录和 ${storageDeleted} 个 OSS 文件；${cleanupFailures} 个文件清理失败，请联系管理员。`
      : `已永久删除 ${outcome.count} 条记录，并清理 ${storageDeleted} 个 OSS 文件。`);
    await renderHistory();
  }
  updateHistorySelectionControls();
});

document.querySelector("#historyDownloadSelected").addEventListener("click", async () => {
  if (historyDownloadInProgress || historyRecordDeletionInProgress || historyAdoptionController.isBusy() || historyDeletionController.isBusy()) return;
  const records = historySelectionState.snapshot()
    .map((id) => currentHistoryRecords.get(id))
    .filter((record) => record?.imageUrl);
  if (!records.length) return;

  historyDownloadInProgress = true;
  setHistoryDownloadFeedback(`正在发起 ${records.length} 张图片下载…`);
  updateHistorySelectionControls();

  try {
    const result = await window.HistorySelection.downloadSequential(records, {
      fetchDownload: fetchHistoryDownload,
      saveBlob: saveHistoryBlob,
      wait: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))
    });
    result.succeeded.forEach((id) => historySelectionState.remove(id));

    if (result.unauthorized) {
      setHistoryDownloadFeedback("登录已失效，未完成的图片仍保持选中。");
    } else if (result.failed.length) {
      setHistoryDownloadFeedback(`已发起 ${result.succeeded.length} 张，${result.failed.length} 张未能触发，可再次重试。`);
    } else {
      setHistoryDownloadFeedback(`已发起 ${result.succeeded.length} 张图片下载。`);
    }
  } catch (error) {
    setHistoryDownloadFeedback(`发起下载失败：${error.message}`);
  } finally {
    historyDownloadInProgress = false;
    updateHistorySelectionControls();
  }
});

function setSuiteFeedback(message) {
  const feedback = document.querySelector(suiteUi.feedback);
  feedback.textContent = message;
  feedback.classList.add("show");
}

function resetSuiteSelection() {
  selectedSuiteImage = null;
  selectedSuiteImages.clear();
  suiteRevisionDrafts.clear();
  document.querySelectorAll(".suite-artboard").forEach((artboard) => {
    artboard.classList.remove("selected");
    artboard.removeAttribute("data-revision-instruction");
    artboard.querySelector(".slot-select")?.setAttribute("aria-pressed", "false");
  });
  document.querySelector(suiteUi.selectedCount).textContent = "0";
  document.querySelector(suiteUi.revisionPrompt).value = "";
  document.querySelector(suiteUi.revisionPrompt).disabled = true;
  document.querySelector(suiteUi.applyRevision).disabled = true;
}

async function generateSuite() {
  showView("promptOptimization");
  return;
  /* Legacy task playback remains below for historical records only. */
  const prompt = document.querySelector("#suitePrompt").value.trim();
  const generateButton = document.querySelector("#generateSuite");
  const candidateCount = legacySuiteArtboardCount();
  if (!prompt) {
    setSuiteFeedback("\u8bf7\u5148\u8f93\u5165\u5957\u56fe\u521b\u610f\u63cf\u8ff0\uff0c\u518d\u5f00\u59cb\u751f\u6210\u3002");
    document.querySelector("#suitePrompt").focus();
    return;
  }

  generateButton.disabled = true;
  generateButton.innerHTML = "\u6b63\u5728\u751f\u6210 <b>...</b>";
  document.querySelector("#canvasEmpty").hidden = true;
  document.querySelector("#suiteArtboards").hidden = false;
  setSuiteArtboardCount(candidateCount);
  document.querySelector("#canvasLoading").hidden = true;
  document.querySelector("#canvasStatus").textContent = "\u6b63\u5728\u63d0\u4ea4\u540e\u7aef\u751f\u6210\u4efb\u52a1";
  document.querySelector("#assistantTitle").textContent = `正在生成 ${candidateCount} 张候选图`;
  document.querySelector("#assistantText").textContent = "\u540e\u7aef\u6b63\u5728\u521b\u5efa Task\u3001\u767b\u8bb0\u7d20\u6750\u5e76\u6267\u884c AI \u751f\u6210\u3002";
  assistantMessage.hidden = false;
  document.querySelector("#generationSummary").hidden = true;
  document.querySelector("#suiteFeedback").classList.remove("show");
  resetSuiteGeneratedPreviews();
  resetSuiteSelection();

  try {
    const productName = document.querySelector("#suiteProduct").value.trim() || "\u672a\u547d\u540d\u4ea7\u54c1";
    const task = await createBackendTask("suite", {
      title: `${productName} \u00b7 AI \u5957\u56fe\u4efb\u52a1`,
      productName,
      platform: "TEMU",
      prompt,
      imageTypes: ["main"],
      layoutRequirement: "none"
    });
    const assets = await createBackendAssets(task.id, workflowAssets("suite"));
    const generation = await createBackendGeneration(task, assets, {
      prompt,
      requestedCount: candidateCount,
      imageType: "main",
      size: document.querySelector("#suiteRatio")?.value || "1:1"
    });
    suiteWorkspaceRuntime.generation = { task, ...generation };
    renderSuiteJob({ job: generation.job, assets: [], versions: [] });
    const completed = await GenerationLifecycle.pollJob({
      jobId: generation.job.id,
      fetchJob: loadBackendGeneration,
      intervalMs: 700,
      onUpdate: (detail) => {
        suiteWorkspaceRuntime.generation = { task, ...detail };
        suiteGenerated = detail.versions.length > 0;
        renderSuiteJob(detail);
      }
    });

    suiteGenerated = completed.job.completedCount > 0;
    document.querySelector("#canvasLoading").hidden = true;
    document.querySelector("#suiteArtboards").hidden = false;
    document.querySelector("#canvasStatus").textContent = GenerationLifecycle.jobProgressCopy(completed.job);
    document.querySelector("#assistantTitle").textContent = completed.job.failedCount ? "套图部分生成失败" : "套图已生成";
    document.querySelector("#assistantText").textContent = "\u751f\u6210\u8bb0\u5f55\u5df2\u4fdd\u5b58\u5230\u540e\u7aef\uff0c\u5386\u53f2\u9875\u4f1a\u4ece\u540e\u7aef\u8bfb\u53d6\u3002";
    document.querySelector("#generationSummary").hidden = false;
    generateButton.disabled = false;
    generateButton.innerHTML = `重新生成 ${candidateCount} 张 <b>OK</b>`;
    setSuiteFeedback("\u751f\u6210\u6210\u529f\uff1a\u70b9\u51fb\u56fe\u7247\u53ef\u653e\u5927\u9884\u89c8\uff0c\u9009\u4e2d\u540e\u53ef\u9010\u5f20\u4fdd\u5b58\u3002");
  } catch (error) {
    document.querySelector("#canvasLoading").hidden = true;
    document.querySelector("#canvasEmpty").hidden = false;
    generateButton.disabled = false;
    generateButton.innerHTML = `生成 ${candidateCount} 张套图 <b>✦</b>`;
    setSuiteFeedback(`\u751f\u6210\u5931\u8d25\uff1a${error.message}`);
  }
}

document.querySelector("#generateSuite").addEventListener("click", generateSuite);
updateSuiteCandidateCopy();

document.querySelector("#suitePrompt").addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
    event.preventDefault();
    generateSuite();
  }
});

document.querySelectorAll(".suite-artboard").forEach((artboard) => {
  const selector = document.createElement("button");
  selector.type = "button";
  selector.className = "slot-select";
  selector.setAttribute("aria-label", "选择此图片用于修改");
  selector.setAttribute("aria-pressed", "false");
  selector.textContent = "✓";
  artboard.append(selector);

  bindSuiteRevisionSelector({
    artboard,
    selector,
    selectedImages: selectedSuiteImages,
    onChange: ({ selectedImages, selectedArtboard }) => {
      selectedSuiteImage = selectedArtboard;
      document.querySelector(suiteUi.selectedCount).textContent = String(selectedImages.size);
      document.querySelector(suiteUi.revisionPrompt).disabled = selectedImages.size === 0;
      document.querySelector(suiteUi.applyRevision).disabled = selectedImages.size === 0;
      document.querySelector(suiteUi.feedback).classList.remove("show");
    }
  });

  artboard.addEventListener("click", (event) => {
    if (!suiteGenerated) return;
    if (event.target.closest(".slot-select")) return;
    const promptWorkspace = document.querySelector("#promptOptimizationView");
    if (promptWorkspace?.dataset.temuStage === "prompts" && artboard.dataset.slotInstanceId) {
      window.TemuPromptOptimization?.focusPromptItem?.(artboard.dataset.slotInstanceId);
      return;
    }
    const url = artboard.dataset.imageUrl;
    if (url) showImageLightbox(url, suiteArtboardTitle(artboard));
  });
});

document.querySelector(suiteUi.applyRevision).addEventListener("click", async () => {
  if (activeGenerationReadOnly) return;
  const revision = document.querySelector(suiteUi.revisionPrompt).value.trim();
  const button = document.querySelector(suiteUi.applyRevision);
  const targets = captureSuiteRevisionTargets(selectedSuiteImages);
  const operation = captureSuiteOperation();
  if (!targets.length || !revision) {
    setSuiteFeedback("\u8bf7\u5148\u9009\u62e9\u4e00\u5f20\u56fe\u7247\uff0c\u5e76\u8f93\u5165\u5177\u4f53\u4fee\u6539\u8981\u6c42\u3002");
    return;
  }
  button.disabled = true;
  button.textContent = "正在分别生成新版本";
  const previousProjections = targets.map(({ artboard }) => ({
    artboard,
    slotStatus: artboard.dataset.slotStatus,
    slotLabel: artboard.dataset.slotLabel
  }));
  let submissionAccepted = false;
  targets.forEach(({ artboard }) => { artboard.dataset.slotStatus = "running"; artboard.dataset.slotLabel = "正在生成新版本"; });
  try {
    const result = await apiRequest("/api/revision-batches", {
      method: "POST",
      body: { versionIds: targets.map((target) => target.originalVersionId), instruction: revision, targetScopes: ["local_effect"] }
    });
    submissionAccepted = true;
    const settled = await Promise.allSettled(result.items.map(async (item) => {
      const artboard = targets.find((target) => target.originalVersionId === item.originalVersionId)?.artboard;
      let detail;
      try {
        detail = await GenerationLifecycle.pollJob({
          jobId: item.jobId,
          fetchJob: loadBackendGeneration,
          intervalMs: 700,
          onUpdate: ({ job }) => {
            if (!suiteOperationIsCurrent(operation)) return;
            artboard.dataset.slotStatus = job.status === "running" ? "running" : job.status;
            artboard.dataset.slotLabel = job.status === "failed" ? "新版本生成失败" : "正在生成新版本";
          }
        });
        if (!suiteOperationIsCurrent(operation)) return { detail, artboard };
      } catch (error) {
        if (!suiteOperationIsCurrent(operation)) throw error;
        artboard.dataset.slotStatus = "failed";
        artboard.dataset.slotLabel = error.message || "新版本生成失败";
        throw error;
      }
      if (detail.job.status !== "succeeded") {
        if (!suiteOperationIsCurrent(operation)) return { detail, artboard };
        const failedSlot = detail.job.slots?.[0] || detail.job;
        artboard.dataset.slotStatus = "failed";
        artboard.dataset.slotLabel = GenerationLifecycle.slotStatusCopy(failedSlot);
        return { detail, artboard };
      }
      const version = detail.versions[0];
      const asset = detail.assets.find((entry) => entry.id === version.assetId);
      if (!suiteOperationIsCurrent(operation)) return { detail, artboard };
      clearGeneratedPreview(artboard);
      const image = document.createElement("img");
      image.className = "generated-preview-image";
      image.src = imageUrlFromAsset(asset);
      artboard.prepend(image);
      artboard.dataset.versionId = version.id;
      artboard.dataset.imageUrl = image.src;
      artboard.dataset.slotStatus = "succeeded";
      artboard.querySelector(".artboard-version").textContent = `新版本 V${version.versionNumber}`;
      artboard.classList.add("has-generated-preview", "revised");
      return { detail, artboard };
    }));
    if (!suiteOperationIsCurrent(operation)) return;
    const summary = GenerationLifecycle.summarizeRevisionResults(settled);
    setSuiteFeedback(summary.message);
  } catch (error) {
    if (!suiteOperationIsCurrent(operation)) return;
    if (!submissionAccepted) {
      previousProjections.forEach(({ artboard, slotStatus, slotLabel }) => {
        artboard.dataset.slotStatus = slotStatus;
        artboard.dataset.slotLabel = slotLabel;
      });
    }
    setSuiteFeedback(`修改失败：${error.message}`);
  } finally {
    if (!suiteOperationIsCurrent(operation)) return;
    button.disabled = false;
    button.textContent = "继续修改选中图片";
  }
});

function setSingleFeedback(message) {
  const feedback = document.querySelector("#singleFeedback");
  feedback.textContent = message;
  feedback.classList.add("show");
}

function singleFactLines(selector) {
  return document.querySelector(selector).value.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
}

function collectSingleProductFacts() {
  return {
    productName: document.querySelector("#singleProduct").value.trim(),
    brand: document.querySelector("#singleBrand").value.trim(),
    dimensions: document.querySelector("#singleDimensions").value.trim(),
    packageText: singleFactLines("#singlePackageText"),
    skus: singleFactLines("#singleSkus"),
    claims: singleFactLines("#singleSellingPoint"),
    usageAdvice: singleFactLines("#singleUsageAdvice"),
    modelProfile: document.querySelector("#singleModelProfile").value.trim()
  };
}

function restoreSingleProductFacts(facts = {}) {
  const values = {
    singleProduct: facts.productName,
    singleBrand: facts.brand,
    singleDimensions: facts.dimensions,
    singlePackageText: facts.packageText,
    singleSkus: facts.skus,
    singleSellingPoint: facts.claims,
    singleUsageAdvice: facts.usageAdvice,
    singleModelProfile: facts.modelProfile
  };
  Object.entries(values).forEach(([id, value]) => {
    const input = document.getElementById(id);
    if (!input || value === undefined || value === null) return;
    input.value = Array.isArray(value) ? value.join("\n") : value;
  });
}

function captureSingleDraft() {
  const previous = singleWorkspaceRuntime.state.capture();
  const selectedAssets = ["singleProductFile", "singleReferenceFile"].map((inputId) => ({
    inputId,
    assetIds: FrameAssetLibrary.get(inputId).map((asset) => asset.id)
  }));
  const attachments = ["singleProductFile", "singleReferenceFile"].flatMap((inputId) => {
    const input = document.querySelector(`#${inputId}`);
    const files = selectedUploadFiles.get(input) || [...(input?.files || [])];
    return files.map((file) => ({ inputId, file }));
  });
  singleWorkspaceRuntime.state.restore({
    ...previous,
    title: document.querySelector("#singleProduct").value.trim(),
    productFacts: collectSingleProductFacts(),
    prompt: document.querySelector("#singlePrompt").value,
    imageType: document.querySelector("#singleImageType").value,
    layout: document.querySelector("#singleLayout")?.value || "flexible",
    revisionText: document.querySelector("#singleRevisionPrompt").value,
    promptSource: singleWorkspaceRuntime.promptSource,
    transparentBackground: document.querySelector("#singleTransparentBackground")?.checked === true,
    selectedTargets: [...singleWorkspaceRuntime.selectedTargets],
    selectedAssets,
    attachments
  });
  return singleWorkspaceRuntime.state.capture();
}

async function restoreSingleDraft(draft, context = {}) {
  disposeSingleTask();
  const restoreToken = singleWorkspaceRuntime.openToken;
  const isCurrent = () => restoreToken === singleWorkspaceRuntime.openToken && !context.signal?.aborted;
  if (!isCurrent()) return null;
  singleWorkspaceRuntime.state = createSingleWorkspaceState(draft);
  const snapshot = singleWorkspaceRuntime.state.capture();
  restoreSingleProductFacts(snapshot.productFacts);
  document.querySelector("#singlePrompt").value = snapshot.prompt || "";
  document.querySelector("#singleImageType").value = snapshot.imageType || "main";
  if (document.querySelector("#singleLayout")) document.querySelector("#singleLayout").value = snapshot.layout || "flexible";
  if (document.querySelector("#singleTransparentBackground")) {
    document.querySelector("#singleTransparentBackground").checked = snapshot.transparentBackground === true;
  }
  document.querySelector("#singleRevisionPrompt").value = snapshot.revisionText || "";
  singleWorkspaceRuntime.promptSource = snapshot.promptSource === "ai" ? "ai" : "manual";
  singleWorkspaceRuntime.selectedTargets = new Set(snapshot.selectedTargets);
  document.querySelectorAll("[data-revision-target]").forEach((button) => {
    button.classList.toggle("active", singleWorkspaceRuntime.selectedTargets.has(button.dataset.revisionTarget));
  });
  for (const inputId of ["singleProductFile", "singleReferenceFile"]) {
    const input = document.querySelector(`#${inputId}`);
    if (input) input.value = "";
    const files = snapshot.attachments.filter((entry) => entry.inputId === inputId).map((entry) => entry.file);
    selectedUploadFiles.set(input, files);
    persistUploadedAssets(input, files);
    updateUploadLabel(input, files);
  }
  const selectedIds = new Set(snapshot.selectedAssets.flatMap((entry) => entry.assetIds || []));
  let availableAssets = [];
  if (selectedIds.size) {
    try {
      availableAssets = (await apiRequest("/api/reference-assets?limit=200", { method: "GET" })).assets || [];
    } catch {
      availableAssets = [];
    }
  }
  if (!isCurrent()) return null;
  ["singleProductFile", "singleReferenceFile"].forEach((inputId) => {
    const selection = snapshot.selectedAssets.find((entry) => entry.inputId === inputId);
    const inputIds = new Set(selection?.assetIds || []);
    FrameAssetLibrary.replace(inputId, availableAssets.filter((asset) => inputIds.has(asset.id)));
  });
  singleWorkspaceRuntime.generated = false;
  singleWorkspaceRuntime.generation = null;
  const generateButton = document.querySelector("#generateSingle");
  generateButton.disabled = false;
  generateButton.innerHTML = "\u751f\u6210\u5f53\u524d\u5355\u5f20 <b>AI</b>";
  setSingleOutputState("empty");
  return snapshot;
}

function openSingleServerTask(detail, context = {}) {
  return openTask(detail.task.id, { ...context, detail });
}

function disposeSingleTask() {
  singleWorkspaceRuntime.openToken += 1;
  singleWorkspaceRuntime.pollController?.abort();
  singleWorkspaceRuntime.pollController = null;
}

async function resetSingleTask() {
  await restoreSingleDraft({
    formState: {
      productFacts: {
        productName: "", brand: "", dimensions: "", packageText: [], skus: [],
        claims: [], usageAdvice: [], modelProfile: ""
      },
      prompt: "",
      imageType: "main",
      layout: "flexible",
      revisionText: "",
      promptSource: "manual",
      selectedTargets: []
    },
    selectedAssets: [],
    attachments: []
  });
  const feedback = document.querySelector("#singleFeedback");
  feedback.textContent = "";
  feedback.classList.remove("show");
  document.querySelector("#singleCanvasStatus").textContent = "等待生成";
  setGenerationReadOnly(currentUser?.id);
  document.querySelector(".single-creator-shell").classList.remove("revision-open");
  document.querySelector("#singleAssistantMessage").hidden = true;
  document.querySelector("#singleAssistantTitle").textContent = "";
  document.querySelector("#singleAssistantText").textContent = "";
  document.querySelector("#singleResultMeta").hidden = true;
  document.querySelector("#singleVersion").textContent = "等待生成";
  document.querySelector("#singleFidelityReport").hidden = true;
  document.querySelector("#singleResumeUpstream").hidden = true;
  document.querySelector("#singleRevisionPrompt").disabled = true;
  document.querySelector("#applySingleRevision").disabled = true;
  const productCardSource = document.querySelector("#singleProductCardSource");
  productCardSource.textContent = "";
  productCardSource.hidden = true;
  updateSingleSaveButton();
}

window.FrameSingleWorkspace = {
  captureSingleDraft,
  restoreSingleDraft,
  openSingleServerTask,
  disposeSingleTask,
  resetSingleTask
};

document.querySelector("#generateSinglePromptDraft").addEventListener("click", async () => {
  if (activeGenerationReadOnly) return;
  const button = document.querySelector("#generateSinglePromptDraft");
  const productFacts = FrameProductCardUiAdapters.withReviewedSkuFacts(
    collectSingleProductFacts(),
    productCardWorkflowState.single.result
  );
  if (!productFacts.productName) {
    setSingleFeedback("请先填写产品名并上传标准产品图。");
    document.querySelector("#singleProduct").focus();
    return;
  }
  const creativeDirection = document.querySelector("#singlePrompt").value.trim();
  const workspaceToken = singleWorkspaceRuntime.openToken;
  button.disabled = true;
  button.textContent = "AI 正在优化…";
  try {
    const data = await apiRequest("/api/single-prompt-drafts", {
      method: "POST",
      body: {
        productFacts,
        imageType: document.querySelector("#singleImageType").value,
        creativeDirection
      }
    });
    if (workspaceToken !== singleWorkspaceRuntime.openToken) return;
    document.querySelector("#singlePrompt").value = data.promptText;
    singleWorkspaceRuntime.promptSource = "ai";
    setSingleFeedback(creativeDirection
      ? "AI 已根据你的描述优化提示词，可继续修改或直接生成。"
      : "AI 已根据产品资料生成提示词，可继续修改或直接生成。");
  } catch (error) {
    if (workspaceToken !== singleWorkspaceRuntime.openToken) return;
    setSingleFeedback(`AI 提示词优化失败：${error.message}`);
  } finally {
    if (workspaceToken === singleWorkspaceRuntime.openToken) {
      button.disabled = false;
      button.textContent = "AI 优化提示词";
    }
  }
});

function currentSingleVersion() {
  return window.FrameSingleOutputState.latestUsableVersion(singleWorkspaceRuntime.generation?.versions);
}

function updateSingleSaveButton() {
  const button = document.querySelector("#approveSingle");
  if (activeGenerationReadOnly) {
    button.disabled = true;
    return;
  }
  const version = currentSingleVersion();
  const isSaved = Boolean(version?.isSaved || version?.isSelected);
  const fidelityAccepted = GenerationLifecycle.fidelityAcceptedForVersion(version, singleWorkspaceRuntime.generation?.fidelityVerificationEnabled);
  button.disabled = !singleWorkspaceRuntime.generated || !version || !fidelityAccepted || isSaved;
  button.textContent = isSaved ? "已保存到保存历史" : fidelityAccepted ? "保存当前单张" : "保真未通过，暂不可保存";
  document.querySelector("#singleFidelityReport").hidden = !version?.verificationReportId;
}

document.querySelector("#singleFidelityReport").addEventListener("click", async () => {
  const version = currentSingleVersion();
  if (!version) return;
  const workspaceToken = singleWorkspaceRuntime.openToken;
  try {
    const data = await apiRequest(`/api/versions/${version.id}/verification-report`, { method: "GET" });
    if (workspaceToken !== singleWorkspaceRuntime.openToken) return;
    const report = data.report;
    const issues = (report?.checks || [])
      .filter((check) => check.state !== "match")
      .map((check) => `${check.label || check.key}：${check.reason || check.state}`);
    setSingleFeedback(issues.length ? `保真复核：${issues.join("；")}` : `保真检查通过，得分 ${Math.round(Number(report?.score || 0) * 100)}%。`);
  } catch (error) {
    if (workspaceToken !== singleWorkspaceRuntime.openToken) return;
    setSingleFeedback(`保真报告加载失败：${error.message}`);
  }
});

async function generateSingle() {
  if (activeGenerationReadOnly) return;
  const prompt = document.querySelector("#singlePrompt").value.trim();
  const promptSource = singleWorkspaceRuntime.promptSource;
  const generateButton = document.querySelector("#generateSingle");
  if (!prompt) {
    setSingleFeedback("\u8bf7\u5148\u63cf\u8ff0\u8fd9\u5f20\u56fe\u7684\u53c2\u8003\u65b9\u5411\u3002");
    document.querySelector("#singlePrompt").focus();
    return;
  }
  const productFacts = collectSingleProductFacts();
  if (!productFacts.productName) {
    setSingleFeedback("请先填写产品名。");
    document.querySelector("#singleProduct").focus();
    return;
  }
  const singleAssets = workflowAssets("single");
  const imageType = normalizeImageType(document.querySelector("#singleImageType").value);
  const layoutRequirement = document.querySelector("#singleLayout")?.value || "flexible";
  const hasSingleProductAsset = singleAssets.some((asset) =>
    asset.type === "product_white_bg" || asset.type === "product_standard"
  );
  if (!hasSingleProductAsset) {
    setSingleFeedback("请先上传或从素材库选择标准产品图；它是保真验证的唯一视觉基准。");
    return;
  }
  singleWorkspaceRuntime.generated = false;
  singleWorkspaceRuntime.selectedTargets.clear();
  document.querySelector(".single-creator-shell").classList.remove("revision-open");
  document.querySelectorAll("[data-revision-target]").forEach((button) => button.classList.remove("active"));
  generateButton.disabled = true;
  generateButton.innerHTML = "\u6b63\u5728\u751f\u6210 <b>...</b>";
  setSingleOutputState("loading");
  document.querySelector("#singleGeneratedArt").classList.remove("revised");
  document.querySelector("#singleVersion").textContent = "\u751f\u6210\u4e2d";
  document.querySelector("#singleCanvasStatus").textContent = "\u6b63\u5728\u63d0\u4ea4\u540e\u7aef\u5355\u5f20\u4efb\u52a1";
  document.querySelector("#singleAssistantMessage").hidden = false;
  document.querySelector("#singleAssistantTitle").textContent = "\u6b63\u5728\u751f\u6210\u80cc\u666f\u4e0e\u5c40\u90e8\u7d20\u6750";
  document.querySelector("#singleAssistantText").textContent = "\u540e\u7aef\u6b63\u5728\u521b\u5efa Task\u3001\u767b\u8bb0\u7d20\u6750\u5e76\u6267\u884c AI \u751f\u6210\u3002";
  document.querySelector("#singleResultMeta").hidden = true;
  document.querySelector("#singleResumeUpstream").hidden = true;
  document.querySelector("#singleRevisionPrompt").value = "";
  document.querySelector("#singleRevisionPrompt").disabled = true;
  document.querySelector("#applySingleRevision").disabled = true;
  document.querySelector("#singleFeedback").classList.remove("show");
  updateSingleSaveButton();

  const workspaceToken = singleWorkspaceRuntime.openToken;
  const originRef = generationActiveWorkspaceRef ? { ...generationActiveWorkspaceRef } : null;
  const workspaceHandle = window.FrameGenerationWorkspace?.captureDraftHandle?.(originRef);
  const singleDraft = captureSingleDraft();
  const clientSubmissionId = singleDraft.clientSubmissionId || crypto.randomUUID();
  const nonProductCardAssets = workflowAssets("single", { includeProductCard: false });
  const capturedProductCardSelection = captureProductCardSelection(
    () => productCardWorkflowState.single,
    () => productCardWorkspaceState.keyFor("single")
  );
  try {
    await workspaceHandle?.update({
      status: "uploading",
      formState: { ...singleDraft, clientSubmissionId },
      selectedAssets: singleDraft.selectedAssets,
      attachments: singleDraft.attachments
    });
    const productCardSubmission = await prepareProductCardSubmission("single", () => productFacts, capturedProductCardSelection);
    const finalProductFacts = productCardSubmission.productFacts;
    const generationPrompt = FrameProductCardUiAdapters.appendSkuFactsToPrompt(prompt, finalProductFacts.skuFacts);
    const productName = finalProductFacts.productName || "\u672a\u547d\u540d\u4ea7\u54c1";
    const taskInput = {
      clientSubmissionId,
      title: `${productName} \u00b7 ${imageType}`,
      productName,
      platform: "TEMU",
      prompt: generationPrompt,
      productFacts: finalProductFacts,
      promptSource,
      promptReviewed: true,
      sellingPoints: (finalProductFacts.claims || []).join("\n"),
      targetAudience: finalProductFacts.modelProfile,
      imageTypes: [imageType],
      layoutRequirement
    };
    let task;
    let assets = [];
    if (productCardSubmission.productCardSource) {
      const atomic = await createBackendProductCardTask("single", taskInput, productCardSubmission, capturedProductCardSelection);
      task = atomic.task;
      assets = [...atomic.assets];
    } else {
      task = await createBackendTask("single", {
        ...taskInput,
        productFacts: finalProductFacts,
        productCardSource: null
      });
    }
    const promotion = await workspaceHandle?.promote(task.id, { task });
    if (promotion?.sessionExpired) return;
    assets.push(...await createBackendAssets(
      task.id,
      nonProductCardAssets
    ));
    const generation = await createBackendGeneration(task, assets, {
      prompt: generationPrompt,
      requestedCount: 1,
      imageType,
      size: "1:1",
      idempotencyKey: `${clientSubmissionId}:generation:single`
    });
    if (workspaceToken !== singleWorkspaceRuntime.openToken) return;
    singleWorkspaceRuntime.generation = { task, ...generation };
    document.querySelector("#singleCancelGeneration").hidden = false;
    singleWorkspaceRuntime.pollController?.abort();
    singleWorkspaceRuntime.pollController = new AbortController();
    const polling = GenerationLifecycle.pollJob({
      jobId: generation.job.id,
      fetchJob: loadBackendGeneration,
      intervalMs: 1000,
      signal: singleWorkspaceRuntime.pollController.signal,
      onUpdate: (detail) => {
        if (workspaceToken !== singleWorkspaceRuntime.openToken) return;
        singleWorkspaceRuntime.generation = { task, ...detail };
        const outputState = window.FrameSingleOutputState.stateForJob(detail);
        singleWorkspaceRuntime.generated = outputState === "result";
        if (outputState === "result") {
          const version = currentSingleVersion();
          renderSingleGeneratedImage((detail.assets || []).filter((asset) => asset.id === version?.assetId));
        }
        setSingleOutputState(outputState);
        if (setSingleJobTerminalState(detail)) return;
        document.querySelector("#singleCanvasStatus").textContent = GenerationLifecycle.singleJobProgressCopy(detail.job);
      }
    });
    singleSubmissionRegistry.set(clientSubmissionId, polling);
    const completed = await polling.catch((error) => {
      if (error.name === "AbortError") return undefined;
      throw error;
    }).finally(() => singleSubmissionRegistry.delete(clientSubmissionId));
    if (!completed || workspaceToken !== singleWorkspaceRuntime.openToken) return;
    document.querySelector("#singleCancelGeneration").hidden = true;
    singleWorkspaceRuntime.generation = { task, ...completed };
    const completedOutputState = window.FrameSingleOutputState.stateForJob(completed);
    singleWorkspaceRuntime.generated = completedOutputState === "result";
    if (completedOutputState === "result") {
      const version = currentSingleVersion();
      renderSingleGeneratedImage((completed.assets || []).filter((asset) => asset.id === version?.assetId));
    }
    setSingleOutputState(completedOutputState);
    if (completedOutputState !== "result") {
      if (!setSingleJobTerminalState(completed)) {
        setSingleEmptyTerminalState("生成任务未返回可用图片");
      }
      generateButton.disabled = false;
      generateButton.innerHTML = "\u751f\u6210\u5f53\u524d\u5355\u5f20 <b>AI</b>";
      return;
    }
    document.querySelector("#singleVersion").textContent = "原版 V1 · 单张方案";
    const version = currentSingleVersion();
    const fidelityVerificationPaused = singleWorkspaceRuntime.generation?.fidelityVerificationEnabled === false;
    const fidelityAccepted = GenerationLifecycle.fidelityAcceptedForVersion(version, singleWorkspaceRuntime.generation?.fidelityVerificationEnabled);
    const fidelitySkipped = version?.verificationStatus === "not_required" && fidelityVerificationPaused;
    const fidelityReenabled = version?.verificationStatus === "not_required" && !fidelityVerificationPaused;
    document.querySelector("#singleCanvasStatus").textContent = fidelitySkipped
      ? "V1 已生成 · 自动保真已暂停"
      : fidelityReenabled ? "V1 已生成 · 自动保真已重新开启" : fidelityAccepted ? "V1 已生成 · 保真通过" : "V1 已生成 · 等待人工保真复核";
    document.querySelector("#singleAssistantTitle").textContent = fidelitySkipped
      ? "单张图已生成"
      : fidelityReenabled ? "当前版本暂不可保存" : fidelityAccepted ? "单张图已通过产品保真检查" : "单张图需要人工保真复核";
    document.querySelector("#singleAssistantText").textContent = fidelitySkipped
      ? "当前单张已自动保存；自动保真校验已暂停，请人工检查商品、包装文字和 SKU。"
      : fidelityReenabled ? "自动保真校验已重新开启，请重新生成并完成校验后再保存。" : fidelityAccepted ? "当前单张已自动保存；仍建议人工检查包装文字和 SKU。" : "当前结果已自动保存，请查看保真报告；存在不一致时，可修改提示词后重新生成。";
    document.querySelector("#singleFidelityReport").hidden = !version?.verificationReportId;
    document.querySelector(".single-creator-shell").classList.add("revision-open");
    document.querySelector("#singleResultMeta").hidden = false;
    document.querySelector("#singleRevisionPrompt").disabled = false;
    document.querySelector("#applySingleRevision").disabled = false;
    updateSingleSaveButton();
    generateButton.disabled = false;
    generateButton.innerHTML = "\u91cd\u65b0\u751f\u6210\u5f53\u524d\u5355\u5f20 <b>OK</b>";
    setSingleFeedback("\u751f\u6210\u6210\u529f\uff1a\u5f53\u524d\u7ed3\u679c\u5df2\u81ea\u52a8\u8fdb\u5165\u4fdd\u5b58\u5386\u53f2\u3002");
  } catch (error) {
    if (workspaceToken !== singleWorkspaceRuntime.openToken) return;
    document.querySelector("#singleCancelGeneration").hidden = true;
    setSingleEmptyTerminalState(`生成失败：${error.message}`, "单张图生成失败");
    generateButton.disabled = false;
    generateButton.innerHTML = "\u751f\u6210\u5f53\u524d\u5355\u5f20 <b>AI</b>";
  }
}

async function cancelSingleGeneration() {
  const taskId = singleWorkspaceRuntime.generation?.task?.id;
  if (!taskId) return;
  const cancelButton = document.querySelector("#singleCancelGeneration");
  cancelButton.disabled = true;
  cancelButton.textContent = "正在取消…";
  try {
    await apiRequest(`/api/tasks/${encodeURIComponent(taskId)}/generation-cancellation`, { method: "POST" });
    singleWorkspaceRuntime.pollController?.abort();
    document.querySelector("#singleCanvasStatus").textContent = "已取消生成";
    setSingleFeedback("已停止等待当前生成；已提交到上游的图片仍可能完成并保留到历史。");
    const generateButton = document.querySelector("#generateSingle");
    generateButton.disabled = false;
    generateButton.innerHTML = "重新生成当前单张 <b>◇</b>";
    cancelButton.hidden = true;
  } catch (error) {
    setSingleFeedback(`取消生成失败：${error.message}`);
  } finally {
    cancelButton.disabled = false;
    cancelButton.textContent = "取消生成";
  }
}

document.querySelector("#generateSingle").addEventListener("click", generateSingle);

async function resumeTimedOutSingle() {
  if (activeGenerationReadOnly) return;
  const recoveryButton = document.querySelector("#singleResumeUpstream");
  const target = {
    jobId: recoveryButton.dataset.jobId,
    slotId: recoveryButton.dataset.slotId
  };
  const recoveryDetail = singleWorkspaceRuntime.generation;
  const task = recoveryDetail?.task;
  if (!task?.id || !target.jobId || !target.slotId) return;
  const workspaceToken = singleWorkspaceRuntime.openToken;
  const isCurrent = () => workspaceToken === singleWorkspaceRuntime.openToken
    && singleWorkspaceRuntime.generation?.task?.id === task.id;
  recoveryButton.disabled = true;
  recoveryButton.textContent = "正在查询原任务…";
  setSingleOutputState("loading");
  document.querySelector("#singleCanvasStatus").textContent = "正在继续查询原 APIMart 任务";
  setSingleFeedback("继续查询原任务，不会重新提交或重复计费。");
  singleWorkspaceRuntime.pollController?.abort();
  singleWorkspaceRuntime.pollController = new AbortController();
  try {
    const completed = await resumeSingleAcceptedGeneration({
      target,
      isCurrent,
      retrySlot: ({ jobId, slotId }) => apiRequest(`/api/generation-jobs/${jobId}/slots/${slotId}/retry`, { method: "POST" }),
      pollJob: ({ jobId, onUpdate }) => GenerationLifecycle.pollJob({
        jobId,
        fetchJob: loadBackendGeneration,
        intervalMs: 1000,
        signal: singleWorkspaceRuntime.pollController.signal,
        onUpdate
      }),
      onUpdate: (detail) => {
        singleWorkspaceRuntime.generation = { task, ...detail };
        document.querySelector("#singleCanvasStatus").textContent = GenerationLifecycle.singleJobProgressCopy(detail.job);
      }
    });
    if (!completed || !isCurrent()) return;
    await openTask(task.id, { detail: { task, ...completed } });
    Promise.resolve(generationWorkspaceTaskList?.refresh?.()).catch(() => {});
  } catch (error) {
    if (!isCurrent() || error.name === "AbortError") return;
    setSingleJobTerminalState(recoveryDetail);
    setSingleFeedback(`继续查询失败：${error.message}`);
  } finally {
    if (isCurrent()) {
      recoveryButton.disabled = false;
      recoveryButton.textContent = "继续查询原任务（不重复提交）";
    }
  }
}

document.querySelector("#singleResumeUpstream").addEventListener("click", resumeTimedOutSingle);
document.querySelector("#singleCancelGeneration").addEventListener("click", cancelSingleGeneration);

document.querySelector("#singlePrompt").addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
    event.preventDefault();
    generateSingle();
  }
});

document.querySelectorAll("[data-revision-target]").forEach((button) => {
  button.addEventListener("click", () => {
    if (!singleWorkspaceRuntime.generated) {
      setSingleFeedback("\u8bf7\u5148\u751f\u6210\u5f53\u524d\u5355\u5f20\uff0c\u518d\u9009\u62e9\u9700\u8981\u4fee\u6539\u7684\u4f4d\u7f6e\u3002");
      return;
    }
    const target = button.dataset.revisionTarget;
    if (singleWorkspaceRuntime.selectedTargets.has(target)) {
      singleWorkspaceRuntime.selectedTargets.delete(target);
      button.classList.remove("active");
    } else {
      singleWorkspaceRuntime.selectedTargets.add(target);
      button.classList.add("active");
    }
  });
});

document.querySelector("#applySingleRevision").addEventListener("click", async () => {
  if (activeGenerationReadOnly) return;
  const revision = document.querySelector("#singleRevisionPrompt").value.trim();
  const button = document.querySelector("#applySingleRevision");
  if (!singleWorkspaceRuntime.generated) return;
  if (!singleWorkspaceRuntime.selectedTargets.size) {
    setSingleFeedback("\u8bf7\u5148\u9009\u62e9\u4fee\u6539\u8303\u56f4\u3002");
    return;
  }
  if (!revision) {
    setSingleFeedback("\u8bf7\u8bf4\u660e\u5177\u4f53\u54ea\u91cc\u4e0d\u5408\u9002\u3002");
    document.querySelector("#singleRevisionPrompt").focus();
    return;
  }

  const revisionTargets = [...singleWorkspaceRuntime.selectedTargets];
  const originalVersion = currentSingleVersion();
  if (!originalVersion) {
    setSingleFeedback("当前图片缺少可编辑版本，请重新打开任务后再试。");
    return;
  }
  const workspaceToken = singleWorkspaceRuntime.openToken;
  button.disabled = true;
  button.textContent = "正在生成新版本";
  try {
    const batch = await apiRequest("/api/revision-batches", {
      method: "POST",
      body: { versionIds: [originalVersion.id], instruction: revision, targetScopes: revisionTargetScopes(revisionTargets) }
    });
    if (workspaceToken !== singleWorkspaceRuntime.openToken) return;
    singleWorkspaceRuntime.pollController?.abort();
    singleWorkspaceRuntime.pollController = new AbortController();
    const detail = await GenerationLifecycle.pollJob({
      jobId: batch.jobs[0].id,
      fetchJob: loadBackendGeneration,
      intervalMs: 700,
      signal: singleWorkspaceRuntime.pollController.signal,
      onUpdate: ({ job }) => {
        if (workspaceToken !== singleWorkspaceRuntime.openToken) return;
        document.querySelector("#singleCanvasStatus").textContent = GenerationLifecycle.singleJobProgressCopy(job);
      }
    });
    if (!detail || workspaceToken !== singleWorkspaceRuntime.openToken) return;
    if (detail.job.status !== "succeeded") throw new Error("新版本生成失败");
    singleWorkspaceRuntime.generation = { ...singleWorkspaceRuntime.generation, ...detail };
    renderSingleGeneratedImage(detail.assets);
    const newVersion = detail.versions[0];
    document.querySelector("#singleVersion").textContent = `新版本 V${newVersion.versionNumber}`;
    document.querySelector("#singleCanvasStatus").textContent = `新版本 V${newVersion.versionNumber} 已生成 · 原版已保留`;
    document.querySelector("#singleAssistantMessage").hidden = false;
    document.querySelector("#singleAssistantTitle").textContent = "新版本已生成，尚未保存";
    document.querySelector("#singleAssistantText").textContent = "确认使用这个版本后，请点击“保存当前单张”。";
    updateSingleSaveButton();
    setSingleFeedback(`新版本 V${newVersion.versionNumber} 已生成，原版未被覆盖。`);
  } catch (error) {
    if (error.name === "AbortError" || workspaceToken !== singleWorkspaceRuntime.openToken) return;
    setSingleFeedback(`修改失败：${error.message}`);
  } finally {
    if (workspaceToken !== singleWorkspaceRuntime.openToken) return;
    button.disabled = false;
    button.textContent = "继续修改当前图片";
  }
  return;
  const targets = revisionTargets.join("\u3001");
  const parentVersion = latestVersionForWorkflow("single");
  const nextVersionNumber = (parentVersion?.versionNumber || 1) + 1;
  const nextVersionLabel = `V${nextVersionNumber}`;
  button.disabled = true;
  button.textContent = "\u6b63\u5728\u4fee\u6539";
  document.querySelector("#singleCanvasStatus").textContent = `\u6b63\u5728\u4fee\u6539\uff1a${targets}`;

  window.setTimeout(() => {
    document.querySelector("#singleGeneratedArt").classList.add("revised");
    document.querySelector("#singleVersion").textContent = `${nextVersionLabel} \u00b7 \u5df2\u5b9a\u5411\u4fee\u6539`;
    document.querySelector("#singleResultMeta").querySelector("b").textContent = nextVersionLabel;
    document.querySelector("#singleCanvasStatus").textContent = `${nextVersionLabel} \u5df2\u751f\u6210 \u00b7 \u4fdd\u7559\u5386\u53f2\u7248\u672c`;
    document.querySelector("#singleAssistantTitle").textContent = "\u5b9a\u5411\u4fee\u6539\u5df2\u5b8c\u6210";
    document.querySelector("#singleAssistantText").textContent = `\u5df2\u4fee\u6539\uff1a${targets}\u3002${revision}\u3002V1 \u5df2\u4fdd\u7559\uff0c\u53ef\u5728\u751f\u6210\u5386\u53f2\u4e2d\u67e5\u770b\u3002`;
    setSingleFeedback(`${nextVersionLabel} \u5df2\u751f\u6210\uff0c\u4ec5\u8c03\u6574 ${targets}\uff0c\u539f V1 \u672a\u88ab\u8986\u76d6\u3002`);
    addHistoryRecords([{
      mode: "revision",
      sourceMode: "single",
      previewType: "single",
      version: nextVersionLabel,
      title: `${document.querySelector("#singleProduct").value.trim() || "\u672a\u547d\u540d\u4ea7\u54c1"} \u00b7 ${targets}\u4fee\u6539`,
      prompt: revision,
      parentVersionId: parentVersion?.id,
      revisionInstruction: revision,
      targetScopes: revisionTargetScopes(revisionTargets)
    }]);
    button.disabled = false;
    button.textContent = "继续修改当前图片";
  }, 700);
});

document.querySelector("#approveSingle").addEventListener("click", async () => {
  if (activeGenerationReadOnly) return;
  const button = document.querySelector("#approveSingle");
  const version = currentSingleVersion();
  if (!version) return setSingleFeedback("当前没有可保存的版本。");
  const workspaceToken = singleWorkspaceRuntime.openToken;
  button.disabled = true;
  button.textContent = "正在保存…";
  let savedVersion;
  try {
    const result = await apiRequest(`/api/versions/${version.id}/selection`, { method: "PATCH", body: { isSelected: true } });
    if (workspaceToken !== singleWorkspaceRuntime.openToken) return;
    savedVersion = result.version;
  } catch (error) {
    if (workspaceToken !== singleWorkspaceRuntime.openToken) return;
    updateSingleSaveButton();
    return setSingleFeedback(`保存失败：${error.message}`);
  }
  singleWorkspaceRuntime.generation.versions = singleWorkspaceRuntime.generation.versions.map((item) => item.id === version.id ? savedVersion : item);
  updateSingleSaveButton();
  document.querySelector("#singleCanvasStatus").textContent = "当前单张已保存 · 可在保存历史查看";
  document.querySelector("#singleAssistantTitle").textContent = "当前单张已保存";
  document.querySelector("#singleAssistantText").textContent = "这张图片已经进入保存历史。";
  setSingleFeedback("保存成功：当前单张已进入保存历史。");
});

function collectFormData() {
  return {
    product: document.querySelector("#product").value.trim(),
    platform: "TEMU",
    types: [...document.querySelectorAll(".choice.active")].map((button) => button.dataset.value),
    sellingPoint: document.querySelector("#sellingPoint").value.trim(),
    audience: document.querySelector("#audience").value.trim(),
    style: document.querySelector("#style").value,
    constraints: [...document.querySelectorAll(".check-grid input:checked")].map((item) => item.value)
  };
}

function classify(data) {
  const hasExactConstraint = data.constraints.includes("产品角度");
  if (selectedLayout === "exact" || hasExactConstraint) return workflowDefinitions.method3;
  if (selectedLayout === "reference" || hasReferenceFile) return workflowDefinitions.method2;
  return workflowDefinitions.method1;
}

function getMissingItems(data) {
  const missing = [];
  if (!hasReferenceFile) missing.push("\u4ea7\u54c1\u767d\u5e95\u56fe / \u53c2\u8003\u56fe");
  if (!data.audience) missing.push("\u76ee\u6807\u4eba\u7fa4");
  if (!data.sellingPoint) missing.push("\u4e3b\u5356\u70b9\u6587\u6848");
  missing.push("\u6700\u7ec8\u56fe\u7247\u5c3a\u5bf8");
  return missing.slice(0, 3);
}

function workflowPromptInstruction(result) {
  if (result.number === "01") {
    return "\u751f\u6210\u4e00\u5957\u98ce\u683c\u7edf\u4e00\u4f46\u6784\u56fe\u6709\u53d8\u5316\u7684\u7535\u5546\u56fe\u7247\u3002";
  }
  if (result.number === "02") {
    return "AI \u53ea\u751f\u6210\u80cc\u666f\u3001\u6a21\u7279\u6216\u5c40\u90e8\u8f85\u52a9\u7d20\u6750\u3002";
  }
  return "\u4e25\u683c\u9075\u5b88\u53c2\u8003\u7248\u5f0f\uff0cAI \u4ec5\u63d0\u4f9b\u8f85\u52a9\u7d20\u6750\u3002";
}

function buildModelPrompt(data, result) {
  const constraints = data.constraints.length
    ? data.constraints.join("\u3001")
    : "\u4ea7\u54c1\u5916\u5f62\u3001\u989c\u8272\u3001Logo \u4e0e\u5305\u88c5\u6587\u5b57";

  return [
    "\u3010\u89d2\u8272\u3011",
    `\u4f60\u662f\u4e00\u540d\u64c5\u957f ${data.platform} \u7535\u5546\u89c6\u89c9\u7684\u5546\u4e1a\u8bbe\u8ba1\u5e08\u3002`,
    "",
    "\u3010\u8bbe\u8ba1\u4efb\u52a1\u3011",
    `\u4e3a\u201c${data.product}\u201d\u8bbe\u8ba1 ${data.types.join("\u3001") || "\u7535\u5546\u56fe\u7247"}\u3002`,
    `\u6838\u5fc3\u5356\u70b9\uff1a${data.sellingPoint || "\u5f85\u8865\u5145"}`,
    `\u76ee\u6807\u4eba\u7fa4\uff1a${data.audience || "\u5f85\u8865\u5145"}`,
    `\u89c6\u89c9\u65b9\u5411\uff1a${data.style}`,
    "",
    "\u3010\u5236\u4f5c\u7b56\u7565\u3011",
    workflowPromptInstruction(result),
    "\u753b\u9762\u9700\u8981\u6709\u6e05\u6670\u89c6\u89c9\u7126\u70b9\u3001\u8db3\u591f\u5546\u54c1\u5c55\u793a\u7a7a\u95f4\u548c\u53ef\u653e\u7f6e\u6587\u6848\u7684\u7559\u767d\u3002",
    "",
    "\u3010\u4ea7\u54c1\u4fdd\u771f\u7ea6\u675f\u3011",
    `\u5fc5\u987b\u4fdd\u6301\uff1a${constraints}\u3002`,
    "\u4e0d\u5f97\u6539\u53d8\u4ea7\u54c1\u6bd4\u4f8b\u3001\u5305\u88c5\u7ed3\u6784\u3001SKU \u8272\u53f7\u548c\u771f\u5b9e\u6750\u8d28\u3002",
    "",
    "\u3010\u53c2\u8003\u56fe\u3011",
    hasReferenceFile
      ? "\u5df2\u63d0\u4f9b\u53c2\u8003\u56fe\uff1a\u63d0\u53d6\u6784\u56fe\u548c\u6c1b\u56f4\uff0c\u4e0d\u590d\u5236\u54c1\u724c\u5143\u7d20\u3002"
      : "\u672a\u63d0\u4f9b\u53c2\u8003\u56fe\uff1a\u7ed9\u51fa\u7a33\u5b9a\u53ef\u6267\u884c\u7684\u901a\u7528\u7535\u5546\u6784\u56fe\u3002",
    "",
    "\u3010\u8d1f\u9762\u63d0\u793a\u8bcd\u3011",
    "\u4ea7\u54c1\u53d8\u5f62\uff0c\u6bd4\u4f8b\u9519\u8bef\uff0cLogo \u9519\u8bef\uff0c\u5305\u88c5\u6587\u5b57\u4e71\u7801\uff0c\u4f4e\u6e05\u6670\u5ea6\uff0c\u6742\u4e71\u80cc\u666f\u3002"
  ].join("\n");
}

function buildDesignerBrief(data, result) {
  const missing = getMissingItems(data);
  return [
    "\u3010\u5236\u4f5c\u7ed3\u8bba\u3011",
    `\u63a8\u8350\u6d41\u7a0b\uff1a\u65b9\u5f0f ${result.number} \u00b7 ${result.name}`,
    `\u5224\u65ad\u539f\u56e0\uff1a${result.reason}`,
    `\u9884\u8ba1\u8017\u65f6\uff1a${result.time}\uff1b\u8fd4\u4fee\u98ce\u9669\uff1a${result.risk}\uff1b\u4eba\u5de5\u53c2\u4e0e\uff1a${result.human}\u3002`,
    "",
    "\u3010\u7f8e\u5de5\u6267\u884c\u539f\u5219\u3011",
    workflowPromptInstruction(result),
    `\u91cd\u70b9\u8868\u8fbe\uff1a${data.sellingPoint || "\u5f85\u8865\u5145"}`,
    `\u76ee\u6807\u89c6\u89c9\uff1a${data.style}\uff0c\u9762\u5411 ${data.audience || "\u5f85\u8865\u5145\u4eba\u7fa4"}\u3002`,
    "",
    "\u3010\u5236\u4f5c\u6b65\u9aa4\u3011",
    ...result.steps.map(([title, description], index) => `${index + 1}. ${title}\uff1a${description}`),
    "",
    "\u3010\u4ea4\u4ed8\u524d\u68c0\u67e5\u3011",
    `1. \u6838\u5bf9 ${data.constraints.join("\u3001") || "\u4ea7\u54c1\u5916\u5f62\u3001\u989c\u8272\u3001Logo \u548c\u5305\u88c5\u6587\u5b57"}\u3002`,
    `2. \u68c0\u67e5\u753b\u9762\u5c3a\u5bf8\u4e0e ${data.platform} \u5e73\u53f0\u89c4\u8303\u3002`,
    "3. \u4fdd\u5b58 V1 \u7248\u672c\u5e76\u8bb0\u5f55\u8fd4\u4fee\u539f\u56e0\uff0c\u4e0d\u8986\u76d6\u539f\u59cb\u4ea7\u54c1\u56fe\u3002",
    "",
    "\u3010\u5f53\u524d\u9700\u8981\u8865\u5145\u3011",
    ...missing.map((item, index) => `${index + 1}. ${item}`)
  ].join("\n");
}

function renderPrompt() {
  if (!currentData || !currentResult) return;
  const output = currentPromptTab === "model"
    ? buildModelPrompt(currentData, currentResult)
    : buildDesignerBrief(currentData, currentResult);
  const textarea = document.querySelector("#promptOutput");
  textarea.value = output;
  document.querySelector("#promptModeLabel").textContent =
    currentPromptTab === "model" ? "IMAGE MODEL PROMPT" : "DESIGNER PRODUCTION BRIEF";
  document.querySelector("#promptCharCount").textContent = `${output.length} 字`;
}

function renderResult(data, result) {
  currentResult = result;
  currentData = data;
  document.querySelector("#resultNumber").textContent = result.number;
  document.querySelector("#resultName").textContent = result.name;
  document.querySelector("#resultReason").textContent = result.reason;
  document.querySelector("#confidenceValue").textContent = result.confidence;
  document.querySelector("#estimatedTime").textContent = result.time;
  document.querySelector("#riskLevel").textContent = result.risk;
  document.querySelector("#humanLevel").textContent = result.human;

  document.querySelector("#summaryProduct").textContent = data.product;
  document.querySelector("#summaryPlatform").textContent = data.platform;
  document.querySelector("#summaryTypes").textContent = data.types.join("\u3001") || "\u672a\u9009\u62e9";
  document.querySelector("#summaryAudience").textContent = data.audience || "\u5f85\u8865\u5145";
  document.querySelector("#summaryStyle").textContent = data.style;

  document.querySelector("#missingList").innerHTML = getMissingItems(data)
    .map((item) => `<li>${item}</li>`)
    .join("");

  document.querySelector("#workflowList").innerHTML = result.steps
    .map(([title, description]) => `<li><b>${title}</b><span>${description}</span></li>`)
    .join("");

  const taskProduct = document.querySelector("#taskProduct");
  const taskWorkflow = document.querySelector("#taskWorkflow");
  if (taskProduct) taskProduct.textContent = data.product;
  if (taskWorkflow) {
    taskWorkflow.textContent = `\u65b9\u5f0f${["\u4e00", "\u4e8c", "\u4e09"][Number(result.number) - 1]} \u00b7 ${result.name}`;
  }
  document.querySelector("#reviewProduct").textContent = data.product;
  renderPrompt();
}

document.querySelector("#requestForm").addEventListener("submit", (event) => {
  event.preventDefault();
  const data = collectFormData();
  if (!data.types.length) {
    alert("\u8bf7\u81f3\u5c11\u9009\u62e9\u4e00\u79cd\u56fe\u7247\u7c7b\u578b\u3002");
    return;
  }
  renderResult(data, classify(data));
  showView("result");
});

document.querySelector("#confirmWorkflow").addEventListener("click", () => {
  if (!currentResult) {
    const data = collectFormData();
    renderResult(data, classify(data));
  }
  showView("workspace");
});

document.querySelectorAll("[data-prompt-tab]").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelectorAll("[data-prompt-tab]").forEach((item) => item.classList.remove("active"));
    button.classList.add("active");
    currentPromptTab = button.dataset.promptTab;
    renderPrompt();
    document.querySelector("#promptStatus").textContent = "";
  });
});

document.querySelector("#promptOutput").addEventListener("input", (event) => {
  document.querySelector("#promptCharCount").textContent = `${event.target.value.length} 字`;
});

document.querySelector("#regeneratePrompt").addEventListener("click", () => {
  renderPrompt();
  document.querySelector("#promptStatus").textContent = "\u5df2\u6309\u5f53\u524d\u9700\u6c42\u91cd\u65b0\u751f\u6210";
});

document.querySelector("#copyPrompt").addEventListener("click", async () => {
  const textarea = document.querySelector("#promptOutput");
  try {
    await navigator.clipboard.writeText(textarea.value);
  } catch {
    textarea.select();
    document.execCommand("copy");
    textarea.setSelectionRange(0, 0);
  }
  document.querySelector("#promptStatus").textContent = "已复制，可粘贴到生图工具";
});

document.querySelectorAll("[data-prompt-feedback]").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelectorAll("[data-prompt-feedback]").forEach((item) => item.classList.remove("active"));
    button.classList.add("active");
    document.querySelector("#promptStatus").textContent =
      `已记录反馈：${button.dataset.promptFeedback}（演示数据）`;
  });
});

function mapReviewDecision(decision) {
  if (decision === "通过" || decision === "approve") return "approve";
  if (decision === "重做" || decision === "redo") return "redo";
  return "minor_revision";
}

function addReviewRecord(decision, note) {
  const data = loadWorkflowData();
  const latestVersion = data.versions[0];
  if (!latestVersion) return;
  const review = {
    id: createId("review"),
    taskId: latestVersion.taskId,
    versionId: latestVersion.id,
    decision: mapReviewDecision(decision),
    checks: [
      { key: "product_shape", passed: true },
      { key: "product_color", passed: true },
      { key: "logo_text", passed: mapReviewDecision(decision) !== "redo" },
      { key: "platform_compliance", passed: mapReviewDecision(decision) === "approve" },
      { key: "layout_quality", passed: mapReviewDecision(decision) !== "redo" }
    ],
    note,
    reviewerId: "local-reviewer",
    createdAt: new Date().toISOString()
  };
  latestVersion.status = review.decision === "approve" ? "approved" : "revision_needed";
  const task = data.tasks.find((item) => item.id === latestVersion.taskId);
  if (task) {
    task.status = review.decision === "approve" ? "approved" : "revision_needed";
    task.updatedAt = review.createdAt;
  }
  data.reviews.unshift(review);
  persistWorkflowData(data);
}

document.querySelectorAll("[data-decision]").forEach((button) => {
  button.addEventListener("click", () => {
    const decision = button.dataset.decision;
    const note = document.querySelector("#reviewNote").value.trim();
    const message = document.querySelector("#decisionMessage");
    addReviewRecord(decision, note);
    message.textContent = note
      ? `\u5df2\u6807\u8bb0\u4e3a\u201c${decision}\u201d\uff0c\u5ba1\u6838\u5907\u6ce8\u5df2\u52a0\u5165\u7248\u672c\u8bb0\u5f55\u3002`
      : `\u5df2\u6807\u8bb0\u4e3a\u201c${decision}\u201d\uff0c\u5ba1\u6838\u8bb0\u5f55\u5df2\u4fdd\u5b58\u5230\u5f53\u524d\u6d4f\u89c8\u5668\u3002`;
    message.classList.add("show");
  });
});

function selectedImageModelConfig(selectId, pipelineVersion) {
  return imageModelSelection?.resolveModelConfig(document.getElementById(selectId), pipelineVersion)
    || { provider: "apimart", model: "gpt-image-2.5-flare" };
}

function showImageModelFeedback(message) {
  const notice = document.querySelector("#methodNotice");
  if (!notice) return;
  notice.textContent = message;
  notice.classList.add("show");
}

function mountImageModelControls() {
  imageModelSelection.mountProviderSelector(document.querySelector("#imageProviderSelect"));
  const defaultSelector = document.querySelector("#imageModelDefaultSelect");
  const selectors = [
    [defaultSelector, { includeFollowDefault: false, useDefaultModel: true }],
    [document.querySelector("#singleImageModelSelect"), {}],
    [document.querySelector("#skuImageModelSelect"), {}],
    [document.querySelector("#temuImageModelSelect"), {}]
  ];
  const render = () => selectors.forEach(([select, options]) => imageModelSelection.mountSelector(select, options));
  const syncSingleTransparentBackground = () => {
    const select = document.querySelector("#singleImageModelSelect");
    const input = document.querySelector("#singleTransparentBackground");
    if (!input || !imageModelSelection) return;
    const modelId = imageModelSelection.resolveModelId(select);
    const supported = imageModelSelection.supportsTransparentBackground(modelId);
    input.disabled = !supported;
    input.title = supported ? "" : "当前模型不支持透明背景，请切换到 GPT Image";
    if (!supported) input.checked = false;
  };
  render();
  syncSingleTransparentBackground();
  document.querySelector("#singleImageModelSelect")?.addEventListener("change", syncSingleTransparentBackground);
  imageModelSelection.subscribe(syncSingleTransparentBackground);
  defaultSelector?.addEventListener("change", async () => {
    const prior = imageModelSelection.getDefaultModelId();
    try {
      await imageModelSelection.setDefaultModelId(defaultSelector.value);
    } catch (error) {
      defaultSelector.value = prior;
      showImageModelFeedback(error.message || "默认图片模型保存失败");
    }
  });
}

if (window.FrameImageModelSelection?.create) {
  imageModelSelection = window.FrameImageModelSelection.create({
    request: apiRequest,
    getCurrentUser: () => currentUser,
    storage: localStorage
  });
  mountImageModelControls();
  imageModelSelection.load().catch((error) => console.error("[image-model-selection]", error));
}

renderResult(collectFormData(), workflowDefinitions.method2);
initAuthControls();
initProductCardChooser();
initProductLibrary();
window.FramePromptOptimizationWorkspace?.mount({ request: apiRequest, imageModelSelection });
window.FrameSkuImageWorkspace?.mount({
  request: apiRequest,
  pollJob: GenerationLifecycle.pollJob,
  imageModelSelection,
  onTaskCreated: () => generationWorkspaceTaskList?.refresh?.(),
  onSubmissionAccepted: () => generationWorkspaceTaskList?.refresh?.()
});
productStandardizationAvailability.initialize();

const requestedView = new URLSearchParams(window.location.search).get("view");
showView(requestedView && views[requestedView] ? requestedView : "request");
}
