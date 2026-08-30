const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

async function main() {
  const source = fs.readFileSync(path.join(__dirname, "..", "..", "errorEventReporter.js"), "utf8");
  const listeners = {};
  const requests = [];
  const browserWindow = {
    addEventListener(type, listener) { listeners[type] = listener; },
    document: { body: { dataset: {} } },
    location: { origin: "https://frame-ui.test", pathname: "/workspace" },
    localStorage: { getItem: (key) => key === "frame-api-base-url" ? "https://frame-api.test/" : null },
    fetch: async (url, options) => {
      requests.push({ url, options });
      return { ok: true };
    }
  };
  vm.runInNewContext(source, { window: browserWindow, setTimeout, clearTimeout });
  listeners.error({ message: "cross-origin render failed", error: { stack: "render@app.js:1:1" } });
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://frame-api.test/api/error-events/client",
    "browser diagnostics use the same configured runtime API base as the application");
  assert.equal(requests[0].options.credentials, "include",
    "cross-origin diagnostic requests include the authenticated session when CORS permits it");

  const sameOriginListeners = {};
  const sameOriginRequests = [];
  const sameOriginWindow = {
    addEventListener(type, listener) { sameOriginListeners[type] = listener; },
    document: { body: { dataset: {} } },
    location: { origin: "https://frame-ui.test", protocol: "https:", pathname: "/workspace" },
    localStorage: { getItem: () => null },
    fetch: async (url, options) => {
      sameOriginRequests.push({ url, options });
      return { ok: true };
    }
  };
  vm.runInNewContext(source, { window: sameOriginWindow, setTimeout, clearTimeout });
  sameOriginListeners.error({ message: "same-origin render failed", error: { stack: "render@app.js:3:1" } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(sameOriginRequests[0].url, "/api/error-events/client",
    "same-origin pages preserve the relative diagnostic endpoint");

  const fileListeners = {};
  const fileRequests = [];
  const fileWindow = {
    addEventListener(type, listener) { fileListeners[type] = listener; },
    document: { body: { dataset: {} } },
    location: { origin: "null", protocol: "file:", pathname: "/workspace" },
    localStorage: { getItem: () => null },
    fetch: async (url, options) => {
      fileRequests.push({ url, options });
      return { ok: true };
    }
  };
  vm.runInNewContext(source, { window: fileWindow, setTimeout, clearTimeout });
  fileListeners.error({ message: "local render failed", error: { stack: "render@app.js:2:1" } });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(fileRequests[0].url, "http://localhost:3000/api/error-events/client",
    "file pages use the same localhost API fallback as the main application");

  console.log(JSON.stringify({ ok: true, cases: 5 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
