(function exposeSuiteWorkspaceState(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameSuiteWorkspaceState = api;
}(typeof window !== "undefined" ? window : globalThis, () => {
  const workspaceFieldIds = [
    "temuProductName", "temuBrand", "temuDimensions", "temuPackageText", "temuSkus",
    "temuClaims", "temuUsageAdvice", "temuModelProfile", "temuVisualStyle",
    "temuPromptPipelineVersion", "temuCreativeDirection"
  ];
  const workspaceSources = new Set(["local-draft", "server-task"]);
  const standardAssetTypes = new Set(["product_standard", "product_white_bg", "product_angle"]);
  const migratedInputIds = Object.freeze({
    temuStandardFiles: "temuProductIdentityFiles",
    temuStyleReferenceFiles: "temuCreativeReferenceFiles"
  });

  function migrateInputId(value) {
    const inputId = String(value || "");
    return migratedInputIds[inputId] || inputId;
  }

  function cloneArray(value) {
    return Array.isArray(value) ? value.map(cloneValue) : [];
  }

  function cloneValue(value) {
    if (Array.isArray(value)) return value.map(cloneValue);
    if (value && Object.getPrototypeOf(value) === Object.prototype) {
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, cloneValue(entry)]));
    }
    return value;
  }

  function linesValue(value) {
    return Array.isArray(value) ? value.map((entry) => String(entry || "")).filter(Boolean).join("\n") : String(value || "");
  }

  function skuLines(value) {
    if (!Array.isArray(value)) return String(value || "");
    return value.map((sku) => {
      if (!sku || typeof sku !== "object") return String(sku || "");
      const id = String(sku.id || sku.skuCode || "").trim();
      const label = String(sku.label || "").trim();
      return label && label !== id ? `${id} | ${label}` : id;
    }).filter(Boolean).join("\n");
  }

  function cloneSnapshot(snapshot = {}) {
    return {
      ...snapshot,
      workspaceRef: snapshot.workspaceRef ? { ...snapshot.workspaceRef } : undefined,
      formValues: cloneValue(snapshot.formValues || {}),
      suiteSlotDrafts: cloneArray(snapshot.suiteSlotDrafts),
      selectedAssets: cloneArray(snapshot.selectedAssets),
      attachments: cloneArray(snapshot.attachments),
      standardAssets: cloneArray(snapshot.standardAssets),
      styleAssets: cloneArray(snapshot.styleAssets),
      generatedAssets: cloneArray(snapshot.generatedAssets),
      generatedImages: cloneArray(snapshot.generatedImages),
      items: cloneArray(snapshot.items),
      jobs: cloneArray(snapshot.jobs),
      versions: cloneArray(snapshot.versions),
      plan: cloneValue(snapshot.plan),
      activity: cloneValue(snapshot.activity || {})
    };
  }

  function suiteWorkspaceKey(ref = {}) {
    const source = String(ref.source || "").trim();
    const id = String(ref.id || "").trim();
    if (!workspaceSources.has(source) || !id) throw new TypeError("workspace source and id are required");
    return `${source}:${id}`;
  }

  function createEmptySuiteSnapshot(ref) {
    return {
      key: suiteWorkspaceKey(ref),
      workspaceRef: { source: String(ref.source).trim(), id: String(ref.id).trim() },
      formValues: Object.fromEntries(workspaceFieldIds.map((id) => [id, ""])),
      suiteSlotDrafts: [],
      selectedAssets: [],
      attachments: [],
      standardAssets: [],
      styleAssets: [],
      generatedAssets: [],
      generatedImages: [],
      plan: null,
      items: [],
      jobs: [],
      versions: [],
      stage: "facts",
      activity: { planning: false, approving: false, generating: false }
    };
  }

  function snapshotFromDraft(draft = {}) {
    const snapshot = createEmptySuiteSnapshot({ source: "local-draft", id: draft.id });
    const formState = draft.formState && typeof draft.formState === "object" ? draft.formState : {};
    const hydrated = {
      ...snapshot,
      formValues: { ...snapshot.formValues, ...(formState.formValues || {}) },
      suiteSlotDrafts: formState.suiteSlotDrafts,
      selectedAssets: cloneArray(draft.selectedAssets).map((entry) => ({ ...entry, inputId: migrateInputId(entry?.inputId) })),
      attachments: cloneArray(draft.attachments).map((entry) => ({ ...entry, inputId: migrateInputId(entry?.inputId) })),
      plan: formState.plan || null,
      items: formState.items,
      jobs: formState.jobs,
      versions: formState.versions,
      stage: formState.stage || "facts",
      activity: formState.activity || snapshot.activity,
      clientSubmissionId: draft.clientSubmissionId || formState.clientSubmissionId || ""
    };
    return cloneSnapshot({ ...hydrated, stage: deriveSuiteStage(hydrated) });
  }

  function snapshotFromTaskDetail(detail = {}) {
    const task = detail.task || {};
    const snapshot = createEmptySuiteSnapshot({ source: "server-task", id: task.id });
    const plan = detail.promptOptimization?.plan || null;
    const pipelineVersion = String(plan?.pipelineVersion || "legacy_v5");
    const facts = { ...(task.brief?.productFacts || {}), ...(plan?.factsSnapshot || {}) };
    const assets = cloneArray(detail.assets).map((asset) => ({ ...asset, workspaceAssetSource: "task" }));
    const hydrated = {
      ...snapshot,
      clientSubmissionId: task.clientSubmissionId || "",
      formValues: {
        ...snapshot.formValues,
        temuProductName: String(facts.productName || task.productName || ""),
        temuBrand: String(facts.brand || ""),
        temuDimensions: String(facts.dimensions || ""),
        temuPackageText: linesValue(facts.packageText),
        temuSkus: skuLines(facts.skus),
        temuClaims: linesValue(facts.claims),
        temuUsageAdvice: linesValue(facts.usageAdvice),
        temuModelProfile: String(facts.modelProfile || ""),
        temuVisualStyle: String(plan?.visualStyle || task.brief?.visualStyle || facts.visualStyle || ""),
        temuPromptPipelineVersion: pipelineVersion,
        temuCreativeDirection: pipelineVersion === "identity_creative_v1" ? String(plan?.userDirection || "") : ""
      },
      selectedAssets: assets,
      standardAssets: assets.filter((asset) => standardAssetTypes.has(asset.type)),
      styleAssets: assets.filter((asset) => asset.type === "reference_layout"),
      generatedAssets: assets.filter((asset) => asset.type === "generated_output"),
      generatedImages: assets.filter((asset) => asset.type === "generated_output"),
      plan,
      items: detail.promptOptimization?.items,
      jobs: detail.jobs,
      versions: detail.versions
    };
    return cloneSnapshot({ ...hydrated, stage: deriveSuiteStage(hydrated) });
  }

  function deriveSuiteStage(snapshot) {
    if ((snapshot.versions || []).length || (snapshot.jobs || []).length) return "results";
    if (snapshot.plan || (snapshot.items || []).length) return "prompts";
    return snapshot.stage === "prompts" ? "prompts" : "facts";
  }

  function createSuiteWorkspaceStore({ onActiveChange = () => {} } = {}) {
    const snapshots = new Map();
    let activeKey = null;

    function notify(key) {
      if (key === activeKey) onActiveChange(cloneSnapshot(snapshots.get(key)));
    }

    function activate(ref, snapshot = createEmptySuiteSnapshot(ref)) {
      const key = suiteWorkspaceKey(ref);
      snapshots.set(key, cloneSnapshot({
        ...snapshot,
        key,
        workspaceRef: { source: String(ref.source).trim(), id: String(ref.id).trim() }
      }));
      activeKey = key;
      notify(key);
      return get(key);
    }

    function replace(key, snapshot) {
      if (!snapshots.has(key)) return null;
      snapshots.set(key, cloneSnapshot(snapshot));
      notify(key);
      return get(key);
    }

    function update(key, updater) {
      const current = snapshots.get(key);
      if (!current) return null;
      snapshots.set(key, cloneSnapshot(updater(cloneSnapshot(current))));
      notify(key);
      return get(key);
    }

    function rekey(oldKey, nextRef) {
      const nextKey = suiteWorkspaceKey(nextRef);
      const snapshot = snapshots.get(oldKey);
      if (!snapshot) return nextKey;
      snapshots.delete(oldKey);
      snapshots.set(nextKey, cloneSnapshot({
        ...snapshot,
        key: nextKey,
        workspaceRef: { source: String(nextRef.source).trim(), id: String(nextRef.id).trim() }
      }));
      if (activeKey === oldKey) {
        activeKey = nextKey;
        notify(nextKey);
      }
      return nextKey;
    }

    function get(key) {
      const snapshot = snapshots.get(key);
      return snapshot ? cloneSnapshot(snapshot) : null;
    }

    function getActiveKey() {
      return activeKey;
    }

    function remove(key) {
      const removed = snapshots.delete(key);
      if (activeKey === key) activeKey = null;
      return removed;
    }

    function clear() {
      const removedCount = snapshots.size;
      snapshots.clear();
      activeKey = null;
      return removedCount;
    }

    return { activate, replace, update, rekey, get, getActiveKey, remove, clear };
  }

  return {
    createEmptySuiteSnapshot,
    createSuiteWorkspaceStore,
    deriveSuiteStage,
    snapshotFromDraft,
    snapshotFromTaskDetail,
    suiteWorkspaceKey,
    workspaceFieldIds
  };
}));
