(function installErrorEventConsoleUi(global) {
  "use strict";

  const controllerApi = global.FrameErrorEventConsole
    || (typeof require === "function" ? require("./errorEventConsole") : null);

  function mountErrorEventConsole({
    root,
    toggle,
    apiRequest,
    streamUrl = "/api/error-events/stream",
    document = global.document,
    EventSource: EventSourceCtor = global.EventSource
  }) {
    const closeButton = root.querySelector("[data-error-console-close]");
    const sourceFilter = root.querySelector("[data-error-console-source]");
    const searchInput = root.querySelector("[data-error-console-search]");
    const pauseButton = root.querySelector("[data-error-console-pause]");
    const list = root.querySelector("[data-error-console-list]");
    const status = root.querySelector("[data-error-console-status]");
    const count = root.querySelector("[data-error-console-count]");

    function eventCard(event) {
      const card = document.createElement("article");
      card.className = "error-console-event";
      card.dataset.source = event.source || "unknown";
      const heading = document.createElement("div");
      heading.className = "error-console-event-heading";
      const identity = document.createElement("strong");
      identity.textContent = `${event.source || "unknown"} · ${event.errorCode || "UNEXPECTED_ERROR"}`;
      const time = document.createElement("time");
      time.dateTime = event.createdAt || "";
      time.textContent = event.createdAt ? new Date(event.createdAt).toLocaleString("zh-CN", { hour12: false }) : "刚刚";
      heading.append(identity, time);
      const message = document.createElement("p");
      message.textContent = event.message || "未知错误";
      const correlation = document.createElement("small");
      correlation.textContent = [event.taskId && `task ${event.taskId}`, event.jobId && `job ${event.jobId}`, event.slotId && `slot ${event.slotId}`]
        .filter(Boolean).join(" · ") || event.id || "";
      card.append(heading, message, correlation);
      if (event.stackPreview) {
        const details = document.createElement("details");
        const summary = document.createElement("summary");
        const stack = document.createElement("pre");
        summary.textContent = "查看堆栈";
        stack.textContent = event.stackPreview;
        details.append(summary, stack);
        card.append(details);
      }
      return card;
    }

    const controller = controllerApi.createErrorEventConsoleController({
      async loadEvents() {
        const data = await apiRequest("/api/error-events?limit=200");
        return data.errorEvents || [];
      },
      connect(handlers) {
        const stream = new EventSourceCtor(streamUrl, { withCredentials: true });
        stream.addEventListener("open", handlers.onOpen);
        stream.addEventListener("error", handlers.onError);
        stream.addEventListener("error-event", (event) => {
          try {
            handlers.onEvent(JSON.parse(event.data));
          } catch (parseError) {
            handlers.onError(parseError);
          }
        });
        return () => stream.close();
      },
      render(state) {
        toggle.hidden = !state.available;
        toggle.setAttribute("aria-expanded", String(state.open));
        root.hidden = !state.available || !state.open;
        count.textContent = `${state.visibleEvents.length} / ${state.total}`;
        status.textContent = state.error || (state.loading ? "正在加载…" : state.connected ? "实时连接正常" : "等待连接");
        status.dataset.state = state.error ? "error" : state.connected ? "connected" : "pending";
        pauseButton.textContent = state.paused ? "继续跟随" : "暂停滚动";
        pauseButton.setAttribute("aria-pressed", String(state.paused));
        list.replaceChildren(...state.visibleEvents.map(eventCard));
        if (state.autoScroll) list.scrollTop = 0;
      }
    });

    toggle.addEventListener("click", () => controller.open());
    closeButton.addEventListener("click", () => controller.close());
    sourceFilter.addEventListener("change", () => controller.setSource(sourceFilter.value));
    searchInput.addEventListener("input", () => controller.setQuery(searchInput.value));
    pauseButton.addEventListener("click", () => controller.setPaused(pauseButton.getAttribute("aria-pressed") !== "true"));
    return controller;
  }

  const api = { mountErrorEventConsole };
  global.FrameErrorEventConsoleUi = Object.freeze(api);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
