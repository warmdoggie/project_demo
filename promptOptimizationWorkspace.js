function createPromptOptimizationWorkspaceState(initial = {}) {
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
      productName: String(source.productName || ""),
      suiteSlotDrafts: Array.isArray(source.suiteSlotDrafts)
        ? source.suiteSlotDrafts.map((slot) => ({ ...slot }))
        : [],
      selectedAssets: Array.isArray(source.selectedAssets) ? [...source.selectedAssets] : [],
      attachments: Array.isArray(source.attachments) ? [...source.attachments] : []
    };
  }

  function capture() {
    return {
      ...value,
      suiteSlotDrafts: value.suiteSlotDrafts.map((slot) => ({ ...slot })),
      selectedAssets: [...value.selectedAssets],
      attachments: [...value.attachments]
    };
  }

  restore(initial);
  return { capture, restore };
}

function routePromptWorkspaceWheel(event, scrollColumn) {
  if (!event || !scrollColumn || !Number.isFinite(event.deltaY) || event.deltaY === 0) return false;
  if (scrollColumn.contains(event.target)) return false;

  const currentScrollTop = scrollColumn.scrollTop;
  const maxScrollTop = Math.max(0, scrollColumn.scrollHeight - scrollColumn.clientHeight);
  const nextScrollTop = Math.min(maxScrollTop, Math.max(0, currentScrollTop + event.deltaY));
  if (nextScrollTop === currentScrollTop) return false;

  scrollColumn.scrollTop = nextScrollTop;
  event.preventDefault();
  return true;
}

if (typeof module === "object" && module.exports) {
  module.exports = { createPromptOptimizationWorkspaceState, routePromptWorkspaceWheel };
}

