(function exposeSingleConversationWorkspace(root, factory) {
  const api = factory(
    typeof module === "object" && module.exports
      ? require("./singleConversationContext.js")
      : root.FrameSingleConversationContext
  );
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameSingleConversationWorkspace = api;
}(typeof window !== "undefined" ? window : globalThis, (ConversationContext) => {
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
      turns: Array.isArray(snapshot.turns) ? snapshot.turns.map((turn) => ({ ...turn })) : snapshot.turns
    };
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
      phase: "idle",
      error: ""
    };
    if (initialState && typeof initialState === "object") {
      state = {
        ...state,
        ...initialState,
        fixedFiles: Array.isArray(initialState.fixedFiles) ? initialState.fixedFiles.map((entry) => ({ ...entry })) : [],
        fixedAssets: Array.isArray(initialState.fixedAssets) ? initialState.fixedAssets.map((asset) => ({ ...asset })) : [],
        turns: Array.isArray(initialState.turns) ? initialState.turns.map((turn) => ({ ...turn })) : []
      };
    }

    const snapshot = () => ({
      ...state,
      fixedFiles: state.fixedFiles.map((entry) => ({ ...entry })),
      fixedAssets: state.fixedAssets.map((asset) => ({ ...asset })),
      turns: state.turns.map((turn) => ({ ...turn }))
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

    async function createFirstTurn({ prompt, modelConfig = {}, onTaskCreated, assertCurrent = () => {} }) {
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
      const generation = await request(`/api/tasks/${state.task.id}/generation-jobs`, {
        method: "POST",
        body: {
          prompt: {
            userPrompt: prompt,
            systemInstruction: "Uploaded images are ordered as P1, P2, P3 and so on. Follow the user's explanation of each P image exactly.",
            negativePrompt: "",
            preservedElements: ["product_shape", "product_color", "logo_text"],
            assistScopes: ["background"]
          },
          inputAssetIds: state.fixedAssets.map((asset) => asset.id),
          modelConfig: { size: "1:1", quality: "draft", ...modelConfig },
          requestedCount: 1,
          imageType,
          idempotencyKey: `${clientSubmissionId}:generation:single-conversation`
        }
      });
      assertCurrent();
      const detail = await pollJob({ jobId: generation.job.id, onUpdate: () => {} });
      assertCurrent();
      return detail;
    }

    async function createRevision(prompt, modelConfig = {}, assertCurrent = () => {}) {
      const uploadedIds = new Set(state.fixedAssets.map((asset) => asset.contextFileId));
      const pendingFiles = state.fixedFiles.filter((entry) => !uploadedIds.has(entry.id));
      if (pendingFiles.length) {
        state.fixedAssets.push(...await uploadFixedFiles(state.task.id, pendingFiles, assertCurrent));
      }
      assertCurrent();
      const batch = await request("/api/revision-batches", {
        method: "POST",
        body: {
          versionIds: [state.latestVersion.id],
          instruction: prompt,
          targetScopes: [],
          referenceAssetIds: state.fixedAssets.map((asset) => asset.id),
          modelConfig
        }
      });
      assertCurrent();
      const detail = await pollJob({ jobId: batch.jobs[0].id, onUpdate: () => {} });
      assertCurrent();
      return detail;
    }

    async function submit({ prompt, modelConfig, onTaskCreated, assertCurrent = () => {} } = {}) {
      const normalizedPrompt = String(prompt || "").trim();
      if (!normalizedPrompt) throw new Error("请输入本轮要求");
      state.phase = "generating";
      state.error = "";
      try {
        const detail = state.latestVersion
          ? await createRevision(normalizedPrompt, modelConfig, assertCurrent)
          : await createFirstTurn({
              prompt: normalizedPrompt,
              modelConfig,
              onTaskCreated,
              assertCurrent
            });
        assertCurrent();
        const latestVersion = ConversationContext
          ? (detail.versions || []).slice().sort((a, b) => Number(b.versionNumber || 0) - Number(a.versionNumber || 0))[0]
          : detail.versions?.[0];
        if (!latestVersion) throw new Error("生成任务未返回可用图片");
        const latestAsset = (detail.assets || []).find((asset) => asset.id === latestVersion.assetId) || detail.assets?.[0] || null;
        state.latestVersion = latestVersion;
        state.latestAsset = latestAsset;
        state.turns.push({ prompt: normalizedPrompt, version: latestVersion, asset: latestAsset });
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

    return { addFiles, getState: snapshot, removeFile, restore, submit };
  }

  function mount({ root, request, pollJob, openImage, getDraftHandle = () => null }) {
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
    const modelInput = root.querySelector("#singleConversationModel");
    const ratioInput = root.querySelector("#singleConversationRatio");
    const resolutionInput = root.querySelector("#singleConversationResolution");
    const contextCount = root.querySelector("#singleConversationContextCount");
    const contextList = root.querySelector("#singleConversationContextList");
    const thread = root.querySelector("#singleConversationThread");
    const status = root.querySelector("#singleConversationStatus");
    const submitButton = root.querySelector("#singleConversationSubmit");
    const previewUrls = new Map();
    const defaultFormState = {
      promptText: "",
      model: modelInput.value,
      ratio: ratioInput.value,
      resolution: resolutionInput.value
    };

    function currentFormState() {
      return {
        promptText: promptInput.value,
        model: modelInput.value,
        ratio: ratioInput.value,
        resolution: resolutionInput.value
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
      const sourceAssets = assets.filter((asset) => asset.type !== "generated_output");
      const versions = (detail?.versions || []).slice().sort((a, b) => Number(a.versionNumber || 0) - Number(b.versionNumber || 0));
      const fixedFiles = sourceAssets.map((asset, index) => ({
        id: asset.id,
        name: asset.originalName || asset.fileName || `image-${index + 1}`,
        type: "reference_layout",
        previewUrl: asset.url || asset.thumbnailUrl
      }));
      const turns = versions.map((version, index) => {
        const asset = assets.find((candidate) => candidate.id === version.assetId) || null;
        return { prompt: index ? "已恢复的修改轮次" : detail?.task?.brief?.promptText || "已恢复的首轮生成", version, asset };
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
        latestVersion: versions.at(-1) || null,
        latestAsset: turns.at(-1)?.asset || null,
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
            const knownVersionIds = new Set(current.turns.map((turn) => turn.version?.id).filter(Boolean));
            restoredState = {
              ...resumed,
              fixedFiles: current.fixedFiles,
              fixedAssets: current.fixedAssets,
              turns: [
                ...current.turns,
                ...resumed.turns.filter((turn) => !knownVersionIds.has(turn.version?.id))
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
      contextCount.textContent = state.fixedFiles.length
        ? `${state.fixedFiles.length} 张图片`
        : "添加图片";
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
      const intro = document.createElement("article");
      intro.className = "single-conversation-message assistant";
      intro.innerHTML = "<span>AI</span><div><strong>P 图会持续保留</strong><p>点击加号添加图片，并在提示词中说明 P1、P2…分别是什么以及如何使用。第一次发送后，这些图片会固定为本次对话上下文。</p></div>";
      thread.append(intro);
      state.turns.forEach((turn, index) => {
        const user = document.createElement("article");
        user.className = "single-conversation-message user";
        const userBody = document.createElement("div");
        const userRound = document.createElement("small");
        userRound.textContent = `第 ${index + 1} 轮`;
        const userPrompt = document.createElement("p");
        userPrompt.textContent = turn.prompt;
        userBody.append(userRound, userPrompt);
        const userAvatar = document.createElement("span");
        userAvatar.textContent = "你";
        user.append(userBody, userAvatar);
        const assistant = document.createElement("article");
        assistant.className = "single-conversation-message assistant result";
        const avatar = document.createElement("span");
        avatar.textContent = "AI";
        const body = document.createElement("div");
        const resultTitle = document.createElement("strong");
        resultTitle.textContent = `V${turn.version.versionNumber || index + 1} 已生成`;
        const resultCopy = document.createElement("p");
        resultCopy.textContent = index ? "已用上一张结果作为修改基准。" : "已使用顶部固定参考生成。";
        body.append(resultTitle, resultCopy);
        if (turn.asset?.url || turn.asset?.thumbnailUrl) {
          const image = document.createElement("img");
          image.src = turn.asset.url || turn.asset.thumbnailUrl;
          image.title = "点击查看大图";
          if (typeof openImage === "function") {
            image.addEventListener("click", () => openImage(image.src, `V${turn.version.versionNumber || index + 1} 已生成`));
          }
          image.alt = `第 ${index + 1} 轮生成结果`;
          body.append(image);
        }
        assistant.append(avatar, body);
        thread.append(user, assistant);
      });
      thread.scrollTop = thread.scrollHeight;
    }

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
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") form.requestSubmit();
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!activeRef) {
        status.textContent = "请先新建或打开一个对话任务。";
        return;
      }
      const prompt = promptInput.value.trim();
      let operationRef = { ...activeRef };
      const operationController = controller;
      const operationModel = modelInput.value;
      const operationRatio = ratioInput.value;
      const operationResolution = resolutionInput.value;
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
      status.textContent = operationController.getState().latestVersion ? "正在基于最新图片修改…" : "正在生成第一张图片…";
      try {
        const pending = operationController.submit({
          prompt,
          modelConfig: {
            model: operationModel,
            size: operationRatio,
            resolution: operationResolution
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
        if (workspaceStore.isActive(operationRef)) renderContext();
        await pending;
        syncPartition(operationRef, operationController);
        const completedForm = formStates.get(operationKey) || { ...defaultFormState };
        formStates.set(operationKey, { ...completedForm, promptText: "" });
        if (!workspaceStore.isActive(operationRef) || controller !== operationController) return;
        promptInput.value = "";
        syncActiveForm();
        status.textContent = "已完成。继续输入要求即可修改最新图片。";
        submitButton.textContent = "发送修改";
        renderContext();
        renderThread();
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

    function renderActiveWorkspace({ restored = false } = {}) {
      const formState = activeRef
        ? formStates.get(workspaceKey(activeRef)) || defaultFormState
        : defaultFormState;
      promptInput.value = formState.promptText || "";
      modelInput.value = formState.model || defaultFormState.model;
      ratioInput.value = formState.ratio || defaultFormState.ratio;
      resolutionInput.value = formState.resolution || defaultFormState.resolution;
      const state = controller.getState();
      submitButton.disabled = state.phase === "generating";
      submitButton.textContent = state.latestVersion ? "发送修改" : "生成第一张";
      status.textContent = state.phase === "generating"
        ? (state.latestVersion ? "正在基于最新图片修改…" : "正在生成第一张图片…")
        : restored ? "已恢复本次对话，可继续添加参考图或修改。" : "⌘ / Ctrl + Enter 发送";
      renderContext();
      renderThread();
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
        resolution: saved.resolution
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
        controller.restore(dirtyContextKeys.has(key) ? {
          ...authoritative,
          fixedFiles: current.fixedFiles,
          fixedAssets: current.fixedAssets
        } : authoritative);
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
    return {
      addFiles: (...args) => controller.addFiles(...args),
      captureDraft,
      disposeActiveTask,
      evictWorkspace,
      getState: () => controller.getState(),
      openServerTask,
      removeFile: (...args) => controller.removeFile(...args),
      reset,
      restore: (...args) => controller.restore(...args),
      restoreDraft,
      submit: (...args) => controller.submit(...args)
    };
  }

  return { createController, createWorkspaceStore, mount, workspaceKey };
}));
