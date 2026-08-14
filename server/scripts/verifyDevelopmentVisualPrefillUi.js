const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const projectRoot = path.join(__dirname, "..", "..");
const workspace = require(path.join(projectRoot, "visualAnnotationWorkspace.js"));
const packageJson = JSON.parse(fs.readFileSync(path.join(projectRoot, "package.json"), "utf8"));
const stylesSource = fs.readFileSync(path.join(projectRoot, "styles.css"), "utf8");

function fakeRoot() {
  const listeners = new Map();
  const sections = ["project", "import", "prefill", "workbench", "adjudication"].map((name) => ({
    dataset: { visualAnnotationSection: name },
    hidden: false
  }));
  const hosts = Object.fromEntries([
    "visualAnnotationProjectHost",
    "visualAnnotationImportHost",
    "visualAnnotationPrefillHost",
    "visualAnnotationAdjudicationHost"
  ].map((id) => [id, { id, innerHTML: "" }]));
  return {
    hosts,
    addEventListener(type, listener) {
      listeners.set(type, [...(listeners.get(type) || []), listener]);
    },
    dispatch(type, target) {
      const event = { target, preventDefault() {} };
      (listeners.get(type) || []).forEach((listener) => listener(event));
      return event;
    },
    querySelector(selector) {
      return selector.startsWith("#") ? hosts[selector.slice(1)] || null : null;
    },
    querySelectorAll(selector) {
      return selector === "[data-visual-annotation-section]" ? sections : [];
    }
  };
}

