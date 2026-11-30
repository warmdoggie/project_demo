(function exposeSingleConversationWorkspace(root, factory) {
  const api = factory(
    typeof module === "object" && module.exports
      ? require("./singleConversationContext.js")
      : root.FrameSingleConversationContext,
    typeof module === "object" && module.exports
      ? require("./precisionRegionSelection.js")
      : root.PrecisionRegionSelection,
    typeof module === "object" && module.exports
      ? require("./generationLifecycle.js")
      : root.GenerationLifecycle
  );
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameSingleConversationWorkspace = api;
}(typeof window !== "undefined" ? window : globalThis, (ConversationContext, RegionSelection, lifecycle) => {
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
      turns: Array.isArray(snapshot.turns) ? snapshot.turns.map(cloneTurnSnapshot) : snapshot.turns,
      pendingTurns: snapshot.pendingTurns?.map((turn) => ({ ...turn }))
    };
  }

  function turnCandidates(turn) {
    if (Array.isArray(turn?.candidates) && turn.candidates.length) return turn.candidates;
    return turn?.version ? [{ version: turn.version, asset: turn.asset || null }] : [];
  }

  function generationFailureMessage(detail) {
    const slot = (detail?.job?.slots || []).find((candidate) => candidate?.status === "failed");
    return lifecycle.slotStatusCopy({ ...(slot || detail?.job), status: "failed" });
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
      pendingTurn: null,
      pendingTurns: [],
      stoppedTurns: [],
      settledTurns: [],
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
    state.pendingTurns = initialState?.pendingTurns?.map((turn) => ({ ...turn }))
      || (state.pendingTurn ? [{ ...state.pendingTurn, id: state.pendingTurn.id || state.pendingTurn.jobId }] : []);
    const operations = new Map();
    let taskCreation = null;
    let nextTurnOrder = Math.max(-1, ...[...state.turns, ...state.pendingTurns].map((turn, index) => turn.order ?? index)) + 1;
    let pendingStop = state.stopTarget || null;

    function updatePhase(fallback) {
      state.pendingTurn = state.pendingTurns[0] || null;
      state.phase = state.pendingTurns.some((turn) => turn.status !== "stop_failed") ? "generating"
        : state.pendingTurns.length ? "stop_failed" : fallback;
    }

    const snapshot = () => ({
      ...state,
      pendingTurn: state.pendingTurn ? { ...state.pendingTurn } : null,
      pendingTurns: state.pendingTurns.map((turn) => ({ ...turn })),
      stoppedTurns: state.stoppedTurns.map((turn) => ({ ...turn })),
      settledTurns: state.settledTurns.map((turn) => ({ ...turn })),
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

    function slotInputAssetIdsFor(requestedCount, assets = state.fixedAssets) {
      const assetIds = assets.map((asset) => asset.id).filter(Boolean);
      return requestedCount > 1 && assetIds.length === requestedCount
        ? assetIds.map((assetId) => [assetId])
        : undefined;
    }

    async function createFirstTurn({ prompt, modelConfig = {}, requestedCount = 1, onTaskCreated, onJobUpdate, operation, assertCurrent = () => {} }) {
      const imageType = "main";
      const productName = "对话式单图";
      const title = String(prompt || "").trim().slice(0, 40) || productName;
      const clientSubmissionId = randomUUID();
      if (!taskCreation) {
        taskCreation = (async () => {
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
          state.task = created.task;
          if (typeof onTaskCreated === "function") await onTaskCreated(created.task);
        })().finally(() => { taskCreation = null; });
      }
      await taskCreation;
      operation.taskId = state.task.id;
      if (operation.cancelled) await stopOperation(operation);
      assertCurrent();
      return createRevision(prompt, { size: "1:1", ...modelConfig }, requestedCount, onJobUpdate, operation, assertCurrent);
    }

    async function createRevision(prompt, modelConfig = {}, requestedCount = 1, onJobUpdate, operation, assertCurrent = () => {}) {
      operation.taskId = state.task.id;
      const uploadedIds = new Set(operation.fixedAssets.map((asset) => asset.contextFileId));
      const pendingFiles = operation.fixedFiles.filter((entry) => !uploadedIds.has(entry.id));
      if (pendingFiles.length) {
        const uploaded = await uploadFixedFiles(state.task.id, pendingFiles, assertCurrent);
        operation.fixedAssets.push(...uploaded);
        state.fixedAssets.push(...uploaded.filter((asset) => state.fixedFiles.some((entry) => entry.id === asset.contextFileId)));
      }
      assertCurrent();
      const slotInputAssetIds = slotInputAssetIdsFor(Number(requestedCount), operation.fixedAssets);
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
            assistScopes: operation.editRegion ? ["localized_region"] : ["background"]
          },
          inputAssetIds: operation.fixedAssets.map((asset) => asset.id),
          ...(operation.editRegion ? { editRegion: operation.editRegion } : {}),
          pipelineVersion: "legacy_v5",
          modelConfig: { quality: "high", ...modelConfig },
          requestedCount: Number(requestedCount),
          ...(slotInputAssetIds ? { slotInputAssetIds } : {}),
          imageType: "main",
          idempotencyKey: operation.idempotencyKey
        }
      });
      operation.jobId = generation.job.id;
      const pendingTurn = state.pendingTurns.find((turn) => turn.id === operation.id);
      if (pendingTurn) pendingTurn.jobId = generation.job.id;
      assertCurrent();
      const detail = await pollJob({ jobId: generation.job.id, signal: operation.abortController.signal, onUpdate: onJobUpdate || (() => {}) });
      assertCurrent();
      return detail;
    }

    async function stopOperation(operation) {
      if (!operation.taskId) return Promise.resolve();
      try {
        return await request(`/api/tasks/${encodeURIComponent(operation.taskId)}/conversation-stop`, {
          method: "POST",
          signal: AbortSignal.timeout(15000),
          body: operation.idempotencyKey ? { idempotencyKey: operation.idempotencyKey } : { jobId: operation.jobId }
        });
      } catch (error) {
        if (operation.cancelled) {
          state.stopTarget = { id: operation.id, turn: operation.turn, taskId: operation.taskId, idempotencyKey: operation.idempotencyKey, jobId: operation.jobId };
          state.error = `本地已停止，服务器取消失败，请点击停止按钮重试：${error.message || "网络异常"}`;
          state.pendingTurns = state.pendingTurns.filter((turn) => turn.id !== operation.id);
          state.pendingTurns.push({ ...operation.turn, id: operation.id, status: "stop_failed" });
          updatePhase("stop_failed");
        }
        throw error;
      }
    }

    async function stop(turnId) {
      const turn = turnId ? state.pendingTurns.find((entry) => entry.id === turnId) : state.pendingTurns.at(-1);
      const operation = operations.get(turnId || turn?.id) || (pendingStop && (!turnId || pendingStop.id === turnId) ? pendingStop : null)
        || (turn || state.activeJob ? { id: turn?.id || state.activeJob.id, turn, idempotencyKey: turn?.idempotencyKey, taskId: state.task?.id, jobId: turn?.jobId || state.activeJob?.id } : null);
      if (!operation) return snapshot();
      pendingStop = operation;
      operation.cancelled = true;
      operation.abortController?.abort();
      state.stoppedTurns = [...state.stoppedTurns, { jobId: operation.jobId, idempotencyKey: operation.idempotencyKey }];
      state.pendingTurns = state.pendingTurns.filter((entry) => entry.id !== operation.id);
      updatePhase("stopped");
      state.error = "";
      await stopOperation(operation);
      return snapshot();
    }

    async function submit({ prompt, modelConfig, requestedCount = 1, turnId, onJobUpdate, onTaskCreated, assertCurrent: assertSessionCurrent = () => {} } = {}) {
      const normalizedPrompt = String(prompt || "").trim();
      if (!normalizedPrompt) throw new Error("请输入本轮要求");
      const id = turnId || `${randomUUID()}:generation:single-conversation`;
      const operation = {
        id, taskId: state.task?.id, idempotencyKey: id, abortController: new AbortController(),
        fixedFiles: state.fixedFiles.map((entry) => ({ ...entry })),
        fixedAssets: state.fixedAssets.map((asset) => ({ ...asset })),
        editRegion: state.editRegion ? { ...state.editRegion } : null
      };
      operations.set(id, operation);
      const assertCurrent = () => {
        assertSessionCurrent();
        if (operation.cancelled) {
          const error = new Error("已停止本轮生成");
          error.name = "AbortError";
          throw error;
        }
      };
      const reportUpdate = (detail) => {
        if (!operation.cancelled) onJobUpdate?.(detail);
      };
      state.phase = "generating";
      state.error = "";
      const submittedEditRegion = state.editRegion ? { ...state.editRegion } : null;
      operation.turn = { id, idempotencyKey: id, order: nextTurnOrder++, prompt: normalizedPrompt, requestedCount: Number(requestedCount), editRegion: submittedEditRegion };
      state.editRegion = null;
      state.pendingTurns.push(operation.turn);
      updatePhase("generating");
      const submittedParentVersionId = null;
      try {
        const detail = state.task
          ? await createRevision(normalizedPrompt, modelConfig, requestedCount, reportUpdate, operation, assertCurrent)
          : await createFirstTurn({
              prompt: normalizedPrompt,
              modelConfig,
              requestedCount,
              onTaskCreated,
              onJobUpdate: reportUpdate,
              operation,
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
        state.turns.push({
          id, order: operation.turn.order,
          prompt: normalizedPrompt,
          version: primaryCandidate.version,
          asset: primaryCandidate.asset,
          candidates: candidateVersions,
          parentVersionId: submittedParentVersionId,
          editRegion: submittedEditRegion
        });
        state.turns.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
        state.pendingTurns = state.pendingTurns.filter((turn) => turn.id !== id);
        updatePhase("ready");
        return snapshot();
      } catch (error) {
        if (!operation.cancelled) {
          state.pendingTurns = state.pendingTurns.filter((turn) => turn.id !== id);
          updatePhase("error");
          state.error = error.message || String(error);
        }
        throw error;
      } finally {
        state.settledTurns.push({ id, jobId: operation.jobId });
        operations.delete(id);
      }
    }

    function restore(restoredState) {
      const localPending = state.pendingTurns.filter((turn) => operations.has(turn.id) || turn.status === "stop_failed");
      state = {
        ...state,
        ...restoredState,
        fixedFiles: Array.isArray(restoredState?.fixedFiles) ? restoredState.fixedFiles.map((entry) => ({ ...entry })) : [],
        fixedAssets: Array.isArray(restoredState?.fixedAssets) ? restoredState.fixedAssets.map((asset) => ({ ...asset })) : [],
        turns: Array.isArray(restoredState?.turns) ? restoredState.turns.map((turn) => ({ ...turn })) : []
      };
      state.pendingTurns = [...(restoredState?.pendingTurns || (restoredState?.pendingTurn ? [restoredState.pendingTurn] : []))
        .filter((turn) => !localPending.some((pending) => pending.id === turn.id)), ...localPending];
      nextTurnOrder = Math.max(nextTurnOrder, ...[...state.turns, ...state.pendingTurns].map((turn, index) => (turn.order ?? index) + 1));
      updatePhase(state.phase);
      return snapshot();
    }

    return { addFiles, clearEditRegion, getState: snapshot, removeFile, restore, selectVersion, setEditRegion, stop, submit };
  }

  function mount({ root, request, pollJob, openImage, downloadImages, imageModelSelection, getDraftHandle = () => null, ensureDraft = async () => {} }) {
    if (!root) throw new TypeError("Conversation workspace root is required");
    const legacyRef = { source: "local-draft", id: "legacy-current", workflowType: "single_conversation" };
    const workspaceStore = createWorkspaceStore();
    const controllers = new Map();
    const draftHandles = new Map();
    const resumedJobs = new Map();
    const resumedPolls = new Map();
    const submissions = new Map();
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
    const searchInput = root.querySelector("#singleConversationSearchInput");
    const searchResults = root.querySelector("#singleConversationSearchResults");
    const searchStatus = root.querySelector("#singleConversationSearchStatus");
    const searchClear = root.querySelector("#singleConversationSearchClear");
    const searchPrevious = root.querySelector("#singleConversationSearchPrevious");
    const searchNext = root.querySelector("#singleConversationSearchNext");
    let searchEntries = [];
    let searchMatches = [];
    let selectedSearchKey = null;
    const status = root.querySelector("#singleConversationStatus");
    const submitButton = root.querySelector("#singleConversationSubmit");
    let preparingDraft = null;
    let renderedController = null;
    let followingLatest = true;
    let programmaticScrollTop = null;
    function scrollThread(top) {
      thread.scrollTop = top;
      programmaticScrollTop = thread.scrollTop;
    }
    thread.addEventListener("scroll", () => {
      if (thread.scrollTop === programmaticScrollTop) return;
      followingLatest = thread.scrollHeight - thread.clientHeight - thread.scrollTop < 48;
    });

    function updateSearchSelection() {
      const selectedIndex = searchMatches.findIndex((entry) => entry.key === selectedSearchKey);
      searchEntries.forEach((entry) => entry.element.classList.toggle("is-search-current", entry.key === selectedSearchKey));
      searchResults.querySelectorAll("button").forEach((button, index) => {
        button.setAttribute("aria-current", String(index === selectedIndex));
      });
      searchStatus.textContent = !searchInput.value.trim() ? "输入关键词，定位历史提示词"
        : !searchMatches.length ? "未找到匹配的提示词"
        : selectedIndex < 0 ? `${searchMatches.length} 处匹配`
        : `${selectedIndex + 1} / ${searchMatches.length} 处匹配`;
    }

    function selectSearchMatch(index) {
      if (!searchMatches.length) return;
      const entry = searchMatches[(index + searchMatches.length) % searchMatches.length];
      selectedSearchKey = entry.key;
      followingLatest = false;
      scrollThread(thread.scrollTop + entry.element.getBoundingClientRect().top - thread.getBoundingClientRect().top - 16);
      updateSearchSelection();
    }

    function moveSearchMatch(direction) {
      const index = searchMatches.findIndex((entry) => entry.key === selectedSearchKey);
      selectSearchMatch(index < 0 ? (direction > 0 ? 0 : searchMatches.length - 1) : index + direction);
    }

    function renderPromptSearch() {
      if (!searchInput) return;
      const query = searchInput.value.trim().toLowerCase();
      searchMatches = query ? searchEntries.filter((entry) => entry.prompt.toLowerCase().includes(query)) : [];
      if (!searchMatches.some((entry) => entry.key === selectedSearchKey)) selectedSearchKey = null;
      searchClear.hidden = !searchInput.value;
      searchPrevious.disabled = searchNext.disabled = !searchMatches.length;
      searchResults.innerHTML = "";
      searchMatches.forEach((entry, index) => {
        const item = document.createElement("li");
        const button = document.createElement("button");
        button.type = "button";
        button.title = entry.prompt;
        button.setAttribute("aria-controls", entry.element.id);
        const round = document.createElement("small");
        round.textContent = `第 ${entry.round} 轮`;
        const preview = document.createElement("span");
        const matchStart = entry.prompt.toLowerCase().indexOf(query);
        const start = Math.max(0, matchStart - 18);
        const end = Math.min(entry.prompt.length, matchStart + query.length + 48);
        const highlight = document.createElement("mark");
        highlight.textContent = entry.prompt.slice(matchStart, matchStart + query.length);
        preview.append(
          document.createTextNode(`${start ? "…" : ""}${entry.prompt.slice(start, matchStart)}`),
          highlight,
          document.createTextNode(`${entry.prompt.slice(matchStart + query.length, end)}${end < entry.prompt.length ? "…" : ""}`)
        );
        button.append(round, preview);
        button.addEventListener("click", () => selectSearchMatch(index));
        item.append(button);
        searchResults.append(item);
      });
      updateSearchSelection();
    }

    searchInput?.addEventListener("input", () => {
      selectedSearchKey = null;
      renderPromptSearch();
    });
    searchInput?.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      moveSearchMatch(event.shiftKey ? -1 : 1);
    });
    searchClear?.addEventListener("click", () => {
      searchInput.value = "";
      renderPromptSearch();
      searchInput.focus({ preventScroll: true });
    });
    searchPrevious?.addEventListener("click", () => moveSearchMatch(-1));
    searchNext?.addEventListener("click", () => moveSearchMatch(1));

    function renderSubmitButton() {
      const state = controller.getState();
      const label = state.latestVersion || state.pendingTurns.length ? "发送任务" : "生成第一张";
      submitButton.disabled = Boolean(preparingDraft && !preparingDraft.cancelled);
      submitButton.type = "submit";
      submitButton.classList.toggle("is-stopping", false);
      submitButton.textContent = label;
      submitButton.setAttribute("aria-label", label);
      submitButton.title = label;
    }

    async function stopActiveGeneration(turnId) {
      if (preparingDraft && (!turnId || turnId === "preparing")) {
        preparingDraft.cancelled = true;
        preparingDraft.abortController.abort();
        preparingDraft = null;
        renderSubmitButton();
        renderThread();
        status.textContent = "已停止本轮生成";
        return;
      }
      const targetController = controller;
      const workspaceRef = { ...activeRef };
      const run = submissions.get(turnId);
      if (run) run.cancelled = true;
      const key = workspaceKey(workspaceRef);
      const pendingTurn = targetController.getState().pendingTurns.find((turn) => turn.id === turnId);
      const pollKey = `${key}:${pendingTurn?.jobId}`;
      resumedPolls.get(pollKey)?.abort();
      resumedPolls.delete(pollKey);
      resumedJobs.delete(pollKey);
      const pending = targetController.stop(turnId);
      syncPartition(workspaceRef, targetController);
      renderSubmitButton();
      renderContext();
      renderThread();
      renderEditContext();
      status.textContent = targetController.getState().phase === "stopping" ? "正在停止本轮生成…" : "已停止本轮生成";
      try {
        await pending;
        syncPartition(workspaceRef, targetController);
        if (controller === targetController && workspaceStore.isActive(workspaceRef)) {
          renderSubmitButton();
          status.textContent = targetController.getState().pendingTurns.length ? "其他任务正在生成…" : "已停止本轮生成";
        }
      } catch (error) {
        if (controller === targetController && workspaceStore.isActive(workspaceRef)) {
          status.textContent = targetController.getState().error || error.message;
          renderSubmitButton();
          renderThread();
        }
      }
    }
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
      for (const run of submissions.values()) {
        if (run.controller === target) Object.assign(run.workspaceRef, toRef);
      }
    }

    function withoutStoppedTurns(detail, stoppedTurns = []) {
      const stoppedKeys = new Set([...(detail?.task?.stoppedGenerationKeys || []), ...stoppedTurns.map((turn) => turn.idempotencyKey).filter(Boolean)]);
      const stoppedJobIds = new Set(stoppedTurns.map((turn) => turn.jobId).filter(Boolean));
      for (const job of [...(detail?.jobs || []), detail?.job].filter(Boolean)) {
        if (stoppedKeys.has(job.idempotencyKey)) stoppedJobIds.add(job.id);
      }
      return {
        ...detail,
        job: stoppedJobIds.has(detail?.job?.id) ? null : detail?.job,
        jobs: (detail?.jobs || []).filter((job) => !stoppedJobIds.has(job.id)),
        versions: (detail?.versions || []).filter((version) => !stoppedJobIds.has(version.jobId))
      };
    }

    function stateFromTaskDetail(detail, stoppedTurns = []) {
      detail = withoutStoppedTurns(detail, stoppedTurns);
      const assets = detail?.assets || [];
      const revisionByResultVersionId = new Map((detail?.revisionRequests || [])
        .filter((request) => request?.resultVersionId)
        .map((request) => [request.resultVersionId, request]));
      const versions = (detail?.versions || []).slice().sort((a, b) => (
        Number(a.versionNumber || 0) - Number(b.versionNumber || 0)
        || Number(a.candidateIndex || 0) - Number(b.candidateIndex || 0)
        || String(a.createdAt || "").localeCompare(String(b.createdAt || ""))
      ));
      const jobsById = new Map([...(detail?.jobs || []), detail?.job].filter((job) => job?.id).map((job) => [job.id, job]));
      const jobs = [...jobsById.values()].sort((a, b) => a.createdAt && b.createdAt ? String(a.createdAt).localeCompare(String(b.createdAt)) : 0);
      const jobOrder = new Map(jobs.map((job, index) => [job.id, index]));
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
          order: jobOrder.get(primaryCandidate.version.jobId) ?? index,
          prompt: revision?.instruction
            || persistedPrompt
            || (index ? "已恢复的修改轮次" : detail?.task?.brief?.promptText || "已恢复的首轮生成"),
          version: primaryCandidate.version,
          asset: primaryCandidate.asset,
          candidates,
          parentVersionId: revision?.versionId || null,
          editRegion: revision?.editRegion || null
        };
      }).sort((a, b) => a.order - b.order);
      const activeStatuses = new Set(["queued", "running", "submitting", "polling", "waiting_recovery", "saving", "verifying"]);
      const activeJobs = jobs.filter((job) => activeStatuses.has(job?.status) || job?.slots?.some((slot) => activeStatuses.has(slot?.status)));
      const pendingTurns = activeJobs.map((job, index) => ({
        id: job.idempotencyKey || job.id, idempotencyKey: job.idempotencyKey, jobId: job.id,
        order: jobOrder.get(job.id) ?? turns.length + index,
        prompt: (typeof job.prompt === "string" ? job.prompt : job.prompt?.userPrompt || job.prompt?.renderedPromptText)
          || detail?.task?.brief?.promptText || "正在恢复的任务",
        requestedCount: Number(job.requestedCount || 1)
      }));
      return {
        task: detail?.task || null,
        fixedFiles: [],
        fixedAssets: [],
        turns,
        latestVersion: turns.at(-1)?.version || null,
        latestAsset: turns.at(-1)?.asset || null,
        selectedVersionId: null,
        editRegion: null,
        phase: pendingTurns.length ? "generating" : versions.length ? "ready" : "idle",
        activeJob: activeJobs[0] || null,
        pendingTurn: pendingTurns[0] || null,
        pendingTurns,
        error: ""
      };
    }

    function resumeServerJob(workspaceRef, jobId) {
      const key = workspaceKey(workspaceRef);
      const pollKey = `${key}:${jobId}`;
      if (!jobId || resumedJobs.has(pollKey)) return resumedJobs.get(pollKey) || null;
      const targetController = controllers.get(key);
      if (!targetController) return null;
      const task = targetController.getState().task;
      const abortController = new AbortController();
      resumedPolls.set(pollKey, abortController);
      const pending = pollJob({ jobId, signal: abortController.signal, onUpdate: () => {} })
        .then(async (detail) => {
          if (abortController.signal.aborted) return;
          let restoredState = null;
          try {
            const beforeRefresh = targetController.getState();
            const versionsBeforeRefresh = new Set(beforeRefresh.turns.flatMap((turn) => turnCandidates(turn).map((candidate) => candidate.version?.id)));
            const settledBeforeRefresh = new Set(beforeRefresh.settledTurns.map((turn) => turn.id));
            const fullDetail = task?.id
              ? await request(`/api/tasks/${encodeURIComponent(task.id)}`, { method: "GET", signal: abortController.signal })
              : null;
            if (fullDetail) {
              const current = targetController.getState();
              const authoritative = stateFromTaskDetail(fullDetail, current.stoppedTurns);
              const completedDuringRefresh = current.turns.filter((turn) => turnCandidates(turn).some((candidate) => !versionsBeforeRefresh.has(candidate.version?.id)));
              const completedIds = new Set(completedDuringRefresh.map((turn) => turn.id).filter(Boolean));
              const completedJobIds = new Set(completedDuringRefresh.flatMap((turn) => turnCandidates(turn).map((candidate) => candidate.version?.jobId)).filter(Boolean));
              const settledDuringRefresh = new Set();
              for (const turn of current.settledTurns) {
                if (settledBeforeRefresh.has(turn.id)) continue;
                settledDuringRefresh.add(turn.id);
                if (turn.jobId) settledDuringRefresh.add(turn.jobId);
              }
              const completedVersionIds = new Set(completedDuringRefresh.flatMap((turn) => turnCandidates(turn).map((candidate) => candidate.version?.id)));
              authoritative.pendingTurns = authoritative.pendingTurns.filter((turn) => !completedIds.has(turn.id) && !completedJobIds.has(turn.jobId)
                && !settledDuringRefresh.has(turn.id) && !settledDuringRefresh.has(turn.jobId));
              authoritative.turns = [
                ...authoritative.turns.filter((turn) => !completedJobIds.has(turn.version?.jobId)
                  && !turnCandidates(turn).some((candidate) => completedVersionIds.has(candidate.version?.id))),
                ...completedDuringRefresh
              ].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
              authoritative.latestVersion = authoritative.turns.at(-1)?.version || null;
              authoritative.latestAsset = authoritative.turns.at(-1)?.asset || null;
              authoritative.phase = authoritative.pendingTurns.length ? "generating" : authoritative.turns.length ? "ready" : "idle";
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
            const resumed = stateFromTaskDetail({ ...detail, task }, current.stoppedTurns);
            const resumedTurn = current.pendingTurns.find((turn) => turn.jobId === jobId);
            const knownVersionIds = new Set(current.turns.flatMap((turn) => turnCandidates(turn).map((candidate) => candidate.version?.id).filter(Boolean)));
            restoredState = {
              ...resumed,
              fixedFiles: current.fixedFiles,
              fixedAssets: current.fixedAssets,
              pendingTurns: current.pendingTurns.filter((turn) => turn.jobId !== jobId),
              turns: [
                ...current.turns,
                ...resumed.turns.filter((turn) => turnCandidates(turn).some((candidate) => !knownVersionIds.has(candidate.version?.id)))
                  .map((turn) => resumedTurn ? { ...turn, id: resumedTurn.id, order: resumedTurn.order, prompt: resumedTurn.prompt } : turn)
              ].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
            };
          }
          if (abortController.signal.aborted) return;
          targetController.restore(restoredState);
          syncPartition(workspaceRef, targetController);
          if (workspaceStore.isActive(workspaceRef) && controller === targetController) {
            renderActiveWorkspace({ restored: true });
          }
          return detail;
        })
        .catch((error) => {
          if (abortController.signal.aborted) return;
          targetController.restore({
            ...targetController.getState(), phase: "error", pendingTurn: null,
            pendingTurns: targetController.getState().pendingTurns.filter((turn) => turn.jobId !== jobId), error: error.message || String(error)
          });
          syncPartition(workspaceRef, targetController);
          if (workspaceStore.isActive(workspaceRef) && controller === targetController) {
            status.textContent = targetController.getState().error;
            renderSubmitButton();
            renderThread();
          }
        })
        .finally(() => {
          if (resumedJobs.get(pollKey) === pending) resumedJobs.delete(pollKey);
          if (resumedPolls.get(pollKey) === abortController) resumedPolls.delete(pollKey);
        });
      resumedJobs.set(pollKey, pending);
      return pending;
    }

    function renderContext() {
      const state = controller.getState();
      filesInput.disabled = false;
      filesInput.parentElement.classList.toggle("is-disabled", filesInput.disabled);
      if (countInput) countInput.disabled = false;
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

    function createWaitingPlaceholder(turn) {
      const pending = document.createElement("div");
      pending.className = "single-conversation-result-pending";
      pending.setAttribute("role", "status");
      const label = document.createElement("span");
      label.textContent = turn.status === "stop_failed" ? "服务器取消失败，请重试停止"
        : turn.id === "preparing" ? "正在提交…"
        : turn.requestedCount > 1 ? `正在生成 ${turn.requestedCount} 张图片…` : "正在生成…";
      const stop = document.createElement("button");
      stop.type = "button";
      stop.className = "single-conversation-stop-turn";
      stop.title = turn.status === "stop_failed" ? "重试停止" : "停止生成";
      stop.setAttribute("data-stop-turn", turn.id);
      stop.setAttribute("aria-label", `停止生成：${turn.prompt}`);
      stop.addEventListener("click", () => { void stopActiveGeneration(turn.id); });
      pending.append(label, stop);
      return pending;
    }

    function renderThread({ followLatest = false } = {}) {
      const state = controller.getState();
      const previousTop = thread.scrollTop || 0;
      const shouldFollow = followLatest || renderedController !== controller
        || (followingLatest && thread.scrollHeight - thread.clientHeight - previousTop < 48);
      if (renderedController !== controller && searchInput) {
        searchInput.value = "";
        selectedSearchKey = null;
      }
      searchEntries = [];
      const imageSizes = new Map(Array.from(thread.querySelectorAll?.("img") || [])
        .filter((image) => image.naturalWidth && image.naturalHeight)
        .map((image) => [image.src, `${image.naturalWidth} / ${image.naturalHeight}`]));
      renderedController = controller;
      thread.innerHTML = "";
      const pendingTurns = [...state.pendingTurns];
      if (preparingDraft) pendingTurns.push({ id: "preparing", prompt: preparingDraft.prompt });
      const visibleTurns = [...state.turns, ...pendingTurns.filter((pending) => !pending.jobId || !state.turns.some((turn) => turn.version?.jobId === pending.jobId))]
        .map((turn, index) => ({ turn, order: turn.order ?? index }))
        .sort((a, b) => a.order - b.order).map(({ turn }) => turn);
      visibleTurns.forEach((turn, index) => {
        const candidates = turnCandidates(turn);
        const activeCandidate = candidates.find((candidate) => candidate.version?.id === state.latestVersion?.id) || candidates[0];
        if (!activeCandidate?.version && !pendingTurns.includes(turn)) return;
        const user = document.createElement("article");
        user.className = "single-conversation-message user";
        user.id = `singleConversationTurn-${index}`;
        searchEntries.push({
          key: turn.jobId || turn.version?.jobId || turn.id || turn.version?.id || String(index),
          round: index + 1,
          prompt: String(turn.prompt || ""),
          element: user
        });
        const userBody = document.createElement("div");
        const userRound = document.createElement("small");
        userRound.textContent = `第 ${index + 1} 轮`;
        if (turn.editRegion) userRound.textContent += " · 局部批注";
        const userPrompt = document.createElement("p");
        userPrompt.textContent = turn.prompt;
        userBody.append(userRound, userPrompt);
        const copyButton = document.createElement("button");
        copyButton.type = "button";
        copyButton.className = "single-conversation-copy";
        copyButton.textContent = "复制";
        copyButton.setAttribute("aria-label", `复制第 ${index + 1} 轮用户消息`);
        copyButton.setAttribute("aria-live", "polite");
        let copyFeedbackTimeout;
        copyButton.addEventListener("click", async () => {
          clearTimeout(copyFeedbackTimeout);
          copyButton.disabled = true;
          try {
            try {
              await navigator.clipboard.writeText(turn.prompt);
            } catch {
              const textarea = document.createElement("textarea");
              textarea.value = turn.prompt;
              textarea.style.cssText = "position:fixed;opacity:0;pointer-events:none";
              document.body.append(textarea);
              try {
                textarea.select();
                if (!document.execCommand("copy")) throw new Error("Copy failed");
              } finally {
                textarea.remove();
              }
            }
            copyButton.textContent = "已复制";
          } catch {
            copyButton.textContent = "复制失败，请重试";
          } finally {
            copyButton.disabled = false;
            copyButton.focus({ preventScroll: true });
            copyFeedbackTimeout = setTimeout(() => { copyButton.textContent = "复制"; }, 1500);
          }
        });
        const userAvatar = document.createElement("span");
        userAvatar.textContent = "你";
        user.append(userBody, userAvatar, copyButton);
        const assistant = document.createElement("article");
        assistant.className = "single-conversation-message assistant result";
        if (pendingTurns.includes(turn)) {
          assistant.setAttribute("aria-busy", "true");
          const body = document.createElement("div");
          body.append(createWaitingPlaceholder(turn));
          assistant.append(body);
          thread.append(user, assistant);
          return;
        }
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
          if (imageSizes.has(image.src)) image.style.aspectRatio = imageSizes.get(image.src);
          image.addEventListener("load", () => {
            if (followingLatest) scrollThread(thread.scrollHeight);
          });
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
            slot.disabled = false;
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
        const pendingResult = pendingTurns.find((pending) => pending.jobId && turn.version?.jobId === pending.jobId);
        if (pendingResult) {
          assistant.setAttribute("aria-busy", "true");
          body.append(createWaitingPlaceholder(pendingResult));
        }
        const actions = document.createElement("div");
        actions.className = "single-conversation-result-actions";
        const saveButton = document.createElement("button");
        saveButton.type = "button";
        saveButton.textContent = candidates.length > 1 ? "保存全部图片" : "保存图片";
        saveButton.setAttribute("data-save-result", "true");
        saveButton.disabled = false;
        saveButton.addEventListener("click", async () => {
          if (saveButton.disabled || typeof downloadImages !== "function") return;
          saveButton.disabled = true;
          status.textContent = candidates.length > 1 ? `正在保存 ${candidates.length} 张图片…` : "正在保存图片…";
          try {
            const result = await downloadImages(candidates.map((candidate) => candidate.version.id));
            if (result.unauthorized) {
              status.textContent = "登录已失效，请重新登录后重试保存。";
            } else if (result.failed.length) {
              status.textContent = `已发起 ${result.succeeded.length} 张，${result.failed.length} 张下载失败，请重试。`;
            } else {
              status.textContent = `已发起 ${result.succeeded.length} 张图片下载。`;
            }
          } catch (error) {
            status.textContent = `保存图片失败：${error.message || "请稍后重试"}`;
          } finally {
            saveButton.disabled = false;
          }
        });
        actions.append(saveButton);
        body.append(actions);
        assistant.append(avatar, body);
        thread.append(user, assistant);
      });
      followingLatest = shouldFollow;
      scrollThread(shouldFollow ? thread.scrollHeight : previousTop);
      renderPromptSearch();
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

    promptInput.addEventListener("input", () => {
      resizePromptInput(promptInput);
      syncActiveForm();
    });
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
      if (preparingDraft) return;
      form.requestSubmit();
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!promptInput.value.trim() || submitButton.disabled || preparingDraft) return;
      const submissionEpoch = lifecycleEpoch;
      const preparation = { cancelled: false, prompt: promptInput.value.trim(), abortController: new AbortController() };
      preparingDraft = preparation;
      renderSubmitButton();
      renderThread({ followLatest: true });
      try {
        if (activeRef?.id === legacyRef.id) {
          const draft = await ensureDraft(captureDraft(), { signal: preparation.abortController.signal });
          if (draft && activeRef?.id !== draft.id) return;
        }
        if (submissionEpoch !== lifecycleEpoch || preparation.cancelled) return;
      } catch (error) {
        if (!preparation.cancelled) status.textContent = error.message || "新建对话失败，请重试。";
        return;
      } finally {
        if (preparingDraft === preparation) {
          preparingDraft = null;
          renderSubmitButton();
        }
      }
      if (!activeRef) {
        status.textContent = "请先新建或打开一个对话任务。";
        submitButton.disabled = false;
        return;
      }
      const prompt = promptInput.value.trim();
      const operationRef = { ...activeRef };
      const operationController = controller;
      const turnId = `${crypto.randomUUID()}:generation:single-conversation`;
      const run = { cancelled: false, controller: operationController, workspaceRef: operationRef };
      submissions.set(turnId, run);
      const submittedFiles = operationController.getState().fixedFiles;
      const operationModel = modelInput.value;
      const operationRatio = ratioInput.value;
      const operationResolution = resolutionInput.value;
      const operationRequestedCount = Number(countInput?.value || 1);
      const operationTransparentBackground = transparentBackgroundInput?.checked === true;
      const operationKey = () => workspaceKey(operationRef);
      const operationEpoch = lifecycleEpoch;
      const assertCurrent = () => {
        if (operationEpoch !== lifecycleEpoch) {
          const error = new Error("登录状态已变化，请重新打开任务。");
          error.name = "AbortError";
          throw error;
        }
      };
      status.textContent = operationController.getState().latestVersion
        ? `正在基于对话框附件生成 ${operationRequestedCount} 张候选…`
        : `正在生成 ${operationRequestedCount} 张图片…`;
      try {
        const pending = operationController.submit({
          turnId,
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
            if (run.cancelled || controller !== operationController || !workspaceStore.isActive(operationRef)) return;
            const job = detail?.job;
            if (!job || !Number(job.requestedCount || 0)) return;
            status.textContent = `正在生成 ${Number(job.completedCount || 0)}/${Number(job.requestedCount)} 张候选…`;
          },
          onTaskCreated: async (task) => {
            if (operationRef.source !== "local-draft") return;
            const handle = draftHandles.get(operationKey()) || getDraftHandle(operationRef);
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
          },
          assertCurrent
        });
        submittedFiles.forEach((entry) => {
          operationController.removeFile(entry.id);
          const url = previewUrls.get(entry.id);
          if (url) URL.revokeObjectURL(url);
          previewUrls.delete(entry.id);
        });
        markContextDirty(operationRef);
        promptInput.value = "";
        resizePromptInput(promptInput);
        syncActiveForm();
        syncPartition(operationRef, operationController);
        if (workspaceStore.isActive(operationRef)) {
          renderSubmitButton();
          renderContext();
          renderThread({ followLatest: true });
          renderEditContext();
        }
        await pending;
        if (run.cancelled) return;
        syncPartition(operationRef, operationController);
        if (!workspaceStore.isActive(operationRef) || controller !== operationController) return;
        const remaining = operationController.getState().pendingTurns.filter((turn) => turn.status !== "stop_failed").length;
        status.textContent = remaining ? `还有 ${remaining} 个任务正在生成，可继续发送。` : operationRequestedCount > 1
          ? `已完成 ${operationRequestedCount} 张候选，点击右侧槽位切换查看。`
          : "本轮已完成，可添加图片并发送新任务。";
        submitButton.textContent = "发送修改";
        renderContext();
        renderThread();
        renderEditContext();
      } catch (error) {
        if (run.cancelled) return;
        syncPartition(operationRef, operationController);
        const failedForm = formStates.get(operationKey()) || { ...defaultFormState };
        if (!failedForm.promptText) formStates.set(operationKey(), { ...failedForm, promptText: prompt });
        if (workspaceStore.isActive(operationRef) && controller === operationController) {
          if (!promptInput.value) {
            promptInput.value = prompt;
            resizePromptInput(promptInput);
            syncActiveForm();
          }
          status.textContent = error.message || "生成失败，请重试";
          renderThread();
        }
      } finally {
        if (workspaceStore.isActive(operationRef) && controller === operationController) {
          syncPartition(operationRef, operationController);
          renderSubmitButton();
          renderContext();
          if (operationController.getState().phase === "stop_failed") status.textContent = operationController.getState().error;
        }
        submissions.delete(turnId);
      }
    });

    renderContext();
    renderThread();
    renderEditContext();
    renderSubmitButton();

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
      renderSubmitButton();
      status.textContent = state.phase === "generating"
        ? (state.latestVersion ? "正在基于对话框附件修改…" : "正在生成第一张图片…")
        : state.phase === "stop_failed" ? state.error
        : state.phase === "stopping" ? "正在停止本轮生成…"
        : state.phase === "stopped" ? "已停止本轮生成"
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
      const stoppedTurns = controllers.get(key)?.getState().stoppedTurns || [];
      detail = withoutStoppedTurns(detail, stoppedTurns);
      const hadLocalGeneration = existed && ["generating", "stopping", "stop_failed"].includes(controllers.get(key)?.getState().phase);
      activatePartition(workspaceRef, existed ? {} : stateFromTaskDetail(detail));
      if (existed && !hadLocalGeneration) {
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
      const activeJobs = (detail?.jobs || []).filter((job) => activeStatuses.has(job?.status)
        || job?.slots?.some((slot) => activeStatuses.has(slot?.status)));
      if (!hadLocalGeneration) {
        activeJobs.forEach((job) => { void resumeServerJob(workspaceRef, job.id); });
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
      for (const [pollKey, poll] of resumedPolls) {
        if (!pollKey.startsWith(`${key}:`)) continue;
        poll.abort();
        resumedPolls.delete(pollKey);
        resumedJobs.delete(pollKey);
      }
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
      submissions.clear();
      draftHandles.clear();
      resumedJobs.clear();
      resumedPolls.forEach((poll) => poll.abort());
      resumedPolls.clear();
      if (preparingDraft) {
        preparingDraft.cancelled = true;
        preparingDraft.abortController.abort();
        preparingDraft = null;
      }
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
      stop: stopActiveGeneration,
      submit: (...args) => controller.submit(...args)
    };
  }

  return { createController, createWorkspaceStore, mount, resizePromptInput, workspaceKey };
}));
