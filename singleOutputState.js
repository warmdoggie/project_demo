(function exposeSingleOutputState(root, factory) {
  const lifecycle = root?.GenerationLifecycle
    || (typeof require === "function" ? require("./generationLifecycle.js") : null);
  const api = factory(lifecycle);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameSingleOutputState = api;
}(typeof window !== "undefined" ? window : globalThis, (lifecycle) => {
  const TERMINAL = new Set(["succeeded", "manual_review_required", "partial_failed", "failed", "cancelled", "partial_cancelled"]);
  const CANCELLED = new Set(["cancelled", "partial_cancelled"]);
  const STATES = new Set(["empty", "loading", "result"]);

  function stateForJob({ job, versions = [] } = {}) {
    if (versions.some((version) => version?.status !== "deleted")) return "result";
    if (job && !TERMINAL.has(job.status)) return "loading";
    return "empty";
  }

  function latestUsableVersion(versions = []) {
    return versions
      .filter((version) => version?.status !== "deleted")
      .sort((a, b) => Number(b.versionNumber || 0) - Number(a.versionNumber || 0))[0] || null;
  }

  function terminalFailureMessage({ job, versions = [] } = {}) {
    if (stateForJob({ job, versions }) === "result") return null;
    if (CANCELLED.has(job?.status)) return "生成任务已暂停";
    if (job?.status !== "failed") return null;
    const failedSlot = (job.slots || []).find((slot) => slot?.status === "failed");
    return failedSlot ? lifecycle.slotStatusCopy(failedSlot) : "生成任务未返回可用图片";
  }

  function terminalTitle(job) {
    return CANCELLED.has(job?.status) ? "单张图生成已暂停" : "单张图生成失败";
  }

  function apply(elements, state) {
    if (!STATES.has(state)) throw new TypeError(`Unsupported single output state: ${state}`);
    if (!elements?.empty || !elements?.loading || !elements?.result) {
      throw new TypeError("Single output elements are required");
    }
    elements.empty.hidden = state !== "empty";
    elements.loading.hidden = state !== "loading";
    elements.result.hidden = state !== "result";
    return state;
  }

  return { apply, latestUsableVersion, stateForJob, terminalFailureMessage, terminalTitle };
}));
