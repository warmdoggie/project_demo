(function exposeWorkspaceResultReadStore(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameWorkspaceResultReadStore = api;
}(typeof window !== "undefined" ? window : globalThis, () => {
  function normalizeUserId(userId) {
    const normalized = String(userId || "").trim();
    if (!normalized) throw new TypeError("userId is required");
    return normalized;
  }

  function resultReadStorageKey(userId, taskId) {
    const normalizedUserId = normalizeUserId(userId);
    const normalizedTaskId = String(taskId || "").trim();
    if (!normalizedTaskId) throw new TypeError("taskId is required");
    return `${normalizedUserId}:${normalizedTaskId}`;
  }

  function newerResultMarker(current, candidate) {
    const currentMarker = String(current || "").trim();
    const candidateMarker = String(candidate || "").trim();
    if (!candidateMarker) return currentMarker || null;
    if (!currentMarker) return candidateMarker;
    return candidateMarker.localeCompare(currentMarker) > 0 ? candidateMarker : currentMarker;
  }

  function create({ indexedDB, databaseName = "frame-workspace-result-reads" }) {
    if (!indexedDB?.open) throw new TypeError("indexedDB is required");

    const databasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () => {
        const database = request.result;
        const store = database.objectStoreNames.contains("reads")
          ? request.transaction.objectStore("reads")
          : database.createObjectStore("reads", { keyPath: "storageKey" });
        if (!store.indexNames.contains("userId")) store.createIndex("userId", "userId", { unique: false });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Result read cursor database failed"));
    });

    async function list(userId) {
      const normalizedUserId = normalizeUserId(userId);
      const database = await databasePromise;
      return new Promise((resolve, reject) => {
        const transaction = database.transaction("reads", "readonly");
        const request = transaction.objectStore("reads").index("userId").getAll(normalizedUserId);
        let records = [];
        request.onsuccess = () => {
          records = (request.result || []).map(({ userId: ownerId, taskId, resultUpdatedAt }) => ({
            userId: ownerId,
            taskId,
            resultUpdatedAt
          }));
        };
        request.onerror = () => reject(request.error || new Error("Result read cursor list failed"));
        transaction.oncomplete = () => resolve(records);
        transaction.onerror = () => reject(transaction.error || new Error("Result read cursor list failed"));
        transaction.onabort = () => reject(transaction.error || new Error("Result read cursor list aborted"));
      });
    }

    async function markSeen(userId, taskId, resultUpdatedAt) {
      const normalizedUserId = normalizeUserId(userId);
      const normalizedTaskId = String(taskId || "").trim();
      const storageKey = resultReadStorageKey(normalizedUserId, normalizedTaskId);
      const marker = String(resultUpdatedAt || "").trim();
      if (!marker) throw new TypeError("resultUpdatedAt is required");
      const database = await databasePromise;
      return new Promise((resolve, reject) => {
        const transaction = database.transaction("reads", "readwrite");
        const store = transaction.objectStore("reads");
        const request = store.get(storageKey);
        let saved;
        request.onsuccess = () => {
          const current = request.result;
          const nextMarker = newerResultMarker(current?.resultUpdatedAt, resultUpdatedAt);
          saved = { storageKey, userId: normalizedUserId, taskId: normalizedTaskId, resultUpdatedAt: nextMarker };
          if (!current || current.resultUpdatedAt !== nextMarker) store.put(saved);
        };
        request.onerror = () => reject(request.error || new Error("Result read cursor lookup failed"));
        transaction.oncomplete = () => resolve(saved);
        transaction.onerror = () => reject(transaction.error || new Error("Result read cursor save failed"));
        transaction.onabort = () => reject(transaction.error || new Error("Result read cursor save aborted"));
      });
    }

    return { list, markSeen };
  }

  return { create, newerResultMarker, resultReadStorageKey };
}));
