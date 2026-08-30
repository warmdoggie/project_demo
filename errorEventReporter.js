(function installErrorEventReporter(global) {
  "use strict";

  const recentlyReported = new Map();
  const duplicateWindowMs = 5000;
  let activeContext = {};

  function text(value, limit) {
    return String(value || "").trim().slice(0, limit);
  }

  function correlation() {
    const dataset = global.document?.body?.dataset || {};
    return {
      taskId: text(activeContext.taskId || dataset.taskId, 300) || undefined,
      jobId: text(activeContext.jobId || dataset.jobId, 300) || undefined,
      slotId: text(activeContext.slotId || dataset.slotId, 300) || undefined,
      upstreamTaskId: text(activeContext.upstreamTaskId || dataset.upstreamTaskId, 300) || undefined
    };
  }

  function errorEventEndpoint() {
    let storedBaseUrl = "";
    try {
      storedBaseUrl = global.localStorage?.getItem("frame-api-base-url") || "";
    } catch {
      storedBaseUrl = "";
    }
    const configuredBaseUrl = text(global.FRAME_API_BASE_URL || storedBaseUrl, 1000).replace(/\/+$/, "");
    if (configuredBaseUrl) return `${configuredBaseUrl}/api/error-events/client`;
    if (global.location?.protocol === "file:") return "http://localhost:3000/api/error-events/client";
    return "/api/error-events/client";
  }

  global.FrameErrorReporter = Object.freeze({
    setContext(context = {}) {
      activeContext = {
        taskId: text(context.taskId, 300) || undefined,
        jobId: text(context.jobId, 300) || undefined,
        slotId: text(context.slotId, 300) || undefined,
        upstreamTaskId: text(context.upstreamTaskId, 300) || undefined
      };
    },
    clearContext() {
      activeContext = {};
    }
  });

  function report(payload) {
    const normalized = {
      message: text(payload.message, 1000) || "Unknown browser error",
      stack: text(payload.stack, 4000) || undefined,
      sourceUrl: text(payload.sourceUrl, 1000) || undefined,
      line: Number(payload.line) || undefined,
      column: Number(payload.column) || undefined,
      errorCode: text(payload.errorCode, 100) || "BROWSER_ERROR",
      ...correlation(),
      metadata: { page: text(global.location?.pathname, 1000) }
    };
    const fingerprint = [normalized.message, normalized.stack, normalized.sourceUrl, normalized.line, normalized.column].join("|");
    const now = Date.now();
    if (now - Number(recentlyReported.get(fingerprint) || 0) < duplicateWindowMs) return;
    recentlyReported.set(fingerprint, now);
    if (recentlyReported.size > 100) {
      for (const [key, timestamp] of recentlyReported) {
        if (now - timestamp >= duplicateWindowMs) recentlyReported.delete(key);
      }
    }
    void global.fetch(errorEventEndpoint(), {
      method: "POST",
      credentials: "include",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(normalized)
    }).catch(() => undefined);
  }

  global.addEventListener("error", (event) => {
    report({
      message: event.message || "Browser resource failed to load",
      stack: event.error?.stack,
      sourceUrl: event.filename || event.target?.src || event.target?.href,
      line: event.lineno,
      column: event.colno,
      errorCode: event.error ? "BROWSER_UNCAUGHT_ERROR" : "BROWSER_RESOURCE_ERROR"
    });
  }, true);

  global.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason;
    report({
      message: reason?.message || reason || "Unhandled browser promise rejection",
      stack: reason?.stack,
      errorCode: "BROWSER_UNHANDLED_REJECTION"
    });
  });
})(window);
