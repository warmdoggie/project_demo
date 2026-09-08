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
      clear() {
        selectedIds.clear();
      },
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

  function filterRecords(records, { workflow = "all", adoption = "all" } = {}) {
    return (Array.isArray(records) ? records : []).filter((record) => {
      const workflowMatch = workflow === "all" || record.mode === workflow;
      const adoptionMatch = adoption === "all"
        || (record.adoptionEligible === true
          && (adoption === "adopted" ? record.hasEverBeenAdopted === true : record.hasEverBeenAdopted !== true));
      return workflowMatch && adoptionMatch;
    });
  }

  function adoptableSelectedRecords(records, selectedIds, canMutate) {
    const selected = selectedIds instanceof Set ? selectedIds : new Set(selectedIds || []);
    return (Array.isArray(records) ? records : []).filter((record) => (
      selected.has(record.id)
      && record.adoptionEligible === true
      && record.hasEverBeenAdopted !== true
      && canMutate(record)
    ));
  }

  function createBatchAdoptionController(options) {
    let latestGeneration = 0;
    let busyGeneration = null;

    function candidates() {
      return adoptableSelectedRecords(
        options.getRecords(),
        options.getSelectedIds(),
        options.canMutate
      );
    }

    function isCurrent(request) {
      return request.generation === latestGeneration
        && request.identityKey === options.getIdentityKey()
        && request.contextKey === options.getContextKey();
    }

    function invalidate() {
      latestGeneration += 1;
      busyGeneration = null;
    }

    function isBusy() {
      return busyGeneration !== null;
    }

    async function adopt() {
      if (isBusy()) return { status: "busy", count: 0 };
      const targets = candidates();
      if (!targets.length) return { status: "empty", count: 0 };
      const request = {
        generation: ++latestGeneration,
        identityKey: options.getIdentityKey(),
        contextKey: options.getContextKey()
      };
      busyGeneration = request.generation;

      try {
        await options.submitVersionIds(targets.map((record) => record.versionId));
        if (!isCurrent(request)) return { status: "stale", count: 0 };
        targets.forEach((record) => options.removeSelected(record.id));
        return { status: "succeeded", count: targets.length, ids: targets.map((record) => record.id) };
      } catch (error) {
        if (!isCurrent(request)) return { status: "stale", count: 0 };
        return { status: "failed", count: 0, error };
      } finally {
        if (busyGeneration === request.generation) busyGeneration = null;
      }
    }

    return { adopt, candidates, invalidate, isBusy };
  }

  function createBatchDeletionController(options) {
    let latestGeneration = 0;
    let busyGeneration = null;

    function candidates() {
      const selectedIds = options.getSelectedIds();
      return options.getRecords().filter((record) => (
        selectedIds.has(record.id)
        && Boolean(record.versionId)
        && !record.hasEverBeenAdopted
        && options.canMutate(record)
      ));
    }

    function isCurrent(request) {
      return request.generation === latestGeneration
        && request.identityKey === options.getIdentityKey()
        && request.contextKey === options.getContextKey();
    }

    function invalidate() {
      latestGeneration += 1;
      busyGeneration = null;
    }

    function isBusy() {
      return busyGeneration !== null;
    }

    function submissionIds(targets = candidates()) {
      return [...new Set(targets.flatMap((record) => (
        record.status === "deletion_pending" && Array.isArray(record.deletionBatchVersionIds)
          ? record.deletionBatchVersionIds
          : [record.versionId]
      )))];
    }

    async function remove() {
      if (isBusy()) return { status: "busy", count: 0 };
      const targets = candidates();
      if (!targets.length) return { status: "empty", count: 0 };
      const request = {
        generation: ++latestGeneration,
        identityKey: options.getIdentityKey(),
        contextKey: options.getContextKey()
      };
      busyGeneration = request.generation;

      try {
        const versionIds = submissionIds(targets);
        const result = await options.submitVersionIds(versionIds);
        if (!isCurrent(request)) {
          return {
            status: "stale",
            count: versionIds.length,
            result,
            identityMatches: request.identityKey === options.getIdentityKey()
          };
        }
        targets.forEach((record) => options.removeSelected(record.id));
        return { status: "succeeded", count: versionIds.length, ids: targets.map((record) => record.id), result };
      } catch (error) {
        if (!isCurrent(request)) {
          return {
            status: "stale",
            count: 0,
            error,
            identityMatches: request.identityKey === options.getIdentityKey()
          };
        }
        return { status: "failed", count: 0, error };
      } finally {
        if (busyGeneration === request.generation) busyGeneration = null;
      }
    }

    return { candidates, invalidate, isBusy, remove, submissionIds };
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

  return {
    adoptableSelectedRecords,
    createBatchAdoptionController,
    createBatchDeletionController,
    createState,
    downloadSequential,
    filterRecords
  };
});
