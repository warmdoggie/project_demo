(function expose(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FrameLingxingCapturePolicy = api;
})(typeof globalThis === "object" ? globalThis : this, function buildCapturePolicy() {
  function lingxingUrl(value) {
    try {
      const url = new URL(String(value));
      return url.protocol === "https:"
        && (url.hostname === "lingxing.com"
          || url.hostname.endsWith(".lingxing.com")
          || url.hostname === "gw.lingxingerp.com")
        ? url
        : null;
    } catch {
      return null;
    }
  }

  function isEligibleJsonResponse(value, contentType) {
    if (!lingxingUrl(value)) return false;
    if (!contentType) return true;
    const normalized = String(contentType).toLowerCase();
    return normalized.includes("json")
      || normalized.includes("text/plain")
      || normalized.includes("application/octet-stream");
  }

  function safeEndpoint(value) {
    const url = lingxingUrl(value);
    return url ? `${url.origin}${url.pathname}` : null;
  }

  return { isEligibleJsonResponse, safeEndpoint };
});
