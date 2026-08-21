(function expose(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameImageModelSelection = api;
}(typeof window !== "undefined" ? window : globalThis, () => {
  const DEFAULT_MODEL_ID = "gemini-3-pro-image-preview-official";
  const IDENTITY_PIPELINE = "identity_creative_v1";
  const FALLBACK_MODELS = Object.freeze([
    Object.freeze({ id: DEFAULT_MODEL_ID, label: "Nano Banana Pro", provider: "apimart" }),
    Object.freeze({ id: "gpt-image-2", label: "GPT Image 2", provider: "apimart" })
  ]);

  function create({ request, getCurrentUser = () => null, storage } = {}) {
    if (typeof request !== "function") throw new Error("Image model request client is required");
    let models = FALLBACK_MODELS.map((model) => ({ ...model }));
    let defaultModelId = DEFAULT_MODEL_ID;
    const listeners = new Set();
    const isSelectable = (id) => models.some((model) => model.id === id);
    const storageKey = () => `frame-image-model-default:${getCurrentUser()?.id || "guest"}`;
    const listModels = () => models.map((model) => ({ ...model }));
    const notify = () => listeners.forEach((listener) => listener({ defaultModelId, models: listModels() }));

    function option(value, label) {
      const item = document.createElement("option");
      item.value = value;
      item.textContent = label;
      return item;
    }

    function mountSelector(select, { pipelineVersion, includeFollowDefault = true } = {}) {
      if (!select) return select;
      const locked = pipelineVersion === IDENTITY_PIPELINE;
      const selected = locked ? DEFAULT_MODEL_ID : select.value;
      const items = [
        ...(includeFollowDefault ? [option("", `跟随默认（${models.find((model) => model.id === defaultModelId)?.label || defaultModelId}）`)] : []),
        ...models.map((model) => option(model.id, model.label))
      ];
      select.replaceChildren(...items);
      select.disabled = locked;
      select.title = locked ? "当前生成链路固定使用 Nano Banana Pro" : "";
      select.value = locked ? DEFAULT_MODEL_ID : (isSelectable(selected) || (includeFollowDefault && selected === "") ? selected : "");
      return select;
    }

    async function load() {
      try {
        const data = await request("/api/image-models", { method: "GET" });
        if (Array.isArray(data.models) && data.models.length) models = data.models.map((model) => ({ ...model }));
        const user = getCurrentUser();
        const stored = !user || user.isLocalDemo ? storage?.getItem?.(storageKey()) : null;
        defaultModelId = isSelectable(stored) ? stored
          : isSelectable(data.defaultModelId) ? data.defaultModelId
            : DEFAULT_MODEL_ID;
        notify();
        return { models: listModels(), defaultModelId };
      } catch (error) {
        models = FALLBACK_MODELS.map((model) => ({ ...model }));
        defaultModelId = DEFAULT_MODEL_ID;
        notify();
        throw error;
      }
    }

    async function setDefaultModelId(modelId) {
      if (!isSelectable(modelId)) throw new Error(`Image model ${modelId} is not selectable`);
      const user = getCurrentUser();
      if (!user || user.isLocalDemo) {
        storage?.setItem?.(storageKey(), modelId);
      } else {
        const saved = await request("/api/image-model-preferences", {
          method: "PUT", body: { defaultModelId: modelId }
        });
        if (!isSelectable(saved.defaultModelId)) throw new Error("Saved image model preference is invalid");
        modelId = saved.defaultModelId;
      }
      defaultModelId = modelId;
      notify();
      return defaultModelId;
    }

    function resolveModelId(select, pipelineVersion) {
      if (pipelineVersion === IDENTITY_PIPELINE) return DEFAULT_MODEL_ID;
      const selected = typeof select === "string" ? select : select?.value;
      return isSelectable(selected) ? selected : defaultModelId;
    }

    return {
      getDefaultModelId: () => defaultModelId,
      listModels,
      load,
      mountSelector,
      resolveModelId,
      resolveModelConfig: (select, pipelineVersion) => ({
        provider: "apimart", model: resolveModelId(select, pipelineVersion)
      }),
      setDefaultModelId,
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }
    };
  }

  return { DEFAULT_MODEL_ID, create };
}));