function eventTarget(selectors, properties = {}) {
  const accepted = new Set(Array.isArray(selectors) ? selectors : [selectors]);
  return {
    dataset: {},
    matches: (selector) => accepted.has(selector),
    ...properties
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

async function settle() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

const fields = [
  { fieldId: "enum-field", domainId: "D01", nameZh: "枚举字段", dataType: "enum", allowedValues: ["matte", "glossy"], evidenceType: "observation", errorSeverity: "critical" },
  { fieldId: "array-field", domainId: "D01", nameZh: "数组字段", dataType: "array", allowedValues: ["metal", "glass"], evidenceType: "fact", errorSeverity: "minor" },
  { fieldId: "number-field", domainId: "D02", nameZh: "数值字段", dataType: "number", allowedValues: ["0_to_1"], evidenceType: "observation", errorSeverity: "major" },
  { fieldId: "string-field", domainId: "D02", nameZh: "文本字段", dataType: "string", allowedValues: ["color_value"], evidenceType: "observation", errorSeverity: "major" }
];

function value(fieldId, state, fieldValue, confidence, evidenceRegions = []) {
  return { fieldId, state, value: fieldValue, confidence, evidenceRegions, note: `${fieldId} note` };
}

function reviewBatch(states = ["ready", "ready", "failed"]) {
  const exceptionValues = [
    value("enum-field", "observed", "matte", 0.62, [{ x: 0.1, y: 0.2, width: 0.3, height: 0.4 }]),
    value("array-field", "observed", ["metal"], 0.98),
    value("number-field", "observed", 0.5, 0.98, [{ x: 0, y: 0, width: 1, height: 1 }]),
    value("string-field", "unknown", null, 0.72)
  ];
  const acceptedValues = exceptionValues.map((entry) => ({ ...entry, confidence: 0.98 }));
  return {
    id: "batch-1",
    projectId: "project-1",
    ontologyVersion: "visual-ontology-v2",
    smokeSampleId: "sample-exception",
    totalImageCount: 3,
    projectedRemainingCallCount: 2,
    provider: "qwen",
    requestedModel: "qwen-vl-requested",
    resolvedModel: "qwen-vl-resolved",
    samples: [
      {
        sampleId: "sample-exception",
        state: states[0],
        attemptCount: 1,
        applicableFields: fields,
        modelResult: {
          values: exceptionValues,
          repaired: false,
          provenance: {
            provider: "qwen",
            requestedModel: "qwen-vl-requested",
            resolvedModel: "qwen-vl-resolved",
            providerLatencyMs: 321,
            usage: { available: true, promptTokens: 100, completionTokens: 20, totalTokens: 120 }
          }
        },
        reviewFlags: [
          { fieldId: "enum-field", reasons: ["low_confidence", "critical"] },
          { fieldId: "string-field", reasons: ["unknown", "missing_evidence"] }
        ]
      },
      {
        sampleId: "sample-clean",
        state: states[1],
        attemptCount: 1,
        applicableFields: fields,
        modelResult: { values: acceptedValues, repaired: false, provenance: {} },
        reviewFlags: []
      },
      { sampleId: "sample-failed", state: states[2], attemptCount: 2, applicableFields: fields, failure: { category: "timeout", retryable: true } }
    ]
  };
}

async function verify() {
  const operatorRoot = fakeRoot();
  workspace.create({
    root: operatorRoot,
    getCurrentUser: () => ({ id: "operator-1", role: "operator" }),
    request: async () => ({})
  });
  assert.doesNotMatch(operatorRoot.hosts.visualAnnotationPrefillHost.innerHTML, /data-development-prefill-smoke/, "non-admin UI must not expose development paid-call controls");

  const root = fakeRoot();
  const requests = [];
  const confirmations = [];
  const timers = new Map();
  let timerSequence = 0;
  let currentBatch = null;
  let report = null;
  const projects = [
    { id: "project-1", name: "Prepared One", status: "prepared", activePrefillBatchId: "formal-batch" },
    { id: "project-2", name: "Prepared Two", status: "prepared", activePrefillBatchId: "formal-batch-2" }
  ];

  const request = async (requestPath, options = {}) => {
    requests.push({ path: requestPath, options });
    if (requestPath === "/api/auth/users") return { users: [] };
    if (requestPath === "/api/visual-annotations/projects?summary=true") return { projects };
    if (/\/metrics$/.test(requestPath)) return { metrics: null };
    if (requestPath.endsWith("/development-prefill/smoke")) {
      currentBatch = reviewBatch(["pending", "pending", "failed"]);
      return { batch: currentBatch };
    }
    if (requestPath.endsWith("/development-prefill/approve-remaining")) return { batch: currentBatch };
    if (/\/development-prefill\/samples\/sample-failed\/retry$/.test(requestPath)) {
      currentBatch = reviewBatch(["ready", "ready", "pending"]);
      return { batch: currentBatch };
    }
    if (/\/development-prefill\/samples\/sample-exception\/confirm$/.test(requestPath)) {
      currentBatch = reviewBatch(["confirmed", "ready", "failed"]);
      currentBatch.samples[0].finalValues = options.body.values;
      currentBatch.samples[0].changedFieldIds = ["enum-field"];
      return { batch: currentBatch };
    }
    if (requestPath.endsWith("/development-prefill/bulk-confirm")) {
      currentBatch = reviewBatch(["confirmed", "confirmed", "failed"]);
      return { batch: currentBatch };
    }
    if (requestPath.endsWith("/development-prefill/report") && options.method === "POST") {
      report = {
        labels: ["Development validation", "AI prefill", "Single human review", "Not a blind A/B experiment"],
        totalImageCount: 3,
        successfulImageCount: 2,
        failedImageCount: 1,
        reviewRatio: 0.5,
        modificationRate: 0.25
      };
      return { report };
    }
    if (requestPath.endsWith("/development-prefill/report")) return { report };
    if (requestPath.endsWith("/development-prefill/")) return { batch: currentBatch };
    if (requestPath.endsWith("/submissions/current")) return { submissions: [] };
    return {};
  };

  const controller = workspace.create({
    root,
    getCurrentUser: () => ({ id: "admin-1", role: "admin" }),
    request,
    confirm: (message) => { confirmations.push(message); return true; },
    setTimeout: (callback, delay) => {
      const id = ++timerSequence;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout: (id) => timers.delete(id)
  });
  await controller.activate();
  await controller.openAdminProject("project-1");
  assert.match(root.hosts.visualAnnotationPrefillHost.innerHTML, /测试真实预标注/, "prepared admin projects expose the development capability");
  assert.match(root.hosts.visualAnnotationPrefillHost.innerHTML, /Simulation mode/, "formal simulation UI remains present");

  root.dispatch("click", eventTarget("[data-development-prefill-smoke]"));
  await settle();
  assert.equal(requests.at(-1).path, "/api/visual-annotations/projects/project-1/development-prefill/smoke");
  assert.deepEqual(requests.at(-1).options.body, { confirmPaidCall: true });
  assert.match(confirmations.at(-1), /1/, "smoke confirmation names the exact paid-call count");
  assert.equal(timers.size, 1, "pending samples start compact polling");

  currentBatch = reviewBatch(["ready", "ready", "failed"]);
  const poll = [...timers.values()][0];
  timers.clear();
  await poll.callback();
  await settle();
  assert.equal(timers.size, 0, "terminal ready/failed samples stop polling");

  const html = root.hosts.visualAnnotationPrefillHost.innerHTML;
  assert.match(html, /qwen-vl-resolved/);
  assert.match(html, /321 ms/);
  assert.match(html, /120/);
  assert.match(html, /批准剩余 2 次调用/);
  assert.match(html, /就绪 2/);
  assert.match(html, /失败 1/);
  assert.match(html, /data-development-prefill-retry="sample-failed"/);
  assert.match(html, /低置信度/);
  assert.match(html, /关键字段/);
  assert.match(html, /data-development-prefill-field="enum-field"/);
  assert.match(html, /data-development-prefill-field="string-field"/);
  assert.doesNotMatch(html, /data-development-prefill-field="array-field"/, "accepted fields are collapsed by default");
  assert.doesNotMatch(html, /data-development-prefill-field="number-field"/, "accepted fields are collapsed by default");
  assert.match(html, /查看全部/);
  assert.match(html, /projects\/project-1\/samples\/sample-exception\/image/, "review uses the canonical authenticated sample image route");

  root.dispatch("click", eventTarget("[data-development-prefill-approve-remaining]"));
  await settle();
  const approveRequest = requests.findLast((entry) => entry.path.endsWith("/approve-remaining"));
  assert.deepEqual(approveRequest.options.body, { confirmRemainingCalls: true });
  assert.match(confirmations.at(-1), /2/, "remaining approval names the exact paid-call count");

  controller.setDevelopmentReviewShowAll(true);
  const allHtml = root.hosts.visualAnnotationPrefillHost.innerHTML;
  assert.match(allHtml, /data-development-prefill-field="array-field"/);
  assert.match(allHtml, /data-development-prefill-field="number-field"/);
  assert.match(allHtml, /data-development-prefill-field-value="enum-field"/);
  assert.match(allHtml, /data-development-prefill-field-array="array-field"/);
  assert.match(allHtml, /type="number"/);
  assert.match(allHtml, /data-development-prefill-field-value="string-field"/);

  root.dispatch("change", eventTarget("[data-development-prefill-field-value]", {
    dataset: { developmentPrefillFieldValue: "enum-field" },
    value: "glossy"
  }));
  root.dispatch("click", eventTarget("[data-development-prefill-confirm-sample]", {
    dataset: { developmentPrefillConfirmSample: "sample-exception" }
  }));
  await settle();
  const confirmRequest = requests.findLast((entry) => entry.path.endsWith("/samples/sample-exception/confirm"));
  assert.equal(confirmRequest.options.method, "PATCH");
  assert.equal(confirmRequest.options.body.values.length, 4, "whole-image confirmation submits the complete record");
  assert.equal(confirmRequest.options.body.values.find((entry) => entry.fieldId === "enum-field").value, "glossy");
  assert.deepEqual(confirmRequest.options.body.values.find((entry) => entry.fieldId === "array-field").value, ["metal"]);
  assert.deepEqual(confirmRequest.options.body.values.find((entry) => entry.fieldId === "enum-field").evidenceRegions, [{ x: 0.1, y: 0.2, width: 0.3, height: 0.4 }]);
  assert.deepEqual(confirmRequest.options.body.resolvedFieldIds, ["enum-field", "string-field"]);
  assert.match(root.hosts.visualAnnotationPrefillHost.innerHTML, /data-development-prefill-field-value="enum-field" disabled/, "confirmed whole-image values are read-only");

  currentBatch = reviewBatch(["confirmed", "ready", "failed"]);
  await controller.reloadDevelopmentPrefill();
  root.dispatch("click", eventTarget("[data-development-prefill-bulk-confirm]"));
  await settle();
  const bulkRequest = requests.findLast((entry) => entry.path.endsWith("/bulk-confirm"));
  assert.deepEqual(bulkRequest.options.body, { confirm: true, sampleIds: ["sample-clean"] });
  assert.match(confirmations.at(-1), /sample-clean/);
  assert.match(confirmations.at(-1), /1/);

  root.dispatch("click", eventTarget("[data-development-prefill-retry]", {
    dataset: { developmentPrefillRetry: "sample-failed" }
  }));
  await settle();
  assert.equal(requests.findLast((entry) => entry.path.includes("sample-failed/retry")).options.method, "POST");
  assert.match(confirmations.at(-1), /费用/);

  currentBatch = reviewBatch(["confirmed", "confirmed", "failed"]);
  await controller.reloadDevelopmentPrefill();
  root.dispatch("click", eventTarget("[data-development-prefill-report]"));
  await settle();
  const reportHtml = root.hosts.visualAnnotationPrefillHost.innerHTML;
  assert.match(reportHtml, /Development validation/);
  assert.match(reportHtml, /AI prefill/);
  assert.match(reportHtml, /Single human review/);
  assert.match(reportHtml, /Not a blind A\/B experiment/);

  currentBatch = reviewBatch(["pending", "running", "failed"]);
  await controller.reloadDevelopmentPrefill();
  assert.equal(timers.size, 1);
  controller.showSection("workbench");
  assert.equal(timers.size, 0, "leaving the prefill panel cancels polling");

  const staleRoot = fakeRoot();
  const staleBatch = deferred();
  let staleUser = { id: "admin-old", role: "admin" };
  const staleController = workspace.create({
    root: staleRoot,
    getCurrentUser: () => staleUser,
    request: async (requestPath) => {
      if (requestPath === "/api/auth/users") return { users: [] };
      if (requestPath === "/api/visual-annotations/projects?summary=true") return { projects: [projects[0]] };
      if (/\/metrics$/.test(requestPath)) return { metrics: null };
      if (requestPath.endsWith("/development-prefill/")) return staleBatch.promise;
      return {};
    }
  });
  await staleController.activate();
  const staleLoad = staleController.openAdminProject("project-1");
  await settle();
  staleUser = { id: "operator-new", role: "operator" };
  await staleController.onCurrentUserChanged(staleUser);
  staleBatch.resolve({ batch: reviewBatch() });
  await staleLoad;
  assert.equal(staleController.getDevelopmentPrefillState().batch, null, "late prior-identity batches are ignored");
  assert.doesNotMatch(staleRoot.hosts.visualAnnotationPrefillHost.innerHTML, /sample-exception/, "late prior-identity data never re-enters the DOM");

  assert.equal(packageJson.scripts["verify:development-visual-prefill-ui"], "node server/scripts/verifyDevelopmentVisualPrefillUi.js");
  assert.match(stylesSource, /\.development-visual-prefill-panel\s*\{/);
  assert.match(stylesSource, /\.development-visual-prefill-reason\s*\{/);
  assert.match(stylesSource, /\.development-visual-prefill-field-critical\s*\{/);
  assert.match(stylesSource, /\.development-visual-prefill-review-grid\s*\{/);
  console.log(JSON.stringify({ ok: true, controls: 4, exactConfirmations: true, terminalPolling: true, staleGuards: true, providerCalls: 0 }, null, 2));
}

verify().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
