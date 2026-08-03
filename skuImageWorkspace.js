(function expose(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameSkuImageWorkspace = api;
}(typeof window !== "undefined" ? window : globalThis, () => {
  let mountedController = null;
  let mountedView = null;

  function createController(options = {}) {
    const request = options.request;
    const pollJob = options.pollJob;
    const createFormData = options.createFormData || (() => new FormData());
    if (typeof request !== "function" || typeof pollJob !== "function") throw new Error("request and pollJob are required");

    let files = [];
    let state = {
      phase: "idle",
      taskId: null,
      assets: [],
      facts: { productType: "", skuName: "", colorDescription: "", colorValue: "", textureType: "", notes: "" },
      factsConfirmed: false,
      includeModel: false,
      groups: {
        texture: { phase: "idle", job: null, versions: [], assets: [], error: "" },
        model: { phase: "idle", job: null, versions: [], assets: [], error: "" }
      },
      selected: { texture: null, model: null },
      message: ""
    };
    let inputRevision = 0;
    let prepareRun = 0;
    let saveRun = 0;
    const groupRuns = { texture: 0, model: 0 };
    const listeners = new Set();
    const snapshot = () => structuredClone(state);
    const update = (patch) => {
      state = { ...state, ...patch };
      listeners.forEach((listener) => listener(snapshot()));
    };
    const updateGroup = (kind, patch) => update({ groups: { ...state.groups, [kind]: { ...state.groups[kind], ...patch } } });

    function setFiles(next) {
      inputRevision += 1;
      saveRun += 1;
      files = [...(next || [])].slice(0, 2);
      update({
        taskId: null,
        assets: [],
        factsConfirmed: false,
        phase: "idle",
        groups: {
          texture: { phase: "idle", job: null, versions: [], assets: [], error: "" },
          model: { phase: "idle", job: null, versions: [], assets: [], error: "" }
        },
        selected: { texture: null, model: null },
        message: ""
      });
    }

    function setField(key, value) {
      update({ facts: { ...state.facts, [key]: String(value || "").trim() }, factsConfirmed: false });
    }

    function setIncludeModel(value) {
      update({ includeModel: Boolean(value), selected: { ...state.selected, model: value ? state.selected.model : null } });
    }

    function confirmFacts() {
      const required = ["productType", "skuName", "colorDescription", "textureType"];
      if (required.some((key) => !state.facts[key])) throw new Error("请填写并确认颜色与质地资料");
      update({ factsConfirmed: true });
    }

    async function prepare() {
      if (!files.length) throw new Error("请上传产品白底图");
      const revision = inputRevision;
      const run = ++prepareRun;
      const prepareFiles = [...files];
      const title = state.facts.skuName || "AI SKU 图草稿";
      const isCurrent = () => revision === inputRevision && run === prepareRun;
      groupRuns.texture += 1;
      groupRuns.model += 1;
      saveRun += 1;
      update({
        phase: "preparing",
        message: "",
        factsConfirmed: false,
        taskId: null,
        assets: [],
        groups: {
          texture: { phase: "idle", job: null, versions: [], assets: [], error: "" },
          model: { phase: "idle", job: null, versions: [], assets: [], error: "" }
        },
        selected: { texture: null, model: null }
      });
      try {
        const created = await request("/api/tasks", {
          method: "POST",
          body: { title, workflowType: "sku_image", imageTypes: ["sku", "model"] }
        });
        const form = createFormData();
        prepareFiles.forEach((file) => form.append("files", file));
        form.append("type", "product_white_bg");
        const uploaded = await request(`/api/tasks/${created.task.id}/assets/upload`, { method: "POST", body: form });
        let suggestions = {};
        try {
          suggestions = (await request(`/api/sku-images/${created.task.id}/prefill`, { method: "POST" })).suggestions || {};
        } catch (error) {
          if (isCurrent()) update({ message: "AI 识别失败，请手工填写资料" });
        }
        if (isCurrent()) {
          update({
            taskId: created.task.id,
            assets: uploaded.assets,
            facts: { ...state.facts, ...Object.fromEntries(Object.entries(suggestions).filter(([, value]) => value)) },
            phase: "ready",
            factsConfirmed: false
          });
        }
      } catch (error) {
        if (!isCurrent()) return;
        update({
          phase: "failed",
          taskId: null,
          assets: [],
          factsConfirmed: false,
          message: error.message || "上传准备失败，请重试"
        });
        throw error;
      }
    }

    async function runKinds(kinds) {
      if (!state.taskId || !state.factsConfirmed) throw new Error("请先上传图片并确认颜色与质地资料");
      const revision = inputRevision;
      const taskId = state.taskId;
      const runByKind = Object.fromEntries(kinds.map((kind) => [kind, ++groupRuns[kind]]));
      const isCurrent = (kind) => revision === inputRevision && taskId === state.taskId && runByKind[kind] === groupRuns[kind];
      saveRun += 1;
      const finishCurrent = () => {
        if (!kinds.some(isCurrent)) return;
        const phase = Object.values(state.groups).some((group) => group.phase === "generating") ? "generating" : "ready";
        update({ phase });
      };
      const clearedGroups = Object.fromEntries(kinds.map((kind) => [kind, {
        phase: "generating",
        job: null,
        versions: [],
        assets: [],
        error: ""
      }]));
      update({
        phase: "generating",
        message: "",
        groups: { ...state.groups, ...clearedGroups },
        selected: { ...state.selected, ...Object.fromEntries(kinds.map((kind) => [kind, null])) }
      });
      let result;
      try {
        result = await request(`/api/sku-images/${taskId}/generations`, {
          method: "POST",
          body: {
            facts: { ...state.facts, confirmed: true },
            assetIds: state.assets.map((asset) => asset.id),
            kinds,
            modelConfig: { size: "1:1", quality: "draft" },
            idempotencyKey: globalThis.crypto?.randomUUID?.() || `${Date.now()}`
          }
        });
      } catch (error) {
        const currentKinds = kinds.filter(isCurrent);
        if (!currentKinds.length) return;
        currentKinds.forEach((kind) => updateGroup(kind, { phase: "failed", error: error.message || "生成请求失败，请重试" }));
        finishCurrent();
        update({ message: error.message || "生成请求失败，请重试" });
        throw error;
      }
      await Promise.all(result.jobs.map(async ({ kind, job }) => {
        try {
          const detail = await pollJob({
            jobId: job.id,
            fetchJob: (id) => request(`/api/generation-jobs/${id}`, { method: "GET" }),
            onUpdate: (next) => {
              if (isCurrent(kind)) updateGroup(kind, { job: next.job });
            },
            intervalMs: 1000
          });
          if (isCurrent(kind)) {
            const versions = Array.isArray(detail.versions) ? detail.versions : [];
            const assets = Array.isArray(detail.assets) ? detail.assets : [];
            const complete = detail.job.status === "succeeded" && versions.length === 2;
            updateGroup(kind, {
              phase: complete ? "ready" : "failed",
              job: detail.job,
              versions,
              assets,
              error: complete ? "" : `已生成 ${versions.length}/2，请重新生成`
            });
          }
        } catch (error) {
          if (isCurrent(kind)) updateGroup(kind, { phase: "failed", error: error.message || "生成失败" });
        }
      }));
      finishCurrent();
    }

    function generate() {
      return runKinds(state.includeModel ? ["texture", "model"] : ["texture"]);
    }

    function regenerate(kind) {
      if (!Object.hasOwn(state.groups, kind)) throw new Error("Unknown SKU image group");
      return runKinds([kind]);
    }

    function select(kind, versionId) {
      if (!Object.hasOwn(state.selected, kind)) throw new Error("Unknown SKU image group");
      if (state.phase === "saving") throw new Error("正在保存选中结果，请稍候");
      const group = state.groups[kind];
      if (group.phase !== "ready" || group.versions.length !== 2) {
        throw new Error("该组尚未生成完整的 2 个候选，请重新生成");
      }
      if (!group.versions.some((version) => version.id === versionId)) {
        throw new Error("Version does not belong to the current group");
      }
      update({ selected: { ...state.selected, [kind]: versionId } });
    }

    async function save() {
      if (state.phase === "saving") throw new Error("正在保存选中结果，请稍候");
      if (!state.taskId || !state.assets.length) throw new Error("图片已更换，请重新上传并分析");
      if (!state.selected.texture) throw new Error("请选择一张产品质地图");
      const selected = { ...state.selected };
      const selectedGroups = ["texture", ...(selected.model ? ["model"] : [])];
      if (selectedGroups.some((kind) => {
        const group = state.groups[kind];
        return group.phase !== "ready"
          || group.versions.length !== 2
          || !group.versions.some((version) => version.id === selected[kind]);
      })) {
        throw new Error("只能保存已完整生成 2 个候选的当前分组");
      }
      const revision = inputRevision;
      const taskId = state.taskId;
      const run = ++saveRun;
      const versionIds = [selected.texture, selected.model].filter(Boolean);
      const isCurrent = () => run === saveRun
        && revision === inputRevision
        && taskId === state.taskId
        && selected.texture === state.selected.texture
        && selected.model === state.selected.model;
      update({ phase: "saving", message: "正在保存选中结果…" });
      try {
        const result = await request(`/api/sku-images/${taskId}/selection`, { method: "PATCH", body: { versionIds } });
        if (isCurrent()) update({ phase: "saved", message: "选中结果已保存到保存历史" });
        return result;
      } catch (error) {
        if (!isCurrent()) return undefined;
        update({ phase: "ready", message: error.message || "保存失败" });
        throw error;
      }
    }

    return {
      confirmFacts,
      generate,
      getState: snapshot,
      prepare,
      regenerate,
      save,
      select,
      setField,
      setFiles,
      setIncludeModel,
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
    let selectedFileCount = 0;
    const revokePreviews = () => {
      previews.forEach((url) => globalThis.URL?.revokeObjectURL?.(url));
      previews = [];
    };
    const setStatus = (id, value) => {
      const element = byId(id);
      if (element) element.textContent = value;
    };
    const run = (action, statusId) => Promise.resolve().then(action).catch((error) => {
      setStatus(statusId, error.message || "操作失败");
    });
    const renderCandidates = (kind, state) => {
      const target = byId(kind === "texture" ? "skuImageTextureResults" : "skuImageModelResults");
      if (!target) return;
      target.replaceChildren();
      const group = state.groups[kind];
      if (group.phase === "generating") {
        Array.from({ length: 2 }).forEach(() => {
          const skeleton = documentRef.createElement("div");
          skeleton.className = "sku-image-skeleton";
          skeleton.setAttribute("aria-hidden", "true");
          target.append(skeleton);
        });
        return;
      }
      const assets = new Map(group.assets.map((asset) => [asset.id, asset]));
      group.versions.forEach((version, index) => {
        const asset = assets.get(version.assetId);
        const candidate = documentRef.createElement("button");
        candidate.type = "button";
        candidate.className = `sku-image-candidate${state.selected[kind] === version.id ? " is-selected" : ""}`;
        candidate.dataset.versionId = version.id;
        candidate.setAttribute("aria-pressed", state.selected[kind] === version.id ? "true" : "false");
        candidate.disabled = group.phase !== "ready" || group.versions.length !== 2 || state.phase === "saving";
        const imageUrl = asset?.thumbnailUrl || asset?.url;
        if (imageUrl) {
          const image = documentRef.createElement("img");
          image.src = imageUrl;
          image.alt = `${kind === "texture" ? "产品质地" : "模特妆效"}候选 ${index + 1}`;
          candidate.append(image);
        }
        const check = documentRef.createElement("span");
        check.className = "sku-image-candidate-check";
        check.textContent = "✓";
        check.setAttribute("aria-hidden", "true");
        candidate.append(check);
        const label = documentRef.createElement("span");
        label.className = "sku-image-candidate-label";
        label.textContent = `候选 ${index + 1}`;
        candidate.append(label);
        candidate.addEventListener("click", () => controller.select(kind, version.id));
        target.append(candidate);
      });
    };
    const defaultRender = (state, previewUrls) => {
      const previewTarget = byId("skuImageFilePreviews");
      if (previewTarget) {
        previewTarget.replaceChildren();
        previewUrls.forEach((url, index) => {
          const image = documentRef.createElement("img");
          image.src = url;
          image.alt = `待上传商品图 ${index + 1}`;
          previewTarget.append(image);
        });
      }
      const fields = {
        skuImageProductType: "productType",
        skuImageSkuName: "skuName",
        skuImageColorDescription: "colorDescription",
        skuImageColorValue: "colorValue",
        skuImageTextureType: "textureType",
        skuImageNotes: "notes"
      };
      Object.entries(fields).forEach(([id, key]) => {
        const input = byId(id);
        if (input && documentRef.activeElement !== input) input.value = state.facts[key];
      });
      const includeModel = byId("skuImageIncludeModel");
      if (includeModel) {
        includeModel.checked = state.includeModel;
        includeModel.disabled = state.phase === "saving" || state.phase === "generating";
      }
      const prepare = byId("skuImagePrepare");
      if (prepare) prepare.disabled = !selectedFileCount || state.phase === "preparing";
      const confirm = byId("skuImageConfirmFacts");
      if (confirm) {
        confirm.disabled = !state.taskId || !state.assets.length || state.phase === "saving";
        confirm.textContent = state.factsConfirmed ? "颜色与质地资料已确认" : "确认颜色与质地资料";
      }
      const generate = byId("skuImageGenerate");
      if (generate) generate.disabled = !state.taskId || !state.assets.length || !state.factsConfirmed || ["generating", "saving"].includes(state.phase);
      const save = byId("skuImageSave");
      const selectedKinds = ["texture", ...(state.selected.model ? ["model"] : [])];
      const selectionsReady = selectedKinds.every((kind) => state.groups[kind].phase === "ready" && state.groups[kind].versions.length === 2);
      if (save) {
        save.disabled = !state.taskId || !state.assets.length || !state.selected.texture || !selectionsReady || ["generating", "saving"].includes(state.phase);
        save.textContent = state.phase === "saving" ? "正在保存…" : "保存选中结果";
      }
      setStatus("skuImageInputStatus", state.message || (state.phase === "preparing" ? "正在上传并分析商品图…" : ""));
      ["texture", "model"].forEach((kind) => {
        const group = state.groups[kind];
        const status = group.error || ({ generating: "正在生成 2 个候选…", ready: `已生成 ${group.versions.length} 个候选`, failed: "生成失败" }[group.phase])
          || (kind === "texture" ? "固定生成 2 个候选" : "开启后生成 2 个候选");
        setStatus(kind === "texture" ? "skuImageTextureStatus" : "skuImageModelStatus", status);
        const retry = byId(kind === "texture" ? "skuImageRetryTexture" : "skuImageRetryModel");
        if (retry) {
          retry.hidden = group.phase !== "failed" && !group.versions.length;
          retry.disabled = !state.taskId || !state.assets.length || !state.factsConfirmed || group.phase === "generating" || state.phase === "saving";
        }
        renderCandidates(kind, state);
      });
      setStatus("skuImageSaveStatus", ["saving", "saved"].includes(state.phase) || state.message ? state.message : "");
    };
    const render = typeof options.render === "function" ? options.render : defaultRender;
    const unsubscribe = controller.subscribe((state) => render(state, previews));
    const bind = (id, event, handler) => {
      const element = byId(id);
      if (element) element.addEventListener(event, handler);
    };
    const fields = {
      skuImageProductType: "productType",
      skuImageSkuName: "skuName",
      skuImageColorDescription: "colorDescription",
      skuImageColorValue: "colorValue",
      skuImageTextureType: "textureType",
      skuImageNotes: "notes"
    };
    Object.entries(fields).forEach(([id, key]) => bind(id, "input", (event) => controller.setField(key, event.target.value)));
    bind("skuImageFiles", "change", (event) => {
      revokePreviews();
      const nextFiles = [...(event.target.files || [])].slice(0, 2);
      selectedFileCount = nextFiles.length;
      previews = nextFiles.map((file) => globalThis.URL?.createObjectURL?.(file)).filter(Boolean);
      controller.setFiles(nextFiles);
    });
    bind("skuImageIncludeModel", "change", (event) => controller.setIncludeModel(event.target.checked));
    bind("skuImagePrepare", "click", () => run(() => controller.prepare(), "skuImageInputStatus"));
    bind("skuImageConfirmFacts", "click", () => run(() => controller.confirmFacts(), "skuImageInputStatus"));
    bind("skuImageForm", "submit", (event) => {
      event.preventDefault();
      run(() => controller.generate(), "skuImageInputStatus");
    });
    bind("skuImageRetryTexture", "click", () => run(() => controller.regenerate("texture"), "skuImageTextureStatus"));
    bind("skuImageRetryModel", "click", () => run(() => controller.regenerate("model"), "skuImageModelStatus"));
    bind("skuImageSave", "click", () => run(() => controller.save(), "skuImageSaveStatus"));
    mountedController = controller;
    mountedView = view;
    return { controller, destroy() { unsubscribe(); revokePreviews(); } };
  }

  function open() {
    if (!mountedView) return null;
    mountedView.hidden = false;
    return mountedController;
  }

  return { createController, mount, open };
}));
