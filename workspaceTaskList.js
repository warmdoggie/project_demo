(function exposeWorkspaceTaskList(root, factory) {
  const lifecycle = root?.GenerationLifecycle
    || (typeof require === "function" ? require("./generationLifecycle") : null);
  const api = factory(lifecycle);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameWorkspaceTaskList = api;
}(typeof window !== "undefined" ? window : globalThis, (lifecycle) => {
  const LOCAL_STATES = {
    draft: "draft",
    uploading: "submitting",
    creating: "submitting",
    queued: "queued",
    save_failed: "failed"
  };
  const STATUS_LABELS = {
    partial_completed: "部分完成",
    draft: "草稿",
    submitting: "提交中",
    queued: "排队中",
    generating: "生成中",
    waiting_review: "待确认",
    partial_failed: "部分失败",
    failed: "失败",
    completed: "已完成"
  };
  const GROUPED_WORKFLOWS = Object.freeze(["suite", "single", "precision"]);

  function mergeWorkspaceEntries({ drafts = [], tasks = [], unreadTaskIds = new Set() }) {
    const localEntries = drafts.map((draft) => ({
      id: draft.id,
      source: "local-draft",
      title: draft.title || (draft.workflowType === "suite" ? "未命名套图" : "未命名单图"),
      workflowType: draft.workflowType,
      updatedAt: draft.updatedAt,
      state: LOCAL_STATES[draft.status] || "draft",
      progress: 0,
      unread: false
    }));
    const serverEntries = tasks.map((task) => ({
      id: task.id,
      source: "server-task",
      title: task.title || (task.workflowType === "suite" ? "未命名套图" : "未命名单图"),
      workflowType: task.workflowType,
      updatedAt: task.updatedAt,
      state: task.state,
      progress: Number(task.progress || 0),
      unread: unreadTaskIds.has(task.id)
    }));
    return [...localEntries, ...serverEntries]
      .sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
  }

  function groupWorkspaceEntries(entries = []) {
    const grouped = Object.fromEntries(GROUPED_WORKFLOWS.map((workflowType) => [workflowType, {
      workflowType,
      count: 0,
      latest: null,
      entries: []
    }]));
    entries.forEach((entry) => {
      if (grouped[entry.workflowType]) grouped[entry.workflowType].entries.push(entry);
    });
    GROUPED_WORKFLOWS.forEach((workflowType) => {
      const group = grouped[workflowType];
      group.entries.sort((a, b) => (
        String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""))
        || String(a.id || "").localeCompare(String(b.id || ""))
      ));
      group.count = group.entries.length;
      group.latest = group.entries[0] || null;
    });
    return grouped;
  }

  function mountWorkspaceTaskList({
    root: rootElement,
    fetchSummaries,
    draftStore,
    coordinator,
    userId,
    intervalMs = 3000,
    getActiveWorkspaceRef = () => null
  }) {
    const listElement = rootElement.querySelector("[data-generation-task-list]") || rootElement;
    const unreadTaskIds = new Set();
    const previousStates = new Map();
    let timer = null;
    let refreshing = false;
    let disposed = false;

    function render(entries) {
      const fragment = document.createDocumentFragment();
      entries.forEach((entry) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "generation-task-entry";
        button.dataset.workspaceSource = entry.source;
        button.dataset.workspaceId = entry.id;
        button.dataset.state = entry.state;

        const title = document.createElement("strong");
        title.textContent = entry.title;
        const status = document.createElement("small");
        status.textContent = ["generating", "partial_completed"].includes(entry.state)
          ? `${STATUS_LABELS[entry.state]} ${entry.progress}%`
          : (STATUS_LABELS[entry.state] || entry.state);
        button.append(title, status);
        if (entry.unread) {
          const unread = document.createElement("i");
          unread.className = "generation-task-unread";
          unread.setAttribute("aria-label", "有新结果");
          button.append(unread);
        }
        fragment.append(button);
      });
      listElement.replaceChildren(fragment);
    }

    async function refresh() {
      if (disposed || refreshing) return;
      refreshing = true;
      try {
        const [drafts, response] = await Promise.all([
          draftStore.list(userId),
          fetchSummaries()
        ]);
        if (disposed) return;
        const tasks = response?.tasks || [];
        const active = getActiveWorkspaceRef();
        tasks.forEach((task) => {
          const previous = previousStates.get(task.id);
          const transitioned = previous && !lifecycle.isTaskSummaryTerminal(previous)
            && lifecycle.isTaskSummaryTerminal(task.state);
          const isActive = active?.source === "server-task" && active.id === task.id;
          if (transitioned && !isActive) unreadTaskIds.add(task.id);
          previousStates.set(task.id, task.state);
        });
        render(mergeWorkspaceEntries({ drafts, tasks, unreadTaskIds }));
      } finally {
        refreshing = false;
      }
    }

    function onClick(event) {
      const entry = event.target.closest?.("[data-workspace-source][data-workspace-id]");
      if (!entry || !rootElement.contains(entry)) return;
      unreadTaskIds.delete(entry.dataset.workspaceId);
      coordinator.activate({ source: entry.dataset.workspaceSource, id: entry.dataset.workspaceId });
    }

    function start() {
      if (disposed || timer) return;
      rootElement.addEventListener("click", onClick);
      refresh();
      timer = setInterval(refresh, intervalMs);
    }

    function dispose() {
      disposed = true;
      if (timer) clearInterval(timer);
      timer = null;
      rootElement.removeEventListener("click", onClick);
    }

    return { start, refresh, dispose };
  }

  return { groupWorkspaceEntries, mergeWorkspaceEntries, mountWorkspaceTaskList, STATUS_LABELS };
}));
