(function expose(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.HistorySelection = api;
})(typeof window !== "undefined" ? window : globalThis, () => {
  function downloadable(record) {
    return Boolean(record?.id && String(record.imageUrl || "").trim());
  }

  function createState() {
    const selectedIds = new Set();

    return {
      selectedIds,
      reconcile(records) {
        const allowed = new Set(records.filter(downloadable).map((record) => record.id));
        for (const id of selectedIds) {
          if (!allowed.has(id)) selectedIds.delete(id);
        }
      },
      toggle(id) {
        if (selectedIds.has(id)) selectedIds.delete(id);
        else selectedIds.add(id);
      },
      toggleVisible(records) {
        const ids = records.filter(downloadable).map((record) => record.id);
        const allSelected = ids.length > 0 && ids.every((id) => selectedIds.has(id));
        ids.forEach((id) => {
          if (allSelected) selectedIds.delete(id);
          else selectedIds.add(id);
        });
      },
      remove(id) {
        selectedIds.delete(id);
      },
      snapshot() {
        return Array.from(selectedIds);
      }
    };
  }

  async function downloadSequential(records, options) {
    const succeeded = [];
    const failed = [];
    let unauthorized = false;

    for (const record of records) {
      try {
        const result = await options.fetchDownload(record);
        await options.saveBlob(result.blob, result.fileName);
        succeeded.push(record.id);
      } catch (error) {
        failed.push({ id: record.id, error });
        if (error.status === 401) {
          unauthorized = true;
          break;
        }
      }
      await options.wait(120);
    }

    return { succeeded, failed, unauthorized };
  }

  return { createState, downloadSequential };
});
