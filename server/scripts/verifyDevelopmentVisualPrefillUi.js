const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const projectRoot = path.join(__dirname, "..", "..");
const workspace = require(path.join(projectRoot, "visualAnnotationWorkspace.js"));
const packageJson = JSON.parse(fs.readFileSync(path.join(projectRoot, "package.json"), "utf8"));
const stylesSource = fs.readFileSync(path.join(projectRoot, "styles.css"), "utf8");

function fakeRoot() {
  const listeners = new Map();
  let active = true;
  const ownerDocument = { activeElement: null };
  const sections = ["project", "import", "prefill", "workbench", "adjudication"].map((name) => ({
    dataset: { visualAnnotationSection: name },
    hidden: false
  }));
  const hosts = Object.fromEntries([
    "visualAnnotationProjectHost",
    "visualAnnotationImportHost",
    "visualAnnotationPrefillHost",
    "visualAnnotationAdjudicationHost"
  ].map((id) => {
    const host = {
      id,
      innerHTML: "",
      ownerDocument,
      focusCandidates: [],
      contains(element) { return element?.host === host; },
      querySelector(selector) { return host.querySelectorAll(selector)[0] || null; },
      querySelectorAll(selector) {
        const attribute = /^\[([^\]]+)\]$/.exec(selector)?.[1];
        return attribute ? host.focusCandidates.filter((candidate) => candidate.hasAttribute(attribute)) : [];
      }
    };
    return [id, host];
  }));
  const root = {
    hosts,
    ownerDocument,
    classList: {
      add(name) { if (name === "active") active = true; },
      remove(name) { if (name === "active") active = false; },
      contains(name) { return name === "active" && active; }
    },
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
    },
    focusDevelopmentControl(hostId, attribute, value = "") {
      const host = hosts[hostId];
      const element = () => ({
        host,
        getAttributeNames: () => [attribute],
        hasAttribute: (name) => name === attribute,
        getAttribute: (name) => name === attribute ? value : null,
        focus() { ownerDocument.activeElement = this; }
      });
      const previous = element();
      const replacement = element();
      host.focusCandidates = [replacement];
      ownerDocument.activeElement = previous;
      return { previous, replacement };
    },
    focusDevelopmentCheckbox(hostId, attribute, fieldId, values, focusedIndex) {
      const host = hosts[hostId];
      const element = (value) => ({
        host,
        type: "checkbox",
        value,
        getAttributeNames: () => [attribute, "type", "value"],
        hasAttribute: (name) => [attribute, "type", "value"].includes(name),
        getAttribute: (name) => name === attribute ? fieldId : name === "type" ? "checkbox" : name === "value" ? value : null,
        focus() { ownerDocument.activeElement = this; }
      });
      const previous = element(values[focusedIndex]);
      const replacements = values.map(element);
      host.focusCandidates = replacements;
      ownerDocument.activeElement = previous;
      return { previous, replacements };
    }
  };
  return root;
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
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => { resolve = resolvePromise; reject = rejectPromise; });
  return { promise, reject, resolve };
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
    maxProviderCallsPerImage: 2,
    smokeMaxProviderCallCount: 2,
    projectedRemainingImageCount: 2,
    projectedRemainingProviderCallCount: 4,
    projectedRemainingCallCount: 4,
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
      {
        sampleId: "sample-failed",
        state: states[2],
        attemptCount: 2,
        applicableFields: fields,
        failure: {
          category: "invalid_response",
          retryable: true,
          code: "INCOMPLETE_RESPONSE",
          finishReason: "length",
          providerRequestId: "request-safe-1",
          providerCallCount: 2,
          responseKeys: ["code", "data"]
        }
      }
    ]
  };
}

function twoExceptionBatch(states = ["ready", "ready", "failed"]) {
  const batch = reviewBatch(states);
  const second = batch.samples[1];
  second.sampleId = "sample-exception-2";
  second.reviewFlags = [{ fieldId: "number-field", reasons: ["low_confidence"] }];
  second.modelResult.values = second.modelResult.values.map((entry) => entry.fieldId === "number-field"
    ? { ...entry, confidence: 0.65 }
    : entry);
  return batch;
}

