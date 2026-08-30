const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const projectRoot = path.join(__dirname, "..", "..");
const read = (file) => fs.readFileSync(path.join(projectRoot, file), "utf8");
const exists = (file) => fs.existsSync(path.join(projectRoot, file));

assert.ok(exists("visualResearchWorkspace.js"), "visualResearchWorkspace.js should exist");

const { createVisualResearchWorkspace: createWorkspace } = require(path.join(projectRoot, "visualResearchWorkspace.js"));
function createVisualResearchWorkspace(options = {}) {
  return createWorkspace({
    clock: () => new Date("2026-08-15T00:10:00.000Z"),
    ...options
  });
}
const navigationHtml = read("index.html");
const app = read("app.js");
const css = read("styles.css");
const server = read("server/index.js");
const annotationWorkspace = require(path.join(projectRoot, "visualAnnotationWorkspace.js"));
const packageJson = JSON.parse(read("package.json"));

function rootDouble(inputs = {}) {
  const listeners = new Map();
  return {
    hidden: false,
    innerHTML: "",
    addEventListener(type, listener) { listeners.set(type, listener); },
    removeEventListener(type, listener) {
      if (listeners.get(type) === listener) listeners.delete(type);
    },
    querySelector(selector) { return inputs[selector] || null; },
    dispatch(type, target, event = {}) {
      return listeners.get(type)?.({ target, preventDefault() {}, ...event });
    },
    listenerCount: () => listeners.size
  };
}

