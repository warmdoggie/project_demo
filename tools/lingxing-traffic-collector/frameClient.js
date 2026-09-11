function sessionCookie(response) {
  const values = typeof response.headers.getSetCookie === "function"
    ? response.headers.getSetCookie()
    : [response.headers.get("set-cookie")].filter(Boolean);
  return values.map((value) => String(value).split(";", 1)[0]).filter(Boolean).join("; ");
}

function createFrameClient({
  baseUrl,
  collectorToken,
  email,
  password,
  fetchImpl = globalThis.fetch
}) {
  const origin = new URL(baseUrl).origin;
  let cookie = "";

  async function send(path, body, { includeCollectorToken = true } = {}) {
    const response = await fetchImpl(`${origin}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(cookie ? { Cookie: cookie } : {}),
        ...(includeCollectorToken && collectorToken
          ? { "X-Frame-Collector-Token": collectorToken }
          : {})
      },
      body: JSON.stringify(body || {})
    });
    const nextCookie = sessionCookie(response);
    if (nextCookie) cookie = nextCookie;
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(payload?.error?.message || `FRAME returned HTTP ${response.status}`);
      error.code = payload?.error?.code || "FRAME_REQUEST_FAILED";
      error.status = response.status;
      throw error;
    }
    return payload.data || {};
  }

  async function login() {
    if (!email && !password) return null;
    const data = await send("/api/auth/login", { email, password }, {
      includeCollectorToken: false
    });
    return data.user || null;
  }

  async function request(path, body) {
    try {
      return await send(path, body);
    } catch (error) {
      if (error.status !== 401 || !email || !password) throw error;
      await login();
      return send(path, body);
    }
  }

  return {
    login,
    async claim({ collectorId }) {
      const data = await request("/api/commerce/traffic-refresh-requests/claim", { collectorId });
      return data.refreshRequest || null;
    },
    async importClaimed({ requestId, collectorId, batch }) {
      return request(`/api/commerce/traffic-refresh-requests/${encodeURIComponent(requestId)}/import`, {
        collectorId,
        batch
      });
    },
    async renew({ requestId, collectorId }) {
      return request(`/api/commerce/traffic-refresh-requests/${encodeURIComponent(requestId)}/renew`, {
        collectorId
      });
    },
    async fail({ requestId, collectorId, errorCode }) {
      return request(`/api/commerce/traffic-refresh-requests/${encodeURIComponent(requestId)}/fail`, {
        collectorId,
        errorCode
      });
    }
  };
}

module.exports = { createFrameClient };
