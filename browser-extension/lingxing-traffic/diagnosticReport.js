(function expose(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameLingxingDiagnosticReport = api;
})(typeof globalThis === "object" ? globalThis : this, function buildDiagnosticReportApi() {
  function safePagePath(value) {
    try {
      const url = new URL(String(value));
      return url.hostname === "erp.lingxing.com" ? url.pathname : null;
    } catch {
      return null;
    }
  }

  function buildDiagnosticReport(input = {}) {
    const unique = new Map();
    for (const inspection of input.inspections || []) {
      if (!inspection?.endpoint || !inspection?.diagnostic) continue;
      const key = `${inspection.endpoint}\u0000${JSON.stringify(inspection.diagnostic)}`;
      unique.set(key, { endpoint: inspection.endpoint, structure: inspection.diagnostic });
    }
    return {
      format: "frame-lingxing-diagnostic-v1",
      extensionVersion: "0.1.3",
      pagePath: safePagePath(input.pageUrl),
      inspectedResponses: Number(input.inspectedResponses) || 0,
      visibleTableHeaders: [...new Set((input.visibleTableHeaders || [])
        .map((item) => String(item).trim())
        .filter(Boolean))].sort(),
      inspections: [...unique.values()]
    };
  }

  return { buildDiagnosticReport };
});
