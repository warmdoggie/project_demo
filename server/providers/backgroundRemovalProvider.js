const fs = require("fs/promises");
const { Blob } = require("buffer");
const { fetch, FormData } = require("undici");
const { parseResultBundle } = require("../services/backgroundRemovalBundle");

function providerError(code, message, details = {}) {
  const error = new Error(message);
  error.code = code;
  Object.assign(error, details);
  return error;
}

function normalizedConfig(options = {}) {
  return {
    baseUrl: String(options.baseUrl ?? process.env.BACKGROUND_REMOVAL_URL ?? "http://127.0.0.1:8001").replace(/\/+$/, ""),
    token: String(options.token ?? process.env.BACKGROUND_REMOVAL_SERVICE_TOKEN ?? ""),
    timeoutMs: Math.max(1, Number(options.timeoutMs ?? process.env.BACKGROUND_REMOVAL_TIMEOUT_MS) || 120_000),
    maxResultBytes: Math.max(1, Number(options.maxResultBytes ?? process.env.BACKGROUND_REMOVAL_RESULT_MAX_BYTES) || 30 * 1024 * 1024),
    fetchImpl: options.fetchImpl || fetch
  };
}

function createBackgroundRemovalProvider(options = {}) {
  const config = normalizedConfig(options);

  async function checkAvailability() {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), Math.min(config.timeoutMs, 5_000));
    try {
      const response = await config.fetchImpl(`${config.baseUrl}/health/ready`, {
        method: "GET",
        headers: config.token ? { "X-Service-Token": config.token } : undefined,
        signal: controller.signal
      });
      const payload = await response.json().catch(() => ({}));
      return {
        ready: response.ok && payload.status === "ready",
        status: response.ok ? String(payload.status || "ready") : "not_ready",
        model: typeof payload.model === "string" ? payload.model : null
      };
    } catch (error) {
      return {
        ready: false,
        status: controller.signal.aborted ? "timeout" : "unavailable",
        model: null
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  async function removeBackground(input = {}) {
    const sourceBytes = await fs.readFile(input.sourcePath);
    const form = new FormData();
    form.append(
      "file",
      new Blob([sourceBytes], { type: String(input.mimeType || "application/octet-stream") }),
      String(input.fileName || "product-image")
    );

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), config.timeoutMs);
    const abortFromCaller = () => controller.abort();
    input.signal?.addEventListener("abort", abortFromCaller, { once: true });
    let response;
    try {
      response = await config.fetchImpl(`${config.baseUrl}/v1/remove-background`, {
        method: "POST",
        headers: config.token ? { "X-Service-Token": config.token } : undefined,
        body: form,
        signal: controller.signal
      });
    } catch (error) {
      if (controller.signal.aborted && !input.signal?.aborted) {
        throw providerError("BACKGROUND_REMOVAL_TIMEOUT", "Background removal timed out", { failureCategory: "timeout" });
      }
      throw providerError("BACKGROUND_REMOVAL_UNAVAILABLE", "Background removal service is unavailable", { failureCategory: "network" });
    } finally {
      clearTimeout(timeout);
      input.signal?.removeEventListener("abort", abortFromCaller);
    }

    if (!response.ok) {
      if (response.status === 503 || response.status >= 500) {
        throw providerError("BACKGROUND_REMOVAL_UNAVAILABLE", "Background removal service is unavailable", {
          failureCategory: "upstream",
          statusCode: response.status
        });
      }
      throw providerError("BACKGROUND_REMOVAL_REJECTED", "Background removal request was rejected", {
        failureCategory: "validation",
        statusCode: response.status
      });
    }
    const contentType = String(response.headers.get("content-type") || "").toLowerCase();
    if (!contentType.startsWith("application/zip")) {
      throw providerError("BACKGROUND_REMOVAL_INVALID_RESPONSE", "Background removal returned an unexpected content type");
    }
    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > config.maxResultBytes) {
      throw providerError("BACKGROUND_REMOVAL_INVALID_RESPONSE", "Background removal response exceeds the size limit");
    }
    const responseBuffer = Buffer.from(await response.arrayBuffer());
    if (responseBuffer.length > config.maxResultBytes) {
      throw providerError("BACKGROUND_REMOVAL_INVALID_RESPONSE", "Background removal response exceeds the size limit");
    }
    return parseResultBundle(responseBuffer, { maxExpandedBytes: config.maxResultBytes });
  }

  return { checkAvailability, removeBackground };
}

const configuredProvider = createBackgroundRemovalProvider();

module.exports = {
  checkAvailability: configuredProvider.checkAvailability,
  createBackgroundRemovalProvider,
  removeBackground: configuredProvider.removeBackground
};
