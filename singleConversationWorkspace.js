(function exposeSingleConversationWorkspace(root, factory) {
  const api = factory(
    typeof module === "object" && module.exports
      ? require("./singleConversationContext.js")
      : root.FrameSingleConversationContext
  );
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameSingleConversationWorkspace = api;
}(typeof window !== "undefined" ? window : globalThis, (ConversationContext) => {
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

    async function uploadFixedFiles(taskId, entries = state.fixedFiles) {
      const assets = [];
      for (const entry of entries) {
        if (!entry.file) continue;
        const body = createFormData();
        body.append("files", entry.file);
        body.append("type", entry.type);
        const data = await request(`/api/tasks/${taskId}/assets/upload`, { method: "POST", body });
        assets.push(...(data.assets || []).map((asset) => ({ ...asset, contextFileId: entry.id })));
      }
      return assets;
    }

    async function createFirstTurn({ prompt, modelConfig = {} }) {
      const imageType = "main";
      const productName = "对话式单图";
      const clientSubmissionId = randomUUID();
      const created = await request("/api/tasks", {
        method: "POST",
        body: {
          clientSubmissionId,
          title: productName,
          productName,
          platform: "TEMU",
          workflowType: "single",
          imageTypes: [imageType],
          brief: { promptText: prompt, productFacts: {}, promptSource: "manual", promptReviewed: true },
          constraints: ["product_shape", "product_color", "logo_text"]
        }
      });
      state.task = created.task;
      state.fixedAssets = await uploadFixedFiles(state.task.id);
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
      return pollJob({ jobId: generation.job.id, onUpdate: () => {} });
    }

    async function createRevision(prompt, modelConfig = {}) {
      const uploadedIds = new Set(state.fixedAssets.map((asset) => asset.contextFileId));
      const pendingFiles = state.fixedFiles.filter((entry) => !uploadedIds.has(entry.id));
      if (pendingFiles.length) {
        state.fixedAssets.push(...await uploadFixedFiles(state.task.id, pendingFiles));
      }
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
      return pollJob({ jobId: batch.jobs[0].id, onUpdate: () => {} });
    }

    async function submit({ prompt, modelConfig } = {}) {
      const normalizedPrompt = String(prompt || "").trim();
      if (!normalizedPrompt) throw new Error("请输入本轮要求");
      state.phase = "generating";
      state.error = "";
      try {
        const detail = state.latestVersion
          ? await createRevision(normalizedPrompt, modelConfig)
          : await createFirstTurn({
              prompt: normalizedPrompt,
              modelConfig
            });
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

  function mount({ root, request, pollJob, openImage }) {
    if (!root) throw new TypeError("Conversation workspace root is required");
    const storageKey = "frame.singleConversation.current";
    const readSavedState = () => {
      try {
        const saved = JSON.parse(window.localStorage.getItem(storageKey) || "null");
        return saved && typeof saved === "object" ? saved : null;
      } catch { return null; }
    };
    const saveState = () => {
      try {
        const state = controller.getState();
        window.localStorage.setItem(storageKey, JSON.stringify({
          ...state,
          fixedFiles: state.fixedFiles.map(({ file, ...entry }) => entry)
        }));
      } catch { /* storage is optional */ }
    };
    const controller = createController({ request, pollJob, initialState: readSavedState() });
    const form = root.querySelector("#singleConversationForm");
    const promptInput = root.querySelector("#singleConversationPrompt");
    const filesInput = root.querySelector("#singleConversationFiles");
    const modelInput = root.querySelector("#singleConversationModel");
    const ratioInput = root.querySelector("#singleConversationRatio");
    const contextCount = root.querySelector("#singleConversationContextCount");
    const contextList = root.querySelector("#singleConversationContextList");
    const thread = root.querySelector("#singleConversationThread");
    const status = root.querySelector("#singleConversationStatus");
    const submitButton = root.querySelector("#singleConversationSubmit");
    const previewUrls = new Map();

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
          saveState();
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
      saveState();
    }

    filesInput.addEventListener("change", () => {
      controller.addFiles(filesInput.files);
      filesInput.value = "";
      saveState();
      renderContext();
    });
    promptInput.addEventListener("keydown", (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") form.requestSubmit();
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const prompt = promptInput.value.trim();
      submitButton.disabled = true;
      status.textContent = controller.getState().latestVersion ? "正在基于最新图片修改…" : "正在生成第一张图片…";
      try {
        await controller.submit({
          prompt,
          modelConfig: {
            provider: "apimart",
            model: modelInput.value,
            size: ratioInput.value
          }
        });
        saveState();
        promptInput.value = "";
        status.textContent = "已完成。继续输入要求即可修改最新图片。";
        submitButton.textContent = "发送修改";
        renderContext();
        renderThread();
      } catch (error) {
        status.textContent = error.message || "生成失败，请重试";
      } finally {
        submitButton.disabled = false;
      }
    });

    renderContext();
    renderThread();
    if (controller.getState().task?.id) {
      void request(`/api/tasks/${encodeURIComponent(controller.getState().task.id)}`, { method: "GET" })
        .then((detail) => {
          const assets = detail.assets || [];
          const sourceAssets = assets.filter((asset) => asset.type !== "generated_output");
          const versions = (detail.versions || []).slice().sort((a, b) => Number(a.versionNumber || 0) - Number(b.versionNumber || 0));
          const restoredFiles = sourceAssets.map((asset, index) => ({
            id: asset.id,
            name: asset.originalName || asset.fileName || `image-${index + 1}`,
            type: "reference_layout",
            previewUrl: asset.url || asset.thumbnailUrl
          }));
          const restoredTurns = versions.map((version, index) => {
            const asset = assets.find((candidate) => candidate.id === version.assetId) || null;
            return { prompt: index ? "已恢复的修改轮次" : "已恢复的首轮生成", version, asset };
          });
          controller.restore({
            fixedFiles: restoredFiles,
            fixedAssets: sourceAssets.map((asset) => ({ ...asset, contextFileId: asset.id })),
            turns: restoredTurns,
            latestVersion: versions.at(-1) || null,
            latestAsset: restoredTurns.at(-1)?.asset || null
          });
          saveState();
          renderContext();
          renderThread();
          status.textContent = "已恢复本次对话，可继续添加参考图或修改。";
          submitButton.textContent = controller.getState().latestVersion ? "发送修改" : "生成第一张";
        })
        .catch(() => {});
    }
    return controller;
  }

  return { createController, mount };
}));
