(function expose(root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FrameAssetLibrarySelection = api;
})(typeof window !== "undefined" ? window : globalThis, () => {
  function createSelectionStore() {
    const configs = new Map();
    const selections = new Map();
    const listeners = new Set();

    const get = (inputId) => [...(selections.get(inputId) || [])];
    const notify = (inputId) => listeners.forEach((listener) => listener(inputId, get(inputId)));

    function configure(inputId, config = {}) {
      configs.set(inputId, { multiple: config.multiple !== false });
    }

    function replace(inputId, assets = []) {
      const unique = [...new Map(
        assets.filter((asset) => asset?.id).map((asset) => [asset.id, asset])
      ).values()];
      if (configs.get(inputId)?.multiple === false && unique.length > 1) {
        throw new Error(`${inputId} accepts only one asset`);
      }
      selections.set(inputId, unique);
      notify(inputId);
      return get(inputId);
    }

    function toggle(inputId, asset) {
      const current = get(inputId);
      const exists = current.some((candidate) => candidate.id === asset.id);
      return replace(inputId, exists
        ? current.filter((candidate) => candidate.id !== asset.id)
        : [...current, asset]);
    }

    function removeAsset(assetId) {
      const affectedInputIds = [];
      selections.forEach((assets, inputId) => {
        const remaining = assets.filter((asset) => asset.id !== assetId);
        if (remaining.length === assets.length) return;
        selections.set(inputId, remaining);
        notify(inputId);
        affectedInputIds.push(inputId);
      });
      return affectedInputIds;
    }

    const clear = (inputId) => replace(inputId, []);
    const subscribe = (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    };

    return { clear, configure, get, removeAsset, replace, subscribe, toggle };
  }

  return { createSelectionStore };
});
