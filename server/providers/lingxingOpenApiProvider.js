const { signLingxingParams } = require("./lingxingSignature");

const DEFAULT_BASE_URL = "https://openapi.lingxing.com";

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function configurationError(message) {
  const error = new Error(message);
  error.code = "LINGXING_CONFIGURATION_ERROR";
  return error;
}

function safeError(code, safeSummary, options = {}) {
  const error = new Error(safeSummary);
  error.code = code;
  error.safeSummary = safeSummary;
  error.retryable = options.retryable === true;
  if (options.requestId) error.requestId = options.requestId;
  if (Number.isInteger(options.status)) error.status = options.status;
  return error;
}

async function readJson(response, safeSummary) {
  try {
    return await response.json();
  } catch (cause) {
    throw safeError("LINGXING_INVALID_RESPONSE", safeSummary, {
      retryable: response.status >= 500,
      status: response.status
    });
  }
}

function createLingxingOpenApiProvider({ env = process.env, fetchImpl = fetch, now = () => new Date() } = {}) {
  const appId = text(env.LINGXING_APP_ID);
  const appSecret = text(env.LINGXING_APP_SECRET);
  if (!appId || !appSecret) {
    throw configurationError("LINGXING_APP_ID and LINGXING_APP_SECRET are required in live mode");
  }
  const baseUrl = text(env.LINGXING_BASE_URL) || DEFAULT_BASE_URL;
  let tokenState = null;

  async function accessToken() {
    const nowMs = now().getTime();
    if (tokenState && tokenState.expiresAt > nowMs + 60_000) return tokenState.value;

    const body = new FormData();
    body.set("appId", appId);
    body.set("appSecret", appSecret);
    let response;
    try {
      response = await fetchImpl(`${baseUrl}/api/auth-server/oauth/access-token`, { method: "POST", body });
    } catch (cause) {
      throw safeError("LINGXING_AUTH_UNAVAILABLE", "Lingxing token request failed", { retryable: true });
    }
    const payload = await readJson(response, "Lingxing token response was invalid");
    const token = text(payload?.data?.access_token);
    if (!response.ok || String(payload?.code) !== "200" || !token) {
      throw safeError("LINGXING_AUTH_FAILED", "Lingxing token request failed", {
        retryable: response.status >= 500,
        status: response.status
      });
    }
    const expiresInSeconds = Number(payload.data.expires_in);
    tokenState = {
      value: token,
      expiresAt: nowMs + (Number.isFinite(expiresInSeconds) ? expiresInSeconds : 0) * 1000
    };
    return token;
  }

  async function request(path, body = {}) {
    const token = await accessToken();
    const timestamp = String(Math.floor(now().getTime() / 1000));
    const signingParams = { ...body, access_token: token, app_key: appId, timestamp };
    const query = new URLSearchParams({
      access_token: token,
      app_key: appId,
      timestamp,
      sign: signLingxingParams({ appId, params: signingParams })
    });
    let response;
    try {
      response = await fetchImpl(`${baseUrl}${path}?${query.toString()}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
      });
    } catch (cause) {
      throw safeError("LINGXING_NETWORK_ERROR", "Lingxing business request failed", { retryable: true });
    }
    const payload = await readJson(response, "Lingxing business response was invalid");
    if (!response.ok || Number(payload?.code) !== 0) {
      const upstreamCode = String(payload?.code || "");
      const throttled = response.status === 429 || upstreamCode === "3001008";
      throw safeError(throttled ? "LINGXING_RATE_LIMITED" : "LINGXING_REQUEST_FAILED", "Lingxing business request failed", {
        retryable: throttled || response.status >= 500,
        requestId: text(payload?.request_id),
        status: response.status
      });
    }
    return payload;
  }

  return {
    mode: "live",
    listStores: (body = {}) => request("/pb/mp/shop/v2/getSellerList", body),
    listTemuProducts: (body = {}) => request("/basicOpen/multiplatform/temu/list", body),
    listSalesStats: (body = {}) => request("/basicOpen/platformStatisticsV2/saleStat/pageList", body)
  };
}

module.exports = {
  createLingxingOpenApiProvider
};
