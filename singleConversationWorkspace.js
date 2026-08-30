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
    createFormData = () => new FormData()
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

    const snapshot = () => ({
      ...state,
      fixedFiles: state.fixedFiles.map((entry) => ({ ...entry })),
      fixedAssets: state.fixedAssets.map((asset) => ({ ...asset })),
      turns: state.turns.map((turn) => ({ ...turn }))
    });

    function promptWithFixedFacts(prompt, productFacts = {}) {
      const facts = [
        productFacts.brand && `品牌 ${String(productFacts.brand).trim()}`,
        productFacts.sku && `SKU ${String(productFacts.sku).trim()}`,
        productFacts.packageText && `包装文字 ${String(productFacts.packageText).trim()}`,
        productFacts.sellingPoint && `卖点 ${String(productFacts.sellingPoint).trim()}`
      ].filter(Boolean);
      return facts.length ? `固定商品信息：${facts.join("；")}\n本轮要求：${prompt}` : prompt;
    }

    function addFiles(files, type) {
      const normalizedType = type === "product_white_bg" ? type : "reference_layout";
      state.fixedFiles.push(...Array.from(files || []).map((file) => ({
        id: randomUUID(),
        file,
        type: normalizedType,
        name: file.name || "image"
      })));
      return snapshot();
    }

    function removeFile(id) {
      state.fixedFiles = state.fixedFiles.filter((entry) => entry.id !== id);
      state.fixedAssets = state.fixedAssets.filter((asset) => asset.contextFileId !== id);
      return snapshot();
    }

    async function uploadFixedFiles(taskId) {
      const assets = [];
      for (const entry of state.fixedFiles) {
        const body = createFormData();
        body.append("files", entry.file);
        body.append("type", entry.type);
        const data = await request(`/api/tasks/${taskId}/assets/upload`, { method: "POST", body });
        assets.push(...(data.assets || []).map((asset) => ({ ...asset, contextFileId: entry.id })));
      }
      return assets;
    }

    async function createFirstTurn({ productName, productFacts, prompt, imageType = "main", modelConfig = {} }) {
      if (!state.fixedFiles.some((entry) => entry.type === "product_white_bg")) {
        throw new Error("请先添加至少一张白底产品图");
      }
      const clientSubmissionId = randomUUID();
      const created = await request("/api/tasks", {
        method: "POST",
        body: {
          clientSubmissionId,
          title: `${productName} · 对话式单图`,
          productName,
          platform: "TEMU",
          workflowType: "single",
          imageTypes: [imageType],
          brief: { promptText: prompt, productFacts, promptSource: "manual", promptReviewed: true },
          constraints: ["product_shape", "product_color", "logo_text"]
        }
      });
      state.task = created.task;
      state.fixedAssets = await uploadFixedFiles(state.task.id);
      const generation = await request(`/api/tasks/${state.task.id}/generation-jobs`, {
        method: "POST",
        body: {
          prompt: {
            userPrompt: promptWithFixedFacts(prompt, productFacts),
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
      return pollJob({ jobId: generation.job.id });
    }

    async function createRevision(prompt, productFacts) {
      const batch = await request("/api/revision-batches", {
        method: "POST",
        body: {
          versionIds: [state.latestVersion.id],
          instruction: promptWithFixedFacts(prompt, productFacts),
          targetScopes: [],
          referenceAssetIds: state.fixedAssets.map((asset) => asset.id)
        }
      });
      return pollJob({ jobId: batch.jobs[0].id });
    }

    async function submit({ productName, productFacts = {}, prompt, imageType, modelConfig } = {}) {
      const normalizedProductName = String(productName || "").trim();
      const normalizedPrompt = String(prompt || "").trim();
      if (!normalizedProductName) throw new Error("请填写产品名称");
      if (!normalizedPrompt) throw new Error("请输入本轮要求");
      state.phase = "generating";
      state.error = "";
      try {
        const detail = state.latestVersion
          ? await createRevision(normalizedPrompt, productFacts)
          : await createFirstTurn({
              productName: normalizedProductName,
              productFacts,
              prompt: normalizedPrompt,
              imageType,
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

    return { addFiles, getState: snapshot, removeFile, submit };
  }

  function mount({ root, request, pollJob }) {
    if (!root) throw new TypeError("Conversation workspace root is required");
    const controller = createController({ request, pollJob });
    const form = root.querySelector("#singleConversationForm");
    const productInput = root.querySelector("#singleConversationProduct");
    const brandInput = root.querySelector("#singleConversationBrand");
    const skuInput = root.querySelector("#singleConversationSku");
    const packageInput = root.querySelector("#singleConversationPackageText");
    const sellingPointInput = root.querySelector("#singleConversationSellingPoint");
    const promptInput = root.querySelector("#singleConversationPrompt");
    const productFiles = root.querySelector("#singleConversationProductFiles");
    const referenceFiles = root.querySelector("#singleConversationReferenceFiles");
    const contextList = root.querySelector("#singleConversationContextList");
    const thread = root.querySelector("#singleConversationThread");
    const status = root.querySelector("#singleConversationStatus");
    const submitButton = root.querySelector("#singleConversationSubmit");
    const previewUrls = new Map();

    function productFacts() {
      return {
        brand: brandInput.value.trim(),
        sku: skuInput.value.trim(),
        packageText: packageInput.value.trim(),
        sellingPoint: sellingPointInput.value.trim()
      };
    }

    function renderContext() {
      const state = controller.getState();
      productFiles.disabled = Boolean(state.task);
      referenceFiles.disabled = Boolean(state.task);
      productFiles.parentElement.classList.toggle("is-disabled", Boolean(state.task));
      referenceFiles.parentElement.classList.toggle("is-disabled", Boolean(state.task));
      contextList.innerHTML = "";
      const factCard = document.createElement("article");
      factCard.className = "single-conversation-context-card fact-card";
      const factLabel = document.createElement("span");
      factLabel.textContent = "商品卡";
      const factTitle = document.createElement("strong");
      factTitle.textContent = productInput.value.trim() || "待填写商品";
      const factMeta = document.createElement("small");
      factMeta.textContent = [brandInput.value.trim(), skuInput.value.trim()].filter(Boolean).join(" · ") || "商品信息会固定在本次对话";
      factCard.append(factLabel, factTitle, factMeta);
      contextList.append(factCard);
      state.fixedFiles.forEach((entry) => {
        const card = document.createElement("article");
        card.className = "single-conversation-context-card image-card";
        let url = previewUrls.get(entry.id);
        if (!url) {
          url = URL.createObjectURL(entry.file);
          previewUrls.set(entry.id, url);
        }
        const image = document.createElement("img");
        image.src = url;
        image.alt = entry.name;
        const copy = document.createElement("span");
        const copyTitle = document.createElement("strong");
        copyTitle.textContent = entry.type === "product_white_bg" ? "产品图" : "参考图";
        const copyName = document.createElement("small");
        copyName.textContent = entry.name;
        copy.append(copyTitle, copyName);
        const remove = document.createElement("button");
        remove.type = "button";
        remove.textContent = "×";
        remove.setAttribute("aria-label", `删除 ${entry.name}`);
        remove.title = "从后续对话参考中删除";
        remove.addEventListener("click", () => {
          URL.revokeObjectURL(previewUrls.get(entry.id));
          previewUrls.delete(entry.id);
          controller.removeFile(entry.id);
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
      intro.innerHTML = "<span>AI</span><div><strong>参考会持续保留</strong><p>第一次发送后，我会把商品卡、产品图和参考图固定为本次对话上下文。后续每次只用最新生成图继续修改。</p></div>";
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
          image.alt = `第 ${index + 1} 轮生成结果`;
          body.append(image);
        }
        assistant.append(avatar, body);
        thread.append(user, assistant);
      });
      thread.scrollTop = thread.scrollHeight;
    }

    [productInput, brandInput, skuInput].forEach((input) => input.addEventListener("input", renderContext));
    productFiles.addEventListener("change", () => {
      controller.addFiles(productFiles.files, "product_white_bg");
      productFiles.value = "";
      renderContext();
    });
    referenceFiles.addEventListener("change", () => {
      controller.addFiles(referenceFiles.files, "reference_layout");
      referenceFiles.value = "";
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
          productName: productInput.value,
          productFacts: productFacts(),
          prompt,
          imageType: root.querySelector("#singleConversationImageType").value
        });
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
    return controller;
  }

  return { createController, mount };
}));
