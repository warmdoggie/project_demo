(function attachProductImageStandardization(root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.FrameProductImageStandardization = api;
})(typeof window !== "undefined" ? window : globalThis, function productImageStandardizationFactory() {
  function createStandardizationController(options = {}) {
    if (typeof options.request !== "function") throw new Error("request is required");
    const request = options.request;
    const schedule = options.schedule || ((callback, delay) => setTimeout(callback, delay));
    const cancelSchedule = options.cancelSchedule || clearTimeout;
    const pollIntervalMs = Math.max(1, Number(options.pollIntervalMs) || 1000);
    const idempotencyKey = options.idempotencyKey || (() => (
      globalThis.crypto?.randomUUID?.() || `standardize-${Date.now()}-${Math.random().toString(16).slice(2)}`
    ));
    const listeners = new Set();
    let timerId = null;
    let disposed = false;
    let state = { sourceAssetId: null, job: null, phase: "idle", message: "" };

    function snapshot() {
      return {
        ...state,
        job: state.job ? { ...state.job, outputAssets: [...(state.job.outputAssets || [])] } : null
      };
    }

    function notify() {
      const current = snapshot();
      listeners.forEach((listener) => listener(current));
    }

    function setState(patch) {
      state = { ...state, ...patch };
      notify();
    }

    function cancelPoll() {
      if (timerId === null) return;
      cancelSchedule(timerId);
      timerId = null;
    }

    function phaseFor(job) {
      if (job?.status === "awaiting_confirmation") return "review";
      if (job?.status === "confirmed") return "confirmed";
      if (job?.status === "failed") return "failed";
      return "polling";
    }

    function applyResponse(data) {
      const previousOutputs = state.job?.outputAssets || [];
      const job = {
        ...(data?.job || {}),
        outputAssets: Array.isArray(data?.outputAssets) ? data.outputAssets : previousOutputs
      };
      const phase = phaseFor(job);
      setState({
        job,
        phase,
        message: phase === "failed" ? String(job.errorMessage || "产品图标准化失败") : ""
      });
      return phase;
    }

    async function poll() {
      if (disposed || !state.job?.id) return;
      timerId = null;
      try {
        const data = await request(`/api/image-processing-jobs/${state.job.id}`, { method: "GET" });
        const phase = applyResponse(data);
        if (phase === "polling") schedulePoll();
      } catch (error) {
        setState({ phase: "failed", message: error.message || "无法读取处理进度" });
      }
    }

    function schedulePoll() {
      if (disposed || timerId !== null) return;
      timerId = schedule(() => poll(), pollIntervalMs);
    }

    async function start(sourceAssetId) {
      if (disposed) throw new Error("Controller is disposed");
      cancelPoll();
      const normalized = String(sourceAssetId || "").trim();
      if (!normalized) throw new Error("sourceAssetId is required");
      setState({ sourceAssetId: normalized, job: null, phase: "starting", message: "" });
      try {
        const data = await request(`/api/assets/${encodeURIComponent(normalized)}/standardize`, {
          method: "POST",
          headers: { "Idempotency-Key": idempotencyKey() }
        });
        const phase = applyResponse(data);
        if (phase === "polling") schedulePoll();
        return snapshot();
      } catch (error) {
        setState({ phase: "failed", message: error.message || "无法启动产品图标准化" });
        return snapshot();
      }
    }

    async function confirm() {
      if (disposed || !state.job?.id || state.phase !== "review") return snapshot();
      cancelPoll();
      setState({ phase: "confirming", message: "" });
      try {
        const data = await request(`/api/image-processing-jobs/${state.job.id}/confirm`, { method: "POST" });
        applyResponse(data);
      } catch (error) {
        setState({ phase: "failed", message: error.message || "确认标准化结果失败" });
      }
      return snapshot();
    }

    async function retry() {
      if (!state.sourceAssetId) return snapshot();
      return start(state.sourceAssetId);
    }

    function subscribe(listener) {
      listeners.add(listener);
      listener(snapshot());
      return () => listeners.delete(listener);
    }

    function dispose() {
      cancelPoll();
      disposed = true;
      listeners.clear();
    }

    return {
      confirm,
      dispose,
      getState: snapshot,
      retry,
      start,
      subscribe
    };
  }

  return { createStandardizationController };
});
