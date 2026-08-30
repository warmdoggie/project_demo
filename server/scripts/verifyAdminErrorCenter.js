const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const {
  groupErrorEvents,
  renderErrorGroups
} = require("../../adminErrorCenter");

const events = [
  {
    id: "error_new",
    fingerprint: "same-fingerprint",
    source: "api",
    severity: "error",
    errorCode: "PROVIDER_FAILED",
    message: '<script>alert("unsafe")</script>',
    actorId: "user_2",
    createdAt: "2026-08-26T08:05:00.000Z",
    stackPreview: "at latest (/srv/frame/server.js:20:1)"
  },
  {
    id: "error_old",
    fingerprint: "same-fingerprint",
    source: "api",
    severity: "error",
    errorCode: "PROVIDER_FAILED",
    message: "Provider failed",
    actorId: "user_1",
    createdAt: "2026-08-26T08:00:00.000Z"
  },
  {
    id: "error_browser",
    fingerprint: "browser-fingerprint",
    source: "browser",
    severity: "error",
    errorCode: "BROWSER_UNCAUGHT_ERROR",
    message: "Render failed",
    actorId: "user_1",
    createdAt: "2026-08-26T08:02:00.000Z"
  }
];

const groups = groupErrorEvents(events);
assert.equal(groups.length, 2, "matching fingerprints are grouped into one incident");
assert.equal(groups[0].fingerprint, "same-fingerprint", "groups are ordered by their latest occurrence");
assert.equal(groups[0].count, 2, "the incident exposes its occurrence count");
assert.equal(groups[0].affectedActors, 2, "the incident counts distinct affected actors");
assert.equal(groups[0].firstSeenAt, "2026-08-26T08:00:00.000Z");
assert.equal(groups[0].lastSeenAt, "2026-08-26T08:05:00.000Z");

const html = renderErrorGroups(groups);
assert.match(html, /2\s*次/, "the rendered incident shows its occurrence count");
assert.match(html, /未记录回归测试/, "missing regression evidence is explicit instead of implied");
assert.doesNotMatch(html, /<script>alert/, "recorded production text cannot inject markup into the admin page");
assert.match(html, /&lt;script&gt;/, "recorded production text remains readable after escaping");

async function verifyBrowserBoot() {
  const listeners = {};
  const elements = new Map();
  const element = (selector) => {
    if (!elements.has(selector)) elements.set(selector, {
      addEventListener() {},
      disabled: false,
      innerHTML: "",
      textContent: "",
      value: ""
    });
    return elements.get(selector);
  };
  const root = { querySelector: element };
  const browserWindow = {
    addEventListener(type, listener) { listeners[type] = listener; },
    document: { querySelector: () => root }
  };
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({ data: { errorEvents: events } })
  });
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, "..", "..", "adminErrorCenter.js"), "utf8"),
    { window: browserWindow, fetch: fetchImpl, Date, Map, Set }
  );
  listeners.DOMContentLoaded();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.match(element("[data-error-list]").innerHTML, /PROVIDER_FAILED/,
    "the browser entrypoint loads and renders production errors after DOMContentLoaded");
}

verifyBrowserBoot()
  .then(() => process.stdout.write(`${JSON.stringify({ ok: true, cases: 11 })}\n`))
  .catch((error) => {
    process.stderr.write(`${error.stack || error.message}\n`);
    process.exitCode = 1;
  });
