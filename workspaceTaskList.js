(function exposeWorkspaceTaskList(root, factory) {
  const resultReadStoreApi = root?.FrameWorkspaceResultReadStore
    || (typeof require === "function" ? require("./workspaceResultReadStore") : null);
  const api = factory(resultReadStoreApi, root?.indexedDB);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameWorkspaceTaskList = api;
}(typeof window !== "undefined" ? window : globalThis, (resultReadStoreApi, browserIndexedDB) => {
  const LOCAL_STATES = { draft: "draft", uploading: "submitting", creating: "submitting", queued: "queued", save_failed: "failed" };
  const STATUS_LABELS = {
    partial_completed: "部分完成", draft: "草稿", submitting: "提交中", queued: "排队中",
    generating: "生成中", waiting_review: "待确认", partial_failed: "部分失败", failed: "失败",
    partial_cancelled: "部分完成后暂停", cancelled: "已暂停", completed: "已完成"
  };
  const GROUPED_WORKFLOWS = Object.freeze(["suite", "single", "single_conversation", "sku_image"]);
  const SUMMARY_ACTIVE_STATES = new Set(["submitting", "queued", "generating", "partial_completed"]);
  const DEFAULT_TITLES = { suite: "未命名套图", single: "未命名单图", single_conversation: "未命名对话式单图", sku_image: "未命名 SKU 图" };
  const GROUP_LABELS = { suite: "套图任务", single: "单图任务", single_conversation: "对话式单图任务", sku_image: "SKU 图任务" };
  const SINGLE_STAGE_LABELS = {
    running: "生成中",
    submitting: "正在提交 APIMart",
    polling: "已提交 APIMart，正在生成",
    waiting_recovery: "APIMart 查询中断，正在恢复",
    saving: "正在保存图片",
    verifying: "正在完成图片"
  };

  function taskStatusCopy(entry) {
    if (["single", "single_conversation"].includes(entry.workflowType) && ["generating", "partial_completed"].includes(entry.state) && entry.activeStage) {
      return SINGLE_STAGE_LABELS[entry.activeStage] || `${STATUS_LABELS[entry.state]} ${entry.progress}%`;
    }
    return ["generating", "partial_completed"].includes(entry.state)
      ? `${STATUS_LABELS[entry.state]} ${entry.progress}%` : (STATUS_LABELS[entry.state] || entry.state);
  }

  function mergeWorkspaceEntries({ drafts = [], tasks = [], unreadTaskIds = new Set() }) {
    const localEntries = drafts.map((draft) => ({
      id: draft.id, source: "local-draft", title: draft.title || DEFAULT_TITLES[draft.workflowType],
      workflowType: draft.workflowType, updatedAt: draft.updatedAt, state: LOCAL_STATES[draft.status] || "draft",
      progress: 0, unread: false
    }));
    const serverEntries = tasks.map((task) => ({
      id: task.id, source: "server-task", title: task.title || DEFAULT_TITLES[task.workflowType],
      workflowType: task.workflowType, ownerUserId: task.ownerUserId, updatedAt: task.updatedAt,
      resultUpdatedAt: task.resultUpdatedAt,
      state: task.state, progress: Number(task.progress || 0), activeStage: task.activeStage,
      unread: unreadTaskIds.has(task.id)
    }));
    return [...localEntries, ...serverEntries]
      .sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
  }

  function groupWorkspaceEntries(entries = []) {
    const grouped = Object.fromEntries(GROUPED_WORKFLOWS.map((workflowType) => [workflowType, {
      workflowType, count: 0, latest: null, entries: []
    }]));
    entries.forEach((entry) => { if (grouped[entry.workflowType]) grouped[entry.workflowType].entries.push(entry); });
    GROUPED_WORKFLOWS.forEach((workflowType) => {
      const group = grouped[workflowType];
      group.entries.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""))
        || String(a.id || "").localeCompare(String(b.id || "")));
      group.count = group.entries.length;
      group.latest = group.entries[0] || null;
    });
    return grouped;
  }

  function visibleGroupEntries(group, showAll) {
    if (!group) return [];
    return showAll ? group.entries : [group.latest].filter(Boolean);
  }

  function taskHasUnreadResult(task, seenMarker, activeRef) {
    if (!task?.resultUpdatedAt) return false;
    if (activeRef?.source === "server-task" && activeRef.id === task.id) return false;
    return String(task.resultUpdatedAt).localeCompare(String(seenMarker || "")) > 0;
  }

  function createLatestRefreshController({ load, apply }) {
    let requestedVersion = 0;
    let running = null;
    async function drain() {
      while (true) {
        const version = requestedVersion;
        const value = await load();
        if (version === requestedVersion) {
          await apply(value);
          if (version === requestedVersion) return;
        }
      }
    }
    function refresh() {
      requestedVersion += 1;
      if (!running) running = drain().finally(() => { running = null; });
      return running;
    }
    return { refresh };
  }

  async function deleteWorkspaceEntry({ remove, commit = async () => {}, discard = async () => {}, onDeleted, refresh }) {
    await remove();
    await discard();
    await commit();
    let syncError = null;
    try {
      await onDeleted();
    } catch (error) {
      syncError = error;
    }
    try {
      await refresh();
    } catch (error) {
      syncError ||= error;
    }
    return { deleted: true, syncError };
  }

  function mountWorkspaceTaskList({
    root: rootElement, fetchSummaries, draftStore, coordinator, userId, intervalMs = 3000, idleIntervalMs = 30000,
    resultReadStore = resultReadStoreApi?.create({ indexedDB: browserIndexedDB }),
    getActiveWorkspaceRef = () => null, getActiveWorkflowType = () => null,
    createWorkflow = () => {}, removeServerTaskFromSidebar = async () => {}, canDeleteServerTask = () => true,
    onDeleted = () => {},
    onActivationError = (error) => console.error("Generation workspace activation failed", error),
    onResultReadError = (error) => console.error("Generation result read storage failed", error),
    setTimer = setTimeout,
    clearTimer = clearTimeout,
    documentRef = typeof document === "undefined" ? null : document
  }) {
    const groupElements = new Map(GROUPED_WORKFLOWS.map((workflowType) => [
      workflowType, rootElement.querySelector(`[data-generation-task-group="${workflowType}"]`)
    ]));
    const hasGroupMarkup = [...groupElements.values()].every((element) => element?.classList && element?.querySelector);
    const legacyListElement = hasGroupMarkup
      ? null : (rootElement.querySelector("[data-generation-task-list]") || rootElement);
    const dialog = documentRef?.querySelector?.("#generationTaskDeleteDialog") || rootElement.querySelector?.("#generationTaskDeleteDialog");
    const expanded = new Map();
    const showAll = new Map();
    let initializedExpansion = false;
    let lastGroups = groupWorkspaceEntries();
    let pendingDelete = null;
    let deletingAll = false;
    let deleteRequestVersion = 0;
    const pendingServerRemovals = new Set();
    let activatingKey = null;
    let timer = null;
    let started = false;
    let disposed = false;
    let hasActiveServerTasks = true;

    function renderEntry(entry) {
      const article = documentRef.createElement("article");
      const entryKey = `${entry.source}:${entry.id}`;
      const activeRef = getActiveWorkspaceRef();
      const isActivating = activatingKey === entryKey;
      const isActive = isActivating || (!activatingKey && activeRef?.source === entry.source && activeRef.id === entry.id);
      article.className = `generation-task-entry${isActive ? " is-active" : ""}${isActivating ? " is-activating" : ""}`;
      article.dataset.workspaceSource = entry.source;
      article.dataset.workspaceId = entry.id;
      article.dataset.workflowType = entry.workflowType;
      article.dataset.state = entry.state;
      if (entry.resultUpdatedAt) article.dataset.resultUpdatedAt = entry.resultUpdatedAt;
      const open = documentRef.createElement("button");
      open.type = "button";
      open.className = "generation-task-entry-copy";
      open.dataset.openWorkspace = "";
      if (isActive) open.setAttribute("aria-current", "true");
      if (isActivating) open.setAttribute("aria-busy", "true");
      const title = documentRef.createElement("strong");
      title.textContent = entry.title;
      const status = documentRef.createElement("small");
      status.textContent = taskStatusCopy(entry);
      open.append(title, status);
      if (entry.unread) {
        const unread = documentRef.createElement("i");
        unread.className = "generation-task-unread";
        unread.setAttribute("aria-label", "有新结果");
        open.append(unread);
      }
      article.append(open);
      if (entry.source === "local-draft" || canDeleteServerTask(entry)) {
        const remove = documentRef.createElement("button");
        remove.type = "button";
        remove.className = "generation-task-delete";
        remove.dataset.deleteWorkspace = "";
        remove.setAttribute("aria-label", `删除${entry.title}`);
        remove.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5"></path></svg>';
        article.append(remove);
      }
      return article;
    }

    function render(groups) {
      lastGroups = groups;
      if (legacyListElement) {
        legacyListElement.replaceChildren(...Object.values(groups).flatMap((group) => group.entries).map(renderEntry));
        return;
      }
      GROUPED_WORKFLOWS.forEach((workflowType) => {
        const root = groupElements.get(workflowType);
        if (!root) return;
        const group = groups[workflowType];
        const isExpanded = expanded.get(workflowType) === true;
        const isShowAll = showAll.get(workflowType) === true;
        root.classList.toggle("expanded", isExpanded);
        root.classList.toggle("show-all", isShowAll);
        const panel = root.querySelector(".generation-task-group-panel");
        panel.hidden = !isExpanded;
        const count = root.querySelector("[data-task-group-count]");
        count.textContent = String(group.count);
        count.hidden = group.count === 0;
        const list = root.querySelector("[data-task-group-list]");
        list.replaceChildren(...visibleGroupEntries(group, isShowAll).map(renderEntry));
        const all = root.querySelector("[data-task-group-all]");
        all.hidden = group.count <= 1;
        all.textContent = isShowAll ? "收起，仅显示最近任务" : `查看全部 ${group.count} 个任务`;
        const deleteAll = root.querySelector("[data-task-group-delete-all]");
        if (deleteAll) deleteAll.disabled = deletingAll || !deletableGroupEntries(workflowType).length;
      });
    }

    async function listResultReads() {
      try {
        return { records: await resultReadStore.list(userId), error: null };
      } catch (error) {
        return { records: [], error };
      }
    }

    const refreshController = createLatestRefreshController({
      load: () => Promise.all([draftStore.list(userId), fetchSummaries(), listResultReads()]),
      apply: async ([drafts, response, readResult]) => {
        if (disposed) return;
        if (readResult.error) onResultReadError(readResult.error);
        const tasks = response?.tasks || [];
        hasActiveServerTasks = tasks.some((task) => SUMMARY_ACTIVE_STATES.has(task?.state));
        const active = getActiveWorkspaceRef();
        const seenMarkers = new Map(readResult.records.map((record) => [record.taskId, record.resultUpdatedAt]));
        const unreadTaskIds = new Set(tasks
          .filter((task) => taskHasUnreadResult(task, seenMarkers.get(task.id), active))
          .map((task) => task.id));
        if (!initializedExpansion) {
          const activeWorkflow = getActiveWorkflowType();
          GROUPED_WORKFLOWS.forEach((workflowType) => expanded.set(workflowType, workflowType === activeWorkflow));
          initializedExpansion = true;
        }
        const entries = mergeWorkspaceEntries({ drafts, tasks, unreadTaskIds })
          .filter((entry) => !pendingServerRemovals.has(`${entry.source}:${entry.id}`));
        render(groupWorkspaceEntries(entries));
        if (started) scheduleRefresh();
      }
    });

    function refresh() {
      if (disposed) return Promise.resolve();
      return refreshController.refresh();
    }

    function setExpanded(workflowType, value) {
      if (!GROUPED_WORKFLOWS.includes(workflowType)) return;
      initializedExpansion = true;
      if (value) GROUPED_WORKFLOWS.forEach((item) => expanded.set(item, false));
      expanded.set(workflowType, Boolean(value));
      render(lastGroups);
    }

    function setActiveWorkflow(workflowType) {
      initializedExpansion = true;
      GROUPED_WORKFLOWS.forEach((item) => expanded.set(item, item === workflowType));
      render(lastGroups);
    }

    function setShowAll(workflowType, value) {
      if (!GROUPED_WORKFLOWS.includes(workflowType)) return;
      showAll.set(workflowType, Boolean(value));
      render(lastGroups);
    }

    function stopEvent(event) { event.preventDefault?.(); event.stopPropagation?.(); }

    function deletableGroupEntries(workflowType) {
      return (lastGroups[workflowType]?.entries || []).filter((entry) => entry.source === "local-draft"
        || (entry.ownerUserId === userId && canDeleteServerTask(entry)));
    }

    function showDelete(target) {
      if (deletingAll) return;
      pendingDelete = target;
      dialog.querySelector("[data-task-delete-name]").textContent = pendingDelete.title;
      const isDraft = pendingDelete.source === "local-draft";
      dialog.querySelector("[data-task-delete-title]").textContent = isDraft ? "删除草稿？" : "暂停并从侧栏移除？";
      dialog.querySelector("[data-task-delete-message]").textContent = isDraft
        ? "此草稿尚未提交，不包含生成图片。"
        : "未开始的图片将取消；正在生成的图片可能继续完成并保留到保存历史。";
      const confirm = dialog.querySelector("[data-confirm-task-delete]");
      const cancel = dialog.querySelector("[data-cancel-task-delete]");
      confirm.textContent = isDraft ? "删除草稿" : "暂停并移除";
      confirm.disabled = false;
      cancel.disabled = false;
      dialog.querySelector("[data-task-delete-feedback]").textContent = "";
      if (!dialog.open) dialog.showModal();
    }

    function openDelete(entryElement) {
      showDelete({
        source: entryElement.dataset.workspaceSource, id: entryElement.dataset.workspaceId,
        workflowType: entryElement.dataset.workflowType,
        title: entryElement.querySelector("strong")?.textContent || "任务"
      });
    }

    function openDeleteAll(workflowType) {
      if (deletingAll || !dialog) return;
      const entries = deletableGroupEntries(workflowType);
      if (!entries.length) return;
      pendingDelete = { workflowType, entries: [...entries] };
      dialog.querySelector("[data-task-delete-title]").textContent = "删除全部任务？";
      dialog.querySelector("[data-task-delete-name]").textContent = `${GROUP_LABELS[workflowType]} · 共 ${entries.length} 个任务`;
      dialog.querySelector("[data-task-delete-message]").textContent = "将清空你在当前模块的全部任务列表（含草稿）。未开始的图片将取消；正在生成的图片可能继续完成。历史图片会保留。";
      dialog.querySelector("[data-task-delete-feedback]").textContent = "";
      const confirm = dialog.querySelector("[data-confirm-task-delete]");
      confirm.textContent = "确认全部删除";
      confirm.disabled = false;
      dialog.querySelector("[data-cancel-task-delete]").disabled = false;
      if (!dialog.open) dialog.showModal();
    }

    async function confirmDeleteAll() {
      if (deletingAll || disposed || !pendingDelete?.entries) return;
      deletingAll = true;
      const target = pendingDelete;
      const confirm = dialog.querySelector("[data-confirm-task-delete]");
      const cancel = dialog.querySelector("[data-cancel-task-delete]");
      const feedback = dialog.querySelector("[data-task-delete-feedback]");
      confirm.disabled = true;
      cancel.disabled = true;
      render(lastGroups);
      const failed = [];
      let syncError = null;
      try {
        for (const [index, entry] of target.entries.entries()) {
          if (disposed) return;
          confirm.textContent = `正在删除 ${index + 1}/${target.entries.length}…`;
          const removalKey = `${entry.source}:${entry.id}`;
          pendingServerRemovals.add(removalKey);
          try {
            const result = await deleteWorkspaceEntry({
              remove: async () => {
                try {
                  if (entry.source === "local-draft") await draftStore.delete(userId, entry.id);
                  else await removeServerTaskFromSidebar(entry.id);
                } catch (error) { if (error.status !== 404) throw error; }
              },
              discard: () => disposed ? undefined : coordinator.discard?.(entry),
              commit: async () => {
                if (disposed) return;
                const group = lastGroups[entry.workflowType];
                const entries = group.entries.filter((item) => !(item.source === entry.source && item.id === entry.id));
                render({ ...lastGroups, [entry.workflowType]: { ...group, entries, count: entries.length, latest: entries[0] || null } });
              },
              onDeleted: () => disposed ? undefined : onDeleted(entry),
              refresh: async () => {}
            });
            syncError ||= result.syncError;
          } catch (error) {
            pendingServerRemovals.delete(removalKey);
            failed.push({ entry, error });
          }
        }
        if (disposed) return;
        try { await refresh(); } catch (error) { syncError ||= error; }
        if (disposed) return;
        if (failed.length) {
          pendingDelete = { ...target, entries: failed.map(({ entry }) => entry) };
          dialog.querySelector("[data-task-delete-name]").textContent = `${GROUP_LABELS[target.workflowType]} · 剩余 ${failed.length} 个任务`;
          feedback.textContent = `已删除 ${target.entries.length - failed.length} 个，${failed.length} 个失败：${failed[0].error.message}`;
          confirm.textContent = "重试未删除的任务";
        } else if (syncError) {
          pendingDelete = null;
          feedback.textContent = `任务已删除，界面同步失败，请刷新页面：${syncError.message}`;
          confirm.textContent = "已删除";
        } else {
          pendingDelete = null;
          dialog.close();
        }
      } finally {
        deletingAll = false;
        target.entries.forEach((entry) => pendingServerRemovals.delete(`${entry.source}:${entry.id}`));
        if (!disposed) {
          confirm.disabled = !pendingDelete;
          cancel.disabled = false;
          render(lastGroups);
        }
      }
    }

    async function confirmDelete() {
      if (deletingAll) return;
      if (pendingDelete?.entries) return confirmDeleteAll();
      if (!pendingDelete) return;
      const target = pendingDelete;
      const requestVersion = ++deleteRequestVersion;
      const isServerTask = target.source === "server-task";
      const removalKey = `${target.source}:${target.id}`;
      const confirm = dialog.querySelector("[data-confirm-task-delete]");
      const cancel = dialog.querySelector("[data-cancel-task-delete]");
      const feedback = dialog.querySelector("[data-task-delete-feedback]");
      const idleLabel = confirm.textContent;
      const removedEntry = lastGroups[target.workflowType]?.entries.find((entry) => (
        entry.source === target.source && entry.id === target.id
      ));
      confirm.textContent = target.source === "local-draft" ? "正在删除…" : "正在移除…";
      confirm.disabled = true;
      cancel.disabled = true;
      if (isServerTask) {
        pendingServerRemovals.add(removalKey);
        const group = lastGroups[target.workflowType];
        if (group) {
          const entries = group.entries.filter((entry) => !(entry.source === target.source && entry.id === target.id));
          render({ ...lastGroups, [target.workflowType]: {
            ...group, entries, count: entries.length, latest: entries[0] || null
          } });
        }
        pendingDelete = null;
        dialog.close();
      }
      try {
        const result = await deleteWorkspaceEntry({
          remove: () => target.source === "local-draft"
            ? draftStore.delete(userId, target.id)
            : removeServerTaskFromSidebar(target.id),
          commit: async () => {
            if (isServerTask) {
              pendingServerRemovals.delete(removalKey);
              return;
            }
            const group = lastGroups[target.workflowType];
            if (group) {
              group.entries = group.entries.filter((entry) => !(entry.source === target.source && entry.id === target.id));
              group.count = group.entries.length;
              group.latest = group.entries[0] || null;
              render(lastGroups);
            }
            confirm.textContent = idleLabel;
            confirm.disabled = false;
            cancel.disabled = false;
            pendingDelete = null;
            dialog.close();
          },
          discard: () => coordinator.discard?.(target),
          onDeleted: () => onDeleted(target),
          refresh
        });
        if (result.syncError) console.error("Removed task list refresh failed", result.syncError);
      } catch (error) {
        let showFailure = true;
        if (isServerTask) {
          pendingServerRemovals.delete(removalKey);
          try {
            await refresh();
          } catch (refreshError) {
            console.error("Failed to refresh task list after removal failure", refreshError);
            const currentEntries = Object.values(lastGroups).flatMap((group) => group.entries);
            if (removedEntry && !currentEntries.some((entry) => entry.source === target.source && entry.id === target.id)) {
              render(groupWorkspaceEntries([...currentEntries, removedEntry]));
            }
          }
          showFailure = requestVersion === deleteRequestVersion && !pendingDelete && !dialog.open;
          if (showFailure) showDelete(target);
        }
        if (showFailure) feedback.textContent = `${target.source === "local-draft" ? "删除" : "移除"}失败：${error.message}`;
      } finally {
        if (pendingDelete === target) {
          confirm.textContent = idleLabel;
          confirm.disabled = false;
          cancel.disabled = false;
        }
      }
    }

    async function onClick(event) {
      if (event.target.closest?.("[data-task-group-delete-all]")) {
        stopEvent(event);
        openDeleteAll(event.target.closest("[data-generation-task-group]")?.dataset.generationTaskGroup);
        return;
      }
      const remove = event.target.closest?.("[data-delete-workspace]");
      if (remove) { stopEvent(event); openDelete(remove.closest(".generation-task-entry")); return; }
      if (event.target.closest?.("[data-confirm-task-delete]")) { stopEvent(event); void confirmDelete(); return; }
      if (event.target.closest?.("[data-cancel-task-delete]")) {
        if (deletingAll) stopEvent(event);
        else pendingDelete = null;
        return;
      }
      const groupRoot = event.target.closest?.("[data-generation-task-group]");
      const workflowType = groupRoot?.dataset.generationTaskGroup;
      if (event.target.closest?.("[data-task-group-all]")) { stopEvent(event); setShowAll(workflowType, !showAll.get(workflowType)); return; }
      if (event.target.closest?.("[data-task-group-new]")) {
        stopEvent(event);
        void Promise.resolve()
          .then(() => createWorkflow(workflowType))
          .catch((error) => onActivationError(error, getActiveWorkspaceRef() || { workflowType }))
          .catch(() => {});
        return;
      }
      const entry = event.target.closest?.("[data-workspace-source][data-workspace-id]");
      if (entry) {
        stopEvent(event);
        const clickedResultMarker = entry.dataset.resultUpdatedAt;
        const workspaceRef = {
          source: entry.dataset.workspaceSource,
          id: entry.dataset.workspaceId,
          workflowType: entry.dataset.workflowType
        };
        const activationKey = `${workspaceRef.source}:${workspaceRef.id}`;
        activatingKey = activationKey;
        render(lastGroups);
        const finishActivation = () => {
          if (activatingKey !== activationKey) return;
          activatingKey = null;
          render(lastGroups);
        };
        let workspace;
        try {
          workspace = await coordinator.activate(workspaceRef);
        } catch (error) {
          finishActivation();
          try {
            await onActivationError(error, workspaceRef);
          } catch {
            // Preserve the activation failure and contain reporter failures.
          }
          return;
        }
        if (!workspace) {
          finishActivation();
          try {
            await onActivationError(new Error(`Workspace ${entry.dataset.workspaceId} could not be activated`), workspaceRef);
          } catch {
            // Contain reporter failures from click-created promises.
          }
          return;
        }
        finishActivation();
        if (entry.dataset.workspaceSource !== "server-task") return;
        if (clickedResultMarker) {
          try {
            await resultReadStore.markSeen(userId, entry.dataset.workspaceId, clickedResultMarker);
          } catch (error) {
            onResultReadError(error);
            return;
          }
          await refresh();
        }
        return;
      }
      if (event.target.closest?.("[data-task-workflow]")) setExpanded(workflowType, !expanded.get(workflowType));
    }

    function clearScheduledRefresh() {
      if (timer === null) return;
      clearTimer(timer);
      timer = null;
    }

    function scheduleRefresh() {
      clearScheduledRefresh();
      if (disposed || !started || documentRef?.visibilityState === "hidden") return;
      timer = setTimer(() => {
        timer = null;
        return refresh().catch(() => undefined).finally(scheduleRefresh);
      }, hasActiveServerTasks ? intervalMs : idleIntervalMs);
    }

    function onVisibilityChange() {
      if (documentRef?.visibilityState === "hidden") {
        clearScheduledRefresh();
        return;
      }
      void refresh().catch(() => undefined).finally(scheduleRefresh);
    }

    function onDialogCancel(event) {
      if (deletingAll) event.preventDefault();
      else pendingDelete = null;
    }

    function start() {
      if (disposed || started) return;
      started = true;
      rootElement.addEventListener("click", onClick);
      dialog?.addEventListener?.("click", onClick);
      dialog?.addEventListener?.("cancel", onDialogCancel);
      documentRef?.addEventListener?.("visibilitychange", onVisibilityChange);
      if (documentRef?.visibilityState !== "hidden") {
        void refresh().catch(() => undefined).finally(scheduleRefresh);
      }
    }
    function dispose() {
      disposed = true;
      started = false;
      if (pendingDelete) {
        pendingDelete = null;
        if (dialog?.open) dialog.close();
      }
      clearScheduledRefresh();
      rootElement.removeEventListener("click", onClick);
      dialog?.removeEventListener?.("click", onClick);
      dialog?.removeEventListener?.("cancel", onDialogCancel);
      documentRef?.removeEventListener?.("visibilitychange", onVisibilityChange);
      render(groupWorkspaceEntries());
    }
    return { dispose, refresh, setActiveWorkflow, setExpanded, setShowAll, start };
  }

  return {
    createLatestRefreshController,
    deleteWorkspaceEntry,
    groupWorkspaceEntries,
    mergeWorkspaceEntries,
    mountWorkspaceTaskList,
    taskStatusCopy,
    taskHasUnreadResult,
    visibleGroupEntries,
    STATUS_LABELS
  };
}));
