(function expose(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameLingxingCollectorWorkflow = api;
})(typeof globalThis === "object" ? globalThis : this, function buildCollectorWorkflow() {
  function nextAction({ request, collectorId, lingxingTab, preview }) {
    if (!request) return { type: "idle" };
    if (!lingxingTab) {
      return {
        type: "fail",
        requestId: request.id,
        collectorId,
        errorCode: "LINGXING_TAB_UNAVAILABLE"
      };
    }
    if (!preview?.rows?.length) return { type: "wait" };
    return {
      type: "import",
      requestId: request.id,
      collectorId,
      batch: {
        sourcePageUrl: preview.sourcePageUrl,
        capturedAt: preview.capturedAt,
        rows: preview.rows
      }
    };
  }

  function isLingxingReportUrl(value) {
    try {
      const url = new URL(value);
      if (url.origin !== "https://erp.lingxing.com") return false;
      return /\/erp\/(?:mmulti\/TemuProductAnalysis|temu\/product-analysis)\/?$/i.test(url.pathname);
    } catch {
      return false;
    }
  }

  function resumeAction(activeRefresh) {
    return activeRefresh ? { type: "capture" } : { type: "poll" };
  }

  function claimedLingxingTab(tabs, claimedTabId) {
    return (tabs || []).find((tab) => (
      tab?.id === claimedTabId && isLingxingReportUrl(tab.url)
    )) || null;
  }

  function previewLingxingTab(activeTab, candidates) {
    if (activeTab && isLingxingReportUrl(activeTab.url)) return activeTab;
    return (candidates || []).find((tab) => isLingxingReportUrl(tab.url)) || null;
  }

  return { claimedLingxingTab, isLingxingReportUrl, nextAction, previewLingxingTab, resumeAction };
});
