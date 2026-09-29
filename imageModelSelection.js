(function expose(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameImageModelSelection = api;
}(typeof window !== "undefined" ? window : globalThis, () => {
  const NANO_MODEL_ID = "gemini-3-pro-image-preview-official";
  const GPT_MODEL_ID = "gpt-image-2";
  const GPT_IMAGE_25_MODEL_ID = "gpt-image-2.5-flare";
  const TOS_GPT_MODEL_ID = "tos:gpt-image-2";
  const TOS_GPT_IMAGE_25_MODEL_ID = "tos:gpt-image-2.5-flare";
  const TOS_NANO_MODEL_IDS = Object.freeze([
    "tos:gemini-3.1-flash-image",
    "tos:gemini-3-pro-image",
    "tos:gemini-3.1-flash-lite-image"
  ]);
  const TRANSPARENT_BACKGROUND_MODEL_IDS = new Set([
    GPT_MODEL_ID,
    GPT_IMAGE_25_MODEL_ID,
    TOS_GPT_MODEL_ID,
    TOS_GPT_IMAGE_25_MODEL_ID
  ]);
  const DEFAULT_MODEL_ID = GPT_MODEL_ID;
  const PIPELINE_MODEL_IDS = Object.freeze({
    identity_creative_v1: NANO_MODEL_ID
  });
  const PIPELINE_ALLOWED_MODEL_IDS = Object.freeze({
    legacy_v5: Object.freeze([GPT_MODEL_ID, GPT_IMAGE_25_MODEL_ID, TOS_GPT_MODEL_ID, TOS_GPT_IMAGE_25_MODEL_ID])
  });
  const REVIEWED_MODELS = Object.freeze([
    Object.freeze({ id: NANO_MODEL_ID, label: "Nano Banana Pro", provider: "apimart" }),
    Object.freeze({ id: GPT_MODEL_ID, label: "GPT Image 2", provider: "apimart" }),
    Object.freeze({ id: GPT_IMAGE_25_MODEL_ID, label: "GPT Image 2.5 Flare", provider: "apimart" }),
    Object.freeze({ id: TOS_GPT_MODEL_ID, label: "GPT Image 2 · tos.run", provider: "tos" }),
    Object.freeze({ id: TOS_GPT_IMAGE_25_MODEL_ID, label: "GPT Image 2.5 Flare · tos.run", provider: "tos" }),
    Object.freeze({ id: TOS_NANO_MODEL_IDS[0], label: "Nano Banana 2 · tos.run", provider: "tos" }),
    Object.freeze({ id: TOS_NANO_MODEL_IDS[1], label: "Nano Banana Pro · tos.run", provider: "tos" }),
    Object.freeze({ id: TOS_NANO_MODEL_IDS[2], label: "Nano Banana 2 Lite · tos.run", provider: "tos" })
  ]);
  const DEGRADED_MODELS = Object.freeze(REVIEWED_MODELS.slice(0, 2));

  function supportsTransparentBackground(modelOrId) {
    const modelId = typeof modelOrId === "string" ? modelOrId : modelOrId?.id;
    return TRANSPARENT_BACKGROUND_MODEL_IDS.has(String(modelId || "").trim());
  }

  function create({ request, getCurrentUser = () => null, storage } = {}) {
    if (typeof request !== "function") throw new Error("Image model request client is required");
    let models = DEGRADED_MODELS.map((model) => ({ ...model }));
    let defaultModelId = DEFAULT_MODEL_ID;
    let loadEpoch = 0;
    const listeners = new Set();
    const mountedSelectors = new Map();
    const isSelectable = (id) => models.some((model) => model.id === id);
    const modelsForPipeline = (pipelineVersion) => {
      const allowed = PIPELINE_ALLOWED_MODEL_IDS[pipelineVersion];
      return allowed ? models.filter((model) => allowed.includes(model.id)) : models;
    };
    const pipelineDefaultModelId = (pipelineVersion) => {
      const available = modelsForPipeline(pipelineVersion);
      if (available.some((model) => model.id === defaultModelId)) return defaultModelId;
      return available.find((model) => model.id === TOS_GPT_MODEL_ID)?.id || available[0]?.id || defaultModelId;
    };
    const storageKey = (user = getCurrentUser()) => `frame-image-model-default:${user?.id || "guest"}`;
    const listModels = () => models.map((model) => ({ ...model }));
    const notify = () => {
      mountedSelectors.forEach((options, select) => renderSelector(select, options));
      listeners.forEach((listener) => listener({ defaultModelId, models: listModels() }));
    };

    function identityKey(user) {
      return user?.id ? `${user.id}:${user.role || ""}:${user.isLocalDemo ? "demo" : "account"}` : "guest";
    }

    function modelsFromCatalog(catalog) {
      const ids = new Set(Array.isArray(catalog) ? catalog.map((model) => model?.id) : []);
      const allowed = REVIEWED_MODELS.filter((model) => ids.has(model.id));
      return (allowed.length ? allowed : DEGRADED_MODELS).map((model) => ({ ...model }));
    }

    function option(value, label) {
      const item = document.createElement("option");
      item.value = value;
      item.textContent = label;
      return item;
    }

    function renderSelector(select, { pipelineVersion, includeFollowDefault = true, useDefaultModel = false } = {}) {
      if (!select) return select;
      const pipelineModelId = PIPELINE_MODEL_IDS[pipelineVersion];
      const locked = Boolean(pipelineModelId);
      const availableModels = modelsForPipeline(pipelineVersion);
      const effectiveDefaultModelId = pipelineDefaultModelId(pipelineVersion);
      const selected = pipelineModelId || (useDefaultModel ? effectiveDefaultModelId : select.value);
      const items = [
        ...(includeFollowDefault ? [option("", `跟随默认（${models.find((model) => model.id === effectiveDefaultModelId)?.label || effectiveDefaultModelId}）`)] : []),
        ...availableModels.map((model) => option(model.id, model.label))
      ];
      select.replaceChildren(...items);
      select.disabled = locked;
      const selectedLabel = models.find((model) => model.id === pipelineModelId)?.label || pipelineModelId;
      select.title = locked ? `当前生成链路固定使用 ${selectedLabel}` : "";
      select.value = locked ? pipelineModelId : (availableModels.some((model) => model.id === selected)
        || (includeFollowDefault && selected === "") ? selected : "");
      return select;
    }

    function mountSelector(select, options = {}) {
      if (!select) return select;
      mountedSelectors.set(select, { ...options });
      return renderSelector(select, options);
    }

    async function load() {
      const epoch = ++loadEpoch;
      const user = getCurrentUser();
      const identity = identityKey(user);
      try {
        const data = await request("/api/image-models", { method: "GET" });
        if (epoch !== loadEpoch || identityKey(getCurrentUser()) !== identity) return { models: listModels(), defaultModelId };
        models = modelsFromCatalog(data.models);
        const stored = !user || user.isLocalDemo ? storage?.getItem?.(storageKey(user)) : null;
        defaultModelId = isSelectable(stored) ? stored
          : isSelectable(data.defaultModelId) ? data.defaultModelId
            : DEFAULT_MODEL_ID;
        notify();
        return { models: listModels(), defaultModelId };
      } catch (error) {
        if (epoch !== loadEpoch || identityKey(getCurrentUser()) !== identity) throw error;
        models = DEGRADED_MODELS.map((model) => ({ ...model }));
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
      if (PIPELINE_MODEL_IDS[pipelineVersion]) return PIPELINE_MODEL_IDS[pipelineVersion];
      const selected = typeof select === "string" ? select : select?.value;
      return modelsForPipeline(pipelineVersion).some((model) => model.id === selected)
        ? selected
        : pipelineDefaultModelId(pipelineVersion);
    }

    return {
      getDefaultModelId: () => defaultModelId,
      listModels,
      load,
      mountSelector,
      resolveModelId,
      supportsTransparentBackground,
      resolveModelConfig: (select, pipelineVersion) => {
        const model = models.find((item) => item.id === resolveModelId(select, pipelineVersion));
        return {
          provider: model?.provider || "apimart",
          model: model?.id || resolveModelId(select, pipelineVersion),
          ...(model?.version ? { version: model.version } : {})
        };
      },
      setDefaultModelId,
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }
    };
  }

  return { DEFAULT_MODEL_ID, create, supportsTransparentBackground };
}));