if (typeof document !== "undefined") (function definePromptOptimizationWorkspace(global) {
  function mount({ request, imageModelSelection } = {}) {
  if (typeof request !== "function") throw new TypeError("Prompt optimization request is required");
  const root = document.querySelector("#promptOptimizationView");
  if (!root) return null;
  const apiRequest = request;
  const selectedModelConfig = (pipelineVersion = selectedPipelineVersion()) => (
    imageModelSelection?.resolveModelConfig(document.querySelector("#temuImageModelSelect"), pipelineVersion)
    || { provider: "apimart", model: "gemini-3-pro-image-preview-official" }
  );
  const unifiedWorkspace = root.querySelector(".temu-unified-workspace");
  const workspaceScrollColumn = root.querySelector(".temu-stage-column");

  const state = {
    plan: null,
    items: [],
    jobs: [],
    versions: [],
    task: null,
    standardAssets: [],
    styleAssets: [],
    activity: {},
    readOnly: false,
    foreignTask: false,
    copying: false,
    copyRequestId: "",
    analysisReviewExpanded: false
  };
  const localFilesByInput = new Map([
    ["temuProductIdentityFiles", []],
    ["temuCreativeReferenceFiles", []]
  ]);
  const localPreviewUrlsByInput = new Map([
    ["temuProductIdentityFiles", []],
    ["temuCreativeReferenceFiles", []]
  ]);
  let activeWorkspaceState = createPromptOptimizationWorkspaceState();
  let activeLocalDraftId = null;
  let workspaceEpoch = 0;
  const workspaceFieldIds = [
    "temuProductName", "temuBrand", "temuDimensions", "temuPackageText", "temuSkus",
    "temuClaims", "temuUsageAdvice", "temuModelProfile", "temuVisualStyle",
    "temuPromptPipelineVersion", "temuSuiteRatio", "temuCreativeInputMode", "temuCreativeDirection",
    "temuSuiteTemplateId", "temuSuiteTemplateMarket", "temuSuiteTemplateImageCount",
    "temuSuiteTemplateShadeCount", "temuSuiteTemplateCustomDetails", "temuSuiteTemplateDraft"
  ];
  const inputHistory = global.FrameInputHistory?.mountInputHistories(root, {
    fieldIds: [
      "temuProductName", "temuBrand", "temuDimensions", "temuPackageText", "temuSkus",
      "temuClaims", "temuUsageAdvice", "temuModelProfile", "temuVisualStyle"
    ],
    storage: global.FrameInputHistory.safeBrowserStorage(global),
    getIdentityKey: () => global.FrameWorkspaceAccess?.getIdentityKey?.() || "guest"
  });
  const readOnlyControlIds = [
    "temuCreatePlan", "temuApproveAnalysis", "temuGenerateSuite",
    "temuReturnToAnalysis",
    "temuAddSuiteSlot", "temuProductIdentityFiles", "temuCreativeReferenceFiles", "temuPromptPipelineVersion", "temuSuiteRatio", "temuCreativeDirection",
    "temuCreativeInputMode", "temuSuiteTemplateId", "temuSuiteTemplateMarket", "temuSuiteTemplateImageCount",
    "temuSuiteTemplateShadeCount", "temuSuiteTemplateCustomDetails", "temuSuiteTemplateDraft", "temuApplySuiteTemplate",
    "temuReplanDirection", "temuReplanCreative", "temuProductObservationsInput", "temuStyleObservationsInput"
  ];
  let activeRender = Promise.resolve();
  let renderSequence = 0;
  let replanDirectionSnapshotKey = "";
  const renderTokensByKey = new Map();
  const restoredPreparationRefreshTimers = new Map();
  const restoredPreparationRefreshVersions = new Map();
  const RESTORED_PREPARATION_REFRESH_MS = 2000;
  const suiteStore = global.FrameSuiteWorkspaceState.createSuiteWorkspaceStore({
    onActiveChange(snapshot) {
      const renderToken = ++renderSequence;
      renderTokensByKey.set(snapshot.key, renderToken);
      activeRender = Promise.resolve(renderActiveSnapshot(snapshot, renderToken));
    }
  });

  function beginSuiteOperation() {
    const key = suiteStore.getActiveKey();
    const snapshot = suiteStore.get(key);
    if (!key || !snapshot) throw new Error("No active suite workspace");
    return {
      key,
      workspaceRef: snapshot.workspaceRef,
      promoteDraft: global.FrameGenerationWorkspace?.capturePromotionHandle?.()
    };
  }

  function operationSnapshot(operation) {
    return suiteStore.get(operation.key);
  }

  function updateSuiteOperation(operation, updater) {
    return suiteStore.update(operation.key, (snapshot) => updater(
      suiteStore.getActiveKey() === operation.key ? captureActiveEditableState(snapshot) : snapshot
    ));
  }

  function captureActiveEditableState(snapshot) {
    const promptDrafts = new Map(
      [...document.querySelectorAll("[data-temu-item-id]")]
        .map(capturePromptCard)
        .map((draft) => [draft.itemId, draft])
    );
    return {
      ...snapshot,
      formValues: rawWorkspaceFormValues(),
      suiteSlotDrafts: rawSuiteSlotDrafts(),
      stage: root.dataset.temuStage || snapshot.stage,
      items: (snapshot.items || []).map((item) => {
        const draft = promptDrafts.get(item.id);
        return draft ? { ...item, chinesePrompt: draft.chinesePrompt, englishAdCopy: draft.englishAdCopy } : item;
      })
    };
  }

  function updateOperationActivity(operation, activity) {
    return updateSuiteOperation(operation, (snapshot) => ({
      ...snapshot,
      activity: { ...(snapshot.activity || {}), ...activity }
    }));
  }

  function invalidateRestoredPreparationRefresh(key) {
    const timer = restoredPreparationRefreshTimers.get(key);
    if (timer !== undefined && typeof global.clearTimeout === "function") global.clearTimeout(timer);
    restoredPreparationRefreshTimers.delete(key);
    restoredPreparationRefreshVersions.set(key, (restoredPreparationRefreshVersions.get(key) || 0) + 1);
  }

  function scheduleRestoredPreparationRefresh(ref) {
    const key = global.FrameSuiteWorkspaceState.suiteWorkspaceKey(ref);
    const snapshot = suiteStore.get(key);
    if (!snapshot?.activity?.restoredPreparationPending || !snapshot.task?.id
      || restoredPreparationRefreshTimers.has(key) || typeof global.setTimeout !== "function") return;
    const refreshVersion = restoredPreparationRefreshVersions.get(key) || 0;
    const timer = global.setTimeout(async () => {
      restoredPreparationRefreshTimers.delete(key);
      const current = suiteStore.get(key);
      if (!current?.activity?.restoredPreparationPending) return;
      try {
        const detail = await apiRequest(`/api/tasks/${encodeURIComponent(current.task.id)}`, { method: "GET" });
        if ((restoredPreparationRefreshVersions.get(key) || 0) !== refreshVersion) return;
        const latest = suiteStore.get(key);
        if (!latest) return;
        const restored = global.FrameSuiteWorkspaceState.snapshotFromTaskDetail(detail);
        const readOnly = Boolean(
          detail?.readOnly
          || (detail?.task && !window.FrameWorkspaceAccess?.canMutate(detail.task.ownerUserId))
        );
        suiteStore.replace(key, {
          ...restored,
          task: detail.task,
          resultDetail: detail,
          resultContext: latest.resultContext,
          analysisReviewExpanded: latest.analysisReviewExpanded,
          readOnly,
          loadError: null,
          activity: { ...restored.activity, loading: false }
        });
      } catch {
        // A temporary network failure must not discard the original task checkpoint.
      }
      if ((restoredPreparationRefreshVersions.get(key) || 0) !== refreshVersion) return;
      if (suiteStore.get(key)?.activity?.restoredPreparationPending) scheduleRestoredPreparationRefresh(ref);
    }, RESTORED_PREPARATION_REFRESH_MS);
    restoredPreparationRefreshTimers.set(key, timer);
  }

  function applyReadOnlyState() {
    const controls = [
      ...readOnlyControlIds.map((id) => document.querySelector(`#${id}`)),
      ...document.querySelectorAll("[data-temu-save], [data-temu-generate], [data-suite-slot-remove], [data-suite-slot-type], [data-suite-slot-direction]")
    ].filter(Boolean);
    controls.forEach((control) => {
      if (state.readOnly) {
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

  function completedSuiteRegenerationSlotIds(snapshot = state) {
    if (!snapshot.items.length) return [];
    const successfulStatuses = new Set(["succeeded", "manual_review_required"]);
    const latestJobsByItemId = new Map();
    snapshot.jobs.map((entry) => entry?.job || entry).filter(Boolean).forEach((job) => {
      const itemId = job.promptOptimizationItemId;
      if (!itemId) return;
      const previous = latestJobsByItemId.get(itemId);
      if (!previous || String(job.createdAt || "").localeCompare(String(previous.createdAt || "")) > 0) {
        latestJobsByItemId.set(itemId, job);
      }
    });
    if (!snapshot.items.every((item) => successfulStatuses.has(latestJobsByItemId.get(item.id)?.status))) return [];
    return snapshot.items.map((item) => item.slotInstanceId || item.slotId).filter(Boolean);
  }

  function applyActivityState() {
    const createButton = document.querySelector("#temuCreatePlan");
    const approveButton = document.querySelector("#temuApproveAnalysis");
    const generateSuiteButton = document.querySelector("#temuGenerateSuite");
    const returnToAnalysisButton = document.querySelector("#temuReturnToAnalysis");
    const cancelSuiteButton = document.querySelector("#temuCancelGeneration");
    const replanInput = document.querySelector("#temuReplanDirection");
    const replanButton = document.querySelector("#temuReplanCreative");
    const analysisStatus = document.querySelector("#temuAnalysisActionStatus");
    const suiteProgress = document.querySelector("#temuSuiteProgress");
    const showingAnalysis = Boolean(state.plan) && (state.items.length === 0 || state.analysisReviewExpanded);
    const showingPrompts = state.items.length > 0;
    const identityConfirmationReady = state.plan?.pipelineVersion === "identity_creative_v1"
      && Boolean(state.plan?.confirmationSummary);
    const completedRegenerationSlotIds = completedSuiteRegenerationSlotIds();
    if (approveButton) approveButton.textContent = state.activity.approving
      ? "正在生成 Prompt…"
      : state.items.length
        ? "确认修改并重新生成 Prompt"
        : "确认并生成 Prompt";
    if (returnToAnalysisButton) {
      returnToAnalysisButton.textContent = state.analysisReviewExpanded ? "返回详细 Prompt" : "返回分析结果并修改";
      returnToAnalysisButton.disabled = Boolean(state.activity.approving);
    }
    if (generateSuiteButton) {
      generateSuiteButton.textContent = state.activity.generating
        ? "正在启动整套生成…"
        : completedRegenerationSlotIds.length
          ? "重新生成整套并进入成片"
        : identityConfirmationReady
          ? "确认以上内容并生成整套"
          : "生成整套并进入成片";
    }
    if (replanButton) {
      const retryingDetailedPrompt = state.plan?.status === "reviewed"
        && Number(state.plan?.planningFailure?.creativeRevision) === Number(state.plan?.creativeRevision || 1);
      replanButton.textContent = state.activity.approving
        ? "正在重新规划…"
        : retryingDetailedPrompt
          ? "重新生成详细 Prompt（不重新分析）"
          : "修改方向并重新规划（不生图）";
    }
    if (state.readOnly) return;
    if (createButton) createButton.disabled = Boolean(state.activity.planning || state.activity.approving);
    if (approveButton) {
      approveButton.disabled = Boolean(state.activity.approving);
    }
    if (generateSuiteButton) {
      generateSuiteButton.disabled = Boolean(state.activity.generating);
    }
    const terminalJobs = new Set(["succeeded", "manual_review_required", "partial_failed", "failed", "partial_cancelled", "cancelled"]);
    const activeJobs = state.jobs.filter((job) => !terminalJobs.has((job?.job || job)?.status));
    if (generateSuiteButton) generateSuiteButton.disabled = Boolean(state.activity.generating) || activeJobs.length > 0;
    if (cancelSuiteButton) cancelSuiteButton.hidden = activeJobs.length === 0;
    if (replanInput) replanInput.disabled = Boolean(state.activity.approving);
    if (replanButton) replanButton.disabled = Boolean(state.activity.approving);
    if (analysisStatus && showingAnalysis) {
      analysisStatus.textContent = state.activity.message || "";
      analysisStatus.dataset.tone = state.activity.tone || "";
    }
    if (suiteProgress && showingPrompts) {
      suiteProgress.textContent = state.activity.message || `${state.items.length} 个图位将分别生成。`;
      suiteProgress.dataset.tone = state.activity.tone || "";
    }
  }

  function setReadOnly(value) {
    state.readOnly = Boolean(value);
    applyReadOnlyState();
  }

  function isReadOnly() {
    return state.readOnly;
  }

  function renderForeignTaskNotice(message = "", tone = "") {
    const notice = document.querySelector("#temuForeignTaskNotice");
    const button = document.querySelector("#temuCopyForeignTask");
    const status = document.querySelector("#temuCopyForeignTaskStatus");
    if (!notice || !button || !status) return;
    notice.hidden = !state.foreignTask;
    button.hidden = !state.foreignTask;
    button.disabled = !state.foreignTask || state.copying;
    button.textContent = state.copying ? "正在复制…" : "复制为我的任务";
    status.textContent = state.foreignTask ? message : "";
    status.dataset.tone = state.foreignTask ? tone : "";
  }

  function copyFailureMessage(error) {
    if (error?.status === 401) return "登录状态已失效，请重新登录后再复制。";
    if (error?.status === 404) return "原任务已不可用，请返回任务列表重新打开。";
    if (error?.status === 409) return "原任务已发生变化，请重新打开后再复制。";
    return error?.message || "复制失败，请重试。";
  }

  async function copyForeignTask() {
    if (!state.foreignTask || !state.readOnly || !state.task?.id || state.copying) return;
    const sourceTask = state.task;
    state.copying = true;
    state.copyRequestId = state.copyRequestId || global.crypto.randomUUID();
    renderForeignTaskNotice("正在安全复制产品事实、图位和源图…", "working");
    try {
      const result = await apiRequest(`/api/tasks/${encodeURIComponent(sourceTask.id)}/copies`, {
        method: "POST",
        body: {
          expectedUpdatedAt: sourceTask.updatedAt,
          copyRequestId: state.copyRequestId
        }
      });
      if (state.task?.id !== sourceTask.id) return;
      await global.FrameGenerationWorkspace?.activateServerTask?.(result.task.id);
      if (state.task?.id !== sourceTask.id) return;
      state.copyRequestId = "";
      renderForeignTaskNotice("副本已创建，正在打开你的任务。", "success");
    } catch (error) {
      if (state.task?.id === sourceTask.id) {
        renderForeignTaskNotice(copyFailureMessage(error), "error");
      }
    } finally {
      if (state.task?.id === sourceTask.id) {
        state.copying = false;
        const status = document.querySelector("#temuCopyForeignTaskStatus");
        renderForeignTaskNotice(status?.textContent || "", status?.dataset.tone || "");
      }
    }
  }

  function handleWorkspaceWheel(event) {
    routePromptWorkspaceWheel(event, workspaceScrollColumn);
  }
  const TEMU_SLOT_OPTIONS = Object.freeze([
    ["hero", "商品主图"], ["usage_scene", "使用场景图"], ["multi_angle", "多角度图"],
    ["ambient_scene", "场景氛围图"], ["model", "模特图"], ["core_selling_point", "核心卖点 / 效果图"],
    ["product_detail", "商品细节图"], ["comparison", "对比图"], ["dimensions", "规格尺寸图"],
    ["specification_table", "规格参数表"], ["sku_series", "系列展示图"],
    ["usage_advice", "使用建议图"], ["purchase_guide", "购买引导图"]
  ]);
  const DEFAULT_SUITE_TYPES = Object.freeze([
    "hero", "core_selling_point", "usage_scene", "product_detail", "comparison", "dimensions"
  ]);
  const IDENTITY_DEFAULT_SUITE_TYPES = Object.freeze([
    "hero", "product_detail", "usage_scene", "ambient_scene", "multi_angle", "purchase_guide"
  ]);
  const MIN_SUITE_SLOTS = 1;
  const MAX_SUITE_SLOTS = 6;
  let suiteSlotDrafts = DEFAULT_SUITE_TYPES.map((slotType) => ({ slotType, userDirection: "" }));
  const apiBaseUrl = window.FRAME_API_BASE_URL
    || localStorage.getItem("frame-api-base-url")
    || (window.location.protocol.startsWith("http") ? window.location.origin : "http://localhost:3000");

  function value(id) {
    return document.querySelector(`#${id}`)?.value.trim() || "";
  }

  function selectedSuiteRatio() {
    const ratio = value("temuSuiteRatio");
    return new Set(["1:1", "4:5", "3:4", "16:9"]).has(ratio) ? ratio : "1:1";
  }

  function lines(id) {
    return value(id).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  }

  function parseSkus() {
    return lines("temuSkus").map((line) => {
      const [id, ...labelParts] = line.split("|").map((part) => part.trim());
      return { id, label: labelParts.join(" | ") || id };
    });
  }

  function rawWorkspaceFormValues() {
    return Object.fromEntries(workspaceFieldIds.map((id) => [id, document.querySelector(`#${id}`)?.value || ""]));
  }

  function rawSuiteSlotDrafts() {
    return collectSuiteSlots().map(({ slotType, userDirection }) => ({ slotType, userDirection }));
  }

  function comparableText(value) {
    return String(value || "").replace(/\r\n/g, "\n").trim();
  }

  function comparableAssetIds(assets) {
    return (assets || []).map((asset) => String(asset?.id || "")).filter(Boolean).sort();
  }

  function serverTaskInputsChanged(snapshot) {
    if (snapshot?.workspaceRef?.source !== "server-task" || !snapshot.plan) return false;
    const factFieldIds = [
      "temuProductName", "temuBrand", "temuDimensions", "temuPackageText", "temuSkus",
      "temuClaims", "temuUsageAdvice", "temuModelProfile", "temuVisualStyle", "temuPromptPipelineVersion"
    ];
    if (factFieldIds.some((id) => comparableText(document.querySelector(`#${id}`)?.value)
      !== comparableText(snapshot.formValues?.[id]))) return true;
    const pipelineVersion = comparableText(document.querySelector("#temuPromptPipelineVersion")?.value) || "legacy_v5";
    if (pipelineVersion === "identity_creative_v1") {
      const currentMode = value("temuCreativeInputMode") === "curated_template" ? "curated_template" : "freeform";
      const savedMode = snapshot.plan.creativeInputMode === "curated_template" ? "curated_template" : "freeform";
      if (currentMode !== savedMode) return true;
      const currentDirection = currentMode === "curated_template"
        ? value("temuSuiteTemplateDraft")
        : value("temuCreativeDirection");
      if (comparableText(currentDirection) !== comparableText(snapshot.plan.userDirection)) return true;
    }
    if ([...localFilesByInput.values()].some((files) => files.length)) return true;
    const currentStandardIds = comparableAssetIds(window.FrameAssetLibrary?.get("temuProductIdentityFiles"));
    const currentStyleIds = comparableAssetIds(window.FrameAssetLibrary?.get("temuCreativeReferenceFiles"));
    if (JSON.stringify(currentStandardIds) !== JSON.stringify(comparableAssetIds(snapshot.standardAssets))) return true;
    if (JSON.stringify(currentStyleIds) !== JSON.stringify(comparableAssetIds(snapshot.styleAssets))) return true;
    const currentSlots = rawSuiteSlotDrafts().map(({ slotType, userDirection }) => ({
      slotType: comparableText(slotType), userDirection: comparableText(userDirection)
    }));
    const savedSlots = (snapshot.plan.suiteSlots || snapshot.suiteSlotDrafts || []).map(({ slotType, userDirection }) => ({
      slotType: comparableText(slotType), userDirection: comparableText(userDirection)
    }));
    return JSON.stringify(currentSlots) !== JSON.stringify(savedSlots);
  }

  async function forkEditedServerTask(operation, sourceSnapshot) {
    const captured = captureDraft();
    const selectedStandards = [...(window.FrameAssetLibrary?.get("temuProductIdentityFiles") || [])];
    const selectedStyles = [...(window.FrameAssetLibrary?.get("temuCreativeReferenceFiles") || [])];
    const sourceDetail = await apiRequest(`/api/tasks/${encodeURIComponent(sourceSnapshot.task.id)}`);
    const sourceTask = sourceDetail?.task || sourceSnapshot.task;
    const copyRequestId = sourceSnapshot.forkRequestId || global.crypto.randomUUID();
    if (!sourceSnapshot.forkRequestId) {
      updateSuiteOperation(operation, (snapshot) => ({ ...snapshot, forkRequestId: copyRequestId }));
    }
    const productName = comparableText(captured.formValues?.temuProductName) || comparableText(sourceTask?.productName);
    const copied = await apiRequest(`/api/tasks/${encodeURIComponent(sourceTask.id)}/copies`, {
      method: "POST",
      body: {
        expectedUpdatedAt: sourceTask.updatedAt,
        copyRequestId,
        title: `${productName} \u00b7 TEMU Prompt \u4f18\u5316`,
        productName
      }
    });
    updateSuiteOperation(operation, (snapshot) => ({ ...snapshot, forkRequestId: "" }));
    const nextRef = { source: "server-task", id: copied.task.id, workflowType: "suite" };
    await global.FrameGenerationWorkspace?.activateServerTask?.(copied.task.id);
    const copiedAssets = copied.assets || [];
    const standardTypes = new Set(["product_standard", "product_white_bg", "product_angle"]);
    const reusableSelections = (assets) => assets.filter((asset) => (
      asset.workspaceAssetSource !== "task" && asset.taskId !== sourceSnapshot.task.id
    ));
    const forkSnapshot = {
      ...global.FrameSuiteWorkspaceState.createEmptySuiteSnapshot(nextRef),
      ...captured,
      workspaceRef: nextRef,
      clientSubmissionId: copied.task.clientSubmissionId || copyRequestId,
      task: copied.task,
      selectedAssets: [],
      standardAssets: [
        ...copiedAssets.filter((asset) => standardTypes.has(asset.type)),
        ...reusableSelections(selectedStandards)
      ],
      styleAssets: [
        ...copiedAssets.filter((asset) => asset.type === "reference_layout"),
        ...reusableSelections(selectedStyles)
      ],
      plan: null,
      items: [],
      jobs: [],
      versions: [],
      stage: "facts",
      activity: { planning: false, approving: false, generating: false }
    };
    suiteStore.activate(nextRef, forkSnapshot);
    await activeRender;
    operation.key = global.FrameSuiteWorkspaceState.suiteWorkspaceKey(nextRef);
    operation.workspaceRef = nextRef;
    return operationSnapshot(operation);
  }

  function captureDraft() {
    syncSuiteSlotDraftsFromDom();
    const clientSubmissionId = activeWorkspaceState.capture().clientSubmissionId;
    const formValues = rawWorkspaceFormValues();
    const selectedAssets = ["temuProductIdentityFiles", "temuCreativeReferenceFiles"].map((inputId) => ({
      inputId,
      assetIds: (window.FrameAssetLibrary?.get(inputId) || []).map((asset) => asset.id)
    }));
    const attachments = ["temuProductIdentityFiles", "temuCreativeReferenceFiles"].flatMap((inputId) => (
      (localFilesByInput.get(inputId) || []).map((file) => ({ inputId, file }))
    ));
    activeWorkspaceState.restore({
      productName: formValues.temuProductName,
      title: formValues.temuProductName,
      formValues,
      suiteSlotDrafts,
      selectedAssets,
      attachments,
      clientSubmissionId,
      stage: root.dataset.temuStage || "facts",
      plan: state.plan,
      items: state.items
    });
    return activeWorkspaceState.capture();
  }

  async function restoreDraft(draft, context = {}) {
    const ref = context.workspaceRef || { source: "local-draft", id: draft.id };
    suiteStore.activate(ref, global.FrameSuiteWorkspaceState.snapshotFromDraft(draft));
    return activeRender;
  }

  async function prepareWorkspace(ref, context = {}) {
    const key = global.FrameSuiteWorkspaceState.suiteWorkspaceKey(ref);
    const cached = suiteStore.get(key);
    const snapshot = cached || global.FrameSuiteWorkspaceState.createEmptySuiteSnapshot(ref);
    suiteStore.activate(ref, {
      ...snapshot,
      loadError: null,
      resultContext: context,
      readOnly: ref.source === "server-task" && !cached ? true : snapshot.readOnly,
      activity: { ...(snapshot.activity || {}), loading: true }
    });
    return activeRender;
  }

  async function setWorkspaceLoadError(ref, error) {
    const key = global.FrameSuiteWorkspaceState.suiteWorkspaceKey(ref);
    let snapshot = suiteStore.get(key) || global.FrameSuiteWorkspaceState.createEmptySuiteSnapshot(ref);
    if (ref.source === "local-draft" && suiteStore.getActiveKey() === key) {
      const captured = captureDraft();
      snapshot = {
        ...snapshot,
        ...captured,
        formValues: captured.formValues || snapshot.formValues,
        plan: captured.plan || null,
        items: captured.items || []
      };
    }
    suiteStore.activate(ref, {
      ...snapshot,
      loadError: String(error?.message || error),
      activity: { ...(snapshot.activity || {}), loading: false }
    });
    return activeRender;
  }

  async function renderInactiveProjection(ref = { source: "local-draft", id: "inactive" }) {
    const renderToken = ++renderSequence;
    activeRender = Promise.resolve(renderActiveSnapshot({
      ...global.FrameSuiteWorkspaceState.createEmptySuiteSnapshot(ref),
      key: null,
      workspaceRef: null,
      readOnly: true
    }, renderToken));
    await activeRender;
  }

  async function evictWorkspace(ref) {
    const key = global.FrameSuiteWorkspaceState.suiteWorkspaceKey(ref);
    invalidateRestoredPreparationRefresh(key);
    const wasActive = suiteStore.getActiveKey() === key;
    suiteStore.remove(key);
    renderTokensByKey.delete(key);
    if (!wasActive) return false;
    await renderInactiveProjection(ref);
    return true;
  }

  async function purgeWorkspaces() {
    new Set([
      ...restoredPreparationRefreshTimers.keys(),
      ...restoredPreparationRefreshVersions.keys()
    ]).forEach(invalidateRestoredPreparationRefresh);
    suiteStore.clear();
    renderTokensByKey.clear();
    await renderInactiveProjection();
  }

  function escape(valueToEscape) {
    return String(valueToEscape || "")
      .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;").replaceAll("'", "&#039;");
  }

  const WORKSPACE_STAGES = new Set(["facts", "prompts", "results"]);

  function selectedPipelineVersion() {
    return value("temuPromptPipelineVersion") === "identity_creative_v1" ? "identity_creative_v1" : "legacy_v5";
  }

  function isIdentityMode() {
    return selectedPipelineVersion() === "identity_creative_v1";
  }

  function syncCreativeInputModeUi() {
    const modeSelector = document.querySelector("#temuCreativeInputMode");
    const selectedTemplateMode = modeSelector?.value === "curated_template";
    const templateMode = isIdentityMode() && selectedTemplateMode;
    if (modeSelector) modeSelector.value = selectedTemplateMode ? "curated_template" : "freeform";
    const freeformPanel = root.querySelector("[data-freeform-creative-input]");
    const templatePanel = root.querySelector("[data-suite-template-input]");
    if (freeformPanel) freeformPanel.hidden = !isIdentityMode() || templateMode;
    if (templatePanel) templatePanel.hidden = !templateMode;
  }

  function syncPipelineModeUi(version = selectedPipelineVersion()) {
      const identityMode = version === "identity_creative_v1";
      const selector = document.querySelector("#temuPromptPipelineVersion");
      const modelSelector = document.querySelector("#temuImageModelSelect");
      if (selector) selector.value = identityMode ? "identity_creative_v1" : "legacy_v5";
      if (modelSelector) {
        imageModelSelection?.mountSelector(modelSelector, { pipelineVersion: version });
      }
      const modelCompatibility = document.querySelector("#temuImageModelCompatibility");
      if (modelCompatibility) modelCompatibility.hidden = !identityMode;
    const legacyInputs = root.querySelector("[data-legacy-prompt-inputs]");
    if (legacyInputs) {
      legacyInputs.hidden = identityMode;
      legacyInputs.open = !identityMode;
    }
    root.querySelectorAll("[data-identity-only]").forEach((element) => { element.hidden = !identityMode; });
    syncCreativeInputModeUi();
    const hint = document.querySelector("#temuPipelineModeHint");
    if (hint) hint.textContent = identityMode
      ? "Nano Banana Pro：只需产品身份图，可选创意参考图和一句话方向；生成前会先给你确认。"
      : "GPT Image 2：使用原提示词链路与产品事实输入。";
  }

  function setWorkspaceStage(stage) {
    const next = WORKSPACE_STAGES.has(stage) ? stage : "facts";
    root.dataset.temuStage = next;
    root.querySelectorAll("[data-temu-stage]").forEach((button) => {
      const active = button.dataset.temuStage === next;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-current", active ? "step" : "false");
    });
    root.querySelectorAll("[data-temu-stage-panel]").forEach((panel) => {
      panel.hidden = panel.dataset.temuStagePanel !== next;
    });
  }

  function focusPromptItem(slotInstanceId) {
    setWorkspaceStage("prompts");
    root.querySelectorAll("[data-slot-instance-id]").forEach((card) => {
      const focused = card.dataset.slotInstanceId === slotInstanceId;
      card.classList.toggle("is-focused", focused);
      if (focused) card.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
  }

  function formatSuiteDiversityError(error, plan = state.plan) {
    const slotIds = error?.details?.conflictingSlotIds || [];
    const dimensionLabels = {
      layoutType: "构图",
      productCount: "产品数量",
      productAnchor: "主体位置",
      camera: "镜头",
      background: "背景"
    };
    if (slotIds.length < 2) return error?.message || "套图创意规划失败，请重试。";
    const slotLabel = (slotId) => {
      const slot = plan?.suiteSlots?.find((item) => item.slotInstanceId === slotId);
      return slot ? `第 ${slot.slotIndex} 张` : slotId;
    };
    const dimensions = (error?.details?.matchingDimensionKeys || [])
      .map((key) => dimensionLabels[key] || key)
      .join("、");
    return `${slotLabel(slotIds[0])}与${slotLabel(slotIds[1])}的${dimensions || "创意方案"}仍然重复，系统已自动调整一次但仍未通过。请修改其中一张的“本张补充要求”后重试。`;
  }

  function renderSuitePositions() {
    document.querySelector("#temuSuitePositions").innerHTML = suiteSlotDrafts.map((draft, index) => {
      const selectedType = draft.slotType;
      const slotInstanceId = `suite_slot_${String(index + 1).padStart(2, "0")}`;
      const options = TEMU_SLOT_OPTIONS.map(([value, label]) => (
        `<option value="${value}"${value === selectedType ? " selected" : ""}>${label}</option>`
      )).join("");
      const readOnlyDisabled = state.readOnly ? " disabled" : "";
      return `<div class="temu-suite-position" data-suite-slot-instance="${slotInstanceId}" data-suite-slot-index="${index + 1}">
        <b>${String(index + 1).padStart(2, "0")}</b>
        <label><span>第 ${index + 1} 张定位</span><select data-suite-slot-type aria-label="第 ${index + 1} 张图片定位"${readOnlyDisabled}>${options}</select></label>
        <label class="temu-suite-direction"><span>本张补充要求（可选）</span><input data-suite-slot-direction value="${escape(draft.userDirection)}" maxlength="1000" placeholder="例如：同一位模特、同一角度，左侧使用前，右侧使用后"${readOnlyDisabled}></label>
        <button type="button" class="temu-suite-remove" data-suite-slot-remove aria-label="删除第 ${index + 1} 个图位"${state.readOnly || suiteSlotDrafts.length <= MIN_SUITE_SLOTS ? " disabled" : ""}>×</button>
      </div>`;
    }).join("");
    document.querySelector("#temuSuiteSlotCount").textContent = `${suiteSlotDrafts.length} 个图位`;
    document.querySelector("#temuAddSuiteSlot").disabled = state.readOnly || suiteSlotDrafts.length >= MAX_SUITE_SLOTS;
    applyReadOnlyState();
  }

  function collectSuiteSlots() {
    return [...root.querySelectorAll("[data-suite-slot-instance]")].map((row) => ({
      slotInstanceId: row.dataset.suiteSlotInstance,
      slotIndex: Number(row.dataset.suiteSlotIndex),
      slotType: row.querySelector("[data-suite-slot-type]").value,
      userDirection: row.querySelector("[data-suite-slot-direction]").value.trim()
    }));
  }

  function invalidateCurrentPlan() {
    state.plan = null;
    state.items = [];
    document.querySelector("#temuPlanItems").innerHTML = "";
    document.querySelector("#temuEmptyState").hidden = false;
    document.querySelector("#temuAnalysisReview").hidden = true;
    document.querySelector("#temuGenerateBar").hidden = true;
    document.querySelector("#temuGenerationConfirmation").hidden = true;
    document.querySelector("#temuPlanState").textContent = "定位已修改，等待重新规划";
  }

  function syncSuiteSlotDraftsFromDom() {
    suiteSlotDrafts = collectSuiteSlots().map(({ slotType, userDirection }) => ({ slotType, userDirection }));
  }

  function selectedSlotIds() {
    return isIdentityMode() ? [...IDENTITY_DEFAULT_SUITE_TYPES] : collectSuiteSlots().map((slot) => slot.slotType);
  }

  function workspaceFiles(inputId) {
    return [...(localFilesByInput.get(inputId) || [])];
  }

  function revokeLocalPreviews(inputId) {
    (localPreviewUrlsByInput.get(inputId) || []).forEach((url) => global.URL?.revokeObjectURL?.(url));
    localPreviewUrlsByInput.set(inputId, []);
  }

  function renderLocalFilePreviews(inputId) {
    const targetId = inputId === "temuProductIdentityFiles" ? "temuProductIdentityFilePreviews" : "temuCreativeReferenceFilePreviews";
    const target = document.querySelector(`#${targetId}`);
    if (!target) return;
    global.FrameFileUploadUi?.renderThumbnailPreviews({
      document,
      target,
      items: (localPreviewUrlsByInput.get(inputId) || []).map((url) => ({ url })),
      altPrefix: inputId === "temuProductIdentityFiles" ? "已选择产品图" : "已选择创意参考图",
      onRemove: (index) => removeLocalFile(inputId, index)
    });
  }

  function setLocalFiles(inputId, files) {
    revokeLocalPreviews(inputId);
    const nextFiles = [...(files || [])];
    localFilesByInput.set(inputId, nextFiles);
    localPreviewUrlsByInput.set(inputId, nextFiles.map((file) => global.URL?.createObjectURL?.(file) || ""));
    renderLocalFilePreviews(inputId);
  }

  function clearUploadedLocalFiles(operation) {
    ["temuProductIdentityFiles", "temuCreativeReferenceFiles"].forEach((inputId) => {
      const input = document.querySelector(`#${inputId}`);
      if (input) global.FrameFileUploadUi?.replaceInputFiles(input, []);
      setLocalFiles(inputId, []);
    });
    updateSuiteOperation(operation, (snapshot) => ({ ...snapshot, attachments: [] }));
  }

  async function renderActiveSnapshot(snapshot, renderToken = ++renderSequence) {
    window.FrameSuiteWorkspace?.disposeActiveTask?.();
    activeWorkspaceState = createPromptOptimizationWorkspaceState(snapshot);
    workspaceFieldIds.forEach((id) => {
      const field = document.querySelector(`#${id}`);
      const fallback = id === "temuPromptPipelineVersion" ? "legacy_v5"
        : id === "temuCreativeInputMode" ? "freeform"
          : id === "temuSuiteTemplateId" ? "charm_lip_oil"
            : "";
      if (field) field.value = String(snapshot.formValues?.[id] || fallback);
    });

    const plannedSlots = snapshot.plan?.suiteSlots || [];
    const snapshotSlots = snapshot.suiteSlotDrafts?.length ? snapshot.suiteSlotDrafts : plannedSlots;
    suiteSlotDrafts = snapshotSlots.length
      ? snapshotSlots.map((slot) => ({ slotType: slot.slotType, userDirection: slot.userDirection || "" }))
      : DEFAULT_SUITE_TYPES.map((slotType) => ({ slotType, userDirection: "" }));

    const librarySelections = Array.isArray(snapshot.selectedAssets)
      ? snapshot.selectedAssets.filter((entry) => entry?.inputId)
      : [];
    const selectedIds = new Set(librarySelections.flatMap((entry) => entry.assetIds || []));
    ["temuProductIdentityFiles", "temuCreativeReferenceFiles"].forEach((inputId) => {
      const input = document.querySelector(`#${inputId}`);
      if (input) input.value = "";
      const directAssets = inputId === "temuProductIdentityFiles" ? snapshot.standardAssets : snapshot.styleAssets;
      window.FrameAssetLibrary?.replace?.(inputId, directAssets || []);
      setLocalFiles(
        inputId,
        (snapshot.attachments || []).filter((entry) => entry.inputId === inputId).map((entry) => entry.file)
      );
    });
    state.plan = snapshot.plan || null;
    state.items = Array.isArray(snapshot.items) ? snapshot.items : [];
    state.jobs = Array.isArray(snapshot.jobs) ? snapshot.jobs : [];
    state.versions = Array.isArray(snapshot.versions) ? snapshot.versions : [];
    const nextTask = snapshot.task || snapshot.resultDetail?.task || null;
    if (state.task?.id !== nextTask?.id) {
      state.copying = false;
      state.copyRequestId = "";
    }
    state.task = nextTask;
    state.standardAssets = [...(snapshot.standardAssets || [])];
    state.styleAssets = [...(snapshot.styleAssets || [])];
    state.activity = { ...(snapshot.activity || {}) };
    state.analysisReviewExpanded = Boolean(snapshot.analysisReviewExpanded);
    const replanInput = document.querySelector("#temuReplanDirection");
    const nextReplanSnapshotKey = `${snapshot.key}:${state.plan?.id || ""}:${state.plan?.creativeRevision || 1}`;
    if (replanInput && nextReplanSnapshotKey !== replanDirectionSnapshotKey) {
      replanInput.value = state.plan?.pipelineVersion === "identity_creative_v1" ? String(state.plan.userDirection || "") : "";
      replanDirectionSnapshotKey = nextReplanSnapshotKey;
    }
    syncPipelineModeUi(state.plan?.pipelineVersion || selectedPipelineVersion());
    setReadOnly(Boolean(snapshot.readOnly));
    state.foreignTask = Boolean(
      state.task
      && state.readOnly
      && global.FrameWorkspaceAccess?.isForeignAdmin?.(state.task.ownerUserId)
    );
    renderForeignTaskNotice();
    renderSuitePositions();

    document.querySelector("#temuPlanItems").innerHTML = "";
    document.querySelector("#temuAnalysisReview").hidden = true;
    document.querySelector("#temuReturnToAnalysis").hidden = true;
    document.querySelector("#temuEmptyState").hidden = false;
    document.querySelector("#temuGenerateBar").hidden = true;
    document.querySelector("#temuGenerationConfirmation").hidden = true;
    document.querySelector("#temuPlanState").textContent = "等待创建";
    document.querySelector("#temuAnalysisActionStatus").textContent = "";
    document.querySelector("#temuSuiteProgress").textContent = "";
    document.querySelector("#temuProductObservations").innerHTML = "";
    document.querySelector("#temuStyleObservations").innerHTML = "";
    document.querySelector("#temuClaimReview").innerHTML = "";
    const fidelityReview = root.querySelector("#temuSelectedFidelityReview");
    if (fidelityReview) {
      fidelityReview.innerHTML = "";
      fidelityReview.dataset.slotInstanceId = "";
      if (snapshot.verificationReview?.loading) {
        fidelityReview.dataset.slotInstanceId = snapshot.verificationReview.slotInstanceId || "";
        fidelityReview.innerHTML = '<p class="temu-generating">正在加载保真报告…</p>';
      } else if (snapshot.verificationReview?.report) {
        fidelityReview.dataset.slotInstanceId = snapshot.verificationReview.slotInstanceId || "";
        renderVerificationReport(fidelityReview, snapshot.verificationReview.report, {
          version: { id: snapshot.verificationReview.versionId }
        });
      } else if (snapshot.verificationReview?.error) {
        fidelityReview.innerHTML = `<p class="temu-error">${escape(snapshot.verificationReview.error)}</p>`;
      }
    }
    renderAgentRun(null);
    renderPromptExecutionLog(null);
    setFormStatus("", "");

    if (state.plan) {
      renderAgentRun(state.plan);
      renderPromptExecutionLog(state.plan);
      const identityPlanningPending = state.plan.pipelineVersion === "identity_creative_v1"
        && state.plan.status === "reviewed"
        && !state.plan.confirmationSummary;
      if (identityPlanningPending) {
        renderGenerationConfirmation(null, state.plan);
        document.querySelector("#temuEmptyState").hidden = true;
        document.querySelector("#temuPlanState").textContent = "等待重新规划";
      } else if (state.items.length) {
        renderPromptOptimizationItems({ items: state.items });
        const canReturnToAnalysis = state.plan.pipelineVersion !== "identity_creative_v1"
          && ["reviewed", "planned", "confirmed"].includes(state.plan.status)
          && !state.readOnly;
        document.querySelector("#temuReturnToAnalysis").hidden = !canReturnToAnalysis;
        if (canReturnToAnalysis && state.analysisReviewExpanded) {
          renderPromptAnalysisReview(state.plan);
          document.querySelector("#temuAnalysisReview").hidden = false;
        }
        renderGenerationConfirmation(state.plan.pipelineVersion === "identity_creative_v1" ? state.plan.confirmationSummary : null, state.plan);
        document.querySelector("#temuEmptyState").hidden = true;
        document.querySelector("#temuGenerateBar").hidden = false;
        document.querySelector("#temuPlanState").textContent = state.plan.status === "confirmed"
          ? `已确认 · ${state.items.length} 张`
          : `待生成 · ${state.items.length} 张`;
      } else {
        renderGenerationConfirmation(null);
        renderPromptAnalysisReview(state.plan);
        document.querySelector("#temuAnalysisReview").hidden = false;
        document.querySelector("#temuEmptyState").hidden = true;
        document.querySelector("#temuPlanState").textContent = "等待人工审核";
      }
    }

    setWorkspaceStage(snapshot.stage || "facts");
    if (snapshot.activity?.message) setFormStatus(snapshot.activity.message, snapshot.activity.tone || "");
    else if (snapshot.activity?.loading) setFormStatus("正在加载任务…", "working");
    if (snapshot.loadError) setFormStatus(snapshot.loadError, "error");
    applyActivityState();
    if (selectedIds.size) {
      let availableAssets = [];
      try {
        availableAssets = (await apiRequest("/api/reference-assets?limit=200", { method: "GET" })).assets || [];
      } catch {
        availableAssets = [];
      }
      if (renderToken !== renderSequence || suiteStore.getActiveKey() !== snapshot.key) return;
      librarySelections.forEach((selection) => {
        const inputIds = new Set(selection.assetIds || []);
        window.FrameAssetLibrary?.replace?.(
          selection.inputId,
          availableAssets.filter((asset) => inputIds.has(asset.id))
        );
      });
    }
    const resultTaskId = snapshot.resultDetail?.task?.id || (snapshot.activity?.openResults ? snapshot.task?.id : null);
    if (snapshot.stage === "results" && resultTaskId) {
      try {
        await window.FrameSuiteWorkspace?.openTask(resultTaskId, {
          ...(snapshot.resultContext || {}),
          detail: snapshot.resultDetail
        });
      } catch (error) {
        if (error?.name === "AbortError") return;
        if (renderTokensByKey.get(snapshot.key) !== renderToken || !suiteStore.get(snapshot.key)) return;
        suiteStore.update(snapshot.key, (current) => ({
          ...current,
          resultDetail: null,
          activity: {
            ...(current.activity || {}),
            openResults: false,
            message: `打开成片失败：${error.message || "未知错误"}`,
            tone: "error"
          }
        }));
      }
    }
  }

  function removeLocalFile(inputId, index) {
    const nextFiles = (localFilesByInput.get(inputId) || []).filter((_, fileIndex) => fileIndex !== index);
    const input = document.querySelector(`#${inputId}`);
    if (input) global.FrameFileUploadUi?.replaceInputFiles(input, nextFiles);
    setLocalFiles(inputId, nextFiles);
    captureDraft();
  }

  function collectPromptOptimizationInput() {
    const productName = value("temuProductName");
    const pipelineVersion = selectedPipelineVersion();
    const identityMode = pipelineVersion === "identity_creative_v1";
    const standardFiles = workspaceFiles("temuProductIdentityFiles");
    const standardLibraryAssets = window.FrameAssetLibrary?.get("temuProductIdentityFiles") || [];
    const productCardAssets = window.FrameProductCardChooser?.productCardAssetsForWorkflow("promptOptimization") || [];
    const styleLibraryAssets = window.FrameAssetLibrary?.get("temuCreativeReferenceFiles") || [];
    const suiteBriefInput = identityMode && global.FrameSuiteBriefTemplates?.readSuiteBriefForm(document) || {
      mode: "freeform",
      freeformDirection: value("temuCreativeDirection"),
      templateDraft: ""
    };
    const identitySlotCount = identityMode
      ? (global.FrameSuiteBriefTemplates?.resolveSuiteImageCount(suiteBriefInput, IDENTITY_DEFAULT_SUITE_TYPES.length)
        || IDENTITY_DEFAULT_SUITE_TYPES.length)
      : IDENTITY_DEFAULT_SUITE_TYPES.length;
    const suiteSlots = identityMode
      ? IDENTITY_DEFAULT_SUITE_TYPES.slice(0, identitySlotCount).map((slotType, index) => ({
        slotType,
        slotInstanceId: `suite_slot_${String(index + 1).padStart(2, "0")}`,
        slotIndex: index + 1,
        userDirection: ""
      }))
      : collectSuiteSlots();
    const slots = suiteSlots.map((slot) => slot.slotType);
    if (!identityMode && !productName) throw new Error("请填写产品名。");
    if (!standardFiles.length && !standardLibraryAssets.length && !productCardAssets.length) throw new Error("请至少上传、从素材库选择或从商品卡选取一张清晰的产品标准图。");
    if (!slots.length) throw new Error("请至少选择一个套图用途。");
    if (!identityMode && !productCardAssets.length && slots.includes("model") && !value("temuModelProfile")) throw new Error("选择模特图后，请填写模特要求。");
    if (!identityMode && !productCardAssets.length && slots.some((slot) => ["dimensions", "specification_table"].includes(slot)) && !value("temuDimensions")) {
      throw new Error("尺寸图或规格参数表需要填写尺寸/规格。");
    }
    if (!identityMode && !productCardAssets.length && slots.includes("sku_series") && !parseSkus().length) throw new Error("系列展示图需要填写 SKU / 色号。");
    const requiredInputs = [
      [["core_selling_point", "comparison"], "temuClaims", "核心卖点图或对比图需要填写可证明的卖点。"],
      [["usage_advice"], "temuUsageAdvice", "使用建议图需要填写已确认的用法与注意事项。"]
    ];
    for (const [slotIds, fieldId, message] of requiredInputs) {
      if (!identityMode && !productCardAssets.length && slots.some((slot) => slotIds.includes(slot)) && !lines(fieldId).length) throw new Error(message);
    }
    return {
      productName,
      pipelineVersion,
      creativeInputMode: identityMode ? suiteBriefInput.mode : "freeform",
      productIdentityAssetIds: [...standardLibraryAssets, ...productCardAssets].map((asset) => asset.id).filter(Boolean),
      creativeReferenceAssetIds: styleLibraryAssets.map((asset) => asset.id).filter(Boolean),
      userDirection: identityMode
        ? (global.FrameSuiteBriefTemplates?.resolveSuiteCreativeDirection(suiteBriefInput) ?? value("temuCreativeDirection"))
        : "",
      clientSubmissionId: activeWorkspaceState.capture().clientSubmissionId,
      existingTask: state.task || null,
      standardFiles,
      standardLibraryAssets,
      productCardAssets,
      styleFiles: workspaceFiles("temuCreativeReferenceFiles"),
      styleLibraryAssets,
      suiteSlots,
      selectedSlotIds: slots,
      brand: value("temuBrand"),
      dimensions: value("temuDimensions"),
      packageText: lines("temuPackageText"),
      skus: parseSkus(),
      claims: lines("temuClaims"),
      usageAdvice: lines("temuUsageAdvice"),
      modelProfile: value("temuModelProfile"),
      visualStyle: value("temuVisualStyle")
    };
  }

  async function uploadAssets(taskId, files, type) {
    if (!files.length) return [];
    const formData = new FormData();
    files.forEach((file) => formData.append("files", file));
    formData.append("type", type);
    const data = await apiRequest(`/api/tasks/${taskId}/assets/upload`, { method: "POST", body: formData });
    return data.assets;
  }

  async function reuseAssets(taskId, assets, type) {
    if (!assets.length) return [];
    const data = await apiRequest(`/api/tasks/${taskId}/assets/from-reference-library`, {
      method: "POST",
      body: {
        referenceAssetIds: assets.map((asset) => asset.id),
        type,
        selectionMode: "multiple"
      }
    });
    return data.assets || [];
  }

  function setFormStatus(message, tone = "") {
    const status = document.querySelector("#temuFormStatus");
    status.textContent = message;
    status.dataset.tone = tone;
  }

  function renderAgentRun(plan) {
    const target = document.querySelector("#temuAgentRun");
    const latestRun = plan?.planningRuns?.[0];
    const run = plan?.agentRun;
    let message = "提示词来源：尚未运行";
    let stateName = "idle";
    if (latestRun?.status && latestRun.status !== "ready") {
      const failure = latestRun.validationErrors?.[0];
      message = `最近一次规划失败 · 已保留上次可用结果${failure?.code ? ` · ${failure.code}` : ""}`;
      stateName = "failed";
    } else if (run) {
      const provider = run.provider === "mock" ? "Mock" : run.provider;
      const model = run.resolvedModel && run.resolvedModel !== run.requestedModel
        ? `${run.requestedModel} → ${run.resolvedModel}`
        : run.requestedModel;
      const latency = run.providerLatencyMs === null ? "耗时未返回" : `${run.providerLatencyMs} ms`;
      const tokens = run.usage && run.usage.available ? `${run.usage.totalTokens} tokens` : "Token 未返回";
      const versions = plan.versionBundle;
      const versionText = versions ? `${versions.skillCatalogVersion} · ${versions.compilerVersion}` : "版本未记录";
      message = `${provider} · ${model} · ${versionText} · ${latency} · ${tokens}`;
      stateName = run.provider === "mock" ? "mock" : "ready";
    }
    if (target) {
      target.textContent = message;
      target.dataset.state = stateName;
    }
    return message;
  }

  function renderPromptExecutionLog(plan, focusStageRunId = "") {
    const timeline = document.querySelector("#temuPromptRunTimeline");
    const summary = document.querySelector("#temuPromptRunSummary");
    if (!timeline || !summary) return;
    const executions = Array.isArray(plan?.promptExecutions) ? plan.promptExecutions : [];
    if (!executions.length) {
      summary.textContent = "尚未运行";
      timeline.innerHTML = '<p class="temu-run-empty">暂无模型调用记录</p>';
      return;
    }
    const stageLabels = {
      product_visual_analysis: "商品视觉分析",
      style_analysis: "风格分析",
      copy_suggestions: "广告文案建议",
      creative_planning: "创意规划",
      prompt_compilation: "Prompt 编译",
      prompt_quality_gate: "质量门禁"
    };
    const statusLabels = { started: "运行中", succeeded: "成功", failed: "失败", skipped: "已跳过" };
    summary.textContent = `${executions.length} 次执行 · ${statusLabels[executions[0].status] || executions[0].status}`;
    const renderExecution = (execution, historical = false) => {
      const stages = (execution.stages || []).map((stage) => {
        const model = stage.resolvedModel || stage.requestedModel || stage.componentVersion || stage.role || "-";
        const attempts = stage.attempts?.length || 0;
        const issues = (stage.validationIssues || []).map((issue) => (
          `<li><b>${escape(issue.issueType)}</b><code>${escape(issue.field)}</code></li>`
        )).join("");
        const providerRequestIds = Array.isArray(stage.providerRequestIds) && stage.providerRequestIds.length
          ? stage.providerRequestIds
          : [stage.providerRequestId].filter(Boolean);
        const trace = [
          stage.contractVersion ? `<span>契约 ${escape(stage.contractVersion)}</span>` : "",
          ...providerRequestIds.map((requestId, index) => `<span>Provider Request ${index + 1}: ${escape(requestId)}</span>`),
          `<span>Execution ${escape(execution.id)}</span>`,
          `<span>Stage ${escape(stage.id)}</span>`,
          stage.responseHash ? `<span>SHA-256 ${escape(stage.responseHash)}</span>` : ""
        ].filter(Boolean).join("");
        const expanded = (!historical && stage.status === "failed") || stage.id === focusStageRunId ? " open" : "";
        return `<details class="temu-run-stage" data-status="${escape(stage.status)}" data-stage-run-id="${escape(stage.id)}"${expanded}>
          <summary><span><b>${escape(stageLabels[stage.stage] || stage.stage)}</b><small>${escape(statusLabels[stage.status] || stage.status)}</small></span><span>${escape(model)} · ${escape(Number.isFinite(stage.elapsedMs) ? String(stage.elapsedMs) : "-")} ms · ${escape(String(attempts))} 次</span></summary>
          <div class="temu-run-stage-body">
            ${stage.errorMessage ? `<p class="temu-run-error">${escape(stage.errorCode || "ERROR")} · ${escape(stage.errorMessage)}</p>` : ""}
            ${issues ? `<ul class="temu-run-issues">${issues}</ul>` : ""}
            ${stage.responsePreview ? `<pre>${escape(stage.responsePreview)}</pre>` : ""}
            <div class="temu-run-trace">${trace}</div>
          </div>
        </details>`;
      }).join("");
      return `<article class="temu-run-execution" data-status="${escape(execution.status)}">
        <header><b>${execution.kind === "analysis" ? "商品分析" : "详细 Prompt 规划"}</b><span>${escape(execution.startedAt)} · ${escape(statusLabels[execution.status] || execution.status)}</span></header>
        ${stages}
      </article>`;
    };
    const latest = executions[0];
    const history = executions.slice(1);
    const focusedInHistory = history.some((execution) => (execution.stages || []).some((stage) => stage.id === focusStageRunId));
    timeline.innerHTML = `<section class="temu-run-current">
      <h4>最新一次</h4>
      ${renderExecution(latest)}
    </section>${history.length ? `<details class="temu-run-history"${focusedInHistory ? " open" : ""}>
      <summary>历史执行（${history.length}）</summary>
      <div>${history.map((execution) => renderExecution(execution, true)).join("")}</div>
    </details>` : ""}`;
  }

  async function refreshPromptExecutionLog(focusStageRunId = "", existingOperation = null) {
    const operation = existingOperation || beginSuiteOperation();
    const snapshot = operationSnapshot(operation);
    if (!snapshot?.plan?.id) return;
    try {
      const detail = await apiRequest(`/api/prompt-optimizations/${snapshot.plan.id}`);
      updateSuiteOperation(operation, (current) => ({ ...current, plan: detail.plan }));
    } catch (auditError) {
      // The primary action error remains visible when the audit refresh is unavailable.
    }
  }

  function observationEditor(id, items) {
    return `<textarea id="${id}" class="temu-observation-editor" rows="8" maxlength="6000"${state.readOnly ? " disabled" : ""}>${escape(items.filter(Boolean).join("\n"))}</textarea>
      <small>可直接修改；每行一项。人工确认后的内容会用于后续 Prompt。</small>`;
  }

  function observationValue(value) {
    const labels = {
      logo: "标志", brand_name: "品牌名称", product_name: "商品名称",
      package_text: "包装文字", package_identity_text: "包装识别文字",
      capacity_text: "容量文字", size_text: "尺寸文字",
      low: "低", medium: "中等", high: "高",
      top_left: "左上方", top_right: "右上方", top_center: "上方中心",
      bottom_center: "下方中心", bottom_left: "左下方", bottom_right: "右下方", side_panel: "侧边信息区",
      front: "正面", front_three_quarter: "正面四分之三角度", side: "侧面", top_down: "俯拍",
      low_angle: "低角度仰拍", eye_level: "平视", multiple: "多个有效角度"
    };
    return labels[value] || value;
  }

  function renderPromptAnalysisReview(plan) {
    const product = plan.productVisualIr;
    const style = plan.styleIr;
    const productItems = product ? [
      `商品数量：${product.productCount}`,
      `外形：${product.geometry.containerShape} / ${product.geometry.capShape} / ${product.geometry.proportions}`,
      product.materials.length ? `材质：${product.materials.join("、")}` : "",
      product.colors.length ? `颜色：${product.colors.map((item) => `${item.role} ${item.value}`).join("、")}` : "",
      ...(product.identityAnchors || []).map((anchor) => `${observationValue(anchor.type)}：${anchor.value}${anchor.confidence < 0.75 ? " · 需人工核对" : ""}`),
      ...(product.uncertainties || []).map((item) => `需人工核对：${item}`)
    ] : ["未返回商品视觉观察"];
    const styleItems = style ? [
      `来源：${style.sourceType === "image_reference" ? "风格参考图" : "文字风格描述"}`,
      `构图：${style.composition.layoutFamily} / ${observationValue(style.composition.visualDensity)} / 留白 ${observationValue(style.composition.negativeSpace)}`,
      `镜头：${observationValue(style.camera.viewAngle)} / ${style.camera.lensCharacter}`,
      `灯光：${style.lighting.key} / ${observationValue(style.lighting.contrast)} / ${style.lighting.shadow}`,
      `配色：${[...style.palette.dominant, ...style.palette.accent].join("、")}`,
      style.graphicMotifs.length ? `图形元素：${style.graphicMotifs.join("、")}` : ""
    ] : ["未返回风格观察"];
    const reviewed = plan.reviewedObservations || {};
    document.querySelector("#temuProductObservations").innerHTML = observationEditor(
      "temuProductObservationsInput",
      Array.isArray(reviewed.product) ? reviewed.product : productItems
    );
    document.querySelector("#temuStyleObservations").innerHTML = observationEditor(
      "temuStyleObservationsInput",
      Array.isArray(reviewed.style) ? reviewed.style : styleItems
    );
    const claimTarget = document.querySelector("#temuClaimReview");
    const claims = plan.claimRegistry || [];
    claimTarget.innerHTML = claims.length ? `<h4>卖点与图片英文文案</h4>${claims.map((claim) => {
      const suggestion = claim.copyCandidates?.find((copy) => copy.status === "approved")
        || claim.copyCandidates?.find((copy) => copy.status === "suggested")
        || claim.copyCandidates?.[0];
      const checked = ["approved", "verified"].includes(claim.status) ? " checked" : "";
      return `<article class="temu-claim-review" data-claim-id="${escape(claim.claimId)}">
        <label class="temu-claim-check"><input type="checkbox" data-claim-verified${checked}><span><b>${escape(claim.value)}</b><small>勾选表示你已核验该卖点真实有效</small></span></label>
        <label><span>图片内英文文案</span><input data-claim-copy data-copy-id="${escape(suggestion?.copyId || `copy_${claim.claimId}_approved`)}" value="${escape(suggestion?.text || "")}" placeholder="1–8 个英文单词"></label>
      </article>`;
    }).join("")}` : "<p>没有待核验卖点；可直接确认商品与风格观察。</p>";
    document.querySelector("#temuAnalysisState").textContent = "待人工确认";
    const actionStatus = document.querySelector("#temuAnalysisActionStatus");
    actionStatus.textContent = "";
    actionStatus.dataset.tone = "";
  }

  function renderGenerationConfirmation(summary, plan = state.plan) {
    const card = document.querySelector("#temuGenerationConfirmation");
    const target = document.querySelector("#temuGenerationConfirmationSummary");
    const generateButton = document.querySelector("#temuGenerateSuite");
    if (!target) {
      if (card) card.hidden = true;
      return;
    }
    if (!summary) {
      const recoverableReplan = plan?.pipelineVersion === "identity_creative_v1" && plan.status === "reviewed";
      if (recoverableReplan) {
        const failureMessage = plan.planningFailure?.message
          ? `<p class="temu-error">${escape(plan.planningFailure.message)}</p>`
          : "";
        target.innerHTML = `<header><small>创意方向已保存</small><h3>创意规划尚未完成，可修改方向后重试</h3></header>${failureMessage}`;
        if (card) card.hidden = false;
      } else if (card) {
        card.hidden = true;
      }
      if (generateButton) generateButton.textContent = "生成整套并进入成片";
      return;
    }
    const creativeDirections = Array.isArray(summary.creativeDirections) ? summary.creativeDirections : [];
    const lockedIdentity = Array.isArray(summary.lockedIdentitySummary) ? summary.lockedIdentitySummary : [];
    target.innerHTML = `<header><small>生成前确认</small><h3>先确认产品锁定与创意差异，再开始生图</h3></header>
      <section><h4>识别了什么</h4><p>${escape(summary.recognizedProduct || "已识别产品主体")}</p><p>产品身份图 ${Number(summary.identityAssetCount) || 0} 张 · 创意参考图 ${Number(summary.creativeReferenceCount) || 0} 张</p></section>
      <section><h4>锁定什么</h4><ul>${lockedIdentity.map((item) => `<li>${escape(item)}</li>`).join("")}</ul></section>
      <section><h4>将生成哪些不同创意</h4><p>计划生成 ${Number(summary.plannedImageCount) || 0} 张</p><ol>${creativeDirections.map((item) => `<li>${escape(item)}</li>`).join("")}</ol></section>`;
    if (card) card.hidden = false;
    if (generateButton) generateButton.textContent = "确认以上内容并生成整套";
  }

  async function replanIdentityCreativeDirection() {
    if (state.readOnly || state.activity.approving || state.plan?.pipelineVersion !== "identity_creative_v1") return;
    const operation = beginSuiteOperation();
    const snapshot = operationSnapshot(operation);
    const userDirection = value("temuReplanDirection");
    const retryingDetailedPrompt = Number(snapshot.plan?.planningFailure?.creativeRevision) === Number(snapshot.plan?.creativeRevision || 1)
      && userDirection === String(snapshot.plan?.userDirection || "");
    updateOperationActivity(operation, {
      approving: true,
      message: retryingDetailedPrompt
        ? "正在复用商品分析重新生成详细 Prompt，不会重新分析或启动生图…"
        : "正在按新方向重新规划，不会启动生图…",
      tone: "working"
    });
    try {
      const updated = retryingDetailedPrompt
        ? { plan: snapshot.plan, items: [] }
        : await apiRequest(`/api/prompt-optimizations/${snapshot.plan.id}/direction`, {
          method: "PATCH", body: { userDirection }
        });
      updateSuiteOperation(operation, (current) => ({
        ...current,
        plan: updated.plan,
        items: updated.items || [],
        stage: "prompts",
        activity: {
          ...(current.activity || {}), approving: true,
          message: "创意方向已保存，正在继续规划，不会启动生图…", tone: "working"
        }
      }));
      const planned = await apiRequest(`/api/prompt-optimizations/${updated.plan.id}/generate`, { method: "POST", body: {} });
      updateSuiteOperation(operation, (current) => ({
        ...current,
          plan: planned.plan,
          items: planned.items,
          analysisReviewExpanded: false,
          stage: "prompts",
        activity: {
          ...(current.activity || {}), approving: false,
          message: "已按新方向重新规划，请确认产品锁定项和创意差异。", tone: "success"
        }
      }));
    } catch (error) {
      updateOperationActivity(operation, { approving: false, message: error.message || "重新规划失败，请修改方向后重试。", tone: "error" });
      await refreshPromptExecutionLog(error.details?.stageRunId, operation);
    }
  }

  function collectClaimReview() {
    const verifiedClaimIds = [];
    const approvedCopies = [];
    document.querySelectorAll(".temu-claim-review").forEach((card) => {
      const checked = card.querySelector("[data-claim-verified]").checked;
      if (!checked) return;
      const claimId = card.dataset.claimId;
      const copyInput = card.querySelector("[data-claim-copy]");
      const copyText = copyInput.value.trim();
      if (!copyText) throw new Error("勾选真实卖点后，请确认对应的英文图片文案。");
      if (!/^[\x00-\x7F]+$/.test(copyText) || copyText.split(/\s+/).length > 8) throw new Error("英文图片文案必须为 1–8 个英文单词。");
      verifiedClaimIds.push(claimId);
      approvedCopies.push({ claimId, copyId: copyInput.dataset.copyId, text: copyText });
    });
    const sellingPointSelected = selectedSlotIds().some((slotId) => ["core_selling_point", "comparison"].includes(slotId));
    if (sellingPointSelected && document.querySelectorAll(".temu-claim-review").length && !verifiedClaimIds.length) {
      throw new Error("卖点图需要至少核验一个真实卖点并确认英文文案。");
    }
    return {
      verifiedClaimIds,
      approvedCopies,
      reviewedObservations: {
        product: lines("temuProductObservationsInput"),
        style: lines("temuStyleObservationsInput")
      }
    };
  }

  async function approvePromptAnalysis() {
    if (state.readOnly) return;
    const operation = beginSuiteOperation();
    const snapshot = operationSnapshot(operation);
    try {
      const review = collectClaimReview();
      updateOperationActivity(operation, {
        approving: true,
        message: "正在规划套图差异；如检测到构图重复，系统会自动调整冲突图位…",
        tone: "working"
      });
      const reviewed = await apiRequest(`/api/prompt-optimizations/${snapshot.plan.id}/review`, {
        method: "PATCH",
        body: review
      });
      const planned = await apiRequest(`/api/prompt-optimizations/${reviewed.plan.id}/generate`, {
        method: "POST",
        body: {}
      });
      updateSuiteOperation(operation, (current) => ({
        ...current,
        plan: planned.plan,
        items: planned.items,
        analysisReviewExpanded: false,
        stage: "prompts",
        activity: {
          ...(current.activity || {}),
          approving: false,
          message: planned.plan.agentRun?.diversityRepairApplied
            ? "已自动调整重复构图，套图 Prompt 已生成，请逐张审核。"
            : "套图 Prompt 已生成，请在右侧逐张审核。",
          tone: "success"
        }
      }));
    } catch (error) {
      const message = formatSuiteDiversityError(error, snapshot.plan);
      updateOperationActivity(operation, { approving: false, message, tone: "error" });
      await refreshPromptExecutionLog(error.details?.stageRunId, operation);
    }
  }

  function toggleSavedAnalysisReview() {
    if (state.readOnly || state.plan?.pipelineVersion === "identity_creative_v1" || !state.items.length) return;
    const operation = beginSuiteOperation();
    updateSuiteOperation(operation, (snapshot) => ({
      ...snapshot,
      analysisReviewExpanded: !snapshot.analysisReviewExpanded,
      stage: "prompts"
    }));
  }

  async function createPromptOptimizationPlan() {
    if (state.readOnly) return;
    const operation = beginSuiteOperation();
    let initialSnapshot = operationSnapshot(operation);
    if (initialSnapshot?.activity?.planning || initialSnapshot?.activity?.approving) return;
    let taskPromotion = null;
    let captured = null;
    let planningStarted = false;
    try {
      if (serverTaskInputsChanged(initialSnapshot)) {
        initialSnapshot = await forkEditedServerTask(operation, initialSnapshot);
      }
      const existingServerPlan = operation.workspaceRef.source === "server-task"
        ? initialSnapshot?.plan
        : null;
      if (existingServerPlan?.status === "reviewed") {
        updateOperationActivity(operation, {
          planning: true,
          message: "正在使用原任务、原方案和原素材继续生成 Prompt…",
          tone: "working"
        });
        planningStarted = true;
        const resumed = existingServerPlan.pipelineVersion === "identity_creative_v1"
          && existingServerPlan.identityPlanning?.status === "started"
          ? await apiRequest(`/api/prompt-optimizations/${existingServerPlan.id}/direction`, {
            method: "PATCH",
            body: { userDirection: String(existingServerPlan.userDirection || "") }
          })
          : { plan: existingServerPlan };
        const planned = await apiRequest(`/api/prompt-optimizations/${resumed.plan.id}/generate`, {
          method: "POST",
          body: {}
        });
        updateSuiteOperation(operation, (snapshot) => ({
          ...snapshot,
          plan: planned.plan,
          items: planned.items,
          stage: "prompts",
          activity: {
            ...(snapshot.activity || {}),
            planning: false,
            message: "已从原断点继续生成 Prompt，请逐张确认。",
            tone: "success"
          }
        }));
        return;
      }
      if (existingServerPlan && ["analyzed", "analysis_review", "planned", "confirmed"].includes(existingServerPlan.status)) {
        updateSuiteOperation(operation, (snapshot) => ({
          ...snapshot,
          stage: "prompts",
          activity: {
            ...(snapshot.activity || {}),
            planning: false,
            message: snapshot.items?.length
              ? "已恢复原任务的 Prompt 断点。"
              : "已恢复原任务的分析断点，请继续确认。",
            tone: "success"
          }
        }));
        return;
      }
      if (existingServerPlan?.status === "draft") {
        updateOperationActivity(operation, {
          planning: true,
          message: "正在使用原任务、原方案和原素材重新分析…",
          tone: "working"
        });
        planningStarted = true;
        const analyzed = await apiRequest(`/api/prompt-optimizations/${initialSnapshot.plan.id}/analyze`, {
          method: "POST",
          body: {}
        });
        let completedPlan = analyzed.plan;
        let completedItems = [];
        if (completedPlan.pipelineVersion === "identity_creative_v1") {
          const reviewed = await apiRequest(`/api/prompt-optimizations/${completedPlan.id}/review`, {
            method: "PATCH", body: { verifiedClaimIds: [], approvedCopies: [] }
          });
          const planned = await apiRequest(`/api/prompt-optimizations/${reviewed.plan.id}/generate`, { method: "POST", body: {} });
          completedPlan = planned.plan;
          completedItems = planned.items;
        }
        updateSuiteOperation(operation, (snapshot) => ({
          ...snapshot,
          plan: completedPlan,
          items: completedItems,
          stage: "prompts",
          activity: {
            ...(snapshot.activity || {}),
            planning: false,
            message: completedPlan.pipelineVersion === "identity_creative_v1"
              ? "识别与创意规划完成，请确认产品锁定项和套图差异。"
              : "重新分析完成，请确认商品观察和卖点文案。",
            tone: "success"
          }
        }));
        return;
      }
      const formValues = rawWorkspaceFormValues();
      captured = {
        productName: formValues.temuProductName,
        title: formValues.temuProductName,
        formValues,
        suiteSlotDrafts: rawSuiteSlotDrafts()
      };
      captured = captureDraft();
      const input = collectPromptOptimizationInput();
      inputHistory?.recordAll();
      const directTemplatePlanning = input.creativeInputMode === "curated_template";
      updateSuiteOperation(operation, (snapshot) => ({
        ...snapshot,
        ...captured,
        activity: {
          ...(snapshot.activity || {}),
          planning: true,
          message: directTemplatePlanning
            ? "正在上传素材并构思不同图位文案…"
            : "正在上传素材并分析商品与风格…",
          tone: "working"
        }
      }));
      planningStarted = true;
      const creation = await window.FrameProductCardUiAdapters.runPromptOptimizationPlanCreation({
        collectInput: () => input,
        productCardChooser: window.FrameProductCardChooser,
        uploadAssets,
        reuseAssets,
        apiRequest,
        async onTaskCreated(task) {
          updateSuiteOperation(operation, (snapshot) => ({ ...snapshot, task }));
          if (operation.workspaceRef.source === "local-draft") {
            taskPromotion = (async () => {
              const promoted = await operation.promoteDraft(operation.workspaceRef, task.id, { task });
              if (promoted.sessionExpired) return promoted;
              const nextRef = promoted.workspaceRef;
              const nextKey = suiteStore.rekey(operation.key, nextRef);
              operation.key = nextKey;
              operation.workspaceRef = nextRef;
            })();
            taskPromotion.catch(() => {});
            return taskPromotion;
          } else {
            const nextRef = { source: "server-task", id: task.id };
            const nextKey = suiteStore.rekey(operation.key, nextRef);
            operation.key = nextKey;
            operation.workspaceRef = nextRef;
          }
        },
        onAssetsReady({ standardAssets, styleAssets }) {
          updateSuiteOperation(operation, (snapshot) => ({ ...snapshot, standardAssets, styleAssets }));
        },
        onPlanCreated(plan) {
          updateSuiteOperation(operation, (snapshot) => ({ ...snapshot, plan }));
        }
      });
      if (creation.sessionExpired) return;
      clearUploadedLocalFiles(operation);
      if (creation.pending) {
        updateOperationActivity(operation, { restoredPreparationPending: true });
        scheduleRestoredPreparationRefresh(operation.workspaceRef);
        return;
      }
      if (taskPromotion) await taskPromotion;
      let completedPlan = creation.plan;
      let completedItems = [];
      if (creation.plan.pipelineVersion === "identity_creative_v1") {
        const reviewed = await apiRequest(`/api/prompt-optimizations/${creation.plan.id}/review`, {
          method: "PATCH", body: { verifiedClaimIds: [], approvedCopies: [] }
        });
        const planned = await apiRequest(`/api/prompt-optimizations/${reviewed.plan.id}/generate`, { method: "POST", body: {} });
        completedPlan = planned.plan;
        completedItems = planned.items;
      }
      updateSuiteOperation(operation, (snapshot) => ({
        ...snapshot,
        task: creation.task,
        standardAssets: creation.standardAssets,
        styleAssets: creation.styleAssets,
        plan: completedPlan,
        items: completedItems,
        stage: "prompts",
        activity: {
          ...(snapshot.activity || {}),
          planning: false,
          message: completedPlan.pipelineVersion === "identity_creative_v1"
            ? (completedPlan.creativeInputMode === "curated_template"
              ? "不同图位文案与套图 Prompt 已生成，请逐张确认。"
              : "识别与创意规划完成，请确认产品锁定项和套图差异。")
            : "分析完成，请先确认商品观察和卖点文案。",
          tone: "success"
        }
      }));
    } catch (error) {
      if (taskPromotion) {
        try {
          await taskPromotion;
        } catch (promotionError) {
          error = promotionError;
        }
      }
      updateSuiteOperation(operation, (snapshot) => ({
        ...snapshot,
        ...(!planningStarted && captured ? captured : {}),
        activity: {
          ...(snapshot.activity || {}),
          planning: false,
          message: error.code === "PIPELINE_DISABLED"
            ? "Nano Banana Pro 链路尚未开启，请切换到 GPT Image 2 后重试，或联系管理员开启该链路。"
            : (error.message || "方案生成失败，请重试。"),
          tone: "error"
        }
      }));
      await refreshPromptExecutionLog(error.details?.stageRunId, operation);
    }
  }

  function itemCardMarkup(item) {
    const lockedFacts = item.lockedFacts.map((fact) => `<span>${escape(fact)}</span>`).join("");
    const identityOwned = item.pipelineVersion === "identity_creative_v1";
    const saving = state.activity.savingItemId === item.id;
    const generating = state.activity.generatingItemId === item.id;
    const generated = [...state.jobs, ...state.versions].some((entry) => (
      (entry?.job || entry)?.promptOptimizationItemId === item.id
    ));
    const executionPrompt = item.renderedPromptText || item.imagePrompt || "";
    const executionPromptMarkup = executionPrompt
      ? `<label><span>实际执行 Prompt（本次已送入模型）</span><textarea rows="10" readonly data-temu-execution-prompt>${escape(executionPrompt)}</textarea></label>`
      : "";
    const itemStatus = saving ? "保存中…" : generating ? "正在启动生成…" : "等待审核";
    const actions = state.readOnly
      ? '<div class="temu-item-actions"><span data-temu-item-status>\u53ea\u8bfb</span></div>'
      : `<div class="temu-item-actions"><span data-temu-item-status>${identityOwned ? "技术 Prompt 由系统锁定" : itemStatus}</span>${identityOwned ? "" : `<button type="button" class="secondary-button" data-temu-save ${saving ? "disabled" : ""}>保存 Prompt</button>`}<button type="button" class="primary-button" data-temu-generate${generated ? ' data-generated="true"' : ""} ${state.plan?.status === "confirmed" && !generating ? "" : "disabled"}>${generated ? "重新生成此图" : "生成此图"}</button></div>`;
    return `<article class="temu-plan-item" data-temu-item-id="${escape(item.id)}" data-slot-instance-id="${escape(item.slotInstanceId)}">
      <header><div><small>第 ${escape(item.slotIndex)} 张 · ${escape(item.slotType || item.slotId)}</small><h4>${escape(item.objective)}</h4></div><span>Prompt V${item.promptVersion}</span></header>
      <div class="temu-locked-facts"><b>不可改写的产品事实</b><div>${lockedFacts || "<span>以标准产品图为准</span>"}</div></div>
      <label><span>图片内英文广告文案</span><input value="${escape(item.englishAdCopy)}" data-temu-english-copy${identityOwned ? " readonly" : ""}></label>
       <p class="temu-copy-meaning"><b>中文释义：</b>${escape(item.englishAdCopyChineseMeaning || "请按已核验卖点理解英文原文")}</p>
       <p class="temu-copy-note">成图使用上方英文原文；中文释义仅供审核，不会传给生图模型。</p>
       <label><span>中文生图 Prompt</span><textarea rows="8" data-temu-prompt${identityOwned ? " readonly" : ""}>${escape(item.chinesePrompt)}</textarea></label>
       ${executionPromptMarkup}
       <details class="temu-technical-details"><summary>技术详情</summary><pre>${escape(JSON.stringify(item.creativePlan || {}, null, 2))}</pre></details>
      ${actions}
    </article>`;
  }

  function renderPromptOptimizationItems(detail) {
    const container = document.querySelector("#temuPlanItems");
    container.innerHTML = detail.items.map(itemCardMarkup).join("");
    container.querySelectorAll("[data-temu-item-id]").forEach((card) => {
      card.querySelector("[data-temu-save]")?.addEventListener("click", () => savePromptCard(card));
      card.querySelector("[data-temu-generate]")?.addEventListener("click", () => generatePromptItem(card));
    });
    applyReadOnlyState();
  }

  function capturePromptCard(card) {
    return {
      itemId: card.dataset.temuItemId,
      chinesePrompt: card.querySelector("[data-temu-prompt]").value.trim(),
      englishAdCopy: card.querySelector("[data-temu-english-copy]").value.trim(),
      generated: card.querySelector("[data-temu-generate]")?.dataset.generated === "true"
    };
  }

  async function savePromptCard(cardOrDraft, existingOperation = null) {
    const operation = existingOperation || beginSuiteOperation();
    const snapshot = operationSnapshot(operation);
    if (snapshot?.readOnly) return false;
    const draft = cardOrDraft?.itemId ? cardOrDraft : capturePromptCard(cardOrDraft);
    const { itemId, chinesePrompt, englishAdCopy } = draft;
    updateOperationActivity(operation, { savingItemId: itemId, message: "保存 Prompt 中…", tone: "working" });
    try {
      const data = await apiRequest(`/api/prompt-optimization-items/${itemId}/prompt`, { method: "PATCH", body: { chinesePrompt, englishAdCopy } });
      updateSuiteOperation(operation, (current) => ({
        ...current,
        items: current.items.map((item) => item.id === itemId ? data.item : item),
        activity: {
          ...(current.activity || {}), savingItemId: null,
          message: `已保存 V${data.item.promptVersion}`, tone: "success"
        }
      }));
      return true;
    } catch (error) {
      updateOperationActivity(operation, { savingItemId: null, message: error.message, tone: "error" });
      return false;
    }
  }

  async function generatePromptItem(card) {
    const operation = beginSuiteOperation();
    const snapshot = operationSnapshot(operation);
    if (snapshot?.readOnly) return;
    const draft = capturePromptCard(card);
    const itemId = draft.itemId;
    const actionPath = draft.generated ? "regenerate" : "generation-jobs";
    updateOperationActivity(operation, { generating: true, generatingItemId: itemId, message: "正在启动生成…", tone: "working" });
    try {
      const started = await apiRequest(`/api/prompt-optimization-items/${itemId}/${actionPath}`, {
        method: "POST", body: { modelConfig: { ...selectedModelConfig(snapshot.plan?.pipelineVersion), size: selectedSuiteRatio(), quality: "high" } }
      });
      const startedJob = started.job || started;
      updateSuiteOperation(operation, (current) => ({
        ...current,
        jobs: [...current.jobs.filter((job) => (job?.job || job)?.id !== startedJob.id), startedJob],
        resultDetail: null,
        stage: "results",
        activity: {
          ...(current.activity || {}), generating: false, generatingItemId: null,
          message: "已启动，前往成片查看进度", tone: "success", openResults: true
        }
      }));
    } catch (error) {
      updateOperationActivity(operation, {
        generating: false,
        generatingItemId: null,
        message: error.message || "生成失败",
        tone: "error"
      });
    }
  }

  async function generatePromptSuite() {
    const operation = beginSuiteOperation();
    const snapshot = operationSnapshot(operation);
    if (snapshot?.readOnly) return;
    const cardDrafts = [...document.querySelectorAll("[data-temu-item-id]")].map(capturePromptCard);
    let plan = snapshot.plan;
    let items = snapshot.items;
    const regenerateSlotIds = completedSuiteRegenerationSlotIds(snapshot);
    updateOperationActivity(operation, { generating: true, message: "正在保存 Prompt 并启动整套生成…", tone: "working" });
    try {
      for (const draft of cardDrafts) {
        const item = items.find((candidate) => candidate.id === draft.itemId);
        const prompt = draft.chinesePrompt;
        const englishAdCopy = draft.englishAdCopy;
        if (prompt !== item.chinesePrompt || englishAdCopy !== item.englishAdCopy) {
          const saved = await savePromptCard(draft, operation);
          if (!saved) throw new Error("存在未保存成功的 Prompt，请修正后再生成。");
          items = operationSnapshot(operation).items;
        }
      }
      if (plan.status !== "confirmed") {
        const confirmed = await apiRequest(`/api/prompt-optimizations/${plan.id}/confirm`, { method: "POST", body: {} });
        plan = confirmed.plan;
        updateSuiteOperation(operation, (current) => ({ ...current, plan }));
      }
      const started = await apiRequest(`/api/prompt-optimizations/${plan.id}/generate-suite`, {
        method: "POST",
        body: {
          modelConfig: { ...selectedModelConfig(plan.pipelineVersion), size: selectedSuiteRatio(), quality: "high" },
          ...(regenerateSlotIds.length ? { regenerateSlotIds } : {})
        }
      });
      updateSuiteOperation(operation, (current) => ({
        ...current,
        plan,
        jobs: started.jobs.map((entry) => entry.job || entry),
        resultDetail: null,
        stage: "results",
        activity: {
          ...(current.activity || {}), generating: false,
          message: `已启动 ${started.jobs.length} 个图位，图片完成后会逐张显示。`, tone: "success", openResults: true
        }
      }));
    } catch (error) {
      updateOperationActivity(operation, {
        generating: false,
        message: error.message || "整套生成启动失败。",
        tone: "error"
      });
    }
  }

  async function cancelGeneration() {
    const operation = beginSuiteOperation();
    const snapshot = operationSnapshot(operation);
    const taskId = snapshot?.task?.id || snapshot?.plan?.taskId;
    if (!taskId || !snapshot.jobs.length) return;
    updateOperationActivity(operation, { message: "正在取消生成…", tone: "working" });
    try {
      await apiRequest(`/api/tasks/${taskId}/generation-cancellation`, { method: "POST" });
      updateSuiteOperation(operation, (current) => ({
        ...current,
        jobs: current.jobs.map((entry) => ({ ...(entry?.job || entry), status: "cancelled" })),
        activity: {
          ...(current.activity || {}),
          generating: false,
          message: "已取消生成；已提交到上游的图片仍可能进入历史。",
          tone: "success"
        }
      }));
    } catch (error) {
      updateOperationActivity(operation, { message: `取消生成失败：${error.message}`, tone: "error" });
    }
  }

  async function openFidelityReview({ versionId, slotInstanceId } = {}) {
    const operation = beginSuiteOperation();
    if (!versionId) {
      updateSuiteOperation(operation, (snapshot) => ({
        ...snapshot,
        stage: "results",
        verificationReview: { error: "当前图位还没有可审核的生成版本。", slotInstanceId }
      }));
      return;
    }
    updateSuiteOperation(operation, (snapshot) => ({
      ...snapshot,
      stage: "results",
      verificationReview: { versionId, slotInstanceId, loading: true }
    }));
    try {
      const data = await apiRequest(`/api/versions/${versionId}/verification-report`);
      updateSuiteOperation(operation, (snapshot) => ({
        ...snapshot,
        verificationReview: { versionId, slotInstanceId, report: data.report, loading: false }
      }));
    } catch (error) {
      updateSuiteOperation(operation, (snapshot) => ({
        ...snapshot,
        verificationReview: {
          versionId,
          slotInstanceId,
          loading: false,
          error: error.message || "保真报告加载失败"
        }
      }));
    }
  }

  function renderVerificationReport(container, report, context = {}) {
    const epoch = context.epoch ?? workspaceEpoch;
    const labels = { passed: "保真通过", failed: "验证未通过", manual_review_required: "需人工确认" };
    const verificationCheckLabels = {
      package_text: "包装文字",
      logo: "品牌标志",
      sku: "产品规格",
      product_count: "产品数量",
      package_shape: "包装外形",
      primary_color: "主体颜色",
      material_transparency: "材质与透明度",
      structure_proportion: "关键结构与比例",
      english_ad_copy: "英文广告文案",
      unapproved_text: "未授权画面文字",
      image_quality: "图像质量"
    };
    const checkStateLabels = { match: "一致", mismatch: "不一致", unknown: "无法确认" };
    const checks = report.checks.map((check) => `<li data-state="${check.state}" data-check-key="${escape(check.key)}"><b>${escape(verificationCheckLabels[check.key] || check.key)}</b><span>${escape(checkStateLabels[check.state] || check.state)}</span><p>${escape(check.reason || `评分 ${Math.round(check.score * 100)}`)}</p><code>${escape(check.key)}</code></li>`).join("");
    const resolveAssetUrl = (asset) => {
      const url = asset?.thumbnailUrl || asset?.url || "";
      return /^(https?:|data:)/i.test(url) ? url : `${apiBaseUrl}${url}`;
    };
    const standardImages = (report.standardAssets || []).map((asset) => (
      `<figure><img src="${escape(resolveAssetUrl(asset))}" alt="产品标准原图"><figcaption>产品标准原图</figcaption></figure>`
    )).join("");
    const generatedAsset = report.generatedAsset || context.asset;
    const generatedImage = generatedAsset
      ? `<figure><img src="${escape(resolveAssetUrl(generatedAsset))}" alt="生成结果"><figcaption>生成结果</figcaption></figure>`
      : "";
    container.innerHTML = `<div class="temu-verification-report">
      <div class="temu-verification-images">${generatedImage}</div>
      <div class="temu-verification-status" data-status="${report.status}"><b>${labels[report.status]}</b><span>综合评分 ${Math.round(report.score * 100)}</span></div>
      <details class="temu-standard-evidence">
        <summary>查看产品保真依据与核验详情</summary>
        <div class="temu-verification-trace">
          <span>核验服务：${escape(report.provider || "unknown")}</span>
          <span>模型：${escape(report.model || "unknown")}</span>
          <span>执行 ID：${escape(report.executionId || "未提供")}</span>
          <span>耗时：${Number(report.elapsedMs) || 0} ms</span>
          <span>核验时间：${escape(report.createdAt || "未知")}</span>
        </div>
        <div class="temu-standard-evidence-images">${standardImages || "<p>暂无产品标准原图</p>"}</div>
        <ul>${checks}</ul>
      </details>
      ${report.status === "manual_review_required" && !state.readOnly ? '<div class="temu-manual-review"><button type="button" class="secondary-button fidelity-auto-retry">重新自动核验</button><input placeholder="填写人工核对依据"><button type="button" class="secondary-button fidelity-manual-approve">人工确认通过</button></div>' : ""}
    </div>`;
    const retryButton = container.querySelector(".fidelity-auto-retry");
    retryButton?.addEventListener("click", async () => {
      const operation = beginSuiteOperation();
      const snapshot = operationSnapshot(operation);
      const versionId = snapshot.verificationReview?.versionId || context.version.id;
      updateOperationActivity(operation, { verifying: true });
      try {
        const data = await apiRequest(`/api/versions/${versionId}/verification-report/retry`, { method: "POST" });
        updateSuiteOperation(operation, (current) => ({
          ...current,
          resultDetail: null,
          verificationReview: {
            ...(current.verificationReview || {}), versionId, report: data.report, loading: false, error: null
          },
          activity: { ...(current.activity || {}), verifying: false, openResults: true }
        }));
      } catch (error) {
        updateOperationActivity(operation, {
          verifying: false,
          message: error.message || "重新核验失败",
          tone: "error"
        });
      }
    });
    const manualButton = container.querySelector(".fidelity-manual-approve");
    manualButton?.addEventListener("click", async () => {
      if (epoch !== workspaceEpoch) return;
      const reason = container.querySelector(".temu-manual-review input").value.trim();
      if (!reason) return;
      const operation = beginSuiteOperation();
      const snapshot = operationSnapshot(operation);
      const versionId = snapshot.verificationReview?.versionId || context.version.id;
      updateOperationActivity(operation, { verifying: true });
      try {
        const data = await apiRequest(`/api/versions/${versionId}/verification-report/manual-approve`, { method: "POST", body: { reason } });
        updateSuiteOperation(operation, (current) => ({
          ...current,
          resultDetail: null,
          verificationReview: {
            ...(current.verificationReview || {}), versionId, report: data.report, loading: false, error: null
          },
          activity: { ...(current.activity || {}), verifying: false, openResults: true }
        }));
      } catch (error) {
        updateOperationActivity(operation, { verifying: false, message: error.message, tone: "error" });
      }
    });
  }

  renderSuitePositions();
  syncPipelineModeUi("legacy_v5");
  document.querySelector("#temuSuitePositions").addEventListener("input", (event) => {
    if (state.readOnly) return;
    if (!event.target.matches("[data-suite-slot-type], [data-suite-slot-direction]")) return;
    syncSuiteSlotDraftsFromDom();
    invalidateCurrentPlan();
  });
  document.querySelector("#temuSuitePositions").addEventListener("click", (event) => {
    if (state.readOnly) return;
    const removeButton = event.target.closest("[data-suite-slot-remove]");
    if (!removeButton || suiteSlotDrafts.length <= MIN_SUITE_SLOTS) return;
    syncSuiteSlotDraftsFromDom();
    const row = removeButton.closest("[data-suite-slot-index]");
    suiteSlotDrafts.splice(Number(row.dataset.suiteSlotIndex) - 1, 1);
    renderSuitePositions();
    invalidateCurrentPlan();
  });
  document.querySelector("#temuAddSuiteSlot").addEventListener("click", () => {
    if (state.readOnly) return;
    if (suiteSlotDrafts.length >= MAX_SUITE_SLOTS) return;
    syncSuiteSlotDraftsFromDom();
    suiteSlotDrafts.push({ slotType: DEFAULT_SUITE_TYPES[suiteSlotDrafts.length] || "hero", userDirection: "" });
    renderSuitePositions();
    invalidateCurrentPlan();
  });
  document.querySelector("#temuCreatePlan").addEventListener("click", createPromptOptimizationPlan);
  document.querySelector("#temuReturnToAnalysis")?.addEventListener("click", toggleSavedAnalysisReview);
  document.querySelector("#temuCopyForeignTask")?.addEventListener("click", copyForeignTask);
  document.querySelector("#temuApproveAnalysis").addEventListener("click", approvePromptAnalysis);
  document.querySelector("#temuGenerateSuite").addEventListener("click", generatePromptSuite);
  document.querySelector("#temuCancelGeneration").addEventListener("click", cancelGeneration);
  document.querySelector("#temuReplanCreative").addEventListener("click", replanIdentityCreativeDirection);
  document.querySelector("#temuPromptPipelineVersion").addEventListener("change", () => {
    syncPipelineModeUi();
    if (state.plan) invalidateCurrentPlan();
    captureDraft();
  });
  document.querySelector("#temuSuiteRatio")?.addEventListener("change", captureDraft);
  document.querySelector("#temuCreativeInputMode")?.addEventListener("change", () => {
    syncCreativeInputModeUi();
    if (value("temuCreativeInputMode") === "curated_template" && !value("temuSuiteTemplateDraft")) {
      try {
        global.FrameSuiteBriefTemplates?.applySuiteBriefTemplateToForm(document);
      } catch (error) {
        setFormStatus(error.message, "error");
      }
    }
    if (state.plan) invalidateCurrentPlan();
    captureDraft();
  });
  document.querySelector("#temuSuiteTemplateId")?.addEventListener("change", (event) => {
    const template = global.FrameSuiteBriefTemplates?.listSuiteBriefTemplates()
      .find((candidate) => candidate.id === event.target.value);
    if (template) {
      document.querySelector("#temuSuiteTemplateMarket").value = template.targetMarket;
      document.querySelector("#temuSuiteTemplateImageCount").value = String(template.imageCount);
      document.querySelector("#temuSuiteTemplateShadeCount").value = String(template.shadeCount);
    }
    global.FrameSuiteBriefTemplates?.applySuiteBriefTemplateToForm(document);
    if (state.plan) invalidateCurrentPlan();
    captureDraft();
  });
  document.querySelector("#temuApplySuiteTemplate")?.addEventListener("click", () => {
    try {
      global.FrameSuiteBriefTemplates?.applySuiteBriefTemplateToForm(document);
      if (state.plan) invalidateCurrentPlan();
      captureDraft();
      setFormStatus("已按当前细节更新套图概括提示词。", "success");
    } catch (error) {
      setFormStatus(error.message, "error");
    }
  });
  ["temuProductIdentityFiles", "temuCreativeReferenceFiles"].forEach((inputId) => {
    document.querySelector(`#${inputId}`)?.addEventListener("change", (event) => {
      setLocalFiles(inputId, event.target.files || []);
      captureDraft();
    });
  });
  document.querySelectorAll("[data-local-file-picker]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.preventDefault();
      const input = document.querySelector(`#${button.dataset.localFilePicker}`);
      if (!input) return;
      input.disabled = false;
      input.click();
    });
  });
  root.querySelectorAll("[data-temu-stage]").forEach((button) => {
    button.addEventListener("click", () => setWorkspaceStage(button.dataset.temuStage));
  });
  unifiedWorkspace?.addEventListener("wheel", handleWorkspaceWheel, { passive: false });

  global.TemuPromptOptimization = {
    createPromptOptimizationWorkspaceState,
    captureDraft,
    restoreDraft,
    collectPromptOptimizationInput,
    collectSuiteSlots,
    createPromptOptimizationPlan,
    approvePromptAnalysis,
    savePromptCard,
    generatePromptItem,
    generatePromptSuite,
    collectClaimReview,
    renderPromptAnalysisReview,
    renderGenerationConfirmation,
    replanIdentityCreativeDirection,
    renderPromptExecutionLog,
    renderPromptOptimizationItems,
    renderAgentRun,
    renderVerificationReport,
    formatSuiteDiversityError,
    setStage: setWorkspaceStage,
    focusPromptItem,
    openFidelityReview,
    setReadOnly,
    isReadOnly,
    copyForeignTask,
    renderActiveSnapshot,
    prepareWorkspace,
    setWorkspaceLoadError,
    evictWorkspace,
    purgeWorkspaces,
    getWorkspaceSnapshot(key) {
      return suiteStore.get(key);
    },
    async openServerTask(detail, context = {}) {
      const ref = context.workspaceRef || { source: "server-task", id: detail.task.id };
      invalidateRestoredPreparationRefresh(global.FrameSuiteWorkspaceState.suiteWorkspaceKey(ref));
      const readOnly = Boolean(
        detail?.readOnly
        || (detail?.task && !window.FrameWorkspaceAccess?.canMutate(detail.task.ownerUserId))
      );
      const restoredSnapshot = global.FrameSuiteWorkspaceState.snapshotFromTaskDetail(detail);
      suiteStore.activate(ref, {
        ...restoredSnapshot,
        task: detail.task,
        resultDetail: detail,
        resultContext: context,
        readOnly,
        loadError: null,
        activity: { ...restoredSnapshot.activity, loading: false }
      });
      await activeRender;
      scheduleRestoredPreparationRefresh(ref);
    },
    disposeActiveTask() {
      workspaceEpoch += 1;
      ["temuProductIdentityFiles", "temuCreativeReferenceFiles"].forEach((inputId) => setLocalFiles(inputId, []));
      window.FrameSuiteWorkspace?.disposeActiveTask?.();
    },
    openTask(detail) {
      if (detail?.task && state.task?.id !== detail.task.id) {
        state.copying = false;
        state.copyRequestId = "";
      }
      if (detail?.task) state.task = detail.task;
      const readOnly = Boolean(
        detail?.readOnly
        || (detail?.task && !window.FrameWorkspaceAccess?.canMutate(detail.task.ownerUserId))
      );
      setReadOnly(readOnly);
      state.foreignTask = Boolean(
        state.task
        && state.readOnly
        && global.FrameWorkspaceAccess?.isForeignAdmin?.(state.task.ownerUserId)
      );
      renderForeignTaskNotice();
    }
  };
  return global.TemuPromptOptimization;
  }

  global.FramePromptOptimizationWorkspace = { mount };
}(window));
