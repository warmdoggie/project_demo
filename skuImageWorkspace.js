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
    const listeners = new Set();
    const snapshot = () => structuredClone(state);
    const update = (patch) => {
      state = { ...state, ...patch };
      listeners.forEach((listener) => listener(snapshot()));
    };
    const updateGroup = (kind, patch) => update({ groups: { ...state.groups, [kind]: { ...state.groups[kind], ...patch } } });

    function setFiles(next) {
      files = [...(next || [])].slice(0, 2);
      update({ taskId: null, assets: [], factsConfirmed: false, phase: "idle" });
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
      update({ phase: "preparing", message: "", factsConfirmed: false });
      const created = await request("/api/tasks", {
        method: "POST",
        body: { title: state.facts.skuName || "AI SKU 图草稿", workflowType: "sku_image", imageTypes: ["sku", "model"] }
      });
      const form = createFormData();
      files.forEach((file) => form.append("files", file));
      form.append("type", "product_white_bg");
      const uploaded = await request(`/api/tasks/${created.task.id}/assets/upload`, { method: "POST", body: form });
      let suggestions = {};
      try {
        suggestions = (await request(`/api/sku-images/${created.task.id}/prefill`, { method: "POST" })).suggestions || {};
      } catch (error) {
        update({ message: "AI 识别失败，请手工填写资料" });
      }
      update({
        taskId: created.task.id,
        assets: uploaded.assets,
        facts: { ...state.facts, ...Object.fromEntries(Object.entries(suggestions).filter(([, value]) => value)) },
        phase: "ready",
        factsConfirmed: false
      });
    }

    async function runKinds(kinds) {
      if (!state.taskId || !state.factsConfirmed) throw new Error("请先上传图片并确认颜色与质地资料");
      update({
        phase: "generating",
        message: "",
        selected: { ...state.selected, ...Object.fromEntries(kinds.map((kind) => [kind, null])) }
      });
      kinds.forEach((kind) => updateGroup(kind, { phase: "generating", error: "" }));
      const result = await request(`/api/sku-images/${state.taskId}/generations`, {
        method: "POST",
        body: {
          facts: { ...state.facts, confirmed: true },
          assetIds: state.assets.map((asset) => asset.id),
          kinds,
          modelConfig: { size: "1:1", quality: "draft" },
          idempotencyKey: globalThis.crypto?.randomUUID?.() || `${Date.now()}`
        }
      });
      await Promise.all(result.jobs.map(async ({ kind, job }) => {
        try {
          const detail = await pollJob({
            jobId: job.id,
            fetchJob: (id) => request(`/api/generation-jobs/${id}`, { method: "GET" }),
            onUpdate: (next) => updateGroup(kind, { job: next.job }),
            intervalMs: 1000
          });
          updateGroup(kind, {
            phase: detail.job.status === "failed" ? "failed" : "ready",
            job: detail.job,
            versions: detail.versions,
            assets: detail.assets,
            error: detail.job.status === "failed" ? "生成失败" : ""
          });
        } catch (error) {
          updateGroup(kind, { phase: "failed", error: error.message || "生成失败" });
        }
      }));
      update({ phase: "ready" });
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
      if (!state.groups[kind].versions.some((version) => version.id === versionId)) {
        throw new Error("Version does not belong to the current group");
      }
      update({ selected: { ...state.selected, [kind]: versionId } });
    }

    async function save() {
      if (!state.selected.texture) throw new Error("请选择一张产品质地图");
      const versionIds = [state.selected.texture, state.selected.model].filter(Boolean);
      try {
        const result = await request(`/api/sku-images/${state.taskId}/selection`, { method: "PATCH", body: { versionIds } });
        update({ phase: "saved", message: "选中结果已保存到保存历史" });
        return result;
      } catch (error) {
        update({ message: error.message || "保存失败" });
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
    const revokePreviews = () => {
      previews.forEach((url) => globalThis.URL?.revokeObjectURL?.(url));
      previews = [];
    };
    const render = typeof options.render === "function" ? options.render : () => {};
    const unsubscribe = controller.subscribe((state) => render(state, previews));
    const bind = (id, event, handler) => {
      const element = byId(id);
      if (element) element.addEventListener(event, handler);
    };
    const fields = {
      skuImageProductType: "productType",
      skuImageName: "skuName",
      skuImageColorDescription: "colorDescription",
      skuImageColorValue: "colorValue",
      skuImageTextureType: "textureType",
      skuImageNotes: "notes"
    };
    Object.entries(fields).forEach(([id, key]) => bind(id, "input", (event) => controller.setField(key, event.target.value)));
    bind("skuImageFiles", "change", (event) => {
      revokePreviews();
      const nextFiles = [...(event.target.files || [])].slice(0, 2);
      previews = nextFiles.map((file) => globalThis.URL?.createObjectURL?.(file)).filter(Boolean);
      controller.setFiles(nextFiles);
    });
    bind("skuImageIncludeModel", "change", (event) => controller.setIncludeModel(event.target.checked));
    bind("skuImagePrepare", "click", () => controller.prepare().catch(() => {}));
    bind("skuImageConfirmFacts", "click", () => { try { controller.confirmFacts(); } catch (error) {} });
    bind("skuImageGenerate", "click", () => controller.generate().catch(() => {}));
    bind("skuImageRegenerateTexture", "click", () => controller.regenerate("texture").catch(() => {}));
    bind("skuImageRegenerateModel", "click", () => controller.regenerate("model").catch(() => {}));
    bind("skuImageSave", "click", () => controller.save().catch(() => {}));
    bind("skuImageTextureVersions", "change", (event) => controller.select("texture", event.target.value));
    bind("skuImageModelVersions", "change", (event) => controller.select("model", event.target.value));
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
