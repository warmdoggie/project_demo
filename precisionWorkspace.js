(function precisionWorkspaceModule() {
  const FULL_IMAGE_REGION = Object.freeze({ x: 0, y: 0, width: 1, height: 1 });
  let requestClient = null;
  let imageModelSelectionController = null;
  let activeOpenToken = 0;
  let completedOpen = null;
  let activeEditOperation = null;

  const state = {
    opened: false,
    loading: false,
    taskId: null,
    itemId: null,
    workspace: null,
    sourceAsset: null,
    sourceVersion: null,
    currentAsset: null,
    currentVersion: null,
    replacementAssets: [],
    referenceAssets: [],
    manualAsset: null,
    sourceDimensions: null,
    libraryTaskAssets: new Map(),
    readOnly: false
  };

  let localSourcePreviewUrl = null;

  function clearLocalSourcePreview() {
    if (!localSourcePreviewUrl) return;
    URL.revokeObjectURL(localSourcePreviewUrl);
    localSourcePreviewUrl = null;
  }

  function showLocalSourcePreview(file) {
    clearLocalSourcePreview();
    localSourcePreviewUrl = URL.createObjectURL(file);
    showPreview("precisionSourcePreview", "precisionSourceEmpty", localSourcePreviewUrl);
    showPreview("precisionCurrentPreview", "precisionCurrentEmpty", localSourcePreviewUrl);
  }

  const readOnlyControlIds = [
    "precisionTitle", "precisionImageType", "precisionOutputSize", "precisionLayout",
    "precisionStyle", "precisionModelProfile", "precisionCopyPlacement", "precisionProductAngle",
    "precisionSourceFile", "precisionReplacementFile", "precisionAngleFile", "precisionLayoutFile",
    "precisionOperationType", "precisionRegion", "precisionLockedElements", "precisionAllowedChanges",
    "precisionInstruction", "precisionRunEdit", "precisionManualFile", "precisionRegisterManual"
  ];

  function setReadOnly(value) {
    state.readOnly = Boolean(value);
    readOnlyControlIds.map(byId).filter(Boolean).forEach((control) => {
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

  function isReadOnly() {
    return state.readOnly;
  }

  const precisionLibraryRoles = {
    precisionSourceFile: "source_image",
    precisionReplacementFile: "replacement_reference",
    precisionAngleFile: "product_angle",
    precisionLayoutFile: "layout_reference"
  };

  const byId = (id) => document.getElementById(id);
  const list = (value) => String(value || "").split(/[，,、\n]/).map((item) => item.trim()).filter(Boolean);
  const assetUrl = (asset) => asset?.url?.startsWith("http") ? asset.url : `${window.location.origin}${asset?.url || ""}`;

  function editOperationIsCurrent(operation) {
    return activeEditOperation === operation
      && operation.openToken === activeOpenToken
      && (!operation.taskId || operation.taskId === state.taskId)
      && (!operation.itemId || operation.itemId === state.itemId)
      && !operation.controller.signal.aborted;
  }

  function invalidateEditOperation() {
    activeEditOperation?.controller.abort();
    activeEditOperation = null;
  }

  async function captureEditOperation() {
    invalidateEditOperation();
    const preparation = {
      openToken: activeOpenToken,
      controller: new AbortController()
    };
    activeEditOperation = preparation;
    await ensureWorkspace({
      signal: preparation.controller.signal,
      isCurrent: () => editOperationIsCurrent(preparation)
    });
    if (!editOperationIsCurrent(preparation) || !state.taskId || !state.itemId) {
      throw Object.assign(new Error("Precision workspace changed"), { name: "AbortError" });
    }
    const operation = Object.freeze({
      taskId: state.taskId,
      itemId: state.itemId,
      openToken: preparation.openToken,
      controller: preparation.controller
    });
    activeEditOperation = operation;
    return operation;
  }

  function updateDeliverySummary(dimensions, failed = false) {
    byId("precisionDeliverySize").textContent = failed
      ? "尺寸读取失败 · 交付仍随原稿"
      : window.PrecisionSourceMetadata.deliveryLabel(dimensions);
  }

  function dimensionsFromAsset(asset) {
    const width = Number(asset?.width ?? asset?.metadata?.width);
    const height = Number(asset?.height ?? asset?.metadata?.height);
    return Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0
      ? { width: Math.round(width), height: Math.round(height) }
      : null;
  }

  async function readSourceDimensions(source) {
    const stored = dimensionsFromAsset(source);
    if (stored) return stored;
    if (!source) return null;
    const temporaryUrl = typeof Blob !== "undefined" && source instanceof Blob;
    const url = temporaryUrl ? URL.createObjectURL(source) : typeof source === "string" ? source : assetUrl(source);
    if (!url) return null;
    try {
      return await new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
        image.onerror = () => reject(new Error("无法读取原稿尺寸"));
        image.src = url;
      });
    } finally {
      if (temporaryUrl) URL.revokeObjectURL(url);
    }
  }

  async function updateSourceDimensions(source, isCurrent = () => true) {
    if (!source) {
      if (!isCurrent()) return null;
      state.sourceDimensions = null;
      updateDeliverySummary(null);
      return null;
    }
    try {
      const dimensions = await readSourceDimensions(source);
      if (!isCurrent()) return null;
      state.sourceDimensions = dimensions;
      updateDeliverySummary(dimensions, !dimensions);
    } catch (_) {
      if (!isCurrent()) return null;
      state.sourceDimensions = null;
      updateDeliverySummary(null, true);
    }
    return state.sourceDimensions;
  }

  function feedback(message, type = "") {
    const element = byId("precisionFeedback");
    element.textContent = message;
    element.className = `suite-feedback ${type}`.trim();
  }

  function precisionErrorMessage(error = {}) {
    const category = error.failureCategory || error.details?.failureCategory;
    if (error.code === "PROVIDER_CAPABILITY_UNSUPPORTED") {
      return "当前图片模型不支持严格区域精修，请切换已验证精确编辑能力的模型。";
    }
    if (category === "content_policy") {
      return "输入图片或描述可能触发供应商内容审核，请调整后重试";
    }
    if (["authentication", "credit"].includes(category)) {
      return "APIMart 鉴权失败或余额不足，请检查账号配置后重试；系统不会自动重复计费。";
    }
    if (category === "validation") {
      return "APIMart 拒绝了精修参数，请检查模型、参考图尺寸和编辑区域设置。";
    }
    if (error.recoveryPending || category === "timeout") {
      return "上游任务状态暂未确认，系统将只恢复查询，不会重新提交计费任务。";
    }
    return error.message || "精修生成失败";
  }

  function precisionJobFailure(job = {}) {
    const failedSlot = Array.isArray(job.slots)
      ? job.slots.find((slot) => slot.status === "failed")
      : null;
    return {
      message: failedSlot?.lastErrorMessage
        || failedSlot?.errorMessage
        || job.lastErrorMessage
        || "精修生成失败",
      failureCategory: failedSlot?.failureCategory || job.failureCategory,
      recoveryPending: failedSlot?.recoveryPending ?? job.recoveryPending
    };
  }

  function setBusy(button, busy, copy) {
    button.disabled = busy;
    if (!button.dataset.originalCopy) button.dataset.originalCopy = button.innerHTML;
    button.innerHTML = busy ? copy : button.dataset.originalCopy;
  }

  function brief() {
    const automatic = window.PrecisionSourceMetadata.automaticBrief({
      itemNumber: 1,
      operationType: byId("precisionOperationType").value,
      dimensions: state.sourceDimensions
    });
    return {
      ...automatic,
      productionGoal: [
        byId("precisionLayout").value,
        byId("precisionStyle").value,
        byId("precisionModelProfile").value,
        byId("precisionCopyPlacement").value,
        byId("precisionProductAngle").value
      ].filter(Boolean).join("；")
    };
  }

  async function ensureWorkspace(context = {}) {
    if (state.itemId || state.loading) return;
    const isCurrent = context.isCurrent || (() => true);
    state.loading = true;
    feedback("正在建立精确制作单……");
    try {
      const input = brief();
      const taskData = await requestClient("/api/tasks", {
        method: "POST",
        signal: context.signal,
        body: {
          title: input.title || "精确需求制作",
          productName: input.title || "待确认产品",
          platform: "Amazon",
          workflowType: "precision",
          imageTypes: [input.imageType],
          brief: {
            layoutRequirement: byId("precisionLayout").value,
            visualStyle: byId("precisionStyle").value,
            modelProfile: byId("precisionModelProfile").value,
            copyPlacement: byId("precisionCopyPlacement").value,
            productAngle: byId("precisionProductAngle").value,
            outputSize: input.outputSize
          },
          constraints: ["source_preservation", "reference_match", "manual_review"]
        }
      });
      if (!isCurrent()) return;
      const taskId = taskData.task.id;
      const itemData = await requestClient(`/api/tasks/${taskId}/precision-items`, {
        method: "POST",
        signal: context.signal,
        body: { ...input, operationType: byId("precisionOperationType").value }
      });
      if (!isCurrent()) return;
      state.taskId = taskId;
      state.itemId = itemData.item.id;
      feedback("制作单已建立，请上传待精修原稿。", "success");
    } catch (error) {
      if (!isCurrent() || error?.name === "AbortError") return;
      feedback(`无法建立制作单：${error.message}`, "error");
      throw error;
    } finally {
      state.loading = false;
    }
  }

  async function uploadRoleFiles(input) {
    await ensureWorkspace();
    const files = [...input.files];
    if (!files.length) return [];
    const formData = new FormData();
    files.forEach((file) => formData.append("files", file));
    formData.append("type", input.dataset.precisionRole);
    formData.append("metadata", JSON.stringify({ precisionItemId: state.itemId }));
    const data = await requestClient(`/api/tasks/${state.taskId}/assets/upload`, { method: "POST", body: formData });
    return data.assets || [];
  }

  async function resolveLibrarySelections(operation) {
    if (!editOperationIsCurrent(operation)) return false;
    const selectedSource = window.FrameAssetLibrary?.get("precisionSourceFile")?.[0];
    if (selectedSource) await updateSourceDimensions(selectedSource, () => editOperationIsCurrent(operation));
    if (!editOperationIsCurrent(operation)) return false;
    for (const [inputId, role] of Object.entries(precisionLibraryRoles)) {
      const selected = window.FrameAssetLibrary?.get(inputId) || [];
      const resolved = [];
      for (const reference of selected) {
        const cacheKey = `${inputId}:${reference.id}`;
        let taskAsset = state.libraryTaskAssets.get(cacheKey);
        if (!taskAsset) {
          const data = await requestClient(`/api/tasks/${operation.taskId}/assets/from-reference-library`, {
            method: "POST",
            signal: operation.controller.signal,
            body: {
              referenceAssetIds: [reference.id],
              type: role,
              metadata: { precisionItemId: operation.itemId },
              selectionMode: "single"
            }
          });
          if (!editOperationIsCurrent(operation)) return false;
          taskAsset = data.assets?.[0];
          if (taskAsset) state.libraryTaskAssets.set(cacheKey, taskAsset);
        }
        if (taskAsset) resolved.push(taskAsset);
      }
      if (role === "source_image" && resolved[0] && state.sourceAsset?.id !== resolved[0].id) {
        state.sourceAsset = resolved[0];
        state.currentAsset = resolved[0];
        const data = await requestClient(`/api/precision-items/${operation.itemId}/source-versions`, {
          method: "POST",
          signal: operation.controller.signal,
          body: { assetId: resolved[0].id, title: "素材库原稿 V1" }
        });
        if (!editOperationIsCurrent(operation)) return false;
        state.sourceVersion = data.version;
        state.currentVersion = data.version;
      } else if (role === "replacement_reference" && resolved.length) {
        state.replacementAssets = [...new Map([...state.replacementAssets, ...resolved].map((asset) => [asset.id, asset])).values()];
      }
    }
    const libraryReferences = [...state.libraryTaskAssets.entries()]
      .filter(([key]) => (key.startsWith("precisionAngleFile:") || key.startsWith("precisionLayoutFile:")))
      .map(([, asset]) => asset);
    state.referenceAssets = [...new Map([...state.referenceAssets, ...libraryReferences].map((asset) => [asset.id, asset])).values()];
    return true;
  }

  function referenceAssetsForInput(inputId) {
    if (inputId === "precisionReplacementFile") return state.replacementAssets;
    const role = precisionLibraryRoles[inputId];
    return state.referenceAssets.filter((asset) => asset.type === role);
  }

  function updateReferenceLabel(inputId, count) {
    const labels = {
      precisionReplacementFile: "precisionReplacementLabel",
      precisionAngleFile: "precisionAngleLabel",
      precisionLayoutFile: "precisionLayoutLabel"
    };
    byId(labels[inputId]).textContent = count
      ? inputId === "precisionReplacementFile"
        ? `已指定 ${count} 张精准替换参照`
        : `已选择 ${count} 张`
      : "从素材库选择";
  }

  function renderReferenceList(inputId, assets) {
    const referenceList = document.querySelector(`[data-precision-reference-list="${inputId}"]`);
    referenceList.innerHTML = "";
    assets.forEach((asset) => {
      const item = document.createElement("div");
      item.className = "precision-reference-item";

      const image = document.createElement("img");
      image.src = assetUrl(asset);
      image.alt = asset.fileName || "参照图";

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "precision-reference-remove";
      remove.setAttribute("aria-label", `删除 ${asset.fileName || "参照图"}`);
      remove.textContent = "×";
      remove.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        removeReference(inputId, asset);
      });

      item.append(image, remove);
      referenceList.append(item);
    });
  }

  function currentReferences(inputId, selected = window.FrameAssetLibrary?.get(inputId) || []) {
    return [...new Map([...selected, ...referenceAssetsForInput(inputId)].map((asset) => [
      asset.metadata?.referenceAssetId || asset.id,
      asset
    ])).values()];
  }

  function removeReference(inputId, asset) {
    const referenceAssetId = asset.metadata?.referenceAssetId || asset.id;
    const cacheKey = `${inputId}:${referenceAssetId}`;
    const taskAssetId = state.libraryTaskAssets.get(cacheKey)?.id || asset.id;

    const sharedSelection = window.FrameAssetLibrary?.get(inputId) || [];
    const isSharedSelection = sharedSelection.some((candidate) => candidate.id === referenceAssetId);
    if (isSharedSelection) window.FrameAssetLibrary?.remove(inputId, referenceAssetId);
    state.libraryTaskAssets.delete(cacheKey);
    const keepAsset = (candidate) => candidate.id !== taskAssetId && candidate.metadata?.referenceAssetId !== referenceAssetId;
    if (inputId === "precisionReplacementFile") state.replacementAssets = state.replacementAssets.filter(keepAsset);
    else state.referenceAssets = state.referenceAssets.filter(keepAsset);

    const references = currentReferences(inputId);
    renderReferenceList(inputId, references);
    updateReferenceLabel(inputId, references.length);
    feedback("已移除参照图；素材库原文件仍保留。", "success");
  }

  function syncReferenceLibrarySelection(inputId, assets) {
    const selectedIds = new Set(assets.map((asset) => asset.id));
    const prefix = `${inputId}:`;
    for (const [cacheKey, taskAsset] of state.libraryTaskAssets.entries()) {
      if (!cacheKey.startsWith(prefix)) continue;
      const referenceAssetId = cacheKey.slice(prefix.length);
      if (selectedIds.has(referenceAssetId)) continue;
      state.libraryTaskAssets.delete(cacheKey);
      if (inputId === "precisionReplacementFile") {
        state.replacementAssets = state.replacementAssets.filter((asset) => asset.id !== taskAsset?.id);
      } else {
        state.referenceAssets = state.referenceAssets.filter((asset) => asset.id !== taskAsset?.id);
      }
    }
  }

  function showPreview(imageId, emptyId, source) {
    const image = byId(imageId);
    image.src = typeof source === "string" ? source : assetUrl(source);
    image.hidden = false;
    byId(emptyId).hidden = true;
  }

  function clearPreview(imageId, emptyId) {
    const image = byId(imageId);
    image.src = "";
    image.hidden = true;
    byId(emptyId).hidden = false;
  }

  function renderVersions() {
    const versions = (state.workspace?.versions || []).filter((version) => version.precisionItemId === state.itemId)
      .sort((a, b) => Number(a.versionNumber) - Number(b.versionNumber));
    const rail = byId("precisionVersionList");
    rail.innerHTML = "";
    versions.forEach((version) => {
      const button = document.createElement("button");
      button.type = "button";
      button.classList.toggle("active", version.id === state.currentVersion?.id);
      button.innerHTML = `<b>V${version.versionNumber}</b><span>${version.sourceType === "manual" ? "人工交付" : version.sourceType === "external" ? "原始版本" : "AI 精修"}</span>`;
      button.addEventListener("click", () => {
        const asset = state.workspace.assets.find((candidate) => candidate.id === version.assetId);
        if (asset) showPreview("precisionCurrentPreview", "precisionCurrentEmpty", asset);
        state.currentVersion = version;
        state.currentAsset = asset;
        byId("precisionCurrentVersion").textContent = `CURRENT · V${version.versionNumber}`;
        renderVersions();
      });
      rail.append(button);
    });
  }

  async function refreshWorkspace(context = {}) {
    const taskId = context.taskId || state.taskId;
    const itemId = context.itemId || state.itemId;
    const openToken = context.openToken ?? activeOpenToken;
    const isCurrent = () => openToken === activeOpenToken && taskId === state.taskId && !context.signal?.aborted;
    if (!taskId || !isCurrent()) return null;
    let workspace;
    try {
      workspace = await requestClient(`/api/tasks/${taskId}/precision-workspace`, {
        method: "GET", signal: context.signal
      });
    } catch (error) {
      if (!isCurrent() || error?.name === "AbortError") return null;
      throw error;
    }
    if (!isCurrent()) return null;
    state.workspace = workspace;
    const versions = workspace.versions.filter((version) => version.precisionItemId === itemId)
      .sort((a, b) => Number(b.versionNumber) - Number(a.versionNumber));
    if (versions[0]) {
      state.currentVersion = versions[0];
      state.currentAsset = workspace.assets.find((asset) => asset.id === versions[0].assetId);
      if (state.currentAsset) showPreview("precisionCurrentPreview", "precisionCurrentEmpty", state.currentAsset);
      byId("precisionCurrentVersion").textContent = `CURRENT · V${versions[0].versionNumber}`;
    }
    renderVersions();
    return workspace;
  }

  async function registerSource(input) {
    if (state.readOnly) return;
    const file = input.files[0];
    if (!file) return;

    showLocalSourcePreview(file);
    byId("precisionSourceLabel").textContent = file.name;
    byId("precisionCanvasStatus").textContent = "本地预览 · 正在登记";
    byId("precisionRunEdit").disabled = true;
    feedback("正在登记原稿，预览已可查看……");

    try {
      await updateSourceDimensions(file);
      const assets = await uploadRoleFiles(input);
      if (!assets[0]) throw new Error("原稿上传未返回可用素材");
      state.sourceAsset = assets[0];
      const data = await requestClient(`/api/precision-items/${state.itemId}/source-versions`, {
        method: "POST",
        body: { assetId: state.sourceAsset.id, title: "外部原稿 V1" }
      });
      state.sourceVersion = data.version;
      state.currentVersion = data.version;
      state.currentAsset = state.sourceAsset;
      await refreshWorkspace();
      byId("precisionCanvasStatus").textContent = "原稿已锁定 · 可开始精修";
      byId("precisionRunEdit").disabled = false;
      feedback("原稿已登记为 V1，未允许修改的内容将默认保持不变。", "success");
    } catch (error) {
      byId("precisionCanvasStatus").textContent = "登记失败 · 尚未保存";
      byId("precisionRunEdit").disabled = true;
      feedback(`原稿登记失败：${error.message}`, "error");
      throw error;
    }
  }

  async function registerReferences(input) {
    if (state.readOnly) return;
    const assets = await uploadRoleFiles(input);
    if (input.dataset.precisionRole === "replacement_reference") {
      state.replacementAssets.push(...assets);
      feedback("指定替换参照已锁定，精修时将按角色传给模型。", "success");
    } else {
      state.referenceAssets.push(...assets);
      feedback(`已加入 ${assets.length} 张精确参考素材。`, "success");
    }
    const references = currentReferences(input.id, []);
    renderReferenceList(input.id, references);
    updateReferenceLabel(input.id, references.length);
  }

  async function createExactEdit(operation = null) {
    const editOperation = operation || await captureEditOperation();
    if (!editOperationIsCurrent(editOperation)) return null;
    if (state.readOnly) return null;
    if (!state.sourceAsset) throw new Error("请先上传待精修原稿");
    const input = {
      editMode: window.FRAME_PRECISION_EDIT_MODE || "guided_edit",
      sourceImageId: state.currentAsset?.id || state.sourceAsset.id,
      replacementReferenceIds: state.replacementAssets.map((asset) => asset.id),
      referenceIds: state.referenceAssets.map((asset) => asset.id),
      instruction: byId("precisionInstruction").value.trim(),
      lockedElements: list(byId("precisionLockedElements").value),
      allowedChanges: list(byId("precisionAllowedChanges").value),
      editRegion: FULL_IMAGE_REGION,
      ...((window.FRAME_PRECISION_EDIT_MODE || "guided_edit") === "guided_edit" ? {
        modelConfig: imageModelSelectionController?.resolveModelConfig(byId("precisionImageModelSelect"))
          || { provider: "apimart", model: "gemini-3-pro-image-preview-official" }
      } : {})
    };
    return requestClient(`/api/precision-items/${editOperation.itemId}/exact-edits`, {
      method: "POST", signal: editOperation.controller.signal, body: input
    });
  }

  async function runEdit() {
    if (state.readOnly) return;
    const button = byId("precisionRunEdit");
    let operation = null;
    setBusy(button, true, "正在严格精修……");
    feedback("正在检查原稿、指定参照、修改区域和锁定项……");
    byId("precisionCanvasStatus").textContent = "严格精修中";
    try {
      operation = await captureEditOperation();
      if (!await resolveLibrarySelections(operation) || !editOperationIsCurrent(operation)) return;
      const result = await createExactEdit(operation);
      if (!result || !editOperationIsCurrent(operation)) return;
      byId("precisionCancelGeneration").hidden = false;
      if ((window.FRAME_PRECISION_EDIT_MODE || "guided_edit") === "guided_edit") {
        feedback(
          state.replacementAssets.length || state.referenceAssets.length
            ? "正在执行多参考图引导编辑；区域仅为语义约束，不代表像素级锁定。"
            : "正在根据原稿和精确修改指令执行精修；未提供额外参考图。",
          ""
        );
      }
      const completed = await GenerationLifecycle.pollJob({
        jobId: result.job.id,
        signal: operation.controller.signal,
        fetchJob: (jobId) => requestClient(`/api/generation-jobs/${jobId}`, {
          method: "GET", signal: operation.controller.signal
        }),
        onUpdate: (detail) => {
          if (editOperationIsCurrent(operation)) {
            byId("precisionCanvasStatus").textContent = GenerationLifecycle.jobProgressCopy(detail.job);
          }
        }
      });
      if (!editOperationIsCurrent(operation)) return;
      if (completed.job.status === "failed") {
        const failure = precisionJobFailure(completed.job);
        throw Object.assign(new Error(failure.message), failure);
      }
      const workspace = await requestClient(`/api/tasks/${operation.taskId}/precision-workspace`, {
        method: "GET", signal: operation.controller.signal
      });
      if (!editOperationIsCurrent(operation)) return;
      state.workspace = workspace;
      const latest = workspace.versions.filter((version) => version.precisionItemId === operation.itemId)
        .sort((a, b) => Number(b.versionNumber) - Number(a.versionNumber))[0];
      state.currentVersion = latest;
      state.currentAsset = state.workspace.assets.find((asset) => asset.id === latest?.assetId);
      if (state.currentAsset) showPreview("precisionCurrentPreview", "precisionCurrentEmpty", state.currentAsset);
      byId("precisionCurrentVersion").textContent = `CURRENT · V${latest.versionNumber}`;
      byId("precisionCanvasStatus").textContent = "精修完成 · 等待人工审核";
      byId("precisionChecklist").classList.add("passed");
      renderVersions();
      feedback("精修版本已生成并完成四项保真检查，请人工对照确认。", "success");
    } catch (error) {
      if (error?.name === "AbortError" || (operation && !editOperationIsCurrent(operation))) return;
      const message = precisionErrorMessage(error);
      feedback(message, "error");
      byId("precisionCanvasStatus").textContent = `精修失败：${message}`;
    } finally {
      if (!operation || editOperationIsCurrent(operation)) {
        byId("precisionCancelGeneration").hidden = true;
        setBusy(button, false, "");
        if (activeEditOperation === operation) activeEditOperation = null;
      }
    }
  }

  async function cancelGeneration() {
    if (!state.taskId || !activeEditOperation) return;
    const button = byId("precisionCancelGeneration");
    button.disabled = true;
    button.textContent = "正在取消…";
    try {
      await requestClient(`/api/tasks/${state.taskId}/generation-cancellation`, { method: "POST" });
      invalidateEditOperation();
      button.hidden = true;
      byId("precisionCanvasStatus").textContent = "已取消生成";
      setBusy(byId("precisionRunEdit"), false, "");
      feedback("已停止等待当前精修；已提交到上游的结果仍可能进入历史。", "success");
    } catch (error) {
      feedback(`取消生成失败：${error.message}`, "error");
    } finally {
      button.disabled = false;
      button.textContent = "取消生成";
    }
  }

  async function registerManualVersion() {
    if (state.readOnly) return;
    const input = byId("precisionManualFile");
    if (!input.files.length || !state.currentVersion) return;
    const button = byId("precisionRegisterManual");
    setBusy(button, true, "正在登记……");
    try {
      const assets = await uploadRoleFiles(input);
      state.manualAsset = assets[0];
      await requestClient(`/api/precision-items/${state.itemId}/manual-versions`, {
        method: "POST",
        body: { assetId: state.manualAsset.id, parentVersionId: state.currentVersion.id, title: "人工精修交付" }
      });
      await refreshWorkspace();
      feedback("人工完成稿已登记为新版本，进入审核交付。", "success");
    } catch (error) {
      feedback(error.message, "error");
    } finally {
      setBusy(button, false, "");
    }
  }

  function bind() {
    byId("precisionSourceFile").addEventListener("change", (event) => {
      registerSource(event.target).catch(() => {});
    });
    ["precisionReplacementFile", "precisionAngleFile", "precisionLayoutFile"].forEach((id) => {
      byId(id).addEventListener("change", (event) => registerReferences(event.target).catch((error) => feedback(error.message, "error")));
    });
    byId("precisionManualFile").addEventListener("change", (event) => {
      byId("precisionManualLabel").textContent = event.target.files[0]?.name || "登记为新的交付版本";
      byId("precisionRegisterManual").disabled = !event.target.files.length;
    });
    byId("precisionRunEdit").addEventListener("click", runEdit);
    byId("precisionCancelGeneration").addEventListener("click", cancelGeneration);
    byId("precisionRegisterManual").addEventListener("click", registerManualVersion);
    byId("precisionRunEdit").disabled = true;
    window.FrameAssetLibrary?.subscribe((inputId, assets) => {
      if (!precisionLibraryRoles[inputId]) return;
      if (inputId === "precisionSourceFile") {
        byId("precisionSourceLabel").textContent = assets[0]?.fileName || "从素材库选择 · 必选";
        if (assets[0]) showPreview("precisionSourcePreview", "precisionSourceEmpty", assets[0]);
        byId("precisionRunEdit").disabled = !assets[0];
        updateSourceDimensions(assets[0]);
        return;
      }
      syncReferenceLibrarySelection(inputId, assets);
      const references = currentReferences(inputId, assets);
      renderReferenceList(inputId, references);
      updateReferenceLabel(inputId, references.length);
    });
  }

  async function open({ taskId, itemId } = {}, context = {}) {
    if (!state.opened) {
      bind();
      state.opened = true;
    }
    if (!taskId) return state.workspace;
    const canReuseLoadedWorkspace = taskId === state.taskId
      && state.workspace
      && completedOpen?.taskId === taskId
      && (!itemId || itemId === state.itemId);
    if (canReuseLoadedWorkspace) {
      invalidateEditOperation();
      activeOpenToken += 1;
      return context.signal?.aborted ? null : state.workspace;
    }
    reset();
    state.opened = true;
    const openToken = ++activeOpenToken;
    const openContext = { taskId, itemId, openToken, signal: context.signal };
    const isCurrent = () => openToken === activeOpenToken && taskId === state.taskId && !context.signal?.aborted;
    if (context.signal?.aborted) return null;
    state.taskId = taskId;
    let workspace;
    try {
      workspace = await requestClient(`/api/tasks/${taskId}/precision-workspace`, {
        method: "GET", signal: context.signal
      });
    } catch (error) {
      if (!isCurrent() || error?.name === "AbortError") return null;
      throw error;
    }
    if (!isCurrent()) return null;
    state.workspace = workspace;
    setReadOnly(Boolean(
      workspace?.readOnly
      || (workspace?.task && !window.FrameWorkspaceAccess?.canMutate(workspace.task.ownerUserId))
    ));
    state.itemId = itemId || workspace.items[0]?.id || null;
    openContext.itemId = state.itemId;
    if (state.itemId) {
      state.sourceAsset = workspace.assets.find((asset) => asset.type === "source_image" && asset.metadata?.precisionItemId === state.itemId) || null;
      state.replacementAssets = workspace.assets.filter((asset) => asset.type === "replacement_reference" && asset.metadata?.precisionItemId === state.itemId);
      state.referenceAssets = workspace.assets.filter((asset) => ["product_angle", "layout_reference", "style_reference", "model_reference"].includes(asset.type) && asset.metadata?.precisionItemId === state.itemId);
      for (const inputId of ["precisionReplacementFile", "precisionAngleFile", "precisionLayoutFile"]) {
        const references = currentReferences(inputId);
        renderReferenceList(inputId, references);
        updateReferenceLabel(inputId, references.length);
      }
      state.sourceVersion = workspace.versions.find((version) => version.precisionItemId === state.itemId && version.sourceType === "external") || null;
      if (state.sourceAsset) {
        showPreview("precisionSourcePreview", "precisionSourceEmpty", state.sourceAsset);
        await updateSourceDimensions(state.sourceAsset, isCurrent);
        if (!isCurrent()) return null;
        byId("precisionRunEdit").disabled = false;
      }
      await refreshWorkspace(openContext);
      if (!isCurrent()) return null;
    }
    completedOpen = { taskId, itemId: state.itemId };
    return workspace;
  }

  function reset() {
    invalidateEditOperation();
    activeOpenToken += 1;
    completedOpen = null;
    clearLocalSourcePreview();
    Object.assign(state, {
      loading: false, taskId: null, itemId: null, workspace: null, sourceAsset: null, sourceVersion: null,
      currentAsset: null, currentVersion: null, replacementAssets: [], referenceAssets: [], manualAsset: null,
      sourceDimensions: null, libraryTaskAssets: new Map()
    });
    setReadOnly(false);
    clearPreview("precisionSourcePreview", "precisionSourceEmpty");
    clearPreview("precisionCurrentPreview", "precisionCurrentEmpty");
    byId("precisionCurrentVersion").textContent = "CURRENT";
    byId("precisionVersionList").innerHTML = "";
    byId("precisionCanvasStatus").textContent = "等待上传原稿";
    byId("precisionChecklist").classList.remove("passed");
    feedback("");
    for (const inputId of [
      "precisionSourceFile", "precisionReplacementFile", "precisionAngleFile", "precisionLayoutFile", "precisionManualFile"
    ]) {
      byId(inputId).value = "";
      if (inputId !== "precisionManualFile") window.FrameAssetLibrary?.replace?.(inputId, []);
    }
    byId("precisionSourceLabel").textContent = "从素材库选择 · 必选";
    for (const inputId of ["precisionReplacementFile", "precisionAngleFile", "precisionLayoutFile"]) {
      renderReferenceList(inputId, []);
      updateReferenceLabel(inputId, 0);
    }
    byId("precisionManualLabel").textContent = "登记为新的交付版本";
    byId("precisionRegisterManual").disabled = true;
    byId("precisionRunEdit").disabled = true;
    updateDeliverySummary(null);
  }

  function mount({ request, imageModelSelection } = {}) {
    if (typeof request !== "function") throw new Error("Precision workspace request client is required");
    requestClient = request;
    imageModelSelectionController = imageModelSelection || null;
    return window.PrecisionWorkspace;
  }

  window.PrecisionWorkspace = {
    mount,
    open,
    refresh: refreshWorkspace,
    reset,
    setReadOnly,
    isReadOnly,
    createExactEdit,
    registerManualVersion,
    currentTaskId: () => state.taskId
  };
}());
