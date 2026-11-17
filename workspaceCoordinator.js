(function exposeWorkspaceCoordinator(root, factory) {
  const draftModel = root?.FrameWorkspaceDraftModel
    || (typeof require === "function" ? require("./workspaceDraftModel") : null);
  const api = factory(draftModel);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameWorkspaceCoordinator = api;
}(typeof window !== "undefined" ? window : globalThis, (draftModel) => {
  const SOURCES = new Set(["local-draft", "server-task"]);
  const WORKFLOW_TYPES = new Set(["suite", "single", "single_conversation", "sku_image", "precision"]);

  function isEmptyConversationDraft(draft) {
    if (draft?.workflowType !== "single_conversation" || draft.status !== "draft"
      || draft.serverTaskId || draft.submissionError) return false;
    const title = String(draft.title || "").trim();
    if (title && title !== "未命名对话式单图") return false;
    const form = draft.formState || {};
    const state = form.conversationState || {};
    return ![form.promptText, form.prompt].some((value) => String(value || "").trim())
      && !draft.selectedAssets?.length && !draft.attachments?.length
      && !state.fixedFiles?.length && !state.fixedAssets?.length && !state.turns?.length
      && !state.task && !state.latestVersion && !state.latestAsset && !state.selectedVersionId
      && !state.editRegion && !state.error && (!state.phase || state.phase === "idle");
  }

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
    let activationAttempt = null;
    let disposed = false;
    let disposePromise = null;
    let pendingActiveSave = null;
    let pendingActiveSaveRef = null;
    const draftMutationTails = new Map();
    const draftFailureStates = new Map();
    let conversationDraftCreation = Promise.resolve();

    function serializeDraftMutation(localDraftId, operation) {
      const previous = draftMutationTails.get(localDraftId) || Promise.resolve();
      const promise = previous.catch(() => {}).then(operation);
      draftMutationTails.set(localDraftId, promise);
      const clear = () => {
        if (draftMutationTails.get(localDraftId) === promise) draftMutationTails.delete(localDraftId);
      };
      promise.then(clear, clear);
      return promise;
    }

    async function writeDraftFailure(localDraftId, failure) {
      const draft = await draftStore.get(currentUserId, localDraftId);
      if (!draft) return;
      await draftStore.put(currentUserId, {
        ...draft,
        status: "save_failed",
        serverTaskId: failure.taskId,
        updatedAt: new Date().toISOString(),
        submissionError: { message: String(failure.error?.message || failure.error) }
      });
    }

    function updateDraft(localDraftId, changes) {
      if (disposed) return Promise.resolve(null);
      return serializeDraftMutation(localDraftId, async () => {
        const draft = await draftStore.get(currentUserId, localDraftId);
        if (!draft) return null;
        const updated = { ...draft, ...changes, updatedAt: new Date().toISOString() };
        await draftStore.put(currentUserId, updated);
        return updated;
      });
    }

    function activeSave() {
      if (pendingActiveSave) return { ref: pendingActiveSaveRef, promise: pendingActiveSave };
      if (!activeRef) return null;
      const ref = activeRef;
      activeRef = null;
      pendingActiveSaveRef = ref;
      const failureState = ref.source === "local-draft" ? draftFailureStates.get(ref.id) : null;
      const promise = Promise.resolve().then(() => {
        if (ref.source !== "local-draft") return saveActiveView(ref);
        return serializeDraftMutation(ref.id, async () => {
          let saveError = null;
          try {
            await saveActiveView(ref);
          } catch (error) {
            saveError = error;
          }
          if (failureState?.error) await writeDraftFailure(ref.id, failureState);
          if (saveError) throw saveError;
        });
      });
      if (failureState) failureState.writers.add(promise);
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

    async function reportActivationFailure(error, workspaceRef) {
      try {
        return await onActivationError(error, workspaceRef);
      } catch {
        // Reporting is secondary; callers must receive the original activation failure.
        return null;
      }
    }

    async function activate(workspaceRef, { propagateSupersededSaveError = false, signal } = {}) {
      if (disposed || signal?.aborted) return;
      const nextRef = normalizeRef(workspaceRef);
      const token = ++activeToken;
      const attempt = { token, ref: nextRef };
      const previousRef = activeRef;
      activationAttempt = attempt;
      try {
        const save = activeSave();
        if (save) {
          try {
            await save.promise;
          } catch (error) {
            if (disposed || token !== activeToken) {
              if (!disposed && propagateSupersededSaveError) throw error;
              return;
            }
            activeRef = save.ref;
            await reportActivationFailure(error, save.ref);
            throw error;
          }
        }
        if (disposed || token !== activeToken || signal?.aborted) return;
        activeAbort?.abort();
        const controller = new AbortController();
        signal?.addEventListener("abort", () => controller.abort(), { once: true, signal: controller.signal });
        activeAbort = controller;
        let workspace;
        try {
          await prepareWorkspace(nextRef, { token, signal: controller.signal });
          if (disposed || token !== activeToken || controller.signal.aborted) return;
          workspace = await loadWorkspace(nextRef, controller);
        } catch (error) {
          if (disposed || token !== activeToken || controller.signal.aborted || error?.name === "AbortError") return;
          const failure = await reportActivationFailure(error, nextRef);
          const retainPrevious = failure?.retainPreviousAttachment !== false;
          if (!disposed && token === activeToken) activeRef = retainPrevious ? (save?.ref || previousRef) : null;
          throw error;
        }
        if (disposed || token !== activeToken || controller.signal.aborted) return;
        activeRef = nextRef;
        try {
          await renderWorkspace(workspace, {
            workspaceRef: nextRef,
            token,
            signal: controller.signal,
            isCurrent: () => !disposed && token === activeToken && !controller.signal.aborted
          });
        } catch (error) {
          if (disposed || token !== activeToken || controller.signal.aborted || error?.name === "AbortError") return;
          const failure = await reportActivationFailure(error, nextRef);
          const retainPrevious = failure?.retainPreviousAttachment !== false;
          if (!disposed && token === activeToken) activeRef = retainPrevious ? (save?.ref || previousRef) : null;
          throw error;
        }
        return workspace;
      } finally {
        if (activationAttempt === attempt) activationAttempt = null;
      }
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
      await renderWorkspace(workspace, {
        workspaceRef,
        token,
        signal: controller.signal,
        isCurrent: () => !disposed && token === activeToken && !controller.signal.aborted
      });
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
          await reportActivationFailure(error, save.ref);
          throw error;
        }
      }
      if (disposed || token !== activeToken) return;
      activeAbort?.abort();
      activeAbort = null;
      activeRef = null;
    }

    function createDraft(workflowType, initialState = {}, { signal } = {}) {
      if (workflowType !== "single_conversation") return createNewDraft(workflowType, initialState);
      const pending = conversationDraftCreation.catch(() => {}).then(() => createConversationDraft(initialState, signal));
      if (signal) {
        let onAbort;
        const cancelled = new Promise((resolve) => {
          onAbort = () => resolve(null);
          if (signal.aborted) onAbort();
          else signal.addEventListener("abort", onAbort, { once: true });
        });
        conversationDraftCreation = Promise.race([pending, cancelled])
          .finally(() => signal.removeEventListener("abort", onAbort));
        return conversationDraftCreation;
      }
      conversationDraftCreation = pending;
      return pending;
    }

    async function createConversationDraft(initialState, signal) {
      if (disposed || signal?.aborted) return null;
      const previousRef = activeRef;
      const token = activeToken + 1;
      await deactivate();
      if (disposed || activeToken !== token || signal?.aborted) return null;
      const drafts = await draftStore.list(currentUserId);
      if (disposed || activeToken !== token || signal?.aborted) return null;
      const emptyDrafts = drafts.filter(isEmptyConversationDraft).sort((a, b) =>
        Number(b.id === previousRef?.id) - Number(a.id === previousRef?.id)
        || String(b.updatedAt).localeCompare(String(a.updatedAt)));
      const reusable = emptyDrafts[0];
      for (const duplicate of emptyDrafts.slice(1)) {
        await serializeDraftMutation(duplicate.id, async () => {
          const current = await draftStore.get(currentUserId, duplicate.id);
          if (!disposed && activeToken === token && !signal?.aborted && isEmptyConversationDraft(current)) {
            await draftStore.delete(currentUserId, duplicate.id);
          }
        });
      }
      if (disposed || activeToken !== token || signal?.aborted) return null;
      if (!reusable) return createNewDraft("single_conversation", initialState, { signal });
      const draft = Object.keys(initialState).length ? await updateDraft(reusable.id, {
        title: initialState.title || "",
        formState: initialState.formState || {},
        selectedAssets: initialState.selectedAssets || [],
        attachments: initialState.attachments || []
      }) : reusable;
      if (signal?.aborted) return null;
      await activate({ source: "local-draft", id: draft.id, workflowType: "single_conversation" }, { signal });
      return draft;
    }

    async function createNewDraft(workflowType, initialState = {}, { signal } = {}) {
      const draft = {
        ...draftModel.createDraft({ userId: currentUserId, workflowType }),
        title: initialState.title || "",
        formState: initialState.formState || {},
        selectedAssets: initialState.selectedAssets || [],
        attachments: initialState.attachments || []
      };
      await draftStore.put(currentUserId, draft);
      async function removeIfInactive() {
        const save = pendingSaveForDraft(draft.id);
        if (save) await Promise.allSettled([save]);
        if (activeRef?.source === "local-draft" && activeRef.id === draft.id) return;
        await serializeDraftMutation(draft.id, () => draftStore.delete(currentUserId, draft.id));
      }
      try {
        await activate(
          { source: "local-draft", id: draft.id, workflowType },
          { propagateSupersededSaveError: true, signal }
        );
      } catch (error) {
        await removeIfInactive();
        throw error;
      }
      await removeIfInactive();
      return draft;
    }

    function pendingSaveForDraft(localDraftId) {
      return pendingActiveSave
        && pendingActiveSaveRef?.source === "local-draft"
        && pendingActiveSaveRef.id === localDraftId
        ? pendingActiveSave
        : null;
    }

    async function discard(workspaceRef) {
      if (disposed) return false;
      const targetRef = normalizeRef(workspaceRef);
      const matches = (ref) => ref?.source === targetRef.source && ref?.id === targetRef.id;
      function invalidateMatchingTarget() {
        const matched = matches(activeRef) || matches(activationAttempt?.ref);
        if (!matched) return false;
        activeToken += 1;
        activeAbort?.abort();
        activeAbort = null;
        if (matches(activeRef)) activeRef = null;
        if (matches(activationAttempt?.ref)) activationAttempt = null;
        return true;
      }
      let invalidatesCurrent = invalidateMatchingTarget();
      const pendingSave = matches(pendingActiveSaveRef) ? pendingActiveSave : null;
      if (pendingSave) {
        await Promise.allSettled([pendingSave]);
        invalidatesCurrent = invalidateMatchingTarget() || invalidatesCurrent;
      }
      if (targetRef.source === "local-draft") {
        await serializeDraftMutation(targetRef.id, () => draftStore.delete(currentUserId, targetRef.id));
      }
      return invalidatesCurrent || Boolean(pendingSave);
    }

    async function promoteDraft(localDraftId, taskId, taskDetail = null) {
      const initialSave = pendingSaveForDraft(localDraftId);
      let deletionSave = null;
      const failureState = { error: null, taskId, writers: new Set() };
      draftFailureStates.set(localDraftId, failureState);
      try {
        const task = taskDetail || await loadServerTask(taskId, { signal: new AbortController().signal });
        if (!task) throw new Error(`Server task ${taskId} was not found`);
        if (initialSave) await initialSave;
        deletionSave = pendingSaveForDraft(localDraftId);
        if (deletionSave && deletionSave !== initialSave) await deletionSave;
        await serializeDraftMutation(localDraftId, () => draftStore.delete(currentUserId, localDraftId));
        if (activeRef?.source === "local-draft" && activeRef.id === localDraftId) {
          activeRef = normalizeRef({
            source: "server-task",
            id: taskId,
            workflowType: task?.task?.workflowType || task?.workflowType || activeRef.workflowType
          });
        }
        if (draftFailureStates.get(localDraftId) === failureState) draftFailureStates.delete(localDraftId);
        return task;
      } catch (error) {
        failureState.error = error;
        try {
          await serializeDraftMutation(localDraftId, () => writeDraftFailure(localDraftId, failureState));
        } catch {
          // Preserve the promotion error while registered writers retry the failure state.
        } finally {
          if (draftFailureStates.get(localDraftId) === failureState) draftFailureStates.delete(localDraftId);
        }
        await Promise.allSettled([...failureState.writers]);
        throw error;
      }
    }

    function dispose() {
      if (disposePromise) return disposePromise;
      const save = activeSave();
      disposed = true;
      activeToken += 1;
      activeAbort?.abort();
      activeAbort = null;
      activeRef = null;
      activationAttempt = null;
      disposePromise = (async () => {
        if (save) await Promise.allSettled([save.promise]);
        await Promise.allSettled([...draftMutationTails.values()]);
      })();
      return disposePromise;
    }

    return {
      createDraft, activate, deactivate, discard, refreshActive, updateDraft,
      getActiveRef: () => activeRef, getActivatingRef: () => activationAttempt?.ref || null,
      promoteDraft, markQueued: promoteDraft, dispose
    };
  }

  function bindWorkspaceCreationFallback({
    root,
    getTaskList,
    onUnavailable
  }) {
    root?.addEventListener?.("click", (event) => {
      const createButton = event.target.closest?.("[data-task-group-new]");
      if (!createButton || getTaskList()) return;
      event.preventDefault?.();
      event.stopImmediatePropagation?.();
      const group = createButton.closest?.("[data-generation-task-group]");
      onUnavailable?.(group?.dataset.generationTaskGroup);
    });
  }

  return { bindWorkspaceCreationFallback, createWorkspaceCoordinator };
}));
