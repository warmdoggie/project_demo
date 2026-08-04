(function precisionWorkspaceModule() {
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
    editRegion: { x: 0.3, y: 0.25, width: 0.4, height: 0.5 },
    customRegion: null,
    regionKey: "center"
  };

  let pointerSelection = null;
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

  const precisionLibraryRoles = {
    precisionSourceFile: "source_image",
    precisionReplacementFile: "replacement_reference",
    precisionAngleFile: "product_angle",
    precisionLayoutFile: "layout_reference"
  };

  const regionPresets = {
    center: { x: 0.3, y: 0.25, width: 0.4, height: 0.5 },
    left: { x: 0.02, y: 0.05, width: 0.46, height: 0.9 },
    right: { x: 0.52, y: 0.05, width: 0.46, height: 0.9 },
    top: { x: 0.05, y: 0.02, width: 0.9, height: 0.46 },
    bottom: { x: 0.05, y: 0.52, width: 0.9, height: 0.46 },
    full: { x: 0.01, y: 0.01, width: 0.98, height: 0.98 }
  };

  const byId = (id) => document.getElementById(id);
  const list = (value) => String(value || "").split(/[，,、\n]/).map((item) => item.trim()).filter(Boolean);
  const assetUrl = (asset) => asset?.url?.startsWith("http") ? asset.url : `${window.location.origin}${asset?.url || ""}`;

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

  async function updateSourceDimensions(source) {
    if (!source) {
      state.sourceDimensions = null;
      updateDeliverySummary(null);
      return null;
    }
    try {
      state.sourceDimensions = await readSourceDimensions(source);
      updateDeliverySummary(state.sourceDimensions, !state.sourceDimensions);
    } catch (_) {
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

  async function ensureWorkspace() {
    if (state.itemId || state.loading) return;
    state.loading = true;
    feedback("正在建立精确制作单……");
    try {
      const input = brief();
      const taskData = await apiRequest("/api/tasks", {
        method: "POST",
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
      state.taskId = taskData.task.id;
      const itemData = await apiRequest(`/api/tasks/${state.taskId}/precision-items`, {
        method: "POST",
        body: { ...input, operationType: byId("precisionOperationType").value }
      });
      state.itemId = itemData.item.id;
      feedback("制作单已建立，请上传待精修原稿。", "success");
    } catch (error) {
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
    const data = await apiRequest(`/api/tasks/${state.taskId}/assets/upload`, { method: "POST", body: formData });
    return data.assets || [];
  }

  async function resolveLibrarySelections() {
    const selectedSource = window.FrameAssetLibrary?.get("precisionSourceFile")?.[0];
    if (selectedSource) await updateSourceDimensions(selectedSource);
    await ensureWorkspace();
    for (const [inputId, role] of Object.entries(precisionLibraryRoles)) {
      const selected = window.FrameAssetLibrary?.get(inputId) || [];
      const resolved = [];
      for (const reference of selected) {
        const cacheKey = `${inputId}:${reference.id}`;
        let taskAsset = state.libraryTaskAssets.get(cacheKey);
        if (!taskAsset) {
          const data = await apiRequest(`/api/tasks/${state.taskId}/assets/from-reference-library`, {
            method: "POST",
            body: {
              referenceAssetIds: [reference.id],
              type: role,
              metadata: { precisionItemId: state.itemId },
              selectionMode: "single"
            }
          });
          taskAsset = data.assets?.[0];
          if (taskAsset) state.libraryTaskAssets.set(cacheKey, taskAsset);
        }
        if (taskAsset) resolved.push(taskAsset);
      }
      if (role === "source_image" && resolved[0] && state.sourceAsset?.id !== resolved[0].id) {
        state.sourceAsset = resolved[0];
        state.currentAsset = resolved[0];
        const data = await apiRequest(`/api/precision-items/${state.itemId}/source-versions`, {
          method: "POST",
          body: { assetId: resolved[0].id, title: "素材库原稿 V1" }
        });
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
  }

  function renderReplacementReferences(assets) {
    const list = byId("precisionReplacementList");
    list.innerHTML = "";
    assets.forEach((asset) => {
      const item = document.createElement("div");
      item.className = "precision-replacement-item";

      const image = document.createElement("img");
      image.src = assetUrl(asset);
      image.alt = asset.fileName || "替换参照";

      const name = document.createElement("span");
      name.textContent = asset.fileName || "替换参照";

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "precision-replacement-remove";
      remove.setAttribute("aria-label", `删除 ${name.textContent}`);
      remove.textContent = "×";
      remove.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        removeReplacementReference(asset);
      });

      item.append(image, name, remove);
      list.append(item);
    });
  }

  function removeReplacementReference(asset) {
    const referenceAssetId = asset.metadata?.referenceAssetId || asset.id;
    const cacheKey = `precisionReplacementFile:${referenceAssetId}`;
    const taskAssetId = state.libraryTaskAssets.get(cacheKey)?.id || asset.id;

    const sharedSelection = window.FrameAssetLibrary?.get("precisionReplacementFile") || [];
    const isSharedSelection = sharedSelection.some((candidate) => candidate.id === referenceAssetId);
    if (isSharedSelection) window.FrameAssetLibrary?.remove("precisionReplacementFile", referenceAssetId);
    state.libraryTaskAssets.delete(cacheKey);
    state.replacementAssets = state.replacementAssets.filter((candidate) =>
      candidate.id !== taskAssetId && candidate.metadata?.referenceAssetId !== referenceAssetId
    );

    const selected = window.FrameAssetLibrary?.get("precisionReplacementFile") || [];
    const selectedReferenceIds = new Set(selected.map((asset) => asset.id));
    const taskOnly = state.replacementAssets.filter((candidate) => !selectedReferenceIds.has(candidate.metadata?.referenceAssetId));
    renderReplacementReferences([...selected, ...taskOnly]);
    byId("precisionReplacementLabel").textContent = selected.length || taskOnly.length
      ? `已指定 ${selected.length + taskOnly.length} 张精准替换参照`
      : "从素材库选择";
    feedback("已移除指定替换参照；素材库原文件仍保留。", "success");
  }

  function syncReplacementLibrarySelection(assets) {
    const selectedIds = new Set(assets.map((asset) => asset.id));
    for (const [cacheKey, taskAsset] of state.libraryTaskAssets.entries()) {
      if (!cacheKey.startsWith("precisionReplacementFile:")) continue;
      const referenceAssetId = cacheKey.slice("precisionReplacementFile:".length);
      if (selectedIds.has(referenceAssetId)) continue;
      state.libraryTaskAssets.delete(cacheKey);
      state.replacementAssets = state.replacementAssets.filter((asset) => asset.id !== taskAsset?.id);
    }
    state.replacementAssets = state.replacementAssets.filter((asset) =>
      !asset.metadata?.referenceAssetId || selectedIds.has(asset.metadata.referenceAssetId)
    );
  }

  function showPreview(imageId, emptyId, source) {
    const image = byId(imageId);
    image.src = typeof source === "string" ? source : assetUrl(source);
    image.hidden = false;
    byId(emptyId).hidden = true;
    if (imageId === "precisionCurrentPreview" && image.complete) renderRegion();
  }

  function renderRegion() {
    const overlay = byId("precisionRegionOverlay");
    const frame = overlay.parentElement;
    const image = byId("precisionCurrentPreview");
    const hint = byId("precisionSelectionHint");
    const hasImage = !image.hidden && image.naturalWidth && image.naturalHeight;
    frame.classList.toggle("has-image", Boolean(hasImage));
    hint.hidden = !hasImage || Boolean(state.customRegion);
    overlay.hidden = !hasImage;
    if (!hasImage) return;

    const frameRect = frame.getBoundingClientRect();
    const imageRect = window.PrecisionRegionSelection.getContainedImageRect(
      image.getBoundingClientRect(),
      image.naturalWidth,
      image.naturalHeight
    );
    overlay.style.left = `${imageRect.left - frameRect.left + state.editRegion.x * imageRect.width}px`;
    overlay.style.top = `${imageRect.top - frameRect.top + state.editRegion.y * imageRect.height}px`;
    overlay.style.width = `${state.editRegion.width * imageRect.width}px`;
    overlay.style.height = `${state.editRegion.height * imageRect.height}px`;
  }

  function regionFromPointerEvent(event) {
    const frame = byId("precisionRegionOverlay").parentElement;
    const image = byId("precisionCurrentPreview");
    const imageRect = window.PrecisionRegionSelection.getContainedImageRect(
      image.getBoundingClientRect(),
      image.naturalWidth,
      image.naturalHeight
    );
    return window.PrecisionRegionSelection.selectionFromPointers(imageRect, pointerSelection.start, event);
  }

  function startRegionSelection(event) {
    const frame = event.currentTarget;
    const image = byId("precisionCurrentPreview");
    if (image.hidden || !image.naturalWidth || event.button !== 0) return;
    const imageRect = window.PrecisionRegionSelection.getContainedImageRect(
      image.getBoundingClientRect(),
      image.naturalWidth,
      image.naturalHeight
    );
    const insideImage = event.clientX >= imageRect.left && event.clientX <= imageRect.left + imageRect.width
      && event.clientY >= imageRect.top && event.clientY <= imageRect.top + imageRect.height;
    if (!insideImage) return;

    pointerSelection = {
      pointerId: event.pointerId,
      start: { clientX: event.clientX, clientY: event.clientY },
      previousRegion: state.editRegion
    };
    frame.setPointerCapture(event.pointerId);
    frame.classList.add("is-selecting");
    event.preventDefault();
  }

  function updateRegionSelection(event) {
    if (!pointerSelection || event.pointerId !== pointerSelection.pointerId) return;
    const draft = regionFromPointerEvent(event);
    if (draft) {
      state.editRegion = draft;
      renderRegion();
    }
    event.preventDefault();
  }

  function finishRegionSelection(event, cancelled = false) {
    if (!pointerSelection || event.pointerId !== pointerSelection.pointerId) return;
    const frame = event.currentTarget;
    const region = cancelled ? null : regionFromPointerEvent(event);
    if (region) {
      state.editRegion = region;
      state.customRegion = region;
      state.regionKey = "custom";
      byId("precisionRegion").value = "custom";
    } else {
      state.editRegion = pointerSelection.previousRegion;
    }
    pointerSelection = null;
    frame.classList.remove("is-selecting");
    renderRegion();
    event.preventDefault();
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

  async function refreshWorkspace() {
    if (!state.taskId) return;
    state.workspace = await apiRequest(`/api/tasks/${state.taskId}/precision-workspace`, { method: "GET" });
    const versions = state.workspace.versions.filter((version) => version.precisionItemId === state.itemId)
      .sort((a, b) => Number(b.versionNumber) - Number(a.versionNumber));
    if (versions[0]) {
      state.currentVersion = versions[0];
      state.currentAsset = state.workspace.assets.find((asset) => asset.id === versions[0].assetId);
      if (state.currentAsset) showPreview("precisionCurrentPreview", "precisionCurrentEmpty", state.currentAsset);
      byId("precisionCurrentVersion").textContent = `CURRENT · V${versions[0].versionNumber}`;
    }
    renderVersions();
  }

  async function registerSource(input) {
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
      const data = await apiRequest(`/api/precision-items/${state.itemId}/source-versions`, {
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
    const assets = await uploadRoleFiles(input);
    if (input.dataset.precisionRole === "replacement_reference") {
      state.replacementAssets.push(...assets);
      byId("precisionReplacementLabel").textContent = `已指定 ${state.replacementAssets.length} 张准确替换参照`;
      feedback("指定替换参照已锁定，精修时将按角色传给模型。", "success");
    } else {
      state.referenceAssets.push(...assets);
      feedback(`已加入 ${assets.length} 张精确参考素材。`, "success");
    }
  }

  async function createExactEdit() {
    if (!state.sourceAsset) throw new Error("请先上传待精修原稿");
    if (byId("precisionOperationType").value === "object_replacement" && !state.replacementAssets.length) {
      throw new Error("指定物体替换必须上传准确替换参照");
    }
    const input = {
      editMode: window.FRAME_PRECISION_EDIT_MODE || "guided_edit",
      sourceImageId: state.currentAsset?.id || state.sourceAsset.id,
      replacementReferenceIds: state.replacementAssets.map((asset) => asset.id),
      referenceIds: state.referenceAssets.map((asset) => asset.id),
      instruction: byId("precisionInstruction").value.trim(),
      lockedElements: list(byId("precisionLockedElements").value),
      allowedChanges: list(byId("precisionAllowedChanges").value),
      editRegion: state.editRegion
    };
    return apiRequest(`/api/precision-items/${state.itemId}/exact-edits`, { method: "POST", body: input });
  }

  async function runEdit() {
    const button = byId("precisionRunEdit");
    setBusy(button, true, "正在严格精修……");
    feedback("正在检查原稿、指定参照、修改区域和锁定项……");
    byId("precisionCanvasStatus").textContent = "严格精修中";
    try {
      await resolveLibrarySelections();
      const result = await createExactEdit();
      if ((window.FRAME_PRECISION_EDIT_MODE || "guided_edit") === "guided_edit") {
        feedback("正在执行多参考图引导编辑；区域仅为语义约束，不代表像素级锁定。", "");
      }
      const completed = await GenerationLifecycle.pollJob({
        jobId: result.job.id,
        fetchJob: (jobId) => apiRequest(`/api/generation-jobs/${jobId}`, { method: "GET" }),
        onUpdate: (detail) => {
          byId("precisionCanvasStatus").textContent = GenerationLifecycle.jobProgressCopy(detail.job);
        }
      });
      if (completed.job.status === "failed") {
        throw Object.assign(new Error(completed.job.lastErrorMessage || "精修生成失败"), {
          failureCategory: completed.job.failureCategory,
          recoveryPending: completed.job.recoveryPending
        });
      }
      state.workspace = await apiRequest(`/api/tasks/${state.taskId}/precision-workspace`, { method: "GET" });
      const latest = state.workspace.versions.filter((version) => version.precisionItemId === state.itemId)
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
      feedback(precisionErrorMessage(error), "error");
      byId("precisionCanvasStatus").textContent = "精修未完成";
    } finally {
      setBusy(button, false, "");
    }
  }

  async function registerManualVersion() {
    const input = byId("precisionManualFile");
    if (!input.files.length || !state.currentVersion) return;
    const button = byId("precisionRegisterManual");
    setBusy(button, true, "正在登记……");
    try {
      const assets = await uploadRoleFiles(input);
      state.manualAsset = assets[0];
      await apiRequest(`/api/precision-items/${state.itemId}/manual-versions`, {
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
    byId("precisionRegion").addEventListener("change", (event) => {
      const key = event.target.value;
      if (regionPresets[key]) {
        state.editRegion = { ...regionPresets[key] };
        state.regionKey = key;
      } else if (state.customRegion) {
        state.editRegion = state.customRegion;
        state.regionKey = "custom";
      } else {
        event.target.value = state.regionKey;
      }
      renderRegion();
    });
    const currentFrame = byId("precisionRegionOverlay").parentElement;
    byId("precisionCurrentPreview").addEventListener("load", renderRegion);
    currentFrame.addEventListener("pointerdown", startRegionSelection);
    currentFrame.addEventListener("pointermove", updateRegionSelection);
    currentFrame.addEventListener("pointerup", (event) => finishRegionSelection(event));
    currentFrame.addEventListener("pointercancel", (event) => finishRegionSelection(event, true));
    window.addEventListener("resize", renderRegion);
    byId("precisionRunEdit").addEventListener("click", runEdit);
    byId("precisionRegisterManual").addEventListener("click", registerManualVersion);
    byId("precisionRunEdit").disabled = true;
    window.FrameAssetLibrary?.subscribe((inputId, assets) => {
      if (!precisionLibraryRoles[inputId]) return;
      const countCopy = assets.length ? `已从素材库选择 ${assets.length} 张` : "从素材库选择";
      if (inputId === "precisionSourceFile") {
        byId("precisionSourceLabel").textContent = assets[0]?.fileName || "从素材库选择 · 必选";
        if (assets[0]) showPreview("precisionSourcePreview", "precisionSourceEmpty", assets[0]);
        byId("precisionRunEdit").disabled = !assets[0];
        updateSourceDimensions(assets[0]);
      }
      if (inputId === "precisionReplacementFile") {
        syncReplacementLibrarySelection(assets);
        renderReplacementReferences(assets);
        byId("precisionReplacementLabel").textContent = countCopy;
      }
      if (inputId === "precisionAngleFile") byId("precisionAngleLabel").textContent = countCopy;
      if (inputId === "precisionLayoutFile") byId("precisionLayoutLabel").textContent = countCopy;
    });
    renderRegion();
  }

  async function open({ taskId, itemId } = {}) {
    if (!state.opened) {
      bind();
      state.opened = true;
    }
    if (taskId && taskId !== state.taskId) {
      reset();
      state.opened = true;
      state.taskId = taskId;
      state.workspace = await apiRequest(`/api/tasks/${taskId}/precision-workspace`, { method: "GET" });
      state.itemId = itemId || state.workspace.items[0]?.id || null;
      if (state.itemId) {
        state.sourceAsset = state.workspace.assets.find((asset) => asset.type === "source_image" && asset.metadata?.precisionItemId === state.itemId) || null;
        state.replacementAssets = state.workspace.assets.filter((asset) => asset.type === "replacement_reference" && asset.metadata?.precisionItemId === state.itemId);
        renderReplacementReferences(state.replacementAssets);
        byId("precisionReplacementLabel").textContent = state.replacementAssets.length
          ? `已指定 ${state.replacementAssets.length} 张精准替换参照`
          : "从素材库选择";
        state.referenceAssets = state.workspace.assets.filter((asset) => ["product_angle", "layout_reference", "style_reference", "model_reference"].includes(asset.type) && asset.metadata?.precisionItemId === state.itemId);
        state.sourceVersion = state.workspace.versions.find((version) => version.precisionItemId === state.itemId && version.sourceType === "external") || null;
        if (state.sourceAsset) {
          showPreview("precisionSourcePreview", "precisionSourceEmpty", state.sourceAsset);
          await updateSourceDimensions(state.sourceAsset);
          byId("precisionRunEdit").disabled = false;
        }
        await refreshWorkspace();
      }
      return state.workspace;
    }
    return state.workspace;
  }

  function reset() {
    pointerSelection = null;
    clearLocalSourcePreview();
    byId("precisionRegionOverlay").parentElement.classList.remove("is-selecting");
    Object.assign(state, {
      taskId: null, itemId: null, workspace: null, sourceAsset: null, sourceVersion: null,
      currentAsset: null, currentVersion: null, replacementAssets: [], referenceAssets: [], manualAsset: null,
      sourceDimensions: null, libraryTaskAssets: new Map(), editRegion: { ...regionPresets.center }, customRegion: null, regionKey: "center"
    });
    byId("precisionRegion").value = "center";
    byId("precisionRunEdit").disabled = true;
    updateDeliverySummary(null);
  }

  window.PrecisionWorkspace = {
    open,
    refresh: refreshWorkspace,
    reset,
    createExactEdit,
    registerManualVersion
  };
}());
