(function installReadOnlyCapture() {
  const extractor = globalThis.FrameLingxingTrafficExtractor;
  const capturePolicy = globalThis.FrameLingxingCapturePolicy;
  const diagnostics = globalThis.FrameLingxingDiagnostics;
  if (!extractor || !capturePolicy || !diagnostics || globalThis.__frameLingxingTrafficCaptureInstalled) return;
  globalThis.__frameLingxingTrafficCaptureInstalled = true;

  function eligible(url, contentType) {
    return capturePolicy.isEligibleJsonResponse(url, contentType);
  }

  function publish(payload, url) {
    const rows = extractor.extractTrafficRows(payload);
    window.postMessage({
      source: "frame-lingxing-traffic-v1",
      type: "INSPECTED_RESPONSE",
      endpoint: capturePolicy.safeEndpoint(url),
      diagnostic: diagnostics.describePayload(payload),
      rows
    }, window.location.origin);
  }

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async function frameReadOnlyFetch(...args) {
    const response = await Reflect.apply(originalFetch, this, args);
    const url = response.url || args[0]?.url || args[0];
    if (eligible(url, response.headers.get("content-type"))) {
      response.clone().json().then((payload) => publish(payload, url)).catch(() => undefined);
    }
    return response;
  };

  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function frameReadOnlyOpen(method, url, ...rest) {
    this.__frameCaptureUrl = new URL(String(url), window.location.href).href;
    return Reflect.apply(originalOpen, this, [method, url, ...rest]);
  };
  XMLHttpRequest.prototype.send = function frameReadOnlySend(...args) {
    this.addEventListener("load", function frameReadOnlyLoad() {
      if (!eligible(this.responseURL || this.__frameCaptureUrl, this.getResponseHeader("content-type"))) return;
      try {
        const payload = this.responseType === "json" ? this.response : JSON.parse(this.responseText);
        publish(payload, this.responseURL || this.__frameCaptureUrl);
      } catch {
        // Non-JSON responses are outside this read-only importer.
      }
    }, { once: true });
    return Reflect.apply(originalSend, this, args);
  };
})();
