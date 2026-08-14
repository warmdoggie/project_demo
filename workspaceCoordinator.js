(function exposeWorkspaceCoordinator(root, factory) {
  const draftModel = root?.FrameWorkspaceDraftModel
    || (typeof require === "function" ? require("./workspaceDraftModel") : null);
  const api = factory(draftModel);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameWorkspaceCoordinator = api;
}(typeof window !== "undefined" ? window : globalThis, (draftModel) => {
  const SOURCES = new Set(["local-draft", "server-task"]);
  const WORKFLOW_TYPES = new Set(["suite", "single", "sku_image", "precision"]);

  function normalizeRef(workspaceRef) {
    const source = String(workspaceRef?.source || "");
    const id = String(workspaceRef?.id || "").trim();
    if (!SOURCES.has(source) || !id) throw new TypeError("workspaceRef must identify a local draft or server task");
    const workflowType = String(workspaceRef?.workflowType || "").trim();
    return WORKFLOW_TYPES.has(workflowType) ? { source, id, workflowType } : { source, id };
  }

  function createWorkspaceCoordinator({
    draftStore,
    loadServerTask,
    saveActiveView,
    renderWorkspace,
    prepareWorkspace = async () => {},
    onActivationError = async () => {},
    currentUserId
  }) {
    let activeRef = null;
    let activeAbort = null;
    let activeToken = 0;
    let disposed = false;
    let pendingActiveSave = null;
    let pendingActiveSaveRef = null;

    function activeSave() {
      if (pendingActiveSave) return { ref: pendingActiveSaveRef, promise: pendingActiveSave };
      if (!activeRef) return null;
      const ref = activeRef;
      activeRef = null;
      pendingActiveSaveRef = ref;
      const promise = Promise.resolve().then(() => saveActiveView(ref));
      pendingActiveSave = promise;
      const clear = () => {
        if (pendingActiveSave !== promise) return;
        pendingActiveSave = null;
        pendingActiveSaveRef = null;
      };
      promise.then(clear, clear);
      return { ref, promise };
    }

    async function loadWorkspace(workspaceRef, controller) {
      if (workspaceRef.source === "local-draft") {
        const draft = await draftStore.get(currentUserId, workspaceRef.id);
        if (!draft) throw new Error(`Local draft ${workspaceRef.id} was not found`);
        return draft;
      }
      return loadServerTask(workspaceRef.id, { signal: controller.signal });
    }

    async function activate(workspaceRef) {
      if (disposed) return;
      const nextRef = normalizeRef(workspaceRef);
      const token = ++activeToken;
      const save = activeSave();
      if (save) {
        try {
          await save.promise;
        } catch (error) {
          if (disposed || token !== activeToken) return;
          activeRef = save.ref;
          await onActivationError(error, save.ref);
          throw error;
        }
      }
      if (disposed || token !== activeToken) return;

      activeAbort?.abort();
      const controller = new AbortController();
      activeAbort = controller;
      let workspace;
      try {
        await prepareWorkspace(nextRef, { token, signal: controller.signal });
        if (disposed || token !== activeToken || controller.signal.aborted) return;
        workspace = await loadWorkspace(nextRef, controller);
      } catch (error) {
        if (disposed || token !== activeToken || controller.signal.aborted || error?.name === "AbortError") return;
        await onActivationError(error, nextRef);
        throw error;
      }
      if (disposed || token !== activeToken || controller.signal.aborted) return;
      activeRef = nextRef;
      try {
        await renderWorkspace(workspace, { workspaceRef: nextRef, token, signal: controller.signal });
      } catch (error) {
        if (disposed || token !== activeToken || controller.signal.aborted || error?.name === "AbortError") return;
        await onActivationError(error, nextRef);
        throw error;
      }
      return workspace;
    }

    async function refreshActive() {
      if (disposed || !activeRef) return;
      const workspaceRef = activeRef;
      const token = ++activeToken;
      activeAbort?.abort();
      const controller = new AbortController();
      activeAbort = controller;
      let workspace;
      try {
        workspace = await loadWorkspace(workspaceRef, controller);
      } catch (error) {
        if (disposed || token !== activeToken || controller.signal.aborted || error?.name === "AbortError") return;
        throw error;
      }
      if (disposed || token !== activeToken || controller.signal.aborted) return;
      await renderWorkspace(workspace, { workspaceRef, token, signal: controller.signal });
      return workspace;
    }

    async function deactivate() {
      if (disposed) return;
      const token = ++activeToken;
      const save = activeSave();
      if (save) {
        try {
          await save.promise;
        } catch (error) {
          if (disposed || token !== activeToken) return;
          activeRef = save.ref;
          await onActivationError(error, save.ref);
          throw error;
        }
      }
      if (disposed || token !== activeToken) return;
      activeAbort?.abort();
      activeAbort = null;
      activeRef = null;
    }

    async function createDraft(workflowType) {
      const draft = draftModel.createDraft({ userId: currentUserId, workflowType });
      await draftStore.put(currentUserId, draft);
      await activate({ source: "local-draft", id: draft.id, workflowType });
      return draft;
    }

    function pendingSaveForDraft(localDraftId) {
      return pendingActiveSave
        && pendingActiveSaveRef?.source === "local-draft"
        && pendingActiveSaveRef.id === localDraftId
        ? pendingActiveSave
        : null;
    }

    async function promoteDraft(localDraftId, taskId) {
      const initialSave = pendingSaveForDraft(localDraftId);
      let deletionSave = null;
      try {
        const task = await loadServerTask(taskId, { signal: new AbortController().signal });
        if (!task) throw new Error(`Server task ${taskId} was not found`);
        if (initialSave) await initialSave;
        deletionSave = pendingSaveForDraft(localDraftId);
        if (deletionSave && deletionSave !== initialSave) await deletionSave;
        await draftStore.delete(currentUserId, localDraftId);
        return task;
      } catch (error) {
        const failureSave = pendingSaveForDraft(localDraftId);
        const relevantSaves = new Set([initialSave, deletionSave, failureSave].filter(Boolean));
        const settledSaves = new Set();
        let draft;
        while (true) {
          const save = [...relevantSaves].find((candidate) => !settledSaves.has(candidate));
          if (save) {
            settledSaves.add(save);
            try {
              await save;
            } catch {
              // Preserve the operation error while waiting out any same-draft writer.
            }
            const nextSave = pendingSaveForDraft(localDraftId);
            if (nextSave) relevantSaves.add(nextSave);
            continue;
          }
          draft = await draftStore.get(currentUserId, localDraftId);
          const saveAfterRead = pendingSaveForDraft(localDraftId);
          if (!saveAfterRead || settledSaves.has(saveAfterRead)) break;
          relevantSaves.add(saveAfterRead);
        }
        if (draft) {
          await draftStore.put(currentUserId, {
            ...draft,
            status: "save_failed",
            serverTaskId: taskId,
            updatedAt: new Date().toISOString(),
            submissionError: { message: String(error?.message || error) }
          });
        }
        throw error;
      }
    }

    function dispose() {
      disposed = true;
      activeToken += 1;
      activeAbort?.abort();
      activeAbort = null;
      activeRef = null;
    }

    return {
      createDraft, activate, deactivate, refreshActive, getActiveRef: () => activeRef,
      promoteDraft, markQueued: promoteDraft, dispose
    };
  }

  return { createWorkspaceCoordinator };
}));
