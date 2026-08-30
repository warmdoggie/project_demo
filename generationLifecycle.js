(function exposeGenerationLifecycle(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.GenerationLifecycle = api;
}(typeof window !== "undefined" ? window : globalThis, () => {
  const TERMINAL = new Set(["succeeded", "manual_review_required", "partial_failed", "failed", "partial_cancelled", "cancelled"]);
  const PROMPT_SUITE_TERMINAL = new Set(["succeeded", "manual_review_required", "failed"]);

  function jobProgressCopy(job) {
    const requested = Number(job?.requestedCount || job?.slots?.length || 0);
    const completed = Number(job?.completedCount || 0);
    const failed = Number(job?.failedCount || 0);
    const manualReview = Number(job?.manualReviewCount || 0);
    if (manualReview && Number(job?.terminalCount || 0) >= requested) {
      return `保真通过 ${completed}/${requested} · ${manualReview} 张待人工确认${failed ? ` · ${failed} 张失败` : ""}`;
    }
    if (failed && completed + failed >= requested) {
      if (Number(job?.terminalCount || 0) >= requested) {
        return `成功 ${completed}/${requested} · 仍缺少 ${failed} 张`;
      }
      return `成功 ${completed}/${requested} · ${failed} 张失败`;
    }
    return `已完成 ${completed}/${requested} · ${Number(job?.progress || 0)}%`;
  }

  function singleJobProgressCopy(job) {
    const slot = (job?.slots || []).find((candidate) => !TERMINAL.has(candidate?.status));
    if (slot?.status === "verifying") return "正在完成图片";
    return slot ? slotStatusCopy(slot) : jobProgressCopy(job);
  }

  function slotStatusCopy(slot = {}) {
    const labels = {
      queued: "等待生成",
      running: "生成中",
      submitting: "正在向 APIMart 提交图片",
      polling: "任务已提交，正在等待 APIMart 生成结果",
      waiting_recovery: "APIMart 任务已提交，网络暂时中断，正在恢复查询；不会重复提交",
      saving: "正在保存图片",
      verifying: "正在核验产品保真",
      succeeded: "已完成",
      cancelled: "已暂停"
    };
    if (slot.status === "manual_review_required") return "图片已生成，产品保真需要人工确认";
    if (slot.status !== "failed") return labels[slot.status] || "等待生成";
    if (slot.failureCategory === "content_policy") {
      return "输入图片或描述可能触发供应商内容审核，请调整后重试";
    }
    if (slot.failureCategory === "timeout") {
      return slot.providerStatus === "timeout"
        ? "生成超过 6 分钟，请重试"
        : "连接 APIMart 超时，请重试";
    }
    if (slot.failureCategory === "proxy_unavailable") {
      return "本地网络代理未启动，请启动代理后重试；本次未向 APIMart 提交任务";
    }
    return slot.lastErrorMessage || slot.errorMessage || "生成失败";
  }

  function revisionSelectionCopy(count) {
    return count > 1
      ? `已选择 ${count} 张，将分别生成独立新版本`
      : count === 1 ? "正在编辑 1 张图片" : "请选择需要修改的图片";
  }

  function fidelityAcceptedForVersion(version, fidelityVerificationEnabled) {
    if (!version?.verificationStatus) return true;
    return version.verificationStatus === "passed"
      || (version.verificationStatus === "not_required" && fidelityVerificationEnabled === false);
  }

  function hasGeneratedVersion(versions = []) {
    return versions.some((version) => version.status !== "deleted");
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

  function versionForSlot(versions = [], slot = {}) {
    const persistentIds = new Set([slot.slotInstanceId, slot.id].filter(Boolean));
    return versions
      .filter((version) => (
        persistentIds.has(version.slotId)
        || (slot.promptOptimizationItemId && version.promptOptimizationItemId === slot.promptOptimizationItemId)
      ))
      .reduce((latest, version) => {
        if (!latest) return version;
        const versionDelta = Number(version.versionNumber || 0) - Number(latest.versionNumber || 0);
        if (versionDelta !== 0) return versionDelta > 0 ? version : latest;
        return String(version.createdAt || "").localeCompare(String(latest.createdAt || "")) > 0 ? version : latest;
      }, null);
  }

  async function pollJob({ jobId, fetchJob, onUpdate, signal, intervalMs = 1000 }) {
    while (!signal?.aborted) {
      const detail = await fetchJob(jobId, { signal });
      if (signal?.aborted) return undefined;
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

  function promptSuiteIsTerminal(detail) {
    const entries = detail?.promptSuite?.entries || [];
    return entries.length > 0 && entries.every((entry) => PROMPT_SUITE_TERMINAL.has(entry.status));
  }

  function isTaskSummaryTerminal(state) {
    return new Set(["waiting_review", "partial_failed", "failed", "partial_cancelled", "cancelled", "completed"]).has(state);
  }

  function summarizeRevisionResults(results = []) {
    const succeeded = results.filter((result) => (
      result.status === "fulfilled" && result.value?.detail?.job?.status === "succeeded"
    )).length;
    const failures = results.filter((result) => !(
      result.status === "fulfilled" && result.value?.detail?.job?.status === "succeeded"
    ));
    const timedOut = failures.filter((result) => (
      result.status === "fulfilled" && result.value?.detail?.job?.slots?.some((slot) => slot.failureCategory === "timeout")
    )).length;
    const failed = failures.length;
    let message;
    if (!failed) message = `修改完成：${succeeded} 张图片已分别生成独立新版本。`;
    else if (succeeded) message = `部分修改完成：成功 ${succeeded} 张，失败 ${failed} 张。`;
    else if (timedOut === failed) message = "修改超时（已等待10分钟），请重试";
    else message = `修改失败：${failures[0]?.reason?.message || failures[0]?.value?.detail?.job?.slots?.find((slot) => slot.errorMessage)?.errorMessage || "生成失败"}`;
    return { succeeded, failed, timedOut, message };
  }

  async function pollPromptSuiteTask({ taskId, fetchTask, onUpdate, signal, intervalMs = 1000 }) {
    while (!signal?.aborted) {
      const detail = await fetchTask(taskId);
      onUpdate(detail);
      if (promptSuiteIsTerminal(detail)) return detail;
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

  return {
    fidelityAcceptedForVersion,
    hasGeneratedVersion,
    jobProgressCopy,
    singleJobProgressCopy,
    latestVersionsBySlot,
    isTaskSummaryTerminal,
    versionForSlot,
    pollJob,
    pollPromptSuiteTask,
    promptSuiteIsTerminal,
    revisionSelectionCopy,
    summarizeRevisionResults,
    slotStatusCopy
  };
}));
