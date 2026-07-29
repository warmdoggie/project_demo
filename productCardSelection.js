(function (root, factory) {
  const api = factory();
  root.FrameProductCardSelection = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
}(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const initialState = () => ({
    phase: "idle",
    card: null,
    selectedSkuIds: [],
    selectedImageIds: [],
    resolved: null,
    fillPlan: null,
    conflictChoices: {},
    message: ""
  });

  function text(value) {
    return typeof value === "string" ? value.trim() : "";
  }

  function normalize(value) {
    if (Array.isArray(value)) return value.map(text).filter(Boolean);
    return text(value);
  }

  function isBlank(value) {
    return (Array.isArray(value) && value.length === 0) || (typeof value === "string" && !value.trim()) || value == null;
  }

  function sameValue(left, right) {
    const normalizedLeft = normalize(left);
    const normalizedRight = normalize(right);
    return Array.isArray(normalizedLeft) || Array.isArray(normalizedRight)
      ? Array.isArray(normalizedLeft) && Array.isArray(normalizedRight)
        && normalizedLeft.length === normalizedRight.length
        && normalizedLeft.every((value, index) => value === normalizedRight[index])
      : normalizedLeft === normalizedRight;
  }

  function sameFields(left = {}, right = {}) {
    const fields = new Set([...Object.keys(left), ...Object.keys(right)]);
    return [...fields].every((field) => sameValue(left[field], right[field]));
  }

  function copyFields(fields = {}) {
    return Object.keys(fields).reduce((copy, field) => ({
      ...copy,
      [field]: Array.isArray(fields[field]) ? [...fields[field]] : fields[field]
    }), {});
  }

  function fingerprint(resolved) {
    const itemValues = (items) => (Array.isArray(items) ? items : [])
      .map((item) => `${item.id || ""}:${item.updatedAt || ""}`)
      .sort();
    return JSON.stringify({
      card: `${resolved?.card?.id || ""}:${resolved?.card?.updatedAt || ""}`,
      skus: itemValues(resolved?.skus),
      images: itemValues(resolved?.images)
    });
  }

  function fillModel(resolved) {
    const productFacts = resolved?.productFacts || {};
    const skuFacts = Array.isArray(resolved?.skuFacts) ? resolved.skuFacts : [];
    if (skuFacts.length === 1) {
      const sku = skuFacts[0];
      const explicitEmptyFields = (Array.isArray(sku.overrideFields) ? sku.overrideFields : [])
        .filter((field) => isBlank(sku.facts?.[field]));
      return {
        incomingFacts: { ...productFacts, ...(sku.facts || {}), skus: productFacts.skus || [] },
        skuGroups: [],
        differingFields: [],
        explicitEmptyFields
      };
    }
    if (skuFacts.length < 2) {
      return { incomingFacts: { ...productFacts }, skuGroups: [], differingFields: [], explicitEmptyFields: [] };
    }

    const factFields = [...new Set(skuFacts.flatMap((entry) => Object.keys(entry.facts || {})))];
    const incomingFacts = { ...productFacts };
    factFields.forEach((field) => { delete incomingFacts[field]; });
    const differingFields = [];
    factFields.forEach((field) => {
      const values = skuFacts.map((entry) => entry.facts?.[field]);
      if (values.every((value) => sameValue(value, values[0]))) incomingFacts[field] = values[0];
      else differingFields.push(field);
    });
    incomingFacts.skus = productFacts.skus || [];
    const skuGroups = skuFacts.map((entry) => ({
      skuId: entry.skuId,
      skuCode: entry.skuCode,
      label: entry.label,
      facts: Object.fromEntries(differingFields.map((field) => [field, entry.facts?.[field]]))
    }));
    const explicitEmptyFields = factFields.filter((field) => Object.prototype.hasOwnProperty.call(incomingFacts, field)
      && isBlank(incomingFacts[field])
      && skuFacts.some((entry) => (entry.overrideFields || []).includes(field)));
    return { incomingFacts, skuGroups, differingFields, explicitEmptyFields };
  }

  function createController(options = {}) {
    if (typeof options.resolveSelection !== "function" || typeof options.getCard !== "function") {
      throw new Error("resolveSelection and getCard are required");
    }

    let state = initialState();
    let reviewedFingerprint = "";
    let reviewedConflicts = new Set();
    let lastFields = null;
    const listeners = new Set();

    function notify() {
      const snapshot = getState();
      listeners.forEach((listener) => listener(snapshot));
    }

    function setState(next) {
      state = next;
      notify();
    }

    function getState() {
      return {
        ...state,
        selectedSkuIds: [...state.selectedSkuIds],
        selectedImageIds: [...state.selectedImageIds],
        conflictChoices: { ...state.conflictChoices }
      };
    }

    function selectedImages(card = state.card) {
      const imageById = new Map((card?.images || []).map((image) => [image.id, image]));
      return state.selectedImageIds.map((id) => imageById.get(id)).filter(Boolean);
    }

    function selectionInput() {
      return {
        productSkuIds: [...state.selectedSkuIds],
        productImageIds: [...state.selectedImageIds]
      };
    }

    function removeArchivedSelections(card) {
      const activeSkuIds = new Set((card.skus || []).filter((sku) => sku.status === "active").map((sku) => sku.id));
      const activeImageIds = new Set((card.images || []).filter((image) => image.status === "active").map((image) => image.id));
      const selectedSkuIds = state.selectedSkuIds.filter((id) => activeSkuIds.has(id));
      const selectedSkuSet = new Set(selectedSkuIds);
      const selectedImageIds = state.selectedImageIds.filter((id) => {
        const image = (card.images || []).find((item) => item.id === id);
        return activeImageIds.has(id) && image && (!image.productSkuId || selectedSkuSet.has(image.productSkuId));
      });
      const removed = selectedSkuIds.length !== state.selectedSkuIds.length || selectedImageIds.length !== state.selectedImageIds.length;
      return { selectedSkuIds, selectedImageIds, removed };
    }

    function makeFillPlan(currentFields, resolved = state.resolved) {
      const direct = {};
      const conflicts = {};
      const model = fillModel(resolved);
      const incomingFields = model.incomingFacts;
      Object.keys(incomingFields).forEach((field) => {
        const current = currentFields[field];
        const incoming = incomingFields[field];
        if (isBlank(current) && !isBlank(incoming)) direct[field] = incoming;
        if (!isBlank(current)
          && (!isBlank(incoming) || model.explicitEmptyFields.includes(field))
          && !sameValue(current, incoming)) {
          conflicts[field] = { current, incoming };
        }
      });
      return {
        direct,
        conflicts,
        skuGroups: model.skuGroups,
        incomingFacts: model.incomingFacts,
        differingFields: model.differingFields
      };
    }

    function buildFillPlan(currentFields = {}) {
      const fields = copyFields(currentFields);
      const fillPlan = makeFillPlan(fields);
      const conflictChoices = Object.keys(fillPlan.conflicts).reduce((choices, field) => ({ ...choices, [field]: "current" }), {});
      lastFields = fields;
      reviewedConflicts = new Set();
      setState({ ...state, phase: "reviewing", fillPlan, conflictChoices, message: "" });
      return fillPlan;
    }

    async function resolveCurrentSelection() {
      return options.resolveSelection(state.card.id, selectionInput());
    }

    async function open(cardId) {
      setState({ ...initialState(), phase: "loading" });
      try {
        const card = await options.getCard(cardId);
        if (!card || card.status !== "active") throw new Error("Product card is archived");
        reviewedFingerprint = "";
        setState({ ...state, card, resolved: null, phase: "selecting" });
        return getState();
      } catch (error) {
        setState({ ...state, phase: "failed", message: error.message || "Unable to open product card" });
        throw error;
      }
    }

    function toggleSku(skuId) {
      if (state.phase === "confirming") return getState();
      const sku = (state.card?.skus || []).find((item) => item.id === skuId && item.status === "active");
      if (!sku) return getState();
      if (state.selectedSkuIds.includes(skuId)) {
        const selectedSkuIds = state.selectedSkuIds.filter((id) => id !== skuId);
        const selectedImageIds = state.selectedImageIds.filter((id) => {
          const image = (state.card.images || []).find((item) => item.id === id);
          return image?.productSkuId !== skuId;
        });
        setState({ ...state, selectedSkuIds, selectedImageIds, phase: "selecting" });
        return getState();
      }
      const selectedSkuIds = [...state.selectedSkuIds, skuId];
      const defaultImageId = sku.defaultImageId;
      const selectedImageIds = defaultImageId && !state.selectedImageIds.includes(defaultImageId)
        ? [...state.selectedImageIds, defaultImageId]
        : state.selectedImageIds;
      setState({ ...state, selectedSkuIds, selectedImageIds, phase: "selecting" });
      return getState();
    }

    function toggleImage(imageId) {
      if (state.phase === "confirming") return getState();
      const image = (state.card?.images || []).find((item) => item.id === imageId && item.status === "active");
      if (!image || (image.productSkuId && !state.selectedSkuIds.includes(image.productSkuId))) return getState();
      const selectedImageIds = state.selectedImageIds.includes(imageId)
        ? state.selectedImageIds.filter((id) => id !== imageId)
        : [...state.selectedImageIds, imageId];
      setState({ ...state, selectedImageIds, phase: "selecting" });
      return getState();
    }

    async function refresh() {
      if (!state.card) return getState();
      try {
        let card = await options.getCard(state.card.id);
        if (!card || card.status !== "active") {
          reviewedFingerprint = "";
          reviewedConflicts = new Set();
          lastFields = null;
          setState({ ...state, card: card || null, selectedSkuIds: [], selectedImageIds: [], resolved: null, fillPlan: null, conflictChoices: {}, phase: "selecting", message: "The product card was archived and selections were removed." });
          return getState();
        }
        let cleaned = removeArchivedSelections(card);
        setState({ ...state, card, selectedSkuIds: cleaned.selectedSkuIds, selectedImageIds: cleaned.selectedImageIds });
        if (!cleaned.selectedSkuIds.length) {
          reviewedFingerprint = "";
          reviewedConflicts = new Set();
          lastFields = null;
          setState({
            ...state,
            card,
            selectedSkuIds: [],
            selectedImageIds: cleaned.selectedImageIds,
            resolved: null,
            fillPlan: null,
            conflictChoices: {},
            phase: "selecting",
            message: cleaned.removed
              ? "Archived selections were removed. Select at least one SKU before review."
              : "Select at least one SKU before review."
          });
          return getState();
        }
        let resolved = await resolveCurrentSelection();
        const changed = reviewedFingerprint && reviewedFingerprint !== fingerprint(resolved);
        if (changed) {
          card = await options.getCard(state.card.id);
          if (!card || card.status !== "active") {
            reviewedFingerprint = "";
            reviewedConflicts = new Set();
            lastFields = null;
            setState({ ...state, card: card || null, selectedSkuIds: [], selectedImageIds: [], resolved: null, fillPlan: null, conflictChoices: {}, phase: "selecting", message: "The product card was archived and selections were removed." });
            return getState();
          }
          const latestCleaned = removeArchivedSelections(card);
          cleaned = {
            selectedSkuIds: latestCleaned.selectedSkuIds,
            selectedImageIds: latestCleaned.selectedImageIds,
            removed: cleaned.removed || latestCleaned.removed
          };
          setState({ ...state, card, selectedSkuIds: cleaned.selectedSkuIds, selectedImageIds: cleaned.selectedImageIds });
          resolved = await resolveCurrentSelection();
        }
        const rebuildPlan = state.fillPlan && (changed || cleaned.removed);
        reviewedFingerprint = fingerprint(resolved);
        setState({
          ...state,
          resolved,
          phase: state.fillPlan ? "reviewing" : "selecting",
          message: cleaned.removed
            ? "Archived selections were removed."
            : changed ? "Product card data changed. Please review the fill plan." : ""
        });
        if (rebuildPlan) {
          buildFillPlan(lastFields || {});
          setState({ ...state, message: cleaned.removed
            ? "Archived selections were removed."
            : "Product card data changed. Please review the fill plan." });
        }
        return getState();
      } catch (error) {
        setState({ ...state, phase: "failed", message: error.message || "Unable to refresh product card" });
        throw error;
      }
    }

    function resolveConflict(field, choice) {
      if (!state.fillPlan?.conflicts[field] || !["current", "incoming"].includes(choice)) return getState();
      reviewedConflicts.add(field);
      setState({ ...state, conflictChoices: { ...state.conflictChoices, [field]: choice } });
      return getState();
    }

    async function confirm(currentFields = lastFields || {}) {
      if (!state.fillPlan) throw new Error("Build a fill plan before confirming");
      const fields = copyFields(currentFields);
      if (!sameFields(fields, lastFields || {})) {
        buildFillPlan(fields);
        setState({ ...state, message: "Current fields changed. Please review the fill plan." });
        return null;
      }
      const unresolved = Object.keys(state.fillPlan.conflicts).filter((field) => !reviewedConflicts.has(field));
      if (unresolved.length) throw new Error("Resolve every conflict before confirming");
      const confirmedSelection = selectionInput();
      setState({ ...state, phase: "confirming", message: "" });
      try {
        const resolved = await options.resolveSelection(state.card.id, confirmedSelection);
        if (reviewedFingerprint !== fingerprint(resolved)) {
          const card = await options.getCard(state.card.id);
          if (!card || card.status !== "active") {
            reviewedFingerprint = "";
            reviewedConflicts = new Set();
            lastFields = null;
            setState({
              ...state,
              card: card || null,
              selectedSkuIds: [],
              selectedImageIds: [],
              resolved: null,
              fillPlan: null,
              conflictChoices: {},
              phase: "selecting",
              message: "The product card was archived and selections were removed."
            });
            return null;
          }
          const cleaned = removeArchivedSelections(card);
          state = {
            ...state,
            card,
            selectedSkuIds: cleaned.selectedSkuIds,
            selectedImageIds: cleaned.selectedImageIds,
            resolved
          };
          const reviewedResolved = cleaned.removed ? await resolveCurrentSelection() : resolved;
          reviewedFingerprint = fingerprint(reviewedResolved);
          state = { ...state, resolved: reviewedResolved };
          buildFillPlan(fields);
          setState({
            ...state,
            message: cleaned.removed
              ? "Archived selections were removed."
              : "Product card data changed. Please review the fill plan."
          });
          return null;
        }
        const fieldValues = { ...fields, ...state.fillPlan.direct };
        Object.keys(state.fillPlan.conflicts).forEach((field) => {
          fieldValues[field] = state.conflictChoices[field] === "incoming"
            ? state.fillPlan.conflicts[field].incoming
            : state.fillPlan.conflicts[field].current;
        });
        state.fillPlan.differingFields.forEach((field) => {
          const values = state.fillPlan.skuGroups.map((group) => group.facts?.[field]);
          fieldValues[field] = values.some(Array.isArray) ? [] : "";
        });
        const productCardSource = {
          productCardId: state.card.id,
          productSkuIds: confirmedSelection.productSkuIds,
          productImageIds: confirmedSelection.productImageIds
        };
        const result = {
          productFacts: state.fillPlan.incomingFacts,
          skuFacts: resolved.skuFacts,
          differingFields: [...state.fillPlan.differingFields],
          productCardSource,
          images: selectedImages(),
          fieldValues
        };
        setState({ ...state, resolved, phase: "confirmed", message: "" });
        return result;
      } catch (error) {
        setState({ ...state, phase: "failed", message: error.message || "Unable to confirm product card" });
        throw error;
      }
    }

    function subscribe(listener) {
      if (typeof listener !== "function") throw new Error("listener must be a function");
      listeners.add(listener);
      return () => listeners.delete(listener);
    }

    function close() {
      reviewedFingerprint = "";
      reviewedConflicts = new Set();
      lastFields = null;
      setState(initialState());
      return getState();
    }

    return { open, toggleSku, toggleImage, refresh, buildFillPlan, resolveConflict, confirm, getState, subscribe, close };
  }

  return { createController };
}));