function eventTarget(selector, extraDataset = {}) {
  const match = selector.match(/^\[data-([a-z0-9-]+)(?:="([^"]+)")?\]$/);
  assert.ok(match, `Unsupported test selector: ${selector}`);
  const property = match[1].replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
  const target = {
    dataset: { [property]: match[2] || "", ...extraDataset },
    matches: (candidate) => candidate === selector,
    closest: (candidate) => candidate === selector ? target : null
  };
  return target;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
  return { promise, resolve, reject };
}

const baseSamples = [
  { sampleId: "sample-1", referenceAssetId: "asset-1", status: "ready", attempts: 1 },
  { sampleId: "sample-2", referenceAssetId: "asset-2", status: "waiting", attempts: 0 },
  { sampleId: "sample-3", referenceAssetId: "asset-3", status: "waiting", attempts: 0 },
  { sampleId: "sample-4", referenceAssetId: "asset-4", status: "waiting", attempts: 0 }
];

function operationQuote(phase, operations, digest, sampleId = null, expiresAt = new Date(Date.now() + 60_000).toISOString()) {
  const observationImages = operations.observation;
  const maximumObservationProviderRequests = observationImages * 2;
  const synthesisRequests = operations.synthesis;
  return {
    id: `quote-${phase}-${sampleId || "run"}`,
    digest,
    phase,
    sampleId,
    provider: "provider-test",
    requestedModel: "vision-test",
    providerContractDigest: "a".repeat(64),
    operations,
    totalCalls: operations.observation + operations.synthesis,
    observationImages,
    primaryObservationRequests: observationImages,
    conditionalRepairRequests: observationImages,
    maximumObservationProviderRequests,
    synthesisRequests,
    maximumProviderRequests: maximumObservationProviderRequests + synthesisRequests,
    observationCostCny: 0.25,
    synthesisCostCny: 0.75,
    estimatedCostCny: Number((operations.observation * 0.25 + operations.synthesis * 0.75).toFixed(2)),
    maximumEstimatedCostCny: Number((maximumObservationProviderRequests * 0.25 + synthesisRequests * 0.75).toFixed(2)),
    createdAt: "2026-08-15T00:00:00.000Z",
    expiresAt,
    confirmedBy: null,
    confirmedAt: null,
    consumed: { observation: 0, synthesis: 0 },
    remaining: operations
  };
}

function runFixture(overrides = {}) {
  return {
    id: "run-1",
    projectId: "project-1",
    ownerUserId: "owner-1",
    researchQuestion: "总结商品主图的视觉规律",
    status: "awaiting_remaining_approval",
    model: { provider: "provider-test", requestedModel: "vision-test" },
    approvals: {
      smoke: { imageCount: 1, estimatedCalls: 1, estimatedCostCny: 0.1 },
      remaining: null
    },
    counts: { total: 4, waiting: 3, pending: 0, running: 0, ready: 1, failed: 0, excluded: 0, analysisDenominator: 4 },
    denominators: { curated: 4, included: 4, ready: 1, failed: 0, excluded: 0 },
    samples: baseSamples,
    synthesis: null,
    synthesisWork: { status: "waiting_approval", attempts: 0, failure: null },
    decisions: [],
    knowledgeSnapshotId: null,
    availableTaskScopes: [{ category: "face", slotId: "hero" }],
    ...overrides
  };
}

const rule = {
  ruleId: "rule-hero-centered",
  section: "compositionTargets",
  statement: "主图中的商品主体通常居中，并保留均衡留白。",
  appliesTo: { categories: ["面部护理"], slots: ["主图"] },
  supportingEvidence: [
    { sampleId: "sample-1", fieldIds: ["D01.F001"] },
    { sampleId: "sample-3", fieldIds: ["D03.F021"] }
  ],
  contradictingEvidence: [{ sampleId: "sample-4", fieldIds: ["D03.F021"] }],
  confidence: 0.82,
  evidenceStrength: "curated_correlation",
  evidenceProvenance: null,
  requiresOwnerDecision: true,
  rationale: "三张可用图片中有两张呈现稳定的居中层级，一张为明显例外。"
};

const decisionRun = runFixture({
  status: "awaiting_decisions",
  approvals: {
    smoke: { imageCount: 1, estimatedCalls: 1, estimatedCostCny: 0.1 },
    remaining: { imageCount: 3, estimatedCalls: 3, estimatedCostCny: 0.3 }
  },
  counts: { total: 4, waiting: 0, pending: 0, running: 0, ready: 3, failed: 1, excluded: 0, analysisDenominator: 4 },
  denominators: { curated: 4, included: 4, ready: 3, failed: 1, excluded: 0 },
  samples: [
    baseSamples[0],
    { ...baseSamples[1], status: "ready", attempts: 1 },
    { ...baseSamples[2], status: "ready", attempts: 1 },
    { ...baseSamples[3], status: "failed", attempts: 2, failure: { category: "network", retryable: true } }
  ],
  synthesis: {
    summary: "主图在主体层级和留白上呈现稳定倾向。",
    rules: [rule],
    denominators: { curated: 4, included: 4, ready: 3, failed: 1, excluded: 0 }
  },
  criticalRuleIds: ["rule-hero-centered"]
});

const optionalRule = {
  ...rule,
  ruleId: "rule-optional-palette",
  statement: "图片集通常采用低饱和背景。",
  supportingEvidence: [{ sampleId: "sample-3", fieldIds: ["D07.F051"] }],
  contradictingEvidence: [],
  requiresOwnerDecision: false
};

function publishableRun(decisions) {
  return runFixture({
    status: "awaiting_decisions",
    approvals: {
      smoke: { imageCount: 1, estimatedCalls: 1, estimatedCostCny: 0.1 },
      remaining: { imageCount: 3, estimatedCalls: 3, estimatedCostCny: 0.3 }
    },
    counts: { total: 4, waiting: 0, pending: 0, running: 0, ready: 4, failed: 0, excluded: 0, analysisDenominator: 4 },
    denominators: { curated: 4, included: 4, ready: 4, failed: 0, excluded: 0 },
    samples: baseSamples.map((sample) => ({ ...sample, status: "ready", attempts: 1 })),
    synthesis: {
      summary: "可发布的规律集合。",
      rules: [rule, optionalRule],
      denominators: { curated: 4, included: 4, ready: 4, failed: 0, excluded: 0 }
    },
    decisions,
    criticalRuleIds: ["rule-hero-centered"]
  });
}

async function main() {
  const inputs = {
    '[data-rule-edit-statement="rule-hero-centered"]': { value: "" },
    '[data-rule-edit-rationale="rule-hero-centered"]': { value: "保留更多呼吸感" }
  };
  const root = rootDouble(inputs);
  const requests = [];
  let currentRun = runFixture();
  const request = async (requestPath, options = {}) => {
    requests.push({ path: requestPath, options });
    if (options.method === "GET") return { run: currentRun };
    if (requestPath.endsWith("/quotes")) {
      const { phase, sampleId = null } = options.body;
      const operations = phase === "synthesis_retry"
        ? { observation: 0, synthesis: 1 }
        : { observation: phase === "completion" ? 3 : 1, synthesis: phase === "completion" ? 1 : 0 };
      return { quote: operationQuote(phase, operations, `${phase}-digest`, sampleId) };
    }
    return { run: currentRun, knowledgeSnapshot: { payloadDigest: "digest-1" } };
  };

  const controller = createVisualResearchWorkspace({
    root,
    request,
    getCurrentUser: () => ({ id: "owner-1", role: "operator" }),
    pollDelayMs: 25
  });
  assert.match(navigationHtml, /AI 视觉研究/);
  assert.match(root.innerHTML, /图片集/);
  assert.match(root.innerHTML, /AI 分析/);
  assert.match(root.innerHTML, /规律总结/);
  assert.match(root.innerHTML, /应用验证/);
  assert.doesNotMatch(root.innerHTML, /D01\.F001/);
  assert.match(root.innerHTML, /查看分析细节/);
  assert.match(root.innerHTML, /role="tablist"/);
  assert.match(root.innerHTML, /role="tab"[^>]+aria-controls="visual-research-panel-images"/);
  assert.match(root.innerHTML, /id="visual-research-panel-images"[^>]+role="tabpanel"[^>]+aria-labelledby="visual-research-tab-images"/);

  const quoteRoot = rootDouble({ "[data-visual-research-task-scope]": { value: "0" } });
  const quoteRequests = [];
  const oneImageRun = runFixture({
    status: "awaiting_remaining_approval",
    samples: [baseSamples[0]],
    counts: { total: 1, waiting: 0, pending: 0, running: 0, ready: 1, failed: 0, excluded: 0, analysisDenominator: 1 },
    denominators: { curated: 1, included: 1, ready: 1, failed: 0, excluded: 0 }
  });
  const quoteController = createVisualResearchWorkspace({
    root: quoteRoot,
    getCurrentUser: () => ({ id: "owner-1", role: "operator" }),
    request: async (requestPath, options = {}) => {
      quoteRequests.push({ path: requestPath, options });
      if (options.method === "GET") return { run: oneImageRun };
      if (requestPath.endsWith("/quotes")) return { quote: operationQuote("completion", { observation: 0, synthesis: 1 }, "completion-digest") };
      if (requestPath.endsWith("/approve-remaining")) return { run: { ...oneImageRun, status: "awaiting_synthesis" } };
      throw new Error(`Unexpected quote request: ${options.method} ${requestPath}`);
    }
  });
  await quoteController.loadRun("run-1");
  assert.match(quoteRoot.innerHTML, /provider-test/);
  assert.match(quoteRoot.innerHTML, /vision-test/);
  assert.match(quoteRoot.innerHTML, /观察图片[\s\S]*?<dd>0<\/dd>/);
  assert.match(quoteRoot.innerHTML, /综合请求[\s\S]*?<dd>1<\/dd>/);
  assert.match(quoteRoot.innerHTML, /最高预估费用/);
  await quoteRoot.dispatch("click", eventTarget("[data-visual-research-confirm-completion]"));
  assert.deepEqual(quoteRequests.at(-1).options.body, { confirm: true, quoteDigest: "completion-digest" });

  const bundleQuoteRoot = rootDouble();
  const bundleQuoteController = createVisualResearchWorkspace({
    root: bundleQuoteRoot,
    getCurrentUser: () => ({ id: "owner-1", role: "operator" }),
    request: async (requestPath, options = {}) => {
      if (options.method === "GET") return { run: runFixture({ status: "awaiting_smoke_approval", approvals: { smoke: null, remaining: null } }) };
      if (requestPath.endsWith("/quotes")) return { quote: operationQuote("smoke", { observation: 1, synthesis: 0 }, "smoke-digest") };
      throw new Error(`Unexpected bundle quote request: ${options.method} ${requestPath}`);
    }
  });
  await bundleQuoteController.loadRun("run-1");
  assert.match(bundleQuoteRoot.innerHTML, /最多 2 次请求/);
  assert.match(bundleQuoteRoot.innerHTML, /1 次分析 \+ 最多 1 次结构修复/);
  assert.match(bundleQuoteRoot.innerHTML, /最高预估费用/);

  let quoteNow = "2026-08-15T00:10:00.000Z";
  const quoteTimers = [];
  const cancelledQuoteTimers = [];
  const quoteLifecycleRequests = [];
  const quoteLifecycleConfirmations = [];
  let quoteFetches = 0;
  const quoteLifecycleRoot = rootDouble();
  const quoteLifecycleController = createVisualResearchWorkspace({
    root: quoteLifecycleRoot,
    clock: () => new Date(quoteNow),
    getCurrentUser: () => ({ id: "owner-1", role: "operator" }),
    setTimeout: (callback, delay) => {
      const timer = { id: quoteTimers.length + 1, callback, delay };
      quoteTimers.push(timer);
      return timer.id;
    },
    clearTimeout: (timerId) => cancelledQuoteTimers.push(timerId),
    request: async (requestPath, options = {}) => {
      quoteLifecycleRequests.push({ path: requestPath, options });
      if (requestPath === "/api/visual-annotations/projects") return { projects: [] };
      if (options.method === "GET") return { run: runFixture({ status: "awaiting_smoke_approval", approvals: { smoke: null, remaining: null } }) };
      if (requestPath.endsWith("/quotes")) {
        quoteFetches += 1;
        return { quote: operationQuote("smoke", { observation: 1, synthesis: 0 }, quoteFetches === 1 ? "expired-digest" : "replacement-digest", null, quoteFetches === 1 ? "2026-08-15T00:15:00.000Z" : "2026-08-15T00:30:00.000Z") };
      }
      if (requestPath.endsWith("/smoke")) {
        quoteLifecycleConfirmations.push(options.body);
        throw Object.assign(new Error("test keeps the replacement quote visible"), { code: "TEST_EXPECTED" });
      }
      throw new Error(`Unexpected quote lifecycle request: ${options.method} ${requestPath}`);
    }
  });
  await quoteLifecycleController.loadRun("run-1");
  assert.equal(quoteTimers[0].delay, 5 * 60 * 1000, "quote refresh uses the exact milliseconds until expiry");
  quoteNow = "2026-08-15T00:15:00.000Z";
  await quoteTimers[0].callback();
  assert.equal(quoteLifecycleRequests.filter(({ path }) => path.endsWith("/quotes")).length, 2, "quote expiry fetches exactly one replacement");
  await quoteLifecycleRoot.dispatch("click", eventTarget("[data-visual-research-confirm-smoke]"));
  assert.deepEqual(quoteLifecycleConfirmations, [{ confirm: true, quoteDigest: "replacement-digest" }]);
  quoteLifecycleController.hide();
  assert.ok(cancelledQuoteTimers.includes(3), "hiding cancels the replacement quote timer");
  await quoteLifecycleController.show();
  quoteLifecycleController.destroy();
  assert.ok(cancelledQuoteTimers.includes(4), "destroying cancels the resumed quote timer");

  const expiredQuoteRoot = rootDouble();
  const expiredQuoteRequests = [];
  const expiredQuoteConfirmations = [];
  const expiredQuoteController = createVisualResearchWorkspace({
    root: expiredQuoteRoot,
    clock: () => new Date("2026-08-15T00:16:00.000Z"),
    getCurrentUser: () => ({ id: "owner-1", role: "operator" }),
    request: async (requestPath, options = {}) => {
      if (options.method === "GET") return { run: runFixture({ status: "awaiting_smoke_approval", approvals: { smoke: null, remaining: null } }) };
      if (requestPath.endsWith("/quotes")) {
        expiredQuoteRequests.push(options.body);
        return {
          quote: operationQuote(
            "smoke",
            { observation: 1, synthesis: 0 },
            expiredQuoteRequests.length === 1 ? "already-expired" : "initial-replacement",
            null,
            expiredQuoteRequests.length === 1 ? "2026-08-15T00:15:00.000Z" : "2026-08-15T00:30:00.000Z"
          )
        };
      }
      if (requestPath.endsWith("/smoke")) {
        expiredQuoteConfirmations.push(options.body);
        throw new Error("test keeps the initial replacement visible");
      }
      throw new Error(`Unexpected expired quote request: ${options.method} ${requestPath}`);
    }
  });
  await expiredQuoteController.loadRun("run-1");
  assert.equal(expiredQuoteRequests.length, 2, "a quote already expired on receipt is replaced exactly once");
  assert.doesNotMatch(expiredQuoteRoot.innerHTML, /data-visual-research-confirm-smoke[^>]*disabled/);
  await expiredQuoteRoot.dispatch("click", eventTarget("[data-visual-research-confirm-smoke]"));
  assert.deepEqual(expiredQuoteConfirmations, [{ confirm: true, quoteDigest: "initial-replacement" }]);

  const expiredTwiceRoot = rootDouble();
  const expiredTwiceRequests = [];
  const expiredTwiceTimers = [];
  const expiredTwiceController = createVisualResearchWorkspace({
    root: expiredTwiceRoot,
    clock: () => new Date("2026-08-15T00:16:00.000Z"),
    getCurrentUser: () => ({ id: "owner-1", role: "operator" }),
    setTimeout: (callback, delay) => { expiredTwiceTimers.push({ callback, delay }); return expiredTwiceTimers.length; },
    clearTimeout: () => {},
    request: async (requestPath, options = {}) => {
      if (options.method === "GET") return { run: runFixture({ status: "awaiting_smoke_approval", approvals: { smoke: null, remaining: null } }) };
      if (requestPath.endsWith("/quotes")) {
        expiredTwiceRequests.push(options.body);
        return { quote: operationQuote("smoke", { observation: 1, synthesis: 0 }, `expired-twice-${expiredTwiceRequests.length}`, null, "2026-08-15T00:15:00.000Z") };
      }
      throw new Error(`Unexpected expired-twice request: ${options.method} ${requestPath}`);
    }
  });
  await expiredTwiceController.loadRun("run-1");
  assert.equal(expiredTwiceRequests.length, 2, "an expired replacement stops after the second response");
  assert.equal(expiredTwiceTimers.length, 0, "an expired replacement schedules no refresh loop");
  assert.match(expiredTwiceRoot.innerHTML, /data-quote-phase="smoke"[\s\S]*?<button[^>]*disabled/);
  assert.match(expiredTwiceRoot.innerHTML, /expired/i);

  let hiddenQuoteNow = "2026-08-15T00:10:00.000Z";
  const hiddenQuoteRoot = rootDouble();
  const hiddenQuoteRequests = [];
  const hiddenQuoteConfirmations = [];
  const hiddenQuoteController = createVisualResearchWorkspace({
    root: hiddenQuoteRoot,
    clock: () => new Date(hiddenQuoteNow),
    getCurrentUser: () => ({ id: "owner-1", role: "operator" }),
    setTimeout: () => 1,
    clearTimeout: () => {},
    request: async (requestPath, options = {}) => {
      if (requestPath === "/api/visual-annotations/projects") return { projects: [] };
      if (options.method === "GET") return { run: runFixture({ status: "awaiting_smoke_approval", approvals: { smoke: null, remaining: null } }) };
      if (requestPath.endsWith("/quotes")) {
        hiddenQuoteRequests.push(options.body);
        return { quote: operationQuote("smoke", { observation: 1, synthesis: 0 }, hiddenQuoteRequests.length === 1 ? "hidden-old" : "hidden-replacement", null, hiddenQuoteRequests.length === 1 ? "2026-08-15T00:15:00.000Z" : "2026-08-15T00:30:00.000Z") };
      }
      if (requestPath.endsWith("/smoke")) {
        hiddenQuoteConfirmations.push(options.body);
        throw new Error("test keeps the hidden replacement visible");
      }
      throw new Error(`Unexpected hidden quote request: ${options.method} ${requestPath}`);
    }
  });
  await hiddenQuoteController.loadRun("run-1");
  hiddenQuoteController.hide();
  hiddenQuoteNow = "2026-08-15T00:16:00.000Z";
  await hiddenQuoteController.show();
  assert.equal(hiddenQuoteRequests.length, 2, "show replaces a quote that expired while hidden exactly once");
  await hiddenQuoteRoot.dispatch("click", eventTarget("[data-visual-research-confirm-smoke]"));
  assert.deepEqual(hiddenQuoteConfirmations, [{ confirm: true, quoteDigest: "hidden-replacement" }]);

  const concurrentQuoteRoot = rootDouble();
  let concurrentQuoteNow = "2026-08-15T00:10:00.000Z";
  const concurrentQuoteRequests = [];
  const pendingConcurrentQuote = deferred();
  const concurrentQuoteController = createVisualResearchWorkspace({
    root: concurrentQuoteRoot,
    clock: () => new Date(concurrentQuoteNow),
    getCurrentUser: () => ({ id: "owner-1", role: "operator" }),
    setTimeout: () => 1,
    clearTimeout: () => {},
    request: async (requestPath, options = {}) => {
      if (requestPath === "/api/visual-annotations/projects") return { projects: [] };
      if (options.method === "GET") return { run: runFixture({ status: "awaiting_smoke_approval", approvals: { smoke: null, remaining: null } }) };
      if (requestPath.endsWith("/quotes")) {
        concurrentQuoteRequests.push(options.body);
        if (concurrentQuoteRequests.length === 1) return { quote: operationQuote("smoke", { observation: 1, synthesis: 0 }, "concurrent-old", null, "2026-08-15T00:15:00.000Z") };
        return pendingConcurrentQuote.promise;
      }
      throw new Error(`Unexpected concurrent quote request: ${options.method} ${requestPath}`);
    }
  });
  await concurrentQuoteController.loadRun("run-1");
  concurrentQuoteController.hide();
  concurrentQuoteNow = "2026-08-15T00:16:00.000Z";
  const concurrentShows = [concurrentQuoteController.show(), concurrentQuoteController.show(), concurrentQuoteController.show()];
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(concurrentQuoteRequests.length, 2, "concurrent show paths share one in-flight replacement request");
  pendingConcurrentQuote.resolve({ quote: operationQuote("smoke", { observation: 1, synthesis: 0 }, "concurrent-replacement", null, "2026-08-15T00:30:00.000Z") });
  await Promise.all(concurrentShows);

  let inactiveQuoteNow = "2026-08-15T00:10:00.000Z";
  const inactiveQuoteRequests = [];
  const inactiveQuoteTimers = [];
  const inactiveQuoteClears = [];
  const inactiveQuoteController = createVisualResearchWorkspace({
    root: rootDouble(),
    clock: () => new Date(inactiveQuoteNow),
    getCurrentUser: () => ({ id: "owner-1", role: "operator" }),
    setTimeout: (callback, delay) => { inactiveQuoteTimers.push({ callback, delay }); return inactiveQuoteTimers.length; },
    clearTimeout: (timerId) => inactiveQuoteClears.push(timerId),
    request: async (requestPath, options = {}) => {
      if (options.method === "GET") return { run: runFixture({ status: "awaiting_smoke_approval", approvals: { smoke: null, remaining: null } }) };
      if (requestPath.endsWith("/quotes")) {
        inactiveQuoteRequests.push(options.body);
        return { quote: operationQuote("smoke", { observation: 1, synthesis: 0 }, "inactive-old", null, "2026-08-15T00:15:00.000Z") };
      }
      throw new Error(`Unexpected inactive quote request: ${options.method} ${requestPath}`);
    }
  });
  await inactiveQuoteController.loadRun("run-1");
  assert.equal(inactiveQuoteTimers.length, 1);
  inactiveQuoteController.hide();
  inactiveQuoteNow = "2026-08-15T00:16:00.000Z";
  await inactiveQuoteTimers[0].callback();
  assert.equal(inactiveQuoteRequests.length, 1, "a hidden timer starts no quote replacement");
  assert.deepEqual(inactiveQuoteClears, [1], "hide clears the quote timer");
  inactiveQuoteController.destroy();
  await inactiveQuoteTimers[0].callback();
  assert.equal(inactiveQuoteRequests.length, 1, "a destroyed timer starts no quote replacement");

  for (const errorCode of ["VISUAL_RESEARCH_QUOTE_EXPIRED", "VISUAL_RESEARCH_QUOTE_STALE"]) {
    const refreshRoot = rootDouble();
    const refreshRequests = [];
    const confirmationBodies = [];
    let replacementFetches = 0;
    const refreshController = createVisualResearchWorkspace({
      root: refreshRoot,
      clock: () => new Date("2026-08-15T00:10:00.000Z"),
      getCurrentUser: () => ({ id: "owner-1", role: "operator" }),
      setTimeout: () => 1,
      clearTimeout: () => {},
      request: async (requestPath, options = {}) => {
        refreshRequests.push({ path: requestPath, options });
        if (options.method === "GET") return { run: runFixture({ status: "awaiting_smoke_approval", approvals: { smoke: null, remaining: null } }) };
        if (requestPath.endsWith("/quotes")) {
          replacementFetches += 1;
          return { quote: operationQuote("smoke", { observation: 1, synthesis: 0 }, replacementFetches === 1 ? "server-stale-digest" : "server-replacement-digest") };
        }
        if (requestPath.endsWith("/smoke")) {
          confirmationBodies.push(options.body);
          if (confirmationBodies.length === 1) throw Object.assign(new Error("quote must refresh"), { code: errorCode });
          return { run: runFixture({ status: "analyzing_smoke" }) };
        }
        throw new Error(`Unexpected server quote refresh request: ${options.method} ${requestPath}`);
      }
    });
    await refreshController.loadRun("run-1");
    await refreshRoot.dispatch("click", eventTarget("[data-visual-research-confirm-smoke]"));
    assert.equal(refreshRequests.filter(({ path }) => path.endsWith("/quotes")).length, 2, `${errorCode} fetches one replacement quote`);
    assert.deepEqual(confirmationBodies, [{ confirm: true, quoteDigest: "server-stale-digest" }]);
    await refreshRoot.dispatch("click", eventTarget("[data-visual-research-confirm-smoke]"));
    assert.deepEqual(confirmationBodies[1], { confirm: true, quoteDigest: "server-replacement-digest" }, `${errorCode} never resubmits the old digest`);
    refreshController.destroy();
  }

  const failedSynthesisRun = runFixture({
    status: "synthesis_failed",
    synthesisWork: { status: "failed", attempts: 1, failure: { category: "unavailable", retryable: true } }
  });
  const failureRoot = rootDouble();
  const failureRequests = [];
  const failureController = createVisualResearchWorkspace({
    root: failureRoot,
    getCurrentUser: () => ({ id: "owner-1", role: "operator" }),
    request: async (requestPath, options = {}) => {
      failureRequests.push({ path: requestPath, options });
      if (options.method === "GET") return { run: failedSynthesisRun };
      if (requestPath.endsWith("/quotes")) return { quote: operationQuote("synthesis_retry", { observation: 0, synthesis: 1 }, "synthesis-retry-digest") };
      if (requestPath.endsWith("/synthesis/retry")) return { run: { ...failedSynthesisRun, synthesisWork: { status: "pending", attempts: 1, failure: null } } };
      throw new Error(`Unexpected failure request: ${options.method} ${requestPath}`);
    }
  });
  await failureController.loadRun("run-1");
  assert.match(failureRoot.innerHTML, /unavailable/);
  assert.match(failureRoot.innerHTML, /data-visual-research-confirm-synthesis-retry/);
  await failureRoot.dispatch("click", eventTarget("[data-visual-research-confirm-synthesis-retry]"));
  assert.deepEqual(failureRequests.at(-1).options.body, { confirm: true, quoteDigest: "synthesis-retry-digest" });

  const provenanceRoot = rootDouble();
  const provenanceRun = {
    ...decisionRun,
    synthesis: {
      ...decisionRun.synthesis,
      rules: [{
        ...rule,
        evidenceStrength: "verified_performance",
        evidenceProvenance: {
          evidenceId: "evidence-safe-001",
          evidenceType: "authorized_experiment",
          measuredAt: "2026-08-14T08:30:00.000Z"
        }
      }]
    }
  };
  const provenanceController = createVisualResearchWorkspace({
    root: provenanceRoot,
    getCurrentUser: () => ({ id: "owner-1", role: "operator" }),
    request: async () => ({ run: provenanceRun })
  });
  await provenanceController.loadRun("run-1");
  assert.match(provenanceRoot.innerHTML, /evidence-safe-001/);
  assert.match(provenanceRoot.innerHTML, /authorized_experiment/);
  assert.match(provenanceRoot.innerHTML, /2026-08-14T08:30:00.000Z/);

  const terminalTimers = [];
  const terminalController = createVisualResearchWorkspace({
    root: rootDouble(),
    getCurrentUser: () => ({ id: "owner-1", role: "operator" }),
    pollDelayMs: 25,
    setTimeout: (callback, delay) => { terminalTimers.push({ callback, delay }); return terminalTimers.length; },
    clearTimeout: () => {},
    request: async () => ({
      run: runFixture({
        status: "synthesis_failed_terminal",
        synthesisWork: { status: "failed", attempts: 1, failure: { category: "invalid_request", retryable: false } }
      })
    })
  });
  await terminalController.loadRun("run-1");
  assert.equal(terminalTimers.length, 0, "terminal synthesis failure schedules neither polling nor retry quote refresh");

  const retryableTimers = [];
  const retryableRoot = rootDouble();
  const retryableController = createVisualResearchWorkspace({
    root: retryableRoot,
    getCurrentUser: () => ({ id: "owner-1", role: "operator" }),
    pollDelayMs: 25,
    setTimeout: (callback, delay) => { retryableTimers.push({ callback, delay }); return retryableTimers.length; },
    clearTimeout: () => {},
    request: async (requestPath, options = {}) => {
      if (options.method === "GET") return {
        run: runFixture({
          status: "synthesis_failed_retryable",
          synthesisWork: { status: "failed", attempts: 1, failure: { category: "timeout", retryable: true } }
        })
      };
      if (requestPath.endsWith("/quotes")) return { quote: operationQuote("synthesis_retry", { observation: 0, synthesis: 1 }, "retryable-terminal-digest") };
      throw new Error(`Unexpected retryable terminal request: ${options.method} ${requestPath}`);
    }
  });
  await retryableController.loadRun("run-1");
  assert.match(retryableRoot.innerHTML, /data-visual-research-confirm-synthesis-retry/);
  assert.equal(retryableTimers.some(({ delay }) => delay === 25), false, "retryable synthesis failure does not general-poll");
  assert.equal(retryableTimers.length, 1, "retryable synthesis failure schedules only its quote-expiry timer");

  const publishedPreviewRun = publishableRun([{ ruleId: "rule-hero-centered", decision: "accepted" }]);
  publishedPreviewRun.status = "published";
  publishedPreviewRun.knowledgeSnapshotId = "knowledge-digest";
  const previewRoot = rootDouble({ "[data-visual-research-task-scope]": { value: "0" } });
  const previewRequests = [];
  const previewController = createVisualResearchWorkspace({
    root: previewRoot,
    getCurrentUser: () => ({ id: "owner-1", role: "operator" }),
    request: async (requestPath, options = {}) => {
      previewRequests.push({ path: requestPath, options });
      if (options.method === "GET") return { run: publishedPreviewRun };
      if (requestPath.endsWith("/compile-preview")) return {
        generationApprovalRequired: true,
        constraintPreview: {
          packDigest: "f".repeat(64),
          task: options.body.task,
          includedRuleIds: ["rule-hero-centered"],
          manualReviewTriggers: [],
          sections: [{ name: "compositionTargets", count: 1, rules: [{ code: "rule-hero-centered", text: "Keep the hero centered." }] }]
        }
      };
      throw new Error(`Unexpected preview request: ${options.method} ${requestPath}`);
    }
  });
  await previewController.loadRun("run-1");
  await previewRoot.dispatch("click", eventTarget("[data-visual-research-compile-preview]"));
  assert.deepEqual(previewRequests.at(-1).options.body.task, { taskId: "preview-run-1", category: "face", slotId: "hero" });
  assert.match(previewRoot.innerHTML, new RegExp("f{64}"));
  assert.match(previewRoot.innerHTML, /Keep the hero centered/);
  assert.match(previewRoot.innerHTML, /生成仍需单独审批/);

  const keyboardDocument = { activeElement: null, querySelector(selector) { return keyboardTabs[selector] || null; } };
  const keyboardTabs = {};
  for (const stage of ["images", "analysis", "rules", "validation"]) {
    keyboardTabs[`#visual-research-tab-${stage}`] = {
      id: `visual-research-tab-${stage}`,
      dataset: { visualResearchStage: stage },
      closest: (selector) => selector === "[data-visual-research-stage]" ? keyboardTabs[`#visual-research-tab-${stage}`] : null,
      focus() { keyboardDocument.activeElement = this; }
    };
  }
  const keyboardRoot = rootDouble(keyboardTabs);
  const keyboardController = createVisualResearchWorkspace({
    root: keyboardRoot,
    document: keyboardDocument,
    request: async () => ({ run: runFixture() })
  });
  await keyboardController.loadRun("run-1");
  await keyboardRoot.dispatch("keydown", keyboardTabs["#visual-research-tab-images"], { key: "ArrowRight" });
  assert.equal(keyboardDocument.activeElement.id, "visual-research-tab-analysis");
  await keyboardRoot.dispatch("keydown", keyboardDocument.activeElement, { key: "End" });
  assert.equal(keyboardDocument.activeElement.id, "visual-research-tab-validation");
  await keyboardRoot.dispatch("keydown", keyboardDocument.activeElement, { key: "ArrowRight" });
  assert.equal(keyboardDocument.activeElement.id, "visual-research-tab-images", "ArrowRight should wrap from the last tab");
  await keyboardRoot.dispatch("keydown", keyboardDocument.activeElement, { key: "ArrowLeft" });
  assert.equal(keyboardDocument.activeElement.id, "visual-research-tab-validation", "ArrowLeft should wrap from the first tab");
  await keyboardRoot.dispatch("keydown", keyboardDocument.activeElement, { key: "Home" });
  assert.equal(keyboardDocument.activeElement.id, "visual-research-tab-images");

  const analysisTab = eventTarget('[data-visual-research-stage="analysis"]');
  await root.dispatch("click", { dataset: {}, closest: (selector) => selector === "[data-visual-research-stage]" ? analysisTab : null });
  assert.match(root.innerHTML, /data-visual-research-stage="analysis"[^>]+aria-selected="true"/, "clicking a child inside a stage tab should activate its tabpanel");

  const startInputs = {
    "[data-visual-research-project]": { value: "project-prepared" },
    "[data-visual-research-question]": { value: "总结这组主图的视觉规律" },
    "[data-visual-research-open-id]": { value: "run-existing" }
  };
  const startRoot = rootDouble(startInputs);
  const startRequests = [];
  const createdRun = runFixture({ id: "run-created", projectId: "project-prepared", researchQuestion: "总结这组主图的视觉规律" });
  const existingRun = runFixture({ id: "run-existing", researchQuestion: "已存在的视觉研究" });
  const startController = createVisualResearchWorkspace({
    root: startRoot,
    getCurrentUser: () => ({ id: "owner-1", role: "operator" }),
    request: async (requestPath, options = {}) => {
      startRequests.push({ path: requestPath, options });
      if (requestPath === "/api/visual-annotations/projects") {
        return { projects: [
          { id: "project-draft", name: "未准备项目", status: "draft" },
          { id: "project-prepared", name: "已准备项目", status: "prepared" }
        ] };
      }
      if (requestPath === "/api/visual-research/runs" && options.method === "POST") return { run: createdRun };
      if (requestPath === "/api/visual-research/runs/run-existing" && options.method === "GET") return { run: existingRun };
      if (requestPath.endsWith("/quotes")) return { quote: operationQuote("completion", { observation: 3, synthesis: 1 }, "start-completion-digest") };
      throw new Error(`Unexpected start request: ${options.method} ${requestPath}`);
    }
  });
  await startController.show();
  assert.match(startRoot.innerHTML, /开始新的视觉研究/);
  assert.match(startRoot.innerHTML, /value="project-prepared"/);
  assert.doesNotMatch(startRoot.innerHTML, /project-draft/);
  startInputs["[data-visual-research-question]"].value = "";
  const requestCountBeforeBlankQuestion = startRequests.length;
  await startRoot.dispatch("click", eventTarget("[data-visual-research-create]"));
  assert.equal(startRequests.length, requestCountBeforeBlankQuestion, "a research question is required before creating a run");
  assert.match(startRoot.innerHTML, /请选择已准备项目并填写研究问题/);
  startInputs["[data-visual-research-question]"].value = "总结这组主图的视觉规律";
  await startRoot.dispatch("click", eventTarget("[data-visual-research-create]"));
  assert.deepEqual(startRequests.find((entry) => entry.path === "/api/visual-research/runs" && entry.options.method === "POST"), {
    path: "/api/visual-research/runs",
    options: {
      method: "POST",
      body: { projectId: "project-prepared", researchQuestion: "总结这组主图的视觉规律" }
    }
  });
  assert.match(startRoot.innerHTML, /总结这组主图的视觉规律/);
  await startRoot.dispatch("click", eventTarget("[data-visual-research-open]"));
  assert.ok(startRequests.some((entry) => entry.path === "/api/visual-research/runs/run-existing" && entry.options.method === "GET"));
  assert.match(startRoot.innerHTML, /已存在的视觉研究/);

  let refreshedProjects = [];
  let projectRefreshRequests = 0;
  const refreshRoot = rootDouble();
  const refreshController = createVisualResearchWorkspace({
    root: refreshRoot,
    getCurrentUser: () => ({ id: "owner-1", role: "operator" }),
    request: async (requestPath) => {
      assert.equal(requestPath, "/api/visual-annotations/projects");
      projectRefreshRequests += 1;
      return { projects: refreshedProjects };
    }
  });
  await refreshController.show();
  assert.match(refreshRoot.innerHTML, /暂无已准备项目/);
  refreshController.hide();
  refreshedProjects = [{ id: "project-newly-prepared", name: "刚准备完成的项目", status: "prepared" }];
  await refreshController.show();
  assert.equal(projectRefreshRequests, 2, "returning to the workspace must refresh accessible projects");
  assert.match(refreshRoot.innerHTML, /project-newly-prepared/);

  await controller.loadRun("run-1");
  assert.match(root.innerHTML, /provider-test/);
  assert.match(root.innerHTML, /data-visual-research-confirm-completion/);
  await root.dispatch("click", eventTarget("[data-visual-research-confirm-completion]"));
  assert.deepEqual(requests.filter((entry) => entry.path.endsWith("/approve-remaining")).at(-1).options.body, {
    confirm: true,
    quoteDigest: "completion-digest"
  });

  currentRun = decisionRun;
  await controller.loadRun("run-1");
  const workspaceHtml = root.innerHTML;
  assert.match(workspaceHtml, /data-visual-research-stage="rules"[^>]+aria-selected="true"/, "a decision-ready run should open on its rule cards");
  assert.match(workspaceHtml, /data-evidence-kind="supporting"/);
  assert.match(workspaceHtml, /data-evidence-kind="contradicting"/);
  assert.match(workspaceHtml, /支持 2 张/);
  assert.match(workspaceHtml, /反例 1 张/);
  assert.match(workspaceHtml, /接受/);
  assert.match(workspaceHtml, /编辑后接受/);
  assert.match(workspaceHtml, /拒绝/);
  assert.match(workspaceHtml, /不确定/);
  assert.match(workspaceHtml, /适用于：面部护理 · 主图/);
  assert.match(workspaceHtml, /置信度 82%/);
  assert.match(workspaceHtml, /机器说明/);
  assert.match(workspaceHtml, /data-visual-research-confirm-observation-retry="sample-4"/);
  assert.match(workspaceHtml, /data-visual-research-exclude="sample-4"/);
  assert.match(workspaceHtml, /精选图相关性/);
  assert.doesNotMatch(workspaceHtml, /CTR|conversion|GMV|sales|revenue/iu);
  assert.match(workspaceHtml, /重试或排除后才能发布/);
  assert.match(workspaceHtml, /生成仍需单独审批/);
  assert.match(workspaceHtml, /本体检查器（只读）/);
  assert.doesNotMatch(workspaceHtml, /D01\.F001/);

  await root.dispatch("click", eventTarget('[data-rule-decision="accepted"]', { ruleId: "rule-hero-centered" }));
  const acceptedRequest = requests.filter((entry) => /\/rules\/rule-hero-centered\/decision$/.test(entry.path)).at(-1);
  assert.deepEqual(acceptedRequest.options.body, { decision: "accepted" });

  const requestCountBeforeBlankEdit = requests.length;
  await root.dispatch("click", eventTarget('[data-rule-decision="edited"]', { ruleId: "rule-hero-centered" }));
  assert.equal(requests.length, requestCountBeforeBlankEdit, "a blank edited statement must not send a decision");
  assert.match(root.innerHTML, /编辑后的规律不能为空/);
  inputs['[data-rule-edit-statement="rule-hero-centered"]'].value = "主图主体居中，并在四周保留均衡留白。";
  await root.dispatch("click", eventTarget('[data-rule-decision="edited"]', { ruleId: "rule-hero-centered" }));
  assert.deepEqual(requests.filter((entry) => /\/rules\/rule-hero-centered\/decision$/.test(entry.path)).at(-1).options.body, {
    decision: "edited",
    editedStatement: "主图主体居中，并在四周保留均衡留白。",
    rationale: "保留更多呼吸感"
  });

  await root.dispatch("click", eventTarget('[data-visual-research-confirm-observation-retry="sample-4"]'));
  const retryRequest = requests.filter((entry) => /\/samples\/sample-4\/retry$/.test(entry.path)).at(-1);
  assert.deepEqual(retryRequest.options.body, { confirm: true, quoteDigest: "observation_retry-digest" });
  await root.dispatch("click", eventTarget('[data-visual-research-exclude="sample-4"]'));
  assert.ok(requests.some((entry) => /\/samples\/sample-4\/exclude$/.test(entry.path)));

  const adminRoot = rootDouble();
  const adminController = createVisualResearchWorkspace({
    root: adminRoot,
    getCurrentUser: () => ({ id: "admin-1", role: "admin" }),
    request: async () => ({ run: decisionRun })
  });
  await adminController.loadRun("run-1");
  assert.match(adminRoot.innerHTML, /管理员正在只读查看负责人研究/);
  assert.doesNotMatch(adminRoot.innerHTML, /data-rule-decision=/, "a foreign administrator must not receive owner decision actions");
  assert.doesNotMatch(adminRoot.innerHTML, /data-rule-edit-statement=/, "a foreign administrator must not receive owner edit controls");
  assert.doesNotMatch(adminRoot.innerHTML, /data-visual-research-publish/, "a foreign administrator must not receive the owner publish action");
  assert.doesNotMatch(adminRoot.innerHTML, /data-visual-research-confirm-observation-retry=/, "a foreign administrator must not receive paid retry confirmation");
  assert.match(adminRoot.innerHTML, /data-visual-research-exclude="sample-4"/, "an administrator may still operate exclusion through the service access policy");

  const criticalRoot = rootDouble();
  let criticalRun = publishableRun([
    { ruleId: "rule-optional-palette", decision: "uncertain" }
  ]);
  const criticalController = createVisualResearchWorkspace({
    root: criticalRoot,
    getCurrentUser: () => ({ id: "owner-1", role: "operator" }),
    request: async () => ({ run: criticalRun })
  });
  await criticalController.loadRun("run-1");
  assert.match(criticalRoot.innerHTML, /仍有 1 条关键规律需要明确决定/, "a missing critical decision must block publication");
  criticalRun = publishableRun([
    { ruleId: "rule-hero-centered", decision: "uncertain" },
    { ruleId: "rule-optional-palette", decision: "uncertain" }
  ]);
  await criticalController.loadRun("run-1");
  assert.match(criticalRoot.innerHTML, /仍有 1 条关键规律需要明确决定/);
  assert.doesNotMatch(criticalRoot.innerHTML, /data-visual-research-publish(?![^>]*disabled)/, "an uncertain critical rule must block publication");
  criticalRun = publishableRun([
    { ruleId: "rule-hero-centered", decision: "accepted" },
    { ruleId: "rule-optional-palette", decision: "uncertain" }
  ]);
  await criticalController.loadRun("run-1");
  assert.match(criticalRoot.innerHTML, /所有发布条件已满足/);
  assert.match(criticalRoot.innerHTML, /data-visual-research-publish/, "a noncritical uncertain decision must not block publication");

  const switchRoot = rootDouble();
  const slowLoad = deferred();
  const switchController = createVisualResearchWorkspace({
    root: switchRoot,
    getCurrentUser: () => ({ id: "owner-1", role: "operator" }),
    request: async (requestPath) => {
      if (requestPath.endsWith("/run-slow")) return slowLoad.promise;
      if (requestPath.endsWith("/run-new")) return { run: runFixture({ id: "run-new", researchQuestion: "新研究上下文" }) };
      if (requestPath.endsWith("/run-missing")) throw new Error("研究不存在");
      throw new Error(`Unexpected switch request: ${requestPath}`);
    }
  });
  const pendingSlowLoad = switchController.loadRun("run-slow");
  await new Promise((resolve) => setImmediate(resolve));
  await switchController.loadRun("run-new");
  slowLoad.resolve({ run: runFixture({ id: "run-slow", researchQuestion: "过期研究上下文" }) });
  await pendingSlowLoad;
  assert.match(switchRoot.innerHTML, /新研究上下文/);
  assert.doesNotMatch(switchRoot.innerHTML, /过期研究上下文/, "a late prior-run load must not replace the current run");
  await assert.rejects(() => switchController.loadRun("run-missing"), /研究不存在/);
  assert.doesNotMatch(switchRoot.innerHTML, /新研究上下文/, "a failed run switch must not display the previous run under the failed run id");
  assert.match(switchRoot.innerHTML, /研究不存在/);

  const lateMutation = deferred();
  const mutationRoot = rootDouble();
  const mutationController = createVisualResearchWorkspace({
    root: mutationRoot,
    getCurrentUser: () => ({ id: "owner-1", role: "operator" }),
    request: async (requestPath, options = {}) => {
      if (requestPath.endsWith("/run-old") && options.method === "GET") return { run: { ...decisionRun, id: "run-old", researchQuestion: "旧研究" } };
      if (requestPath.includes("/run-old/rules/") && options.method === "PUT") return lateMutation.promise;
      if (requestPath.endsWith("/run-new") && options.method === "GET") return { run: runFixture({ id: "run-new", researchQuestion: "切换后的研究" }) };
      throw new Error(`Unexpected mutation request: ${options.method} ${requestPath}`);
    }
  });
  await mutationController.loadRun("run-old");
  const pendingMutation = mutationRoot.dispatch("click", eventTarget('[data-rule-decision="accepted"]', { ruleId: "rule-hero-centered" }));
  await new Promise((resolve) => setImmediate(resolve));
  await mutationController.loadRun("run-new");
  lateMutation.resolve({ run: { ...decisionRun, id: "run-old", researchQuestion: "过期变更响应" } });
  await pendingMutation;
  assert.match(mutationRoot.innerHTML, /切换后的研究/);
  assert.doesNotMatch(mutationRoot.innerHTML, /过期变更响应/, "a late mutation must not replace a newer run context");

  const strandedMutation = deferred();
  const resumedPollTimers = [];
  let runBPolls = 0;
  const resumedPollRoot = rootDouble();
  const resumedPollController = createVisualResearchWorkspace({
    root: resumedPollRoot,
    getCurrentUser: () => ({ id: "owner-1", role: "operator" }),
    setTimeout: (callback) => { resumedPollTimers.push(callback); return resumedPollTimers.length; },
    clearTimeout: () => {},
    request: async (requestPath, options = {}) => {
      if (requestPath.endsWith("/run-a") && options.method === "GET") return { run: { ...decisionRun, id: "run-a", researchQuestion: "研究 A" } };
      if (requestPath.includes("/run-a/rules/") && options.method === "PUT") return strandedMutation.promise;
      if (requestPath.endsWith("/run-b") && options.method === "GET" && runBPolls++ === 0) {
        return { run: runFixture({ id: "run-b", status: "analyzing_smoke", researchQuestion: "研究 B 分析中" }) };
      }
      if (requestPath.endsWith("/run-b") && options.method === "GET") {
        return { run: runFixture({ id: "run-b", status: "analyzing_smoke", researchQuestion: "研究 B 已刷新" }) };
      }
      throw new Error(`Unexpected resumed poll request: ${options.method} ${requestPath}`);
    }
  });
  await resumedPollController.loadRun("run-a");
  const pendingStrandedMutation = resumedPollRoot.dispatch("click", eventTarget('[data-rule-decision="accepted"]', { ruleId: "rule-hero-centered" }));
  await new Promise((resolve) => setImmediate(resolve));
  await resumedPollController.loadRun("run-b");
  strandedMutation.resolve({ run: { ...decisionRun, id: "run-a", researchQuestion: "过期研究 A 变更" } });
  await pendingStrandedMutation;
  assert.equal(resumedPollTimers.length, 1, "active run B must start polling after replacing mutation A's context");
  await resumedPollTimers[0]();
  assert.match(resumedPollRoot.innerHTML, /研究 B 已刷新/);
  assert.doesNotMatch(resumedPollRoot.innerHTML, /过期研究 A 变更/);

  const stalePoll = deferred();
  const pollMutationRoot = rootDouble();
  const pollMutationTimers = [];
  let pollGets = 0;
  let smokeConfirmationBody = null;
  const smokePendingRun = runFixture({
    status: "analyzing_smoke",
    researchQuestion: "初始分析",
    approvals: { smoke: null, remaining: null }
  });
  const pollMutationController = createVisualResearchWorkspace({
    root: pollMutationRoot,
    getCurrentUser: () => ({ id: "owner-1", role: "operator" }),
    setTimeout: (callback) => { pollMutationTimers.push(callback); return pollMutationTimers.length; },
    clearTimeout: () => {},
    request: async (requestPath, options = {}) => {
      if (options.method === "GET" && ++pollGets === 1) return { run: smokePendingRun };
      if (options.method === "GET") return stalePoll.promise;
      if (requestPath.endsWith("/quotes")) return { quote: operationQuote("smoke", { observation: 1, synthesis: 0 }, "poll-smoke-digest") };
      if (requestPath.endsWith("/smoke")) {
        smokeConfirmationBody = options.body;
        return { run: runFixture({ status: "analyzing_smoke", researchQuestion: "变更后的分析" }) };
      }
      throw new Error(`Unexpected poll mutation request: ${options.method} ${requestPath}`);
    }
  });
  await pollMutationController.loadRun("run-1");
  const pendingPoll = pollMutationTimers[0]();
  await new Promise((resolve) => setImmediate(resolve));
  await pollMutationRoot.dispatch("click", eventTarget("[data-visual-research-confirm-smoke]"));
  assert.deepEqual(smokeConfirmationBody, { confirm: true, quoteDigest: "poll-smoke-digest" });
  stalePoll.resolve({ run: runFixture({ status: "analyzing_smoke", researchQuestion: "过期轮询结果" }) });
  await pendingPoll;
  assert.match(pollMutationRoot.innerHTML, /变更后的分析/);
  assert.doesNotMatch(pollMutationRoot.innerHTML, /过期轮询结果/, "an in-flight poll must not overwrite a newer mutation");

  const timers = [];
  const cleared = [];
  const pollingRoot = rootDouble();
  const pollingController = createVisualResearchWorkspace({
    root: pollingRoot,
    request: async () => ({ run: runFixture({ status: "analyzing_smoke" }) }),
    setTimeout: (callback) => { timers.push(callback); return timers.length; },
    clearTimeout: (timerId) => cleared.push(timerId)
  });
  await pollingController.loadRun("run-1");
  assert.equal(timers.length, 1, "active observation work should schedule polling");
  pollingController.hide();
  assert.deepEqual(cleared, [1], "hiding should stop the active poll timer");
  await pollingController.show();
  assert.equal(timers.length, 2, "showing active work should resume polling");
  pollingController.destroy();
  assert.deepEqual(cleared, [1, 2], "destroying should stop polling");
  assert.equal(pollingRoot.listenerCount(), 0, "destroying should detach controller listeners");

  assert.equal(annotationWorkspace.isStrictModeAllowed({ role: "admin" }), true);
  assert.equal(annotationWorkspace.isStrictModeAllowed({ role: "operator" }), false);
  assert.match(navigationHtml, /data-view="visualAnnotation"[^>]*data-admin-visual-annotation[^>]*hidden/,
    "strict visual annotation navigation must remain hidden until the administrator role gate opens it");
  assert.match(app, /DirectVisualAnalysisWorkspace\.createController\(/, "the default visual research view must use the direct one-call controller");
  assert.doesNotMatch(app, /FrameVisualResearchWorkspace\.createVisualResearchWorkspace\(/, "the legacy research controller must not own the default view");
  assert.match(app, /directVisualAnalysisWorkspace\?\.hide\(\)/);
  assert.match(server, /"\/visualResearchWorkspace\.js"/);
  assert.equal(packageJson.scripts["verify:visual-research-ui"], "node server/scripts/verifyVisualResearchUi.js");
  assert.match(css, /\.visual-research-stage-tabs\s*\{/);
  assert.match(css, /\.visual-research-analysis-progress\s*\{/);
  assert.match(css, /\.visual-research-rule-card\s*\{/);
  assert.match(css, /\.visual-research-evidence-thumbnail\s*\{/);
  assert.match(css, /\.visual-research-decision-state\s*\{/);
  assert.match(css, /\.visual-research-confidence\s*\{/);
  assert.match(css, /@media\s*\(max-width:\s*760px\)[\s\S]*?\.visual-research-rule-layout\s*\{[^}]*grid-template-columns:\s*1fr/s);
  const browserQaFailures = [];
  if (!/<button[^>]+class="secondary-button"[^>]+data-visual-research-open/.test(root.innerHTML)) {
    browserQaFailures.push("open-existing action must use the secondary button treatment");
  }
  if (!/\.visual-research-start-panel\s*\{[^}]*grid-template-columns:\s*minmax\(240px,\s*1fr\)/s.test(css)) {
    browserQaFailures.push("desktop start-panel intro column must reserve at least 240px");
  }
  const ownerCss = css.slice(css.indexOf("/* OWNER VISUAL RESEARCH */"), css.indexOf("/* END OWNER VISUAL RESEARCH */"));
  const intermediateStart = ownerCss.indexOf("@media (max-width: 900px)");
  const mobileStart = ownerCss.indexOf("@media (max-width: 760px)");
  const intermediateCss = intermediateStart >= 0 && mobileStart > intermediateStart
    ? ownerCss.slice(intermediateStart, mobileStart) : "";
  const mobileCss = mobileStart >= 0 ? ownerCss.slice(mobileStart) : "";
  if (!/\.visual-research-start-panel\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/s.test(intermediateCss)) {
    browserQaFailures.push("intermediate start panel must stack to two safe columns by 900px");
  }
  if (!/\.visual-research-start-panel\s*\{[^}]*grid-template-columns:\s*1fr/s.test(mobileCss)) {
    browserQaFailures.push("mobile start panel must remain one column");
  }
  if (!/\.visual-research-open-existing\s*\{[^}]*grid-column:\s*auto/s.test(mobileCss)) {
    browserQaFailures.push("mobile open-existing row must reset its grid column");
  }
  assert.deepEqual(browserQaFailures, []);

  controller.destroy();
  console.log(JSON.stringify({ ok: true, stages: 4, evidenceThumbnails: 3, pollingLifecycle: "isolated" }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
