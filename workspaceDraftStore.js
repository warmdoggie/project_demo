(function exposeWorkspaceDraftStore(root, factory) {
  const model = root?.FrameWorkspaceDraftModel
    || (typeof require === "function" ? require("./workspaceDraftModel") : null);
  const api = factory(model);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameWorkspaceDraftStore = api;
}(typeof window !== "undefined" ? window : globalThis, (model) => {
  function mapStorageError(error) {
    if (error?.name === "QuotaExceededError") {
      const mapped = new Error("Local draft storage quota was exceeded");
      mapped.code = "DRAFT_STORAGE_QUOTA_EXCEEDED";
      return mapped;
    }
    return error || new Error("Local draft storage failed");
  }

  function create({ indexedDB, databaseName = "frame-workspace-drafts" }) {
    if (!indexedDB?.open) throw new TypeError("indexedDB is required");

    const databasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () => {
        const database = request.result;
        const store = database.objectStoreNames.contains("drafts")
          ? request.transaction.objectStore("drafts")
          : database.createObjectStore("drafts", { keyPath: "storageKey" });
        if (!store.indexNames.contains("userId")) store.createIndex("userId", "userId", { unique: false });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(mapStorageError(request.error));
    });

    async function withStore(mode, operation) {
      const database = await databasePromise;
      return new Promise((resolve, reject) => {
        const transaction = database.transaction("drafts", mode);
        const store = transaction.objectStore("drafts");
        let result;
        let settled = false;
        const request = operation(store);
        request.onsuccess = () => { result = request.result; };
        request.onerror = () => {
          settled = true;
          reject(mapStorageError(request.error));
        };
        transaction.oncomplete = () => {
          if (!settled) resolve(result);
        };
        transaction.onerror = () => {
          if (!settled) reject(mapStorageError(transaction.error));
        };
        transaction.onabort = () => {
          if (!settled) reject(mapStorageError(transaction.error));
        };
      });
    }

    async function list(userId) {
      const records = await withStore("readonly", (store) => store.index("userId").getAll(String(userId)));
      return records.map(model.normalizeDraft);
    }

    async function get(userId, draftId) {
      const record = await withStore("readonly", (store) => store.get(model.draftStorageKey(userId, draftId)));
      return record ? model.normalizeDraft(record) : null;
    }

    async function put(userId, draft) {
      const record = model.normalizeDraft({ ...draft, userId });
      return withStore("readwrite", (store) => store.put({
        ...record,
        storageKey: model.draftStorageKey(userId, record.id)
      })).then(() => record);
    }

    async function deleteDraft(userId, draftId) {
      await withStore("readwrite", (store) => store.delete(model.draftStorageKey(userId, draftId)));
    }

    return { list, get, put, delete: deleteDraft };
  }

  return { create };
}));