async function verify() {
  const operatorRoot = fakeRoot();
  workspace.create({
    root: operatorRoot,
    getCurrentUser: () => ({ id: "operator-1", role: "operator" }),
    request: async () => ({})
  });
  assert.doesNotMatch(operatorRoot.hosts.visualAnnotationPrefillHost.innerHTML, /data-development-prefill-smoke/, "non-admin UI must not expose development paid-call controls");

  const deniedRoot = fakeRoot();
  const deniedCapability = deferred();
  const deniedProject = { id: "project-denied", name: "Denied", status: "prepared", activePrefillBatchId: "formal-denied" };
  const deniedController = workspace.create({
    root: deniedRoot,
    getCurrentUser: () => ({ id: "admin-denied", role: "admin" }),
    request: async (requestPath) => {
      if (requestPath === "/api/auth/users") return { users: [] };
      if (requestPath === "/api/visual-annotations/projects?summary=true") return { projects: [deniedProject] };
      if (/\/metrics$/.test(requestPath)) return { metrics: null };
      if (requestPath.endsWith("/development-prefill/")) return deniedCapability.promise;
      if (requestPath.endsWith("/submissions/current")) return { submissions: [] };
      return {};
    }
  });
  await deniedController.activate();
  const deniedOpen = deniedController.openAdminProject("project-denied");
  await settle();
  assert.equal(deniedController.getDevelopmentPrefillState().capability, "unknown");
  assert.doesNotMatch(deniedRoot.hosts.visualAnnotationPrefillHost.innerHTML, /data-development-prefill-smoke/, "unknown capability never exposes paid controls");
  assert.doesNotMatch(deniedRoot.hosts.visualAnnotationProjectHost.innerHTML, /data-development-prefill-smoke/, "unknown capability stays hidden in every host");
  deniedCapability.reject(Object.assign(new Error("development access denied"), { status: 403 }));
  await deniedOpen;
  assert.equal(deniedController.getDevelopmentPrefillState().capability, "denied");
  assert.doesNotMatch(deniedRoot.hosts.visualAnnotationPrefillHost.innerHTML, /data-development-prefill-smoke/, "a deferred 403 never exposes paid controls");

  const genericNotFoundRoot = fakeRoot();
  const genericNotFoundProject = { id: "project-generic-404", name: "Missing route", status: "prepared", activePrefillBatchId: "formal-missing" };
  const genericNotFoundController = workspace.create({
    root: genericNotFoundRoot,
    getCurrentUser: () => ({ id: "admin-generic-404", role: "admin" }),
    request: async (requestPath) => {
      if (requestPath === "/api/auth/users") return { users: [] };
      if (requestPath === "/api/visual-annotations/projects?summary=true") return { projects: [genericNotFoundProject] };
      if (/\/metrics$/.test(requestPath)) return { metrics: null };
      if (requestPath.endsWith("/development-prefill/")) throw Object.assign(new Error("route not found"), { status: 404, code: "NOT_FOUND" });
      if (requestPath.endsWith("/submissions/current")) return { submissions: [] };
      return {};
    }
  });
  await genericNotFoundController.activate();
  await genericNotFoundController.openAdminProject("project-generic-404");
  assert.equal(genericNotFoundController.getDevelopmentPrefillState().capability, "unknown", "a noncanonical 404 cannot prove development capability");
  assert.doesNotMatch(genericNotFoundRoot.hosts.visualAnnotationPrefillHost.innerHTML, /data-development-prefill-smoke/, "a missing route never exposes paid controls");
  assert.doesNotMatch(genericNotFoundRoot.hosts.visualAnnotationProjectHost.innerHTML, /data-development-prefill-smoke/, "a generic project 404 stays hidden in every host");

  const root = fakeRoot();
  const requests = [];
  const confirmations = [];
  const timers = new Map();
  let timerSequence = 0;
  let currentBatch = null;
  let report = null;
  let initialBatchMissing = true;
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
    if (requestPath.endsWith("/development-prefill/")) {
      if (initialBatchMissing) {
        initialBatchMissing = false;
        throw Object.assign(new Error("batch not found"), { status: 404, code: "DEVELOPMENT_VISUAL_BATCH_NOT_FOUND" });
      }
      return { batch: currentBatch };
    }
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
  assert.equal(controller.getDevelopmentPrefillState().capability, "allowed", "an authorized batch-not-found response proves development capability");
  assert.match(root.hosts.visualAnnotationPrefillHost.innerHTML, /测试真实预标注/, "prepared admin projects expose the development capability");
  assert.match(root.hosts.visualAnnotationPrefillHost.innerHTML, /Simulation mode/, "formal simulation UI remains present");
  assert.match(root.hosts.visualAnnotationPrefillHost.innerHTML, /1 张图片（最多 2 次提供商调用）/, "smoke approval discloses one image and its repair-inclusive maximum");

  root.dispatch("click", eventTarget("[data-development-prefill-smoke]"));
  await settle();
  assert.equal(requests.at(-1).path, "/api/visual-annotations/projects/project-1/development-prefill/smoke");
  assert.deepEqual(requests.at(-1).options.body, { confirmPaidCall: true });
  assert.match(confirmations.at(-1), /1 张图片.*最多 2 次提供商调用/, "smoke confirmation discloses the repair-inclusive maximum");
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
  assert.match(html, /批准剩余 2 张图片（最多 4 次提供商调用）/);
  assert.match(html, /就绪 2/);
  assert.match(html, /失败 1/);
  assert.match(html, /data-development-prefill-retry="sample-failed"/);
  assert.match(html, /INCOMPLETE_RESPONSE/);
  assert.match(html, /finish: length/);
  assert.match(html, /request: request-safe-1/);
  assert.match(html, /calls: 2/);
  assert.match(html, /keys: code, data/);
  assert.doesNotMatch(html, /rawResponse|authorization|imageUrl/i);
  assert.match(html, /低置信度/);
  assert.match(html, /关键字段/);
  assert.match(html, /data-development-prefill-field="enum-field"/);
  assert.match(html, /data-development-prefill-field="string-field"/);
  assert.doesNotMatch(html, /data-development-prefill-field="array-field"/, "accepted fields are collapsed by default");
  assert.doesNotMatch(html, /data-development-prefill-field="number-field"/, "accepted fields are collapsed by default");
  assert.match(html, /查看全部/);
  assert.match(html, /development-visual-prefill-progress" role="status" aria-live="polite" aria-atomic="true"/, "polled progress is announced as a live status");
  assert.match(html, /data-development-prefill-view-all aria-expanded="false" aria-controls="development-visual-prefill-fields-prefill"/, "View all exposes disclosure state and ownership");
  assert.match(html, /id="development-visual-prefill-fields-prefill"/, "the disclosure controls the rendered field region");
  assert.match(html, /projects\/project-1\/samples\/sample-exception\/image/, "review uses the canonical authenticated sample image route");

  root.dispatch("click", eventTarget("[data-development-prefill-approve-remaining]"));
  await settle();
  const approveRequest = requests.findLast((entry) => entry.path.endsWith("/approve-remaining"));
  assert.deepEqual(approveRequest.options.body, { confirmRemainingCalls: true });
  assert.match(confirmations.at(-1), /2 张图片.*最多 4 次提供商调用/, "remaining approval names images and the maximum paid provider completions");

  const focus = root.focusDevelopmentControl("visualAnnotationPrefillHost", "data-development-prefill-view-all");
  controller.setDevelopmentReviewShowAll(true);
  assert.strictEqual(root.ownerDocument.activeElement, focus.replacement, "a focused disclosure control is restored after its panel rerenders");
  const allHtml = root.hosts.visualAnnotationPrefillHost.innerHTML;
  assert.match(allHtml, /data-development-prefill-view-all aria-expanded="true"/, "expanded disclosure state is exposed to assistive technology");
  assert.match(allHtml, /data-development-prefill-field="array-field"/);
  assert.match(allHtml, /data-development-prefill-field="number-field"/);
  assert.match(allHtml, /data-development-prefill-field-value="enum-field"/);
  assert.match(allHtml, /data-development-prefill-field-array="array-field"/);
  assert.match(allHtml, /type="number"/);
  assert.match(allHtml, /data-development-prefill-field-value="string-field"/);

  const arrayFocus = root.focusDevelopmentCheckbox("visualAnnotationPrefillHost", "data-development-prefill-field-array", "array-field", ["metal", "glass"], 1);
  controller.setDevelopmentReviewShowAll(true);
  assert.strictEqual(root.ownerDocument.activeElement, arrayFocus.replacements[1], "a focused array option is restored to the same checkbox after its panel rerenders");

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
  assert.match(confirmations.at(-1), /最多 2 次提供商调用/, "retry approval discloses its repair-inclusive maximum");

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

  const raceRoot = fakeRoot();
  const raceProject = { id: "project-race", name: "Race", status: "prepared", activePrefillBatchId: "formal-race" };
  let raceMode = "initial";
  let raceReads = 0;
  let raceBatch = twoExceptionBatch();
  const staleGet = deferred();
  const firstMutation = deferred();
  const secondMutation = deferred();
  const raceController = workspace.create({
    root: raceRoot,
    getCurrentUser: () => ({ id: "admin-race", role: "admin" }),
    confirm: () => true,
    request: async (requestPath) => {
      if (requestPath === "/api/auth/users") return { users: [] };
      if (requestPath === "/api/visual-annotations/projects?summary=true") return { projects: [raceProject] };
      if (/\/metrics$/.test(requestPath)) return { metrics: null };
      if (requestPath.endsWith("/submissions/current")) return { submissions: [] };
      if (requestPath.endsWith("/development-prefill/")) {
        raceReads += 1;
        if (raceMode === "stale-get") return staleGet.promise;
        return { batch: raceBatch };
      }
      if (requestPath.includes("/samples/sample-exception/confirm")) return firstMutation.promise;
      if (requestPath.includes("/samples/sample-exception-2/confirm")) return secondMutation.promise;
      return {};
    }
  });
  await raceController.activate();
  await raceController.openAdminProject("project-race");
  raceMode = "stale-get";
  const oldReload = raceController.reloadDevelopmentPrefill();
  await settle();
  raceRoot.dispatch("click", eventTarget("[data-development-prefill-confirm-sample]", {
    dataset: { developmentPrefillConfirmSample: "sample-exception" }
  }));
  await settle();
  firstMutation.resolve({ batch: twoExceptionBatch(["confirmed", "ready", "failed"]) });
  await settle();
  assert.equal(raceController.getDevelopmentPrefillState().batch.samples[0].state, "confirmed");
  assert.equal(raceController.getDevelopmentPrefillState().selectedSampleId, "sample-exception-2", "confirm image and next advances to the next ready exception");
  staleGet.resolve({ batch: twoExceptionBatch(["ready", "ready", "failed"]) });
  await oldReload;
  assert.equal(raceController.getDevelopmentPrefillState().batch.samples[0].state, "confirmed", "an older same-project GET cannot overwrite a newer mutation");

  raceMode = "initial";
  await raceController.reloadDevelopmentPrefill();
  const firstLateError = deferred();
  const secondSuccess = deferred();
  // Replace the settled deferreds for the mutation/mutation ordering case.
  firstMutation.promise = firstLateError.promise;
  secondMutation.promise = secondSuccess.promise;
  raceRoot.dispatch("click", eventTarget("[data-development-prefill-confirm-sample]", {
    dataset: { developmentPrefillConfirmSample: "sample-exception" }
  }));
  raceRoot.dispatch("click", eventTarget("[data-development-prefill-select-sample]", {
    dataset: { developmentPrefillSelectSample: "sample-exception-2" }
  }));
  raceRoot.dispatch("click", eventTarget("[data-development-prefill-confirm-sample]", {
    dataset: { developmentPrefillConfirmSample: "sample-exception-2" }
  }));
  await settle();
  raceBatch = twoExceptionBatch(["ready", "confirmed", "failed"]);
  secondSuccess.resolve({ batch: twoExceptionBatch(["ready", "confirmed", "failed"]) });
  await settle();
  firstLateError.reject(new Error("older mutation failed"));
  await settle();
  const orderedState = raceController.getDevelopmentPrefillState();
  assert.equal(orderedState.batch.samples[1].state, "confirmed", "an older mutation cannot overwrite a newer mutation response");
  assert.equal(orderedState.error, "", "an older mutation error cannot overwrite newer success state");

  raceMode = "initial";
  raceBatch = twoExceptionBatch();
  await raceController.reloadDevelopmentPrefill();
  const firstReverseSuccess = deferred();
  const secondReverseSuccess = deferred();
  firstMutation.promise = firstReverseSuccess.promise;
  secondMutation.promise = secondReverseSuccess.promise;
  const readsBeforeReverseSuccess = raceReads;
  raceRoot.dispatch("click", eventTarget("[data-development-prefill-confirm-sample]", {
    dataset: { developmentPrefillConfirmSample: "sample-exception" }
  }));
  raceRoot.dispatch("click", eventTarget("[data-development-prefill-select-sample]", {
    dataset: { developmentPrefillSelectSample: "sample-exception-2" }
  }));
  raceRoot.dispatch("click", eventTarget("[data-development-prefill-confirm-sample]", {
    dataset: { developmentPrefillConfirmSample: "sample-exception-2" }
  }));
  await settle();
  raceBatch = twoExceptionBatch(["ready", "confirmed", "failed"]);
  secondReverseSuccess.resolve({ batch: raceBatch });
  await settle();
  raceBatch = twoExceptionBatch(["confirmed", "confirmed", "failed"]);
  firstReverseSuccess.resolve({ batch: raceBatch });
  await settle();
  const convergedState = raceController.getDevelopmentPrefillState();
  assert.equal(raceReads, readsBeforeReverseSuccess + 1, "the final concurrent mutation settlement performs one authoritative GET even for a terminal snapshot");
  assert.deepEqual(convergedState.batch.samples.map((sample) => sample.state), ["confirmed", "confirmed", "failed"],
    "reverse-ordered successful commits converge to the latest server state");
  assert.match(raceRoot.hosts.visualAnnotationPrefillHost.innerHTML, /data-development-prefill-report>生成开发验证报告/,
    "terminal report controls become available without a manual refresh");

  const writeRoot = fakeRoot();
  const writeProject = { id: "project-write", name: "Write precedence", status: "prepared", activePrefillBatchId: "formal-write" };
  const writeTimers = new Map();
  let writeTimerId = 0;
  let writeReads = 0;
  let writeBatch = twoExceptionBatch(["ready", "pending", "failed"]);
  let writeMutation = deferred();
  let writeRetry = deferred();
  const writeController = workspace.create({
    root: writeRoot,
    getCurrentUser: () => ({ id: "admin-write", role: "admin" }),
    confirm: () => true,
    setTimeout: (callback, delay) => {
      const id = ++writeTimerId;
      writeTimers.set(id, { callback, delay });
      return id;
    },
    clearTimeout: (id) => writeTimers.delete(id),
    request: async (requestPath) => {
      if (requestPath === "/api/auth/users") return { users: [] };
      if (requestPath === "/api/visual-annotations/projects?summary=true") return { projects: [writeProject] };
      if (/\/metrics$/.test(requestPath)) return { metrics: null };
      if (requestPath.endsWith("/submissions/current")) return { submissions: [] };
      if (requestPath.endsWith("/development-prefill/")) {
        writeReads += 1;
        return { batch: writeBatch };
      }
      if (requestPath.includes("/samples/sample-exception/confirm")) return writeMutation.promise;
      if (requestPath.includes("/samples/sample-failed/retry")) return writeRetry.promise;
      return {};
    }
  });
  await writeController.activate();
  await writeController.openAdminProject("project-write");
  assert.equal(writeTimers.size, 1, "pending work schedules polling before a write begins");
  const successPollAttempt = [...writeTimers.values()][0];
  const readsBeforeSuccessWrite = writeReads;
  writeRoot.dispatch("click", eventTarget("[data-development-prefill-confirm-sample]", {
    dataset: { developmentPrefillConfirmSample: "sample-exception" }
  }));
  await settle();
  assert.equal(writeTimers.size, 0, "starting a mutation cancels its scheduled poll");
  await successPollAttempt.callback();
  await writeController.reloadDevelopmentPrefill();
  assert.equal(writeReads, readsBeforeSuccessWrite, "captured poll and manual reload attempts are suspended during a mutation");
  writeMutation.resolve({ batch: twoExceptionBatch(["confirmed", "pending", "failed"]) });
  await settle();
  assert.equal(writeController.getDevelopmentPrefillState().batch.samples[0].state, "confirmed", "mutation success remains authoritative over poll attempts");

  writeBatch = twoExceptionBatch(["ready", "pending", "failed"]);
  await writeController.reloadDevelopmentPrefill();
  const rejectionPollAttempt = [...writeTimers.values()][0];
  writeMutation = deferred();
  const readsBeforeRejectedWrite = writeReads;
  writeRoot.dispatch("click", eventTarget("[data-development-prefill-confirm-sample]", {
    dataset: { developmentPrefillConfirmSample: "sample-exception" }
  }));
  await settle();
  assert.equal(writeTimers.size, 0, "a second mutation also cancels polling");
  await rejectionPollAttempt.callback();
  await writeController.reloadDevelopmentPrefill();
  assert.equal(writeReads, readsBeforeRejectedWrite, "polling stays suspended until a rejected mutation settles");
  writeMutation.reject(new Error("confirmation validation failed"));
  await settle();
  const rejectedWriteState = writeController.getDevelopmentPrefillState();
  assert.equal(rejectedWriteState.error, "confirmation validation failed", "mutation rejection remains visible and cannot be superseded by a poll");
  assert.equal(rejectedWriteState.batch.samples[0].state, "ready");

  writeBatch = twoExceptionBatch(["ready", "pending", "failed"]);
  await writeController.reloadDevelopmentPrefill();
  writeMutation = deferred();
  writeRetry = deferred();
  writeRoot.dispatch("click", eventTarget("[data-development-prefill-confirm-sample]", {
    dataset: { developmentPrefillConfirmSample: "sample-exception" }
  }));
  writeRoot.dispatch("click", eventTarget("[data-development-prefill-retry]", {
    dataset: { developmentPrefillRetry: "sample-failed" }
  }));
  await settle();
  assert.equal(writeTimers.size, 0, "concurrent mutations keep polling suspended");
  writeRetry.resolve({ batch: twoExceptionBatch(["ready", "pending", "pending"]) });
  await settle();
  assert.equal(writeTimers.size, 0, "newest-first settlement stays suspended while the older mutation remains");
  writeMutation.resolve({ batch: twoExceptionBatch(["confirmed", "pending", "failed"]) });
  await settle();
  assert.equal(writeTimers.size, 1, "the final stale mutation settlement resumes polling for remaining work");

  const pollRoot = fakeRoot();
  const pollProject = { id: "project-poll", name: "Poll", status: "prepared", activePrefillBatchId: "formal-poll" };
  const pollFailure = deferred();
  const pollTimers = new Map();
  let pollTimerId = 0;
  let pollRead = 0;
  const pollController = workspace.create({
    root: pollRoot,
    getCurrentUser: () => ({ id: "admin-poll", role: "admin" }),
    setTimeout: (callback, delay) => {
      const id = ++pollTimerId;
      pollTimers.set(id, { callback, delay });
      return id;
    },
    clearTimeout: (id) => pollTimers.delete(id),
    request: async (requestPath) => {
      if (requestPath === "/api/auth/users") return { users: [] };
      if (requestPath === "/api/visual-annotations/projects?summary=true") return { projects: [pollProject] };
      if (/\/metrics$/.test(requestPath)) return { metrics: null };
      if (requestPath.endsWith("/submissions/current")) return { submissions: [] };
      if (requestPath.endsWith("/development-prefill/")) {
        pollRead += 1;
        if (pollRead === 1) return { batch: twoExceptionBatch(["pending", "ready", "failed"]) };
        return pollFailure.promise;
      }
      return {};
    }
  });
  await pollController.activate();
  await pollController.openAdminProject("project-poll");
  assert.equal(pollTimers.size, 1, "a pending batch schedules one poll");
  const deferredPoll = [...pollTimers.values()][0];
  pollTimers.clear();
  const pollOperation = deferredPoll.callback();
  await settle();
  pollRoot.classList.remove("active");
  pollFailure.reject(new Error("late poll failure"));
  await pollOperation;
  const deactivatedPollState = pollController.getDevelopmentPrefillState();
  assert.equal(deactivatedPollState.error, "", "a rejected poll cannot write an error after view deactivation");
  assert.equal(deactivatedPollState.polling, false, "a rejected poll cannot reschedule after view deactivation");
  assert.doesNotMatch(pollRoot.hosts.visualAnnotationProjectHost.innerHTML, /late poll failure/, "a rejected stale poll cannot rerender obsolete errors");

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
  console.log(JSON.stringify({ ok: true, controls: 4, exactConfirmations: true, terminalPolling: true, terminalMutationConvergence: true, accessibility: true, staleGuards: true, providerCalls: 0 }, null, 2));
}

verify().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
