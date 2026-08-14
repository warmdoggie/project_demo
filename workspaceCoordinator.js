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
    currentUserId
  }) {
    let activeRef = null;
    let activeAbort = null;
    let activeToken = 0;
    let disposed = false;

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
      const previousRef = activeRef;
      activeRef = null;
      if (previousRef) await saveActiveView(previousRef);
      if (disposed || token !== activeToken) return;

      activeAbort?.abort();
      const controller = new AbortController();
      activeAbort = controller;
      let workspace;
      try {
        workspace = await loadWorkspace(nextRef, controller);
      } catch (error) {
        if (disposed || token !== activeToken || controller.signal.aborted || error?.name === "AbortError") return;
        throw error;
      }
      if (disposed || token !== activeToken || controller.signal.aborted) return;
      activeRef = nextRef;
      await renderWorkspace(workspace, { workspaceRef: nextRef, token, signal: controller.signal });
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
      const previousRef = activeRef;
      if (previousRef) await saveActiveView(previousRef);
      if (disposed || token !== activeToken) return;
      activeAbort?.abort();
      activeAbort = null;
      activeRef = null;
    }

    async function createDraft(workflowType) {
      const draft = draftModel.createDraft({ userId: currentUserId, workflowType });
      await draftStore.put(currentUserId, draft);
      await activate({ source: "local-draft", id: draft.id });
      return draft;
    }

    async function promoteDraft(localDraftId, taskId) {
      try {
        const task = await loadServerTask(taskId, { signal: new AbortController().signal });
        if (!task) throw new Error(`Server task ${taskId} was not found`);
        await draftStore.delete(currentUserId, localDraftId);
        return task;
      } catch (error) {
        const draft = await draftStore.get(currentUserId, localDraftId);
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
