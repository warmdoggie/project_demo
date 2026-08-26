(function expose(root, factory) {
  const lifecycle = root?.GenerationLifecycle
    || (typeof require === "function" ? require("./generationLifecycle.js") : null);
  const fileUploadUi = root?.FrameFileUploadUi
    || (typeof require === "function" ? require("./fileUploadUi.js") : null);
  const uploadFiles = root?.FrameUploadFiles
    || (typeof require === "function" ? require("./uploadFileCollection.js") : null);
  const api = factory(lifecycle, fileUploadUi, uploadFiles);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameSkuImageWorkspace = api;
}(typeof window !== "undefined" ? window : globalThis, (lifecycle, fileUploadUi, uploadFiles) => {
  let mountedController = null;
  let mountedRestoreServerTask = null;
  let mountedNewTask = null;
  let mountedView = null;
  const PRODUCT_ASSET_TYPES = new Set(["product_white_bg", "product_angle", "product_standard"]);
  const TERMINAL_JOB_STATUSES = new Set(["succeeded", "manual_review_required", "partial_failed", "failed"]);

  const requestedCount = (job) => Number(job?.requestedCount || job?.slots?.length || 2);

  function skuProgressCopy(state = {}) {
    if (state.phase === "uploading") return "正在上传商品参考图";
    if (state.phase === "submitting") return "正在创建生成任务";
    const group = state.groups?.texture;
    const job = group?.job;
    if (!job) return group?.error || "准备生成 2 张 SKU 图";
    const requested = requestedCount(job);
    const completed = Number(job.completedCount || 0);
    const failed = Number(job.failedCount || 0);
    if (job.status === "succeeded" && completed === requested) return `${requested} 张均已返回并保存到历史`;
    if (job.status === "failed" || job.status === "partial_failed") {
      return `已返回并保存 ${completed}/${requested}${failed ? ` · ${failed} 张失败` : ""}`;
    }
    if (group?.error) return group.error;
    const statuses = new Set([job.status, ...(job.slots || []).map((slot) => slot.status)].filter(Boolean));
    if (statuses.has("saving")) return `已返回并保存 ${completed}/${requested} · 正在保存 APIMart 返回图片`;
    if (statuses.has("submitting")) return `已返回并保存 ${completed}/${requested} · 正在向 APIMart 提交图片`;
    if (statuses.has("waiting_recovery")) return `已返回并保存 ${completed}/${requested} · APIMart 查询中断，正在恢复`;
    if ((!statuses.size && completed === 0) || statuses.has("queued")) {
      return `已返回并保存 ${completed}/${requested} · 正在等待 APIMart 接受任务`;
    }
    return `已返回并保存 ${completed}/${requested} · APIMart 仍在生成`;
  }

  function skuSlotProgress(slot = {}) {
    const hasProviderProgress = slot.status === "polling"
      && Number.isInteger(slot.providerProgress)
      && slot.providerProgress >= 0
      && slot.providerProgress <= 100;
    const lifecycleStatus = hasProviderProgress
      ? `已生成 ${slot.providerProgress}% · 剩余 ${100 - slot.providerProgress}%`
      : lifecycle?.slotStatusCopy(slot);
    const categoryCopy = ["content_policy", "timeout", "proxy_unavailable"].includes(slot.failureCategory);
    const status = slot.status === "failed" && !categoryCopy
      ? slot.errorMessage || slot.lastErrorMessage || lifecycleStatus || "生成失败"
      : lifecycleStatus || "等待生成";
    const tone = slot.status === "failed" ? "failed"
      : slot.status === "succeeded" ? "success"
        : ["submitting", "polling", "waiting_recovery", "saving"].includes(slot.status) ? "active" : "idle";
    return { label: `结果 ${slot.index || 1}`, status, taskId: slot.upstreamTaskId || "", tone };
  }

  function createController(options = {}) {
    const request = options.request;
    const pollJob = options.pollJob;
    const onTaskCreated = options.onTaskCreated || (() => {});
    const onSubmissionAccepted = options.onSubmissionAccepted || (() => {});
    const createFormData = options.createFormData || (() => new FormData());
    const getModelConfig = options.getModelConfig || (() => (
      options.imageModelSelection?.resolveModelConfig(globalThis.document?.querySelector("#skuImageModelSelect"))
      || { provider: "apimart", model: "gemini-3-pro-image-preview-official" }
    ));
    if (typeof request !== "function" || typeof pollJob !== "function") throw new Error("request and pollJob are required");

    let files = [];
    let state = {
      phase: "idle",
      taskId: null,
      assets: [],
      userPrompt: "",
      repairProductDefects: false,
      facts: { productType: "", skuName: "", colorDescription: "", colorValue: "", textureType: "", notes: "" },
      groups: {
        texture: { phase: "idle", job: null, versions: [], assets: [], error: "" }
      },
      message: ""
    };
    let inputRevision = 0;
    let uploadRun = 0;
    let groupRun = 0;
    const listeners = new Set();
    const notify = (listener, value) => {
      try {
        Promise.resolve(listener(value)).catch(() => {});
      } catch {
        // Sidebar synchronization is secondary to the owning SKU submission.
      }
    };
    const snapshot = () => structuredClone(state);
    const update = (patch) => {
      state = { ...state, ...patch };
      listeners.forEach((listener) => listener(snapshot()));
    };
    const updateGroup = (kind, patch) => update({ groups: { ...state.groups, [kind]: { ...state.groups[kind], ...patch } } });

    function applyJobDetail(kind, detail = {}) {
      const group = state.groups[kind];
      updateGroup(kind, {
        job: detail.job || group.job,
        versions: Array.isArray(detail.versions) ? detail.versions : group.versions,
        assets: Array.isArray(detail.assets) ? detail.assets : group.assets
      });
    }

    function jobFailureCopy(job, completedCount) {
      const failedSlot = job?.slots?.find((slot) => slot.status === "failed");
      return failedSlot
        ? skuSlotProgress(failedSlot).status
        : `已返回并保存 ${completedCount}/2，请重新生成`;
    }

    function setFiles(next) {
      inputRevision += 1;
      uploadRun += 1;
      groupRun += 1;
      files = [...(next || [])].slice(0, 2);
      update({
        taskId: null,
        assets: [],
        phase: "idle",
        groups: {
          texture: { phase: "idle", job: null, versions: [], assets: [], error: "" }
        },
        message: ""
      });
    }

    function setField(key, value) {
      update({ facts: { ...state.facts, [key]: String(value || "").trim() } });
    }

    function setPrompt(value) {
      update({ userPrompt: String(value || "") });
    }

    function setRepairProductDefects(value) {
      update({ repairProductDefects: value === true });
    }

    function reset() {
      inputRevision += 1;
      uploadRun += 1;
      groupRun += 1;
      files = [];
      state = {
        phase: "idle",
        taskId: null,
        assets: [],
        userPrompt: "",
        repairProductDefects: false,
        facts: { productType: "", skuName: "", colorDescription: "", colorValue: "", textureType: "", notes: "" },
        groups: { texture: { phase: "idle", job: null, versions: [], assets: [], error: "" } },
        message: ""
      };
      listeners.forEach((listener) => listener(snapshot()));
      return snapshot();
    }

    async function restoreServerTask(detail = {}, context = {}) {
      const task = detail.task;
      if (!task?.id || task.workflowType !== "sku_image") {
        throw new Error("SKU image task detail is invalid");
      }
      inputRevision += 1;
      uploadRun += 1;
      const run = ++groupRun;
      files = [];
      const isCurrent = () => run === groupRun && task.id === state.taskId && !context.signal?.aborted;
      const allAssets = Array.isArray(detail.assets) ? detail.assets : [];
      const productAssets = allAssets.filter((asset) => PRODUCT_ASSET_TYPES.has(asset.type)).slice(0, 2);
      const latestJob = (Array.isArray(detail.jobs) ? detail.jobs : []).find((job) => job.imageType === "sku") || null;
      const versions = (Array.isArray(detail.versions) ? detail.versions : [])
        .filter((version) => version.imageType === "sku" && (!latestJob || version.jobId === latestJob.id));
      const resultAssetIds = new Set(versions.map((version) => version.assetId));
      const resultAssets = allAssets.filter((asset) => resultAssetIds.has(asset.id));
      const facts = task.brief?.skuImageFacts || {};
      const terminal = !latestJob || TERMINAL_JOB_STATUSES.has(latestJob.status);
      const failed = latestJob && ["partial_failed", "failed"].includes(latestJob.status);
      update({
        phase: terminal ? "ready" : "generating",
        taskId: task.id,
        assets: productAssets,
        userPrompt: String(task.brief?.skuImagePrompt || ""),
        repairProductDefects: task.brief?.skuImageOptions?.repairProductDefects === true,
        facts: {
          productType: String(facts.productType || ""),
          skuName: String(facts.skuName || ""),
          colorDescription: String(facts.colorDescription || ""),
          colorValue: String(facts.colorValue || ""),
          textureType: String(facts.textureType || ""),
          notes: String(facts.notes || "")
        },
        groups: {
          texture: {
            phase: failed ? "failed" : terminal ? "ready" : "generating",
            job: latestJob,
            versions,
            assets: resultAssets,
            error: failed ? jobFailureCopy(latestJob, versions.length) : ""
          }
        },
        message: ""
      });
      if (!latestJob || terminal) return snapshot();
      try {
        const refreshed = await pollJob({
          jobId: latestJob.id,
          fetchJob: (id) => request(`/api/generation-jobs/${id}`, { method: "GET" }),
          signal: context.signal,
          intervalMs: 1000,
          onUpdate: (next) => {
            if (isCurrent()) applyJobDetail("texture", next);
          }
        });
        if (isCurrent() && refreshed) {
          applyJobDetail("texture", refreshed);
          const currentGroup = state.groups.texture;
          const pollFailed = ["partial_failed", "failed"].includes(refreshed.job?.status);
          updateGroup("texture", {
            phase: pollFailed ? "failed" : "ready",
            error: pollFailed ? jobFailureCopy(refreshed.job, currentGroup.versions.length) : ""
          });
          update({ phase: "ready", message: "" });
        }
      } catch (error) {
        if (isCurrent() && error?.name !== "AbortError") {
          const message = error.message || "\u751f\u6210\u5931\u8d25";
          updateGroup("texture", { phase: "failed", error: message });
          update({ phase: "ready", message });
        }
      }
      return snapshot();
    }

    async function ensureUploaded() {
      if (state.taskId && state.assets.length) return { taskId: state.taskId, assets: [...state.assets] };
      if (!files.length) throw new Error("请选择 1–2 张商品参考图");
      const revision = inputRevision;
      const run = ++uploadRun;
      const uploadFiles = [...files];
      const title = state.facts.skuName || "AI SKU 图草稿";
      const isCurrent = () => revision === inputRevision && run === uploadRun;
      groupRun += 1;
      update({
        phase: "uploading",
        message: "正在上传商品参考图…",
        taskId: null,
        assets: [],
        groups: {
          texture: { phase: "idle", job: null, versions: [], assets: [], error: "" }
        }
      });
      try {
        const created = await request("/api/tasks", {
          method: "POST",
          body: { title, workflowType: "sku_image", imageTypes: ["sku"] }
        });
        notify(onTaskCreated, created.task);
        const form = createFormData();
        uploadFiles.forEach((file) => form.append("files", file));
        form.append("type", "product_white_bg");
        const uploaded = await request(`/api/tasks/${created.task.id}/assets/upload`, { method: "POST", body: form });
        if (isCurrent()) update({ taskId: created.task.id, assets: uploaded.assets, phase: "ready", message: "" });
        return { taskId: created.task.id, assets: uploaded.assets };
      } catch (error) {
        if (!isCurrent()) return false;
        update({
          phase: "failed",
          taskId: null,
          assets: [],
          message: error.message || "上传失败，请重试"
        });
        throw error;
      }
    }

    async function runKinds(options = {}) {
      const submission = options.submission || {
        taskId: state.taskId,
        assets: [...state.assets],
        facts: { ...state.facts },
        userPrompt: state.userPrompt.trim(),
        repairProductDefects: state.repairProductDefects,
        modelConfig: { ...getModelConfig(), size: "1:1", quality: state.repairProductDefects ? "high" : "draft" },
        idempotencyKey: globalThis.crypto?.randomUUID?.() || `${Date.now()}`
      };
      if (!submission.taskId || !submission.assets.length) throw new Error("请选择商品参考图后重新生成");
      if (!submission.userPrompt) throw new Error("请填写 SKU 图生成要求");
      const revision = options.projectionRevision ?? inputRevision;
      const taskId = submission.taskId;
      const ownsProjection = revision === inputRevision && taskId === state.taskId;
      const run = ownsProjection ? ++groupRun : null;
      const isCurrent = () => ownsProjection && revision === inputRevision && taskId === state.taskId && run === groupRun;
      if (isCurrent()) update({
        phase: "submitting",
        message: "正在提交生成任务…",
        groups: { texture: { phase: "submitting", job: null, versions: [], assets: [], error: "" } }
      });
      let result;
      try {
        result = await request(`/api/sku-images/${taskId}/generations`, {
          method: "POST",
          body: {
            facts: { ...submission.facts },
            assetIds: submission.assets.map((asset) => asset.id),
            kinds: ["texture"],
            modelConfig: { ...submission.modelConfig },
            userPrompt: submission.userPrompt,
            repairProductDefects: submission.repairProductDefects === true,
            idempotencyKey: submission.idempotencyKey
          }
        });
      } catch (error) {
        if (!isCurrent()) return;
        updateGroup("texture", { phase: "failed", error: error.message || "生成请求失败，请重试" });
        update({ phase: "ready" });
        update({ message: error.message || "生成请求失败，请重试" });
        throw error;
      }
      if (isCurrent()) {
        const acceptedJob = result.jobs.find(({ kind }) => kind === "texture")?.job || result.jobs[0]?.job || null;
        update({
          phase: "generating",
          message: "正在生成 2 张 SKU 图…",
          groups: { texture: { ...state.groups.texture, phase: "generating", job: acceptedJob } }
        });
      }
      notify(onSubmissionAccepted, result);
      if (!isCurrent()) return result;
      await Promise.all(result.jobs.map(async ({ job }) => {
        try {
          const detail = await pollJob({
            jobId: job.id,
            fetchJob: (id) => request(`/api/generation-jobs/${id}`, { method: "GET" }),
            onUpdate: (next) => {
              if (isCurrent()) applyJobDetail("texture", next);
            },
            intervalMs: 1000
          });
          if (isCurrent()) {
            applyJobDetail("texture", detail);
            const group = state.groups.texture;
            const versions = group.versions;
            const complete = detail.job.status === "succeeded" && versions.length === 2;
            updateGroup("texture", {
              phase: complete ? "ready" : "failed",
              error: complete ? "" : jobFailureCopy(detail.job, versions.length)
            });
          }
        } catch (error) {
          if (isCurrent()) updateGroup("texture", { phase: "failed", error: error.message || "生成失败" });
        }
      }));
      if (isCurrent()) update({ phase: "ready", message: "" });
    }

    async function generate() {
      if (!state.userPrompt.trim()) throw new Error("请填写 SKU 图生成要求");
      const projectionRevision = inputRevision;
      const submission = {
        facts: { ...state.facts },
        userPrompt: state.userPrompt.trim(),
        repairProductDefects: state.repairProductDefects,
        modelConfig: { ...getModelConfig(), size: "1:1", quality: state.repairProductDefects ? "high" : "draft" },
        idempotencyKey: globalThis.crypto?.randomUUID?.() || `${Date.now()}`
      };
      const uploaded = await ensureUploaded();
      if (!uploaded) return;
      return runKinds({ projectionRevision, submission: { ...submission, ...uploaded } });
    }

    function regenerate() {
      return runKinds();
    }

    function retryCurrentInput() {
      return runKinds();
    }

    async function cancelGeneration() {
      if (!state.taskId) return snapshot();
      const taskId = state.taskId;
      groupRun += 1;
      await request(`/api/tasks/${taskId}/generation-cancellation`, { method: "POST" });
      updateGroup("texture", { phase: "ready", error: "" });
      update({ phase: "ready", message: "已取消生成；已提交到上游的图片仍可能进入历史。" });
      return snapshot();
    }

    return {
      cancelGeneration,
      generate,
      getState: snapshot,
      regenerate,
      reset,
      restoreServerTask,
      retryCurrentInput,
      setField,
      setFiles,
      setPrompt,
      setRepairProductDefects,
      subscribe(listener) {
        listeners.add(listener);
        listener(snapshot());
        return () => listeners.delete(listener);
      }
    };
  }

  function mount(options = {}) {
    const documentRef = options.document || globalThis.document;
    const view = documentRef?.querySelector("#skuImageView");
    if (!view) return null;
    const controller = options.controller || createController(options);
    const byId = (id) => view.querySelector(`#${id}`);
    let previews = [];
    let selectedFiles = [];
    let selectedFileCount = 0;
    const revokePreviews = () => {
      previews.forEach((url) => globalThis.URL?.revokeObjectURL?.(url));
      previews = [];
    };
    const setStatus = (id, value) => {
      const element = byId(id);
      if (element) element.textContent = value;
    };
    const removeSelectedFile = (index) => {
      const removedPreview = previews[index];
      if (removedPreview) globalThis.URL?.revokeObjectURL?.(removedPreview);
      selectedFiles = selectedFiles.filter((_, fileIndex) => fileIndex !== index);
      previews = previews.filter((_, fileIndex) => fileIndex !== index);
      selectedFileCount = selectedFiles.length;
      const fileInput = byId("skuImageFiles");
      if (fileInput) fileUploadUi?.replaceInputFiles(fileInput, selectedFiles);
      controller.setFiles(selectedFiles);
    };
    const run = (action, statusId) => Promise.resolve().then(action).catch((error) => {
      setStatus(statusId, error.message || "操作失败");
    });
    const renderProgress = (state) => {
      setStatus("skuImageProgressSummary", skuProgressCopy(state));
      const target = byId("skuImageSlotProgress");
      if (!target) return;
      target.replaceChildren();
      const job = state.groups.texture.job;
      const slots = job?.slots?.length
        ? job.slots
        : Array.from({ length: 2 }, (_, index) => ({ index: index + 1, status: "queued" }));
      slots.forEach((slot) => {
        const progress = skuSlotProgress(slot);
        const row = documentRef.createElement("div");
        row.className = `sku-image-slot-status is-${progress.tone}`;
        const status = documentRef.createElement("span");
        status.textContent = `${progress.label} · ${progress.status}`;
        row.append(status);
        if (progress.taskId) {
          const taskId = documentRef.createElement("span");
          taskId.className = "sku-image-slot-task-id";
          taskId.textContent = `APIMart 任务：${progress.taskId}`;
          row.append(taskId);
        }
        target.append(row);
      });
    };
    const renderCandidates = (state) => {
      const target = byId("skuImageTextureResults");
      if (!target) return;
      target.replaceChildren();
      const group = state.groups.texture;
      const assets = new Map(group.assets.map((asset) => [asset.id, asset]));
      const versions = group.versions.slice(0, 2);
      versions.forEach((version, index) => {
        const asset = assets.get(version.assetId);
        const candidate = documentRef.createElement("article");
        candidate.className = "sku-image-candidate";
        candidate.dataset.versionId = version.id;
        const imageUrl = asset?.thumbnailUrl || asset?.url;
        if (imageUrl) {
          const image = documentRef.createElement("img");
          image.src = imageUrl;
          image.alt = `产品质地结果 ${index + 1}`;
          candidate.append(image);
        }
        const label = documentRef.createElement("span");
        label.className = "sku-image-candidate-label";
        label.textContent = `结果 ${index + 1}`;
        candidate.append(label);
        target.append(candidate);
      });
      if (group.phase === "generating") {
        Array.from({ length: 2 - versions.length }).forEach(() => {
          const skeleton = documentRef.createElement("div");
          skeleton.className = "sku-image-skeleton";
          skeleton.setAttribute("aria-hidden", "true");
          target.append(skeleton);
        });
      }
    };
    const defaultRender = (state, previewUrls) => {
      const previewTarget = byId("skuImageFilePreviews");
      if (previewTarget) {
        const storedPreviewUrls = state.assets
          .map((asset) => asset.thumbnailUrl || asset.url)
          .filter(Boolean);
        const effectivePreviewUrls = previewUrls.length ? previewUrls : storedPreviewUrls;
        fileUploadUi?.renderThumbnailPreviews({
          document: documentRef,
          target: previewTarget,
          items: effectivePreviewUrls.map((url) => ({ url })),
          altPrefix: "待上传商品图",
          onRemove: removeSelectedFile,
          removable: Boolean(previewUrls.length)
        });
      }
      const fields = {
        skuImageColorDescription: "colorDescription",
        skuImageColorValue: "colorValue",
        skuImageTextureType: "textureType"
      };
      Object.entries(fields).forEach(([id, key]) => {
        const input = byId(id);
        if (input && documentRef.activeElement !== input) input.value = state.facts[key];
      });
      const prompt = byId("skuImageUserPrompt");
      if (prompt && documentRef.activeElement !== prompt) prompt.value = state.userPrompt;
      const repairProductDefects = byId("skuImageRepairProductDefects");
      if (repairProductDefects && documentRef.activeElement !== repairProductDefects) {
        repairProductDefects.checked = state.repairProductDefects === true;
      }
      const hasProductInput = Boolean(selectedFileCount || state.assets.length);
      const generationReady = Boolean(hasProductInput && state.userPrompt.trim());
      const generate = byId("skuImageGenerate");
      if (generate) generate.disabled = !generationReady || ["uploading", "submitting", "generating"].includes(state.phase);
      setStatus("skuImageInputStatus", state.message || (!hasProductInput ? "请选择 1–2 张商品参考图" : (!state.userPrompt.trim() ? "请填写 SKU 图生成要求" : "")));
      const group = state.groups.texture;
      const cancel = byId("skuImageCancelGeneration");
      if (cancel) cancel.hidden = !(state.phase === "generating" && state.taskId && group.job);
      const contentPolicyFailed = Boolean(group.job?.slots?.some((slot) => (
        slot.status === "failed" && slot.failureCategory === "content_policy"
      )));
      const status = group.error || ({ submitting: "正在提交生成任务…", generating: "正在生成 2 张结果…", ready: "2 张结果已保存到历史", failed: "生成失败" }[group.phase]) || "固定生成 2 张结果";
      setStatus("skuImageTextureStatus", status);
      const retry = byId("skuImageRetryTexture");
      if (retry) {
        retry.hidden = group.phase !== "failed" && !group.versions.length;
        retry.textContent = contentPolicyFailed ? "编辑后重新生成" : "重新生成";
        retry.disabled = !state.taskId || !state.assets.length || !state.userPrompt.trim() || ["uploading", "submitting", "generating"].includes(state.phase);
      }
      const policyRecovery = byId("skuImagePolicyRecovery");
      if (policyRecovery) policyRecovery.hidden = !contentPolicyFailed;
      const retryCurrentInput = byId("skuImageRetryCurrentInput");
      if (retryCurrentInput) {
        retryCurrentInput.hidden = !contentPolicyFailed;
        retryCurrentInput.textContent = "按当前描述重试";
        retryCurrentInput.disabled = !state.taskId
          || !state.assets.length
          || !state.userPrompt.trim()
          || ["uploading", "submitting", "generating"].includes(state.phase);
      }
      const policyHelp = byId("skuImagePolicyHelp");
      if (policyHelp) policyHelp.textContent = contentPolicyFailed
        ? "将按当前描述和参考图重新生成 2 张，可能产生费用；若参考图未变，内容审核仍可能失败。"
        : "";
      renderProgress(state);
      renderCandidates(state);
    };
    const render = typeof options.render === "function" ? options.render : defaultRender;
    const unsubscribe = controller.subscribe((state) => render(state, previews));
    const bind = (id, event, handler) => {
      const element = byId(id);
      if (element) element.addEventListener(event, handler);
    };
    const fields = {
      skuImageColorDescription: "colorDescription",
      skuImageColorValue: "colorValue",
      skuImageTextureType: "textureType"
    };
    Object.entries(fields).forEach(([id, key]) => bind(id, "input", (event) => controller.setField(key, event.target.value)));
    bind("skuImageUserPrompt", "input", (event) => controller.setPrompt(event.target.value));
    bind("skuImageRepairProductDefects", "change", (event) => controller.setRepairProductDefects(event.target.checked));
    bind("skuImageFiles", "change", (event) => {
      const incomingFiles = [...(event.target.files || [])];
      const merged = uploadFiles?.mergeImageFiles(selectedFiles, incomingFiles, 2)
        || { files: [...selectedFiles, ...incomingFiles].slice(0, 2) };
      revokePreviews();
      selectedFiles = merged.files;
      selectedFileCount = selectedFiles.length;
      previews = selectedFiles.map((file) => globalThis.URL?.createObjectURL?.(file) || "");
      fileUploadUi?.replaceInputFiles(event.target, selectedFiles);
      controller.setFiles(selectedFiles);
    });
    bind("skuImageForm", "submit", (event) => {
      event.preventDefault();
      run(() => controller.generate(), "skuImageInputStatus");
    });
    bind("skuImageCancelGeneration", "click", () => run(() => controller.cancelGeneration(), "skuImageInputStatus"));
    bind("skuImageRetryTexture", "click", () => run(() => controller.regenerate(), "skuImageTextureStatus"));
    bind("skuImageRetryCurrentInput", "click", () => run(() => controller.retryCurrentInput(), "skuImageTextureStatus"));
    const restoreMountedServerTask = (detail, context) => {
      revokePreviews();
      selectedFileCount = 0;
      selectedFiles = [];
      return controller.restoreServerTask(detail, context);
    };
    const resetMountedWorkspace = () => {
      revokePreviews();
      selectedFileCount = 0;
      selectedFiles = [];
      const fileInput = byId("skuImageFiles");
      if (fileInput) fileInput.value = "";
      return controller.reset();
    };
    mountedController = controller;
    mountedRestoreServerTask = restoreMountedServerTask;
    mountedNewTask = resetMountedWorkspace;
    mountedView = view;
    return {
      controller,
      destroy() {
        unsubscribe();
        revokePreviews();
        if (mountedController === controller) {
          mountedController = null;
          mountedRestoreServerTask = null;
          mountedNewTask = null;
          mountedView = null;
        }
      }
    };
  }

  function open() {
    if (!mountedView) return null;
    mountedView.hidden = false;
    return mountedController;
  }

  function openServerTask(detail, context) {
    if (!mountedView || !mountedRestoreServerTask) throw new Error("SKU image workspace is not mounted");
    mountedView.hidden = false;
    return mountedRestoreServerTask(detail, context);
  }

  function newTask() {
    if (!mountedView || !mountedNewTask) return null;
    mountedView.hidden = false;
    return mountedNewTask();
  }

  return { createController, mount, newTask, open, openServerTask, skuProgressCopy, skuSlotProgress };
}));
