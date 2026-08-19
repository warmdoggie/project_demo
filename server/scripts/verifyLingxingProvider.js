const assert = require("node:assert/strict");
const { signLingxingParams } = require("../providers/lingxingSignature");
const { createLingxingOpenApiProvider } = require("../providers/lingxingOpenApiProvider");
const { createCommerceProvider } = require("../services/commerceProviderFactory");
const { validateRuntimeConfig } = require("../config/validateRuntimeConfig");

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}

async function main() {
  const productionFixture = validateRuntimeConfig({
    NODE_ENV: "production",
    STORAGE_DRIVER: "postgres",
    DATABASE_URL: "postgresql://frame:secret@postgres:5432/frame",
    COMMERCE_LINGXING_MODE: "fixture"
  });
  assert.equal(
    productionFixture.errors.includes("COMMERCE_LINGXING_MODE=fixture is not allowed in production"),
    true,
    "production fixture mode would expose test data as real data"
  );

  assert.throws(
    () => createCommerceProvider({ env: { COMMERCE_LINGXING_MODE: "live" } }),
    (error) => error.code === "LINGXING_CONFIGURATION_ERROR"
      && /LINGXING_APP_ID and LINGXING_APP_SECRET are required/.test(error.message),
    "live mode must fail closed before making requests without credentials"
  );

  assert.equal(signLingxingParams({
    appId: "1234567890abcdef",
    params: {
      app_key: "1234567890abcdef",
      access_token: "token",
      timestamp: "1720408272",
      empty: ""
    }
  }), "Xk3wSwSgYbo61qVwQEiS8qHHJ4sE9/KMyq/K8QwPZ64C3sVlLAIV+Tr2nwCfD21Y",
  "official Lingxing signature test vector must remain stable");

  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).endsWith("/api/auth-server/oauth/access-token")) {
      assert.equal(options.method, "POST");
      assert.equal(options.body instanceof FormData, true);
      return jsonResponse({
        code: "200",
        msg: "OK",
        data: { access_token: "synthetic-access", refresh_token: "synthetic-refresh", expires_in: 7199 }
      });
    }
    return jsonResponse({ code: 0, message: "success", request_id: "request-safe-1", data: [] });
  };
  const provider = createLingxingOpenApiProvider({
    env: {
      LINGXING_APP_ID: "1234567890abcdef",
      LINGXING_APP_SECRET: "synthetic-app-secret",
      LINGXING_BASE_URL: "https://openapi.lingxing.com"
    },
    fetchImpl,
    now: () => new Date("2026-08-19T00:00:00.000Z")
  });

  const result = await provider.listStores({ offset: 0, length: 20 });
  assert.deepEqual(result, { code: 0, message: "success", request_id: "request-safe-1", data: [] });
  assert.equal(calls.length, 2, "one token request and one business request are expected");
  const businessUrl = new URL(calls[1].url);
  assert.equal(businessUrl.origin, "https://openapi.lingxing.com");
  assert.equal(businessUrl.pathname, "/pb/mp/shop/v2/getSellerList");
  for (const key of ["access_token", "app_key", "timestamp", "sign"]) {
    assert.equal(Boolean(businessUrl.searchParams.get(key)), true, `${key} must be a query parameter`);
  }
  assert.equal(calls[1].options.headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(calls[1].options.body), { offset: 0, length: 20 });

  const upstreamCalls = [];
  const failing = createLingxingOpenApiProvider({
    env: {
      LINGXING_APP_ID: "1234567890abcdef",
      LINGXING_APP_SECRET: "never-log-this-secret"
    },
    fetchImpl: async (url) => {
      upstreamCalls.push(String(url));
      return jsonResponse({ code: "2001001", msg: "app not exist: never-log-this-secret", data: null });
    }
  });
  await assert.rejects(
    () => failing.listStores({}),
    (error) => error.code === "LINGXING_AUTH_FAILED"
      && error.safeSummary === "Lingxing token request failed"
      && !JSON.stringify(error).includes("never-log-this-secret"),
    "authentication errors must not retain upstream secret-bearing text"
  );
  assert.equal(upstreamCalls.length, 1);

  console.log(JSON.stringify({ ok: true, cases: 14 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
