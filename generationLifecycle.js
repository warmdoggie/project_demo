(function exposeGenerationLifecycle(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.GenerationLifecycle = api;
}(typeof window !== "undefined" ? window : globalThis, () => {
  const TERMINAL = new Set(["succeeded", "partial_failed", "failed"]);

  function jobProgressCopy(job) {
    const requested = Number(job?.requestedCount || job?.slots?.length || 0);
    const completed = Number(job?.completedCount || 0);
    const failed = Number(job?.failedCount || 0);
    if (failed && completed + failed >= requested) {
      return `成功 ${completed}/${requested} · ${failed} 张失败`;
    }
    return `已完成 ${completed}/${requested} · ${Number(job?.progress || 0)}%`;
  }

  function revisionSelectionCopy(count) {
    return count > 1
      ? `已选择 ${count} 张，将分别生成独立新版本`
      : count === 1 ? "正在编辑 1 张图片" : "请选择需要修改的图片";
  }

  function latestVersionsBySlot(versions = []) {
    return versions.reduce((latest, version) => {
      const current = latest.get(version.slotId);
      if (!current || Number(version.versionNumber) > Number(current.versionNumber)) {
        latest.set(version.slotId, version);
      }
      return latest;
    }, new Map());
  }

  async function pollJob({ jobId, fetchJob, onUpdate, signal, intervalMs = 1000 }) {
    while (!signal?.aborted) {
      const detail = await fetchJob(jobId);
      onUpdate(detail);
      if (TERMINAL.has(detail.job.status)) return detail;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, intervalMs);
        signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new DOMException("Aborted", "AbortError"));
        }, { once: true });
      });
    }
    return undefined;
  }

  return { jobProgressCopy, latestVersionsBySlot, pollJob, revisionSelectionCopy };
}));
