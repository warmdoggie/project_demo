const net = require("net");

const RETRYABLE_CATEGORIES = new Set(["pre_tls_network", "network", "timeout", "rate_limit", "upstream"]);
const DETERMINISTIC_PROVIDER_FAILURE = /(?:requested option|unsupported (?:option|parameter|capability)|invalid request|isn't supported|is not supported)/i;
const CONTENT_POLICY_FAILURE = /(?:prohibited words or images|flagged as containing|content policy|safety policy|did not pass content safety review)/i;
const PRE_TLS_NETWORK_FAILURE = /before secure TLS connection was established/i;

function transportError(message, details = {}) {
  const error = new Error(message);
  Object.assign(error, details);
  return error;
}

function classifyTransportError(error, context = {}) {
  const message = String(error?.cause?.message || error?.message || error || "Network request failed");
  const transportCode = String(error?.cause?.code || error?.code || "").trim().toUpperCase();
  const proxyConfigured = Boolean(String(context.proxyUrl || "").trim());
  let failureCategory = String(error?.failureCategory || "").trim();

  if (!failureCategory && transportCode === "UND_ERR_CONNECT_TIMEOUT") failureCategory = "pre_tls_network";
  if (!failureCategory && /timed? out|timeout/i.test(message)) failureCategory = "timeout";
  if (!failureCategory && /ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(message)) failureCategory = "network";
  if (!failureCategory && /ECONNREFUSED/i.test(message) && proxyConfigured) failureCategory = "proxy_unavailable";
  if (!failureCategory && PRE_TLS_NETWORK_FAILURE.test(message)) failureCategory = "pre_tls_network";
  if (!failureCategory && (transportCode === "UND_ERR_SOCKET" || /other side closed/i.test(message))) failureCategory = "network";
  if (!failureCategory && /ECONNRESET|socket disconnected|TLS|network|fetch failed|temporary reset|NGHTTP2_PROTOCOL_ERROR|Stream closed with error code/i.test(message)) {
    failureCategory = "network";
  }
  failureCategory ||= "unknown";

  const userMessage = failureCategory === "pre_tls_network"
    ? "连接 APIMart 时网络短暂中断，尚未提交计费任务"
    : failureCategory === "proxy_unavailable"
    ? "本地网络代理未启动，请启动代理后重试。本次未向 APIMart 提交任务。"
    : failureCategory === "timeout"
      ? "连接 APIMart 超时，请检查代理或网络后重试。"
      : failureCategory === "network"
        ? "代理链路或 APIMart 上游网络连接异常。"
        : message;

  return {
    failureCategory,
    retryable: RETRYABLE_CATEGORIES.has(failureCategory),
    userMessage
  };
}

function providerFailureCategory(message, fallback = "upstream") {
  if (CONTENT_POLICY_FAILURE.test(String(message || ""))) return "content_policy";
  return DETERMINISTIC_PROVIDER_FAILURE.test(String(message || "")) ? "validation" : fallback;
}

async function assertLocalProxyAvailable(proxyUrl, options = {}) {
  const normalized = String(proxyUrl || "").trim();
  if (!normalized) return;
  const url = new URL(normalized);
  if (!["127.0.0.1", "localhost", "::1"].includes(url.hostname)) return;
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));

  await new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: url.hostname, port });
    let settled = false;
    const finish = (callback) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      callback();
    };
    const fail = () => finish(() => reject(transportError(
      "本地网络代理未启动，请启动代理后重试。本次未向 APIMart 提交任务。",
      { failureCategory: "proxy_unavailable", provider: "apimart" }
    )));
    socket.setTimeout(Number(options.timeoutMs) || 500);
    socket.once("connect", () => finish(resolve));
    socket.once("timeout", fail);
    socket.once("error", fail);
  });
}

async function withTransientRetry(operation, options = {}) {
  const maxAttempts = Math.max(1, Number(options.maxAttempts) || 1);
  const delaysMs = options.delaysMs || [1000, 2000];
  const sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation(attempt);
    } catch (error) {
      const diagnostic = classifyTransportError(error, options);
      const shouldRetry = typeof options.shouldRetry === "function"
        ? options.shouldRetry(error, diagnostic)
        : diagnostic.retryable;
      if (!shouldRetry || attempt === maxAttempts) throw error;
      const delay = Math.min(30000, Number(error.retryAfterMs) || Number(delaysMs[attempt - 1]) || 0);
      await sleep(delay);
    }
  }

  throw new Error("Retry loop exhausted");
}

module.exports = {
  assertLocalProxyAvailable,
  classifyTransportError,
  providerFailureCategory,
  withTransientRetry
};
