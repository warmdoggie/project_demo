(function exposeSingleConversationWorkspace(root, factory) {
  const api = factory(
    typeof module === "object" && module.exports
      ? require("./singleConversationContext.js")
      : root.FrameSingleConversationContext,
    typeof module === "object" && module.exports
      ? require("./precisionRegionSelection.js")
      : root.PrecisionRegionSelection
  );
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameSingleConversationWorkspace = api;
}(typeof window !== "undefined" ? window : globalThis, (ConversationContext, RegionSelection) => {
  function workspaceKey(workspaceRef) {
    const source = String(workspaceRef?.source || "").trim();
    const id = String(workspaceRef?.id || "").trim();
    if (!source || !id) throw new TypeError("Conversation workspace references require source and id");
    return `${source}:${id}`;
  }

  function cloneWorkspaceSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== "object") return {};
    return {
      ...snapshot,
      fixedFiles: Array.isArray(snapshot.fixedFiles) ? snapshot.fixedFiles.map((entry) => ({ ...entry })) : snapshot.fixedFiles,
      fixedAssets: Array.isArray(snapshot.fixedAssets) ? snapshot.fixedAssets.map((asset) => ({ ...asset })) : snapshot.fixedAssets,
      turns: Array.isArray(snapshot.turns) ? snapshot.turns.map(cloneTurnSnapshot) : snapshot.turns
    };
  }

  function turnCandidates(turn) {
    if (Array.isArray(turn?.candidates) && turn.candidates.length) return turn.candidates;
    return turn?.version ? [{ version: turn.version, asset: turn.asset || null }] : [];
  }

  function generationFailureMessage(detail) {
    const slotMessage = (detail?.job?.slots || [])
      .map((slot) => slot?.errorMessage || slot?.lastErrorMessage)
      .find((message) => String(message || "").trim());
    const message = slotMessage || detail?.job?.errorMessage || detail?.job?.lastErrorMessage;
    return message ? `生成失败：${message}` : "生成任务未返回可用图片";
  }

  function cloneTurnSnapshot(turn) {
    return {
      ...turn,
      version: turn?.version ? { ...turn.version } : turn?.version,
      asset: turn?.asset ? { ...turn.asset } : turn?.asset || null,
      candidates: turnCandidates(turn).map((candidate) => ({
        version: candidate.version ? { ...candidate.version } : candidate.version,
        asset: candidate.asset ? { ...candidate.asset } : candidate.asset || null
      })),
      editRegion: turn?.editRegion ? { ...turn.editRegion } : null
    };
  }

  function resizePromptInput(input) {
    if (!input?.style) return;
    input.style.height = "auto";
    const computedStyle = input.ownerDocument?.defaultView?.getComputedStyle?.(input);
    const maxHeight = Number.parseFloat(computedStyle?.maxHeight);
    const contentHeight = Number(input.scrollHeight) || 0;
    const height = Number.isFinite(maxHeight) ? Math.min(contentHeight, maxHeight) : contentHeight;
    input.style.height = `${height}px`;
    input.style.overflowY = Number.isFinite(maxHeight) && contentHeight > maxHeight ? "auto" : "hidden";
  }

  function createWorkspaceStore() {
    const partitions = new Map();
    let activeKey = null;
    let activeRef = null;

    function activate(workspaceRef, initialState = {}) {
      const key = workspaceKey(workspaceRef);
      if (!partitions.has(key)) partitions.set(key, cloneWorkspaceSnapshot(initialState));
      activeKey = key;
      activeRef = { ...workspaceRef };
      return getActive();
    }

    function get(workspaceRef) {
      const snapshot = partitions.get(workspaceKey(workspaceRef));
      return snapshot ? cloneWorkspaceSnapshot(snapshot) : null;
    }

    function getActive() {
      const snapshot = activeKey ? partitions.get(activeKey) : null;
      return snapshot ? cloneWorkspaceSnapshot(snapshot) : null;
    }

    function update(workspaceRef, updater) {
      const key = workspaceKey(workspaceRef);
      const current = partitions.get(key);
      if (!current) return null;
      const next = typeof updater === "function" ? updater(cloneWorkspaceSnapshot(current)) : updater;
      partitions.set(key, cloneWorkspaceSnapshot(next));
      return get(workspaceRef);
    }

    function promote(fromRef, toRef) {
      const fromKey = workspaceKey(fromRef);
      const toKey = workspaceKey(toRef);
      const snapshot = partitions.get(fromKey);
      if (!snapshot) return null;
      partitions.set(toKey, snapshot);
      partitions.delete(fromKey);
      if (activeKey === fromKey) {
        activeKey = toKey;
        activeRef = { ...toRef };
      }
      return get(toRef);
    }

    function deactivate() {
      activeKey = null;
      activeRef = null;
    }

    function remove(workspaceRef) {
      const key = workspaceKey(workspaceRef);
      const removed = partitions.delete(key);
      if (activeKey === key) deactivate();
      return removed;
    }

    function clear() {
      partitions.clear();
      deactivate();
    }

    return {
      activate, clear, deactivate, get, getActive,
      getActiveRef: () => activeRef ? { ...activeRef } : null,
      isActive: (workspaceRef) => activeKey === workspaceKey(workspaceRef),
      promote, remove, update
    };
  }

  function createController({
    request,
    pollJob,
    randomUUID = () => crypto.randomUUID(),
    createFormData = () => new FormData(),
    initialState = null
  }) {
    if (typeof request !== "function" || typeof pollJob !== "function") {
      throw new TypeError("Conversation workspace requires request and pollJob");
    }

    let state = {
      task: null,
      fixedFiles: [],
      fixedAssets: [],
      turns: [],
      latestVersion: null,
      latestAsset: null,
      selectedVersionId: null,
      editRegion: null,
      phase: "idle",
      error: ""
    };
    if (initialState && typeof initialState === "object") {
      state = {
        ...state,
        ...initialState,
        fixedFiles: Array.isArray(initialState.fixedFiles) ? initialState.fixedFiles.map((entry) => ({ ...entry })) : [],
        fixedAssets: Array.isArray(initialState.fixedAssets) ? initialState.fixedAssets.map((asset) => ({ ...asset })) : [],
        turns: Array.isArray(initialState.turns) ? initialState.turns.map(cloneTurnSnapshot) : []
      };
    }

    const snapshot = () => ({
      ...state,
      editRegion: state.editRegion ? { ...state.editRegion } : null,
      fixedFiles: state.fixedFiles.map((entry) => ({ ...entry })),
      fixedAssets: state.fixedAssets.map((asset) => ({ ...asset })),
      turns: state.turns.map(cloneTurnSnapshot)
    });

    function addFiles(files) {
      state.fixedFiles.push(...Array.from(files || []).map((file) => ({
        id: randomUUID(),
        file,
        type: "reference_layout",
        name: file.name || "image"
      })));
      return snapshot();
    }

    function removeFile(id) {
      state.fixedFiles = state.fixedFiles.filter((entry) => entry.id !== id);
      state.fixedAssets = state.fixedAssets.filter((asset) => asset.contextFileId !== id);
      return snapshot();
    }

    function selectVersion(versionId) {
      if (state.phase === "generating") throw new Error("生成进行中，暂不能切换编辑版本");
      const selectedTurn = state.turns.find((turn) => turnCandidates(turn).some((candidate) => candidate.version?.id === versionId));
      const selectedCandidate = turnCandidates(selectedTurn).find((candidate) => candidate.version?.id === versionId);
      if (!selectedTurn || !selectedCandidate) throw new Error("未找到要继续编辑的图片版本");
      state.latestVersion = selectedCandidate.version;
      state.latestAsset = selectedCandidate.asset || null;
      state.selectedVersionId = selectedCandidate.version.id;
      state.editRegion = null;
      return snapshot();
    }

    function setEditRegion(region) {
      if (state.phase === "generating") throw new Error("生成进行中，暂时不能更改局部选区");
      if (!state.latestVersion) throw new Error("请先选择一张已生成图片");
      const normalized = ["x", "y", "width", "height"].reduce((result, key) => {
        const value = Number(region?.[key]);
        if (!Number.isFinite(value)) throw new Error("局部选区无效，请重新圈选");
        result[key] = value;
        return result;
      }, {});
      if (normalized.x < 0 || normalized.y < 0 || normalized.width <= 0 || normalized.height <= 0
        || normalized.x + normalized.width > 1 || normalized.y + normalized.height > 1) {
        throw new Error("局部选区必须位于图片范围内");
      }
      state.editRegion = normalized;
      return snapshot();
    }

    function clearEditRegion() {
      state.editRegion = null;
      return snapshot();
    }

    async function uploadFixedFiles(taskId, entries = state.fixedFiles, assertCurrent = () => {}) {
      const assets = [];
      for (const entry of entries) {
        assertCurrent();
        if (!entry.file) continue;
        const body = createFormData();
        body.append("files", entry.file);
        body.append("type", entry.type);
        const data = await request(`/api/tasks/${taskId}/assets/upload`, { method: "POST", body });
        assertCurrent();
        assets.push(...(data.assets || []).map((asset) => ({ ...asset, contextFileId: entry.id })));
      }
      return assets;
    }

    function slotInputAssetIdsFor(requestedCount) {
      const assetIds = state.fixedAssets.map((asset) => asset.id).filter(Boolean);
      return requestedCount > 1 && assetIds.length === requestedCount
        ? assetIds.map((assetId) => [assetId])
        : undefined;
    }

    async function createFirstTurn({ prompt, modelConfig = {}, requestedCount = 1, onTaskCreated, onJobUpdate, assertCurrent = () => {} }) {
      const imageType = "main";
      const productName = "对话式单图";
      const title = String(prompt || "").trim().slice(0, 40) || productName;
      const clientSubmissionId = randomUUID();
      const created = await request("/api/tasks", {
        method: "POST",
        body: {
          clientSubmissionId,
          title,
          productName,
          platform: "TEMU",
          workflowType: "single_conversation",
          imageTypes: [imageType],
          brief: { promptText: prompt, productFacts: {}, promptSource: "manual", promptReviewed: true },
          constraints: ["product_shape", "product_color", "logo_text"]
        }
      });
      assertCurrent();
      state.task = created.task;
      if (typeof onTaskCreated === "function") await onTaskCreated(created.task);
      assertCurrent();
      state.fixedAssets = await uploadFixedFiles(state.task.id, state.fixedFiles, assertCurrent);
      const slotInputAssetIds = slotInputAssetIdsFor(Number(requestedCount));
      const generation = await request(`/api/tasks/${state.task.id}/generation-jobs`, {
        method: "POST",
        body: {
          prompt: {
            userPrompt: prompt,
            systemInstruction: slotInputAssetIds
              ? "Each generation slot receives exactly one reference image in P order. Preserve that reference image's subject, shape, color, logo and text, and apply the user's instruction without inventing an unrelated product."
              : "Uploaded images are ordered as P1, P2, P3 and so on. Follow the user's explanation of each P image exactly.",
            negativePrompt: "",
            preservedElements: ["product_shape", "product_color", "logo_text"],
            assistScopes: ["background"]
          },
          inputAssetIds: state.fixedAssets.map((asset) => asset.id),
          pipelineVersion: "legacy_v5",
          modelConfig: { size: "1:1", quality: "high", ...modelConfig },
          requestedCount: Number(requestedCount),
          ...(slotInputAssetIds ? { slotInputAssetIds } : {}),
          imageType,
          idempotencyKey: `${clientSubmissionId}:generation:single-conversation`
        }
      });
      assertCurrent();
      const detail = await pollJob({ jobId: generation.job.id, onUpdate: onJobUpdate || (() => {}) });
      assertCurrent();
      return detail;
    }

    async function createRevision(prompt, modelConfig = {}, requestedCount = 1, onJobUpdate, assertCurrent = () => {}) {
      const uploadedIds = new Set(state.fixedAssets.map((asset) => asset.contextFileId));
      const pendingFiles = state.fixedFiles.filter((entry) => !uploadedIds.has(entry.id));
      if (pendingFiles.length) {
        state.fixedAssets.push(...await uploadFixedFiles(state.task.id, pendingFiles, assertCurrent));
      }
      assertCurrent();
      const slotInputAssetIds = slotInputAssetIdsFor(Number(requestedCount));
      const generation = await request(`/api/tasks/${state.task.id}/generation-jobs`, {
        method: "POST",
        body: {
          prompt: {
            userPrompt: prompt,
            systemInstruction: slotInputAssetIds
              ? "Each generation slot receives exactly one reference image in P order. Preserve that reference image's subject, shape, color, logo and text, and apply the user's instruction without inventing an unrelated product."
              : "Uploaded images are ordered as P1, P2, P3 and so on. Use the attached images as the sole visual source for this turn and follow the user's explanation of each P image exactly.",
            negativePrompt: "",
            preservedElements: ["product_shape", "product_color", "logo_text"],
            assistScopes: state.editRegion ? ["localized_region"] : ["background"]
          },
          inputAssetIds: state.fixedAssets.map((asset) => asset.id),
          ...(state.editRegion ? { editRegion: state.editRegion } : {}),
          pipelineVersion: "legacy_v5",
          modelConfig: { quality: "high", ...modelConfig },
          requestedCount: Number(requestedCount),
          ...(slotInputAssetIds ? { slotInputAssetIds } : {}),
          imageType: "main",
          idempotencyKey: `${randomUUID()}:generation:single-conversation`
        }
      });
      assertCurrent();
      const detail = await pollJob({ jobId: generation.job.id, onUpdate: onJobUpdate || (() => {}) });
      assertCurrent();
      return detail;
    }

    async function submit({ prompt, modelConfig, requestedCount = 1, onJobUpdate, onTaskCreated, assertCurrent = () => {} } = {}) {
      const normalizedPrompt = String(prompt || "").trim();
      if (!normalizedPrompt) throw new Error("请输入本轮要求");
      state.phase = "generating";
      state.error = "";
      const submittedEditRegion = state.editRegion ? { ...state.editRegion } : null;
      const submittedParentVersionId = null;
      try {
        const detail = state.latestVersion
          ? await createRevision(normalizedPrompt, modelConfig, requestedCount, onJobUpdate, assertCurrent)
          : await createFirstTurn({
              prompt: normalizedPrompt,
              modelConfig,
              requestedCount,
              onTaskCreated,
              onJobUpdate,
              assertCurrent
            });
        assertCurrent();
        const versions = (detail.versions || []).slice().sort((a, b) => (
          Number(a.versionNumber || 0) - Number(b.versionNumber || 0)
          || Number(a.candidateIndex || 0) - Number(b.candidateIndex || 0)
        ));
        const latestVersion = ConversationContext ? versions.at(-1) : detail.versions?.[0];
        if (!latestVersion) throw new Error(generationFailureMessage(detail));
        const knownVersionIds = new Set(state.turns.flatMap((turn) => turnCandidates(turn).map((candidate) => candidate.version?.id).filter(Boolean)));
        const newVersions = versions.filter((version) => !knownVersionIds.has(version.id));
        const candidateVersions = (newVersions.length ? newVersions : [latestVersion]).map((version) => ({
          version,
          asset: (detail.assets || []).find((asset) => asset.id === version.assetId) || null
        }));
        const primaryCandidate = candidateVersions[0];
        state.latestVersion = primaryCandidate.version;
        state.latestAsset = primaryCandidate.asset;
        state.selectedVersionId = null;
        state.editRegion = null;
        state.turns.push({
          prompt: normalizedPrompt,
          version: primaryCandidate.version,
          asset: primaryCandidate.asset,
          candidates: candidateVersions,
          parentVersionId: submittedParentVersionId,
          editRegion: submittedEditRegion
        });
        state.phase = "ready";
        return snapshot();
      } catch (error) {
        state.phase = "error";
        state.error = error.message || String(error);
        throw error;
      }
    }

    function restore(restoredState) {
      state = {
        ...state,
        ...restoredState,
        fixedFiles: Array.isArray(restoredState?.fixedFiles) ? restoredState.fixedFiles.map((entry) => ({ ...entry })) : [],
        fixedAssets: Array.isArray(restoredState?.fixedAssets) ? restoredState.fixedAssets.map((asset) => ({ ...asset })) : [],
        turns: Array.isArray(restoredState?.turns) ? restoredState.turns.map((turn) => ({ ...turn })) : []
      };
      return snapshot();
    }

    return { addFiles, clearEditRegion, getState: snapshot, removeFile, restore, selectVersion, setEditRegion, submit };
  }

  function mount({ root, request, pollJob, openImage, downloadImage, imageModelSelection, getDraftHandle = () => null, ensureDraft = async () => {} }) {
    if (!root) throw new TypeError("Conversation workspace root is required");
    const legacyRef = { source: "local-draft", id: "legacy-current", workflowType: "single_conversation" };
    const workspaceStore = createWorkspaceStore();
    const controllers = new Map();
    const draftHandles = new Map();
    const resumedJobs = new Map();
    const formStates = new Map();
    const dirtyContextKeys = new Set();
    let lifecycleEpoch = 0;
    let activeRef = legacyRef;
    let controller = createController({ request, pollJob });
    controllers.set(workspaceKey(legacyRef), controller);
    workspaceStore.activate(legacyRef, controller.getState());
    const form = root.querySelector("#singleConversationForm");
    const promptInput = root.querySelector("#singleConversationPrompt");
    const filesInput = root.querySelector("#singleConversationFiles");
    const providerInput = root.querySelector("#singleConversationProvider");
    const modelInput = root.querySelector("#singleConversationModel");
    imageModelSelection?.mountProviderSelector?.(providerInput);
    imageModelSelection?.mountSelector?.(modelInput, {});
    const ratioInput = root.querySelector("#singleConversationRatio");
    const resolutionInput = root.querySelector("#singleConversationResolution");
    const transparentBackgroundInput = root.querySelector("#singleConversationTransparentBackground");
    const countInput = root.querySelector("#singleConversationCount");
    const contextCount = root.querySelector("#singleConversationContextCount");
    const contextList = root.querySelector("#singleConversationContextList");
    const thread = root.querySelector("#singleConversationThread");
    const status = root.querySelector("#singleConversationStatus");
    const submitButton = root.querySelector("#singleConversationSubmit");
    const editContext = root.querySelector("#singleConversationEditContext");
    const clearEditRegionButton = root.querySelector("#singleConversationClearEditRegion");
    const queryEditorElement = (selector) => root.querySelector(selector)
      || root.ownerDocument?.querySelector(selector)
      || (typeof document !== "undefined" ? document.querySelector?.(selector) : null);
    const imageEditor = queryEditorElement("#singleConversationImageEditor");
    const editorStage = queryEditorElement("#singleConversationEditorStage");
    const editorImage = queryEditorElement("#singleConversationEditorImage");
    const editorSelection = queryEditorElement("#singleConversationEditorSelection");
    const editorComment = queryEditorElement("#singleConversationEditorComment");
    const editorClose = queryEditorElement("#singleConversationEditorClose");
    const editorClear = queryEditorElement("#singleConversationEditorClear");
    const editorCancel = queryEditorElement("#singleConversationEditorCancel");
    const editorApply = queryEditorElement("#singleConversationEditorApply");
    const previewUrls = new Map();
    let editorDraft = null;
    const defaultFormState = {
      promptText: "",
      model: modelInput.value,
      ratio: ratioInput.value,
      resolution: resolutionInput.value,
      requestedCount: countInput?.value || "1",
      transparentBackground: transparentBackgroundInput?.checked === true
    };

    function syncTransparentBackgroundControl() {
      if (!transparentBackgroundInput) return;
      const modelSelection = root.ownerDocument?.defaultView?.FrameImageModelSelection
        || (typeof window !== "undefined" ? window.FrameImageModelSelection : null);
      const supported = modelSelection
        ? modelSelection.supportsTransparentBackground?.(modelInput.value) === true
        : true;
      transparentBackgroundInput.disabled = !supported;
      transparentBackgroundInput.title = supported ? "" : "当前模型不支持透明背景，请切换到 GPT Image";
      if (!supported) transparentBackgroundInput.checked = false;
    }

    function syncRequestedCountControl() {
      if (!countInput) return;
      const supportsMultiple = modelInput.value !== "gemini-3-pro-image-preview-official";
      [...countInput.options].forEach((option) => {
        option.disabled = !supportsMultiple && Number(option.value) > 1;
      });
      if (!supportsMultiple && Number(countInput.value) > 1) countInput.value = "1";
      countInput.title = supportsMultiple ? "一次提交并行生成多张候选图" : "Nano Banana 当前仅支持生成 1 张";
    }

    function currentFormState() {
      return {
        promptText: promptInput.value,
        model: modelInput.value,
        ratio: ratioInput.value,
        resolution: resolutionInput.value,
        requestedCount: countInput?.value || "1",
        transparentBackground: transparentBackgroundInput?.checked === true
      };
    }

    function syncActiveForm() {
      if (!activeRef) return;
      formStates.set(workspaceKey(activeRef), currentFormState());
    }

    function markContextDirty(workspaceRef = activeRef) {
      if (!workspaceRef) return;
      const key = workspaceKey(workspaceRef);
      dirtyContextKeys.add(key);
    }

    function syncPartition(workspaceRef = activeRef, targetController = controller) {
      if (!workspaceRef || !targetController) return;
      workspaceStore.update(workspaceRef, targetController.getState());
    }

    function activatePartition(workspaceRef, initialState = {}, initialFormState = {}) {
      syncActiveForm();
      const key = workspaceKey(workspaceRef);
      let target = controllers.get(key);
      if (!target) {
        target = createController({ request, pollJob, initialState });
        controllers.set(key, target);
      }
      controller = target;
      activeRef = { ...workspaceRef };
      if (!formStates.has(key)) formStates.set(key, { ...defaultFormState, ...initialFormState });
      workspaceStore.activate(activeRef, controller.getState());
      return controller;
    }

    function promotePartition(fromRef, toRef) {
      const fromKey = workspaceKey(fromRef);
      const toKey = workspaceKey(toRef);
      const target = controllers.get(fromKey);
      if (target) {
        controllers.set(toKey, target);
        controllers.delete(fromKey);
      }
      if (draftHandles.has(fromKey)) {
        draftHandles.set(toKey, draftHandles.get(fromKey));
        draftHandles.delete(fromKey);
      }
      if (formStates.has(fromKey)) {
        formStates.set(toKey, formStates.get(fromKey));
        formStates.delete(fromKey);
      }
      if (dirtyContextKeys.delete(fromKey)) dirtyContextKeys.add(toKey);
      workspaceStore.promote(fromRef, toRef);
      if (activeRef?.source === fromRef.source && activeRef?.id === fromRef.id) activeRef = { ...toRef };
    }

    function stateFromTaskDetail(detail) {
      const assets = detail?.assets || [];
      const revisionByResultVersionId = new Map((detail?.revisionRequests || [])
        .filter((request) => request?.resultVersionId)
        .map((request) => [request.resultVersionId, request]));
      const sourceAssets = assets.filter((asset) => asset.type !== "generated_output");
      const versions = (detail?.versions || []).slice().sort((a, b) => (
        Number(a.versionNumber || 0) - Number(b.versionNumber || 0)
        || Number(a.candidateIndex || 0) - Number(b.candidateIndex || 0)
        || String(a.createdAt || "").localeCompare(String(b.createdAt || ""))
      ));
      const jobsById = new Map((detail?.jobs || [])
        .filter((job) => job?.id)
        .map((job) => [job.id, job]));
      const fixedFiles = sourceAssets.map((asset, index) => ({
        id: asset.id,
        name: asset.originalName || asset.fileName || `image-${index + 1}`,
        type: "reference_layout",
        previewUrl: asset.url || asset.thumbnailUrl
      }));
      const groupedVersions = new Map();
      versions.forEach((version) => {
        const groupKey = version.jobId || `version:${version.id}`;
        if (!groupedVersions.has(groupKey)) groupedVersions.set(groupKey, []);
        groupedVersions.get(groupKey).push(version);
      });
      const turns = [...groupedVersions.values()].map((group, index) => {
        const candidates = group.map((version) => ({
          version,
          asset: assets.find((candidate) => candidate.id === version.assetId) || null
        }));
        const primaryCandidate = candidates[0];
        const revision = revisionByResultVersionId.get(primaryCandidate.version.id);
        const jobPrompt = jobsById.get(primaryCandidate.version.jobId)?.prompt;
        const persistedPrompt = typeof jobPrompt === "string"
          ? jobPrompt
          : jobPrompt?.userPrompt || jobPrompt?.renderedPromptText;
        return {
          prompt: revision?.instruction
            || persistedPrompt
            || (index ? "已恢复的修改轮次" : detail?.task?.brief?.promptText || "已恢复的首轮生成"),
          version: primaryCandidate.version,
          asset: primaryCandidate.asset,
          candidates,
          parentVersionId: revision?.versionId || null,
          editRegion: revision?.editRegion || null
        };
      });
      const activeStatuses = new Set(["queued", "running", "submitting", "polling", "waiting_recovery", "saving", "verifying"]);
      const latestJob = detail?.job
        || detail?.jobs?.find((job) => activeStatuses.has(job?.status)
          || job?.slots?.some((slot) => activeStatuses.has(slot?.status)))
        || detail?.jobs?.[0]
        || null;
      const hasActiveJob = activeStatuses.has(latestJob?.status)
        || latestJob?.slots?.some((slot) => activeStatuses.has(slot?.status));
      return {
        task: detail?.task || null,
        fixedFiles,
        fixedAssets: sourceAssets.map((asset) => ({ ...asset, contextFileId: asset.id })),
        turns,
        latestVersion: turns.at(-1)?.version || null,
        latestAsset: turns.at(-1)?.asset || null,
        selectedVersionId: null,
        editRegion: null,
        phase: hasActiveJob ? "generating" : versions.length ? "ready" : "idle",
        error: ""
      };
    }

    function resumeServerJob(workspaceRef, jobId) {
      const key = workspaceKey(workspaceRef);
      if (!jobId || resumedJobs.has(key)) return resumedJobs.get(key) || null;
      const targetController = controllers.get(key);
      if (!targetController) return null;
      const task = targetController.getState().task;
      const pending = pollJob({ jobId, onUpdate: () => {} })
        .then(async (detail) => {
          let restoredState = null;
          try {
            const fullDetail = task?.id
              ? await request(`/api/tasks/${encodeURIComponent(task.id)}`, { method: "GET" })
              : null;
            if (fullDetail) {
              const current = targetController.getState();
              const authoritative = stateFromTaskDetail(fullDetail);
              restoredState = dirtyContextKeys.has(key) ? {
                ...authoritative,
                fixedFiles: current.fixedFiles,
                fixedAssets: current.fixedAssets
              } : authoritative;
            }
          } catch {
            // A completed job is still usable when the authoritative refresh is temporarily unavailable.
          }
          if (!restoredState) {
            const current = targetController.getState();
            const resumed = stateFromTaskDetail({ ...detail, task });
            const knownVersionIds = new Set(current.turns.flatMap((turn) => turnCandidates(turn).map((candidate) => candidate.version?.id).filter(Boolean)));
            restoredState = {
              ...resumed,
              fixedFiles: current.fixedFiles,
              fixedAssets: current.fixedAssets,
              turns: [
                ...current.turns,
                ...resumed.turns.filter((turn) => turnCandidates(turn).some((candidate) => !knownVersionIds.has(candidate.version?.id)))
              ]
            };
          }
          targetController.restore(restoredState);
          syncPartition(workspaceRef, targetController);
          if (workspaceStore.isActive(workspaceRef) && controller === targetController) {
            renderActiveWorkspace({ restored: true });
          }
          return detail;
        })
        .catch((error) => {
          targetController.restore({
            ...targetController.getState(), phase: "error", error: error.message || String(error)
          });
          syncPartition(workspaceRef, targetController);
          if (workspaceStore.isActive(workspaceRef) && controller === targetController) {
            status.textContent = targetController.getState().error;
            submitButton.disabled = false;
          }
        })
        .finally(() => {
          if (resumedJobs.get(key) === pending) resumedJobs.delete(key);
        });
      resumedJobs.set(key, pending);
      return pending;
    }

    function renderContext() {
      const state = controller.getState();
      filesInput.disabled = state.phase === "generating";
      filesInput.parentElement.classList.toggle("is-disabled", filesInput.disabled);
      if (countInput) countInput.disabled = state.phase === "generating";
      contextCount.textContent = state.fixedFiles.length
        ? `${state.fixedFiles.length} 张图片`
        : "添加图片";
      if (typeof contextList.dispatchEvent === "function" && typeof CustomEvent === "function") {
        contextList.dispatchEvent(new CustomEvent("conversationcontextchange", {
          bubbles: true,
          detail: { names: state.fixedFiles.map((entry) => entry.name) }
        }));
      }
      contextList.innerHTML = "";
      state.fixedFiles.forEach((entry, index) => {
        const card = document.createElement("article");
        card.className = "single-conversation-context-card image-card";
        let url = entry.previewUrl || previewUrls.get(entry.id);
        if (!url) {
          if (!entry.file) return;
          url = URL.createObjectURL(entry.file);
          previewUrls.set(entry.id, url);
        }
        const image = document.createElement("img");
        image.src = url;
        image.alt = entry.name;
        const copy = document.createElement("span");
        const copyTitle = document.createElement("strong");
        copyTitle.textContent = `P${index + 1}`;
        copy.append(copyTitle);
        const remove = document.createElement("button");
        remove.type = "button";
        remove.textContent = "×";
        remove.setAttribute("aria-label", `删除 ${entry.name}`);
        remove.title = "从后续对话参考中删除";
        remove.addEventListener("click", () => {
          URL.revokeObjectURL(previewUrls.get(entry.id));
          previewUrls.delete(entry.id);
          controller.removeFile(entry.id);
          markContextDirty();
          syncPartition();
          renderContext();
        });
        card.append(image, copy, remove);
        contextList.append(card);
      });
    }

    function renderThread() {
      const state = controller.getState();
      thread.innerHTML = "";
      state.turns.forEach((turn, index) => {
        const candidates = turnCandidates(turn);
        const activeCandidate = candidates.find((candidate) => candidate.version?.id === state.latestVersion?.id) || candidates[0];
        if (!activeCandidate?.version) return;
        const user = document.createElement("article");
        user.className = "single-conversation-message user";
        const userBody = document.createElement("div");
        const userRound = document.createElement("small");
        userRound.textContent = `第 ${index + 1} 轮`;
        if (turn.editRegion) userRound.textContent += " · 局部批注";
        const userPrompt = document.createElement("p");
        userPrompt.textContent = turn.prompt;
        userBody.append(userRound, userPrompt);
        const userAvatar = document.createElement("span");
        userAvatar.textContent = "你";
        user.append(userBody, userAvatar);
        const assistant = document.createElement("article");
        assistant.className = "single-conversation-message assistant result";
        if (state.latestVersion?.id === activeCandidate.version.id) assistant.classList.add?.("is-editing-source");
        const avatar = document.createElement("span");
        avatar.textContent = "AI";
        const body = document.createElement("div");
        const resultTitle = document.createElement("strong");
        resultTitle.textContent = `V${activeCandidate.version.versionNumber || index + 1} 已生成${candidates.length > 1 ? ` · ${candidates.length} 张候选` : ""}`;
        const resultCopy = document.createElement("p");
        resultCopy.textContent = index
          ? "已使用对话框附件完成修改。"
          : "已使用顶部固定参考生成。";
        body.append(resultTitle, resultCopy);
        const gallery = document.createElement("div");
        gallery.className = `single-conversation-result-gallery${candidates.length > 1 ? " has-slots" : ""}`;
        const primary = document.createElement("div");
        primary.className = "single-conversation-result-primary";
        const activeAssetUrl = activeCandidate.asset?.url || activeCandidate.asset?.thumbnailUrl;
        if (activeAssetUrl) {
          const image = document.createElement("img");
          image.src = activeAssetUrl;
          image.title = "点击查看大图";
          if (typeof openImage === "function") {
            image.addEventListener("click", () => openImage(image.src, `V${activeCandidate.version.versionNumber || index + 1} 已生成`));
          }
          image.alt = `第 ${index + 1} 轮生成结果`;
          primary.append(image);
        } else {
          const pending = document.createElement("div");
          pending.className = "single-conversation-result-pending";
          pending.textContent = "正在生成…";
          primary.append(pending);
        }
        gallery.append(primary);
        if (candidates.length > 1) {
          const slots = document.createElement("div");
          slots.className = "single-conversation-result-slots";
          candidates.forEach((candidate, candidateIndex) => {
            const slot = document.createElement("button");
            slot.type = "button";
            slot.className = "single-conversation-result-slot";
            slot.classList.toggle("is-active", candidate.version.id === activeCandidate.version.id);
            slot.disabled = state.phase === "generating";
            slot.setAttribute("aria-label", `查看候选 ${candidateIndex + 1}`);
            const slotUrl = candidate.asset?.thumbnailUrl || candidate.asset?.url;
            if (slotUrl) {
              const thumbnail = document.createElement("img");
              thumbnail.src = slotUrl;
              thumbnail.alt = `候选 ${candidateIndex + 1}`;
              slot.append(thumbnail);
            } else {
              const slotPending = document.createElement("span");
              slotPending.textContent = "生成中";
              slot.append(slotPending);
            }
            const slotIndex = document.createElement("b");
            slotIndex.textContent = String(candidateIndex + 1);
            slot.append(slotIndex);
            slot.addEventListener("click", () => {
              controller.selectVersion(candidate.version.id);
              syncPartition();
              renderThread();
              renderEditContext();
              status.textContent = `已切换到候选 ${candidateIndex + 1}；可继续编辑或发送修改`;
            });
            slots.append(slot);
          });
          gallery.append(slots);
        }
        body.append(gallery);
        const actions = document.createElement("div");
        actions.className = "single-conversation-result-actions";
        const saveButton = document.createElement("button");
        saveButton.type = "button";
        saveButton.textContent = "保存图片";
        saveButton.setAttribute("data-save-result", "true");
        saveButton.disabled = state.phase === "generating";
        saveButton.addEventListener("click", async () => {
          if (saveButton.disabled || typeof downloadImage !== "function") return;
          saveButton.disabled = true;
          status.textContent = "正在保存图片…";
          try {
            await downloadImage(activeCandidate.version.id, activeCandidate.asset || null);
            status.textContent = "图片已保存到本地";
          } catch (error) {
            status.textContent = `保存图片失败：${error.message || "请稍后重试"}`;
          } finally {
            saveButton.disabled = state.phase === "generating";
          }
        });
        actions.append(saveButton);
        body.append(actions);
        assistant.append(avatar, body);
        thread.append(user, assistant);
      });
      thread.scrollTop = thread.scrollHeight;
    }

    function renderEditContext() {
      if (!editContext) return;
      editContext.hidden = !controller.getState().editRegion;
    }

    function closeLocalEditor() {
      if (!imageEditor) return;
      imageEditor.hidden = true;
      editorDraft = null;
      if (editorSelection) editorSelection.hidden = true;
    }

    function editorImageRect() {
      if (!editorStage || !editorImage || !RegionSelection || !editorDraft?.loaded) return null;
      const frameRect = editorStage.getBoundingClientRect();
      const naturalWidth = Number(editorImage.naturalWidth);
      const naturalHeight = Number(editorImage.naturalHeight);
      if (!frameRect.width || !frameRect.height || !naturalWidth || !naturalHeight) return null;
      return RegionSelection.getContainedImageRect(frameRect, naturalWidth, naturalHeight);
    }

    function renderEditorSelection() {
      if (!editorSelection || !editorDraft?.region) return;
      const imageRect = editorImageRect();
      const stageRect = editorStage.getBoundingClientRect();
      if (!imageRect) return;
      editorSelection.style.left = `${imageRect.left - stageRect.left + editorDraft.region.x * imageRect.width}px`;
      editorSelection.style.top = `${imageRect.top - stageRect.top + editorDraft.region.y * imageRect.height}px`;
      editorSelection.style.width = `${editorDraft.region.width * imageRect.width}px`;
      editorSelection.style.height = `${editorDraft.region.height * imageRect.height}px`;
      editorSelection.hidden = false;
    }

    function openLocalEditor(turn, index, candidate = turnCandidates(turn)[0]) {
      if (!imageEditor || !editorImage || !RegionSelection) return;
      const selectedAsset = candidate?.asset || turn.asset;
      const selectedVersion = candidate?.version || turn.version;
      if (!selectedAsset?.url && !selectedAsset?.thumbnailUrl) return;
      editorImage.src = selectedAsset.url || selectedAsset.thumbnailUrl;
      editorDraft = {
        start: null,
        region: null,
        loaded: Boolean(editorImage.complete && editorImage.naturalWidth && editorImage.naturalHeight),
        versionId: selectedVersion.id
      };
      editorImage.alt = `V${selectedVersion.versionNumber || index + 1} 局部编辑`;
      editorComment.value = "";
      editorSelection.hidden = true;
      imageEditor.hidden = false;
      status.textContent = `正在为 V${selectedVersion.versionNumber || index + 1} 添加局部批注`;
    }

    if (editorStage && editorImage && editorSelection && editorComment && RegionSelection) {
      editorStage.addEventListener("pointerdown", (event) => {
        const imageRect = editorImageRect();
        if (!imageRect || !editorDraft) {
          status.textContent = "图片加载中，请稍后再圈选";
          return;
        }
        editorDraft.start = { clientX: event.clientX, clientY: event.clientY };
        editorDraft.region = null;
        editorSelection.hidden = true;
        editorStage.setPointerCapture?.(event.pointerId);
      });
      editorStage.addEventListener("pointermove", (event) => {
        if (!editorDraft?.start) return;
        editorDraft.region = RegionSelection.selectionFromPointers(
          editorImageRect(), editorDraft.start, event
        );
        if (editorDraft.region) renderEditorSelection();
        else editorSelection.hidden = true;
      });
      editorStage.addEventListener("pointerup", (event) => {
        if (!editorDraft?.start) return;
        editorDraft.region = RegionSelection.selectionFromPointers(
          editorImageRect(), editorDraft.start, event
        );
        editorDraft.start = null;
        if (editorDraft.region) renderEditorSelection();
        else editorSelection.hidden = true;
      });
      editorStage.addEventListener("pointercancel", () => {
        if (!editorDraft) return;
        editorDraft.start = null;
        editorDraft.region = null;
        editorSelection.hidden = true;
      });
      editorImage.addEventListener("load", () => {
        if (!editorDraft) return;
        editorDraft.loaded = true;
        renderEditorSelection();
      });
      editorClear?.addEventListener("click", () => {
        if (!editorDraft) return;
        editorDraft.region = null;
        editorDraft.start = null;
        editorSelection.hidden = true;
      });
      editorApply?.addEventListener("click", () => {
        const comment = editorComment.value.trim();
        if (!editorDraft?.region) {
          status.textContent = "请先在图片上拖动圈选要修改的区域";
          return;
        }
        if (!comment) {
          status.textContent = "请填写圈选区域的修改要求";
          editorComment.focus();
          return;
        }
        controller.selectVersion(editorDraft.versionId);
        controller.setEditRegion(editorDraft.region);
        promptInput.value = comment;
        syncActiveForm();
        syncPartition();
        closeLocalEditor();
        renderEditContext();
        renderThread();
        status.textContent = "局部选区和批注已加入，确认后发送修改";
        submitButton.textContent = "发送局部修改";
        promptInput.focus();
      });
      editorClose?.addEventListener("click", closeLocalEditor);
      editorCancel?.addEventListener("click", closeLocalEditor);
    }

    promptInput.addEventListener("input", () => resizePromptInput(promptInput));
    modelInput.addEventListener("change", () => {
      syncTransparentBackgroundControl();
      syncRequestedCountControl();
      syncActiveForm();
    });
    syncTransparentBackgroundControl();
    syncRequestedCountControl();
    countInput?.addEventListener("change", syncActiveForm);
    clearEditRegionButton?.addEventListener("click", () => {
      controller.clearEditRegion();
      syncPartition();
      renderEditContext();
      status.textContent = "已清除局部选区，本次将按整图修改";
    });

    filesInput.addEventListener("change", () => {
      controller.addFiles(filesInput.files);
      markContextDirty();
      syncPartition();
      filesInput.value = "";
      renderContext();
    });
    promptInput.addEventListener("paste", (event) => {
      const pastedImages = Array.from(event.clipboardData?.files || [])
        .filter((file) => String(file.type || "").startsWith("image/"));
      if (!pastedImages.length) return;
      event.preventDefault();
      controller.addFiles(pastedImages);
      markContextDirty();
      syncPartition();
      renderContext();
      status.textContent = `${pastedImages.length} 张图片已从剪贴板加入本次对话`;
    });
    promptInput.addEventListener("keydown", (event) => {
      if (event.isComposing || event.shiftKey || event.key !== "Enter" || submitButton.disabled) return;
      event.preventDefault();
      form.requestSubmit();
    });
    let preparingDraft = false;
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!promptInput.value.trim() || submitButton.disabled || preparingDraft) return;
      const submissionEpoch = lifecycleEpoch;
      preparingDraft = true;
      submitButton.disabled = true;
      try {
        if (activeRef?.id === legacyRef.id) {
          const draft = await ensureDraft(captureDraft());
          if (draft && activeRef?.id !== draft.id) return;
        }
        if (submissionEpoch !== lifecycleEpoch) return;
      } catch (error) {
        status.textContent = error.message || "新建对话失败，请重试。";
        submitButton.disabled = false;
        return;
      } finally {
        preparingDraft = false;
      }
      if (!activeRef) {
        status.textContent = "请先新建或打开一个对话任务。";
        submitButton.disabled = false;
        return;
      }
      const prompt = promptInput.value.trim();
      let operationRef = { ...activeRef };
      const operationController = controller;
      const operationModel = modelInput.value;
      const operationRatio = ratioInput.value;
      const operationResolution = resolutionInput.value;
      const operationRequestedCount = Number(countInput?.value || 1);
      const operationTransparentBackground = transparentBackgroundInput?.checked === true;
      let operationKey = workspaceKey(operationRef);
      const operationEpoch = lifecycleEpoch;
      const assertCurrent = () => {
        if (operationEpoch !== lifecycleEpoch) {
          const error = new Error("登录状态已变化，请重新打开任务。");
          error.name = "AbortError";
          throw error;
        }
      };
      submitButton.disabled = true;
      status.textContent = operationController.getState().latestVersion
        ? `正在基于对话框附件生成 ${operationRequestedCount} 张候选…`
        : `正在生成 ${operationRequestedCount} 张图片…`;
      try {
        const pending = operationController.submit({
          prompt,
          requestedCount: operationRequestedCount,
          modelConfig: {
            provider: imageModelSelection?.getProviderId?.() || "apimart",
            model: operationModel,
            size: operationRatio,
            resolution: operationResolution,
            ...(operationTransparentBackground
              ? { outputFormat: "png", background: "transparent" }
              : {})
          },
          onJobUpdate: (detail) => {
            const job = detail?.job;
            if (!job || !Number(job.requestedCount || 0)) return;
            status.textContent = `正在生成 ${Number(job.completedCount || 0)}/${Number(job.requestedCount)} 张候选…`;
          },
          onTaskCreated: async (task) => {
            if (operationRef.source !== "local-draft") return;
            const handle = draftHandles.get(operationKey) || getDraftHandle(operationRef);
            const promoted = await handle?.promote?.(task.id, { task });
            if (promoted?.sessionExpired) {
              const error = new Error("登录状态已变化，请重新打开任务。");
              error.name = "AbortError";
              throw error;
            }
            const nextRef = promoted?.workspaceRef || {
              source: "server-task", id: task.id, workflowType: "single_conversation"
            };
            promotePartition(operationRef, nextRef);
            operationRef = nextRef;
            operationKey = workspaceKey(nextRef);
          },
          assertCurrent
        });
        syncPartition(operationRef, operationController);
        if (workspaceStore.isActive(operationRef)) {
          renderContext();
          renderThread();
          renderEditContext();
        }
        await pending;
        syncPartition(operationRef, operationController);
        const completedForm = formStates.get(operationKey) || { ...defaultFormState };
        formStates.set(operationKey, { ...completedForm, promptText: "" });
        if (!workspaceStore.isActive(operationRef) || controller !== operationController) return;
        promptInput.value = "";
        resizePromptInput(promptInput);
        syncActiveForm();
        status.textContent = operationRequestedCount > 1
          ? `已完成 ${operationRequestedCount} 张候选，点击右侧槽位切换查看。`
          : "已完成。继续输入要求即可基于对话框附件修改。";
        submitButton.textContent = "发送修改";
        renderContext();
        renderThread();
        renderEditContext();
      } catch (error) {
        syncPartition(operationRef, operationController);
        if (workspaceStore.isActive(operationRef) && controller === operationController) {
          status.textContent = error.message || "生成失败，请重试";
        }
      } finally {
        if (workspaceStore.isActive(operationRef) && controller === operationController) submitButton.disabled = false;
      }
    });

    renderContext();
    renderThread();
    renderEditContext();

    function renderActiveWorkspace({ restored = false } = {}) {
      closeLocalEditor();
      const formState = activeRef
        ? formStates.get(workspaceKey(activeRef)) || defaultFormState
        : defaultFormState;
      promptInput.value = formState.promptText || "";
      resizePromptInput(promptInput);
      modelInput.value = formState.model || defaultFormState.model;
      ratioInput.value = formState.ratio || defaultFormState.ratio;
      resolutionInput.value = formState.resolution || defaultFormState.resolution;
      if (countInput) countInput.value = formState.requestedCount || defaultFormState.requestedCount;
      if (transparentBackgroundInput) transparentBackgroundInput.checked = formState.transparentBackground === true;
      syncTransparentBackgroundControl();
      syncRequestedCountControl();
      const state = controller.getState();
      submitButton.disabled = state.phase === "generating";
      submitButton.textContent = state.latestVersion ? "发送修改" : "生成第一张";
      status.textContent = state.phase === "generating"
        ? (state.latestVersion ? "正在基于对话框附件修改…" : "正在生成第一张图片…")
        : restored ? "已恢复本次对话，可继续添加参考图或修改。" : "Enter 发送，Shift + Enter 换行";
      renderContext();
      renderThread();
      renderEditContext();
    }

    function restoreDraft(draft, context = {}) {
      const workspaceRef = context.workspaceRef || {
        source: "local-draft", id: draft.id, workflowType: "single_conversation"
      };
      const saved = draft?.formState || {};
      const initialState = saved.conversationState || {};
      activatePartition(workspaceRef, initialState, {
        promptText: saved.promptText || "",
        model: saved.model,
        ratio: saved.ratio,
        resolution: saved.resolution,
        requestedCount: saved.requestedCount,
        transparentBackground: saved.transparentBackground === true
      });
      if (initialState.fixedFiles?.some((entry) => entry?.file)) {
        dirtyContextKeys.add(workspaceKey(workspaceRef));
      }
      draftHandles.set(workspaceKey(workspaceRef), getDraftHandle(workspaceRef));
      renderActiveWorkspace({
        restored: Boolean(initialState.turns?.length || initialState.fixedFiles?.length)
      });
      return controller.getState();
    }

    function openServerTask(detail, context = {}) {
      const workspaceRef = context.workspaceRef || {
        source: "server-task", id: detail?.task?.id, workflowType: "single_conversation"
      };
      const key = workspaceKey(workspaceRef);
      const existed = controllers.has(key);
      const hadLocalGeneration = existed && controllers.get(key)?.getState().phase === "generating";
      activatePartition(workspaceRef, existed ? {} : stateFromTaskDetail(detail));
      if (existed && !hadLocalGeneration && !resumedJobs.has(key)) {
        const current = controller.getState();
        const authoritative = stateFromTaskDetail(detail);
        const selectedTurn = current.selectedVersionId
          ? authoritative.turns.find((turn) => turnCandidates(turn).some((candidate) => candidate.version?.id === current.selectedVersionId))
          : null;
        const selectedCandidate = selectedTurn
          ? turnCandidates(selectedTurn).find((candidate) => candidate.version?.id === current.selectedVersionId)
          : null;
        const restored = dirtyContextKeys.has(key) ? {
          ...authoritative,
          fixedFiles: current.fixedFiles,
          fixedAssets: current.fixedAssets
        } : authoritative;
        controller.restore(selectedTurn ? {
          ...restored,
          latestVersion: selectedCandidate?.version || selectedTurn.version,
          latestAsset: selectedCandidate?.asset || selectedTurn.asset || null,
          selectedVersionId: current.selectedVersionId,
          editRegion: current.editRegion
        } : restored);
        syncPartition(workspaceRef, controller);
      }
      renderActiveWorkspace({ restored: true });
      const activeStatuses = new Set(["queued", "running", "submitting", "polling", "waiting_recovery", "saving", "verifying"]);
      const activeJob = (detail?.jobs || []).find((job) => activeStatuses.has(job?.status)
        || job?.slots?.some((slot) => activeStatuses.has(slot?.status)));
      if (activeJob && !hadLocalGeneration && !resumedJobs.has(key)) {
        void resumeServerJob(workspaceRef, activeJob.id);
      }
      return controller.getState();
    }

    function captureDraft() {
      syncActiveForm();
      const state = controller.getState();
      const formState = activeRef ? formStates.get(workspaceKey(activeRef)) || currentFormState() : currentFormState();
      const firstPrompt = state.turns?.[0]?.prompt || formState.promptText.trim();
      return {
        title: firstPrompt ? firstPrompt.slice(0, 40) : "未命名对话式单图",
        formState: {
          conversationState: state,
          ...formState
        },
        selectedAssets: [],
        attachments: []
      };
    }

    function disposeActiveTask() {
      closeLocalEditor();
      syncActiveForm();
      syncPartition();
      workspaceStore.deactivate();
      activeRef = null;
    }

    function evictWorkspace(workspaceRef) {
      const key = workspaceKey(workspaceRef);
      const wasActive = workspaceStore.isActive(workspaceRef);
      controllers.get(key)?.getState().fixedFiles.forEach((entry) => {
        const url = previewUrls.get(entry.id);
        if (url) URL.revokeObjectURL(url);
        previewUrls.delete(entry.id);
      });
      controllers.delete(key);
      draftHandles.delete(key);
      resumedJobs.delete(key);
      formStates.delete(key);
      dirtyContextKeys.delete(key);
      workspaceStore.remove(workspaceRef);
      if (wasActive) activeRef = null;
    }

    function reset() {
      closeLocalEditor();
      lifecycleEpoch += 1;
      previewUrls.forEach((url) => URL.revokeObjectURL(url));
      previewUrls.clear();
      controllers.clear();
      draftHandles.clear();
      resumedJobs.clear();
      formStates.clear();
      dirtyContextKeys.clear();
      workspaceStore.clear();
      controller = createController({ request, pollJob });
      activeRef = legacyRef;
      controllers.set(workspaceKey(legacyRef), controller);
      formStates.set(workspaceKey(legacyRef), { ...defaultFormState });
      workspaceStore.activate(legacyRef, controller.getState());
      renderActiveWorkspace();
    }
    function openEmpty() {
      evictWorkspace(legacyRef);
      restoreDraft({ id: legacyRef.id, formState: {} }, { workspaceRef: legacyRef });
    }
    return {
      addFiles: (...args) => {
        const snapshot = controller.addFiles(...args);
        markContextDirty();
        syncPartition();
        renderContext();
        return snapshot;
      },
      captureDraft,
      disposeActiveTask,
      evictWorkspace,
      getState: () => controller.getState(),
      openServerTask,
      openEmpty,
      removeFile: (...args) => {
        const snapshot = controller.removeFile(...args);
        markContextDirty();
        syncPartition();
        renderContext();
        return snapshot;
      },
      reset,
      restore: (...args) => controller.restore(...args),
      restoreDraft,
      submit: (...args) => controller.submit(...args)
    };
  }

  return { createController, createWorkspaceStore, mount, resizePromptInput, workspaceKey };
}));
