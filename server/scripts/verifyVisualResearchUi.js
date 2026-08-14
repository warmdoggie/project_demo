const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const projectRoot = path.join(__dirname, "..", "..");
const read = (file) => fs.readFileSync(path.join(projectRoot, file), "utf8");
const exists = (file) => fs.existsSync(path.join(projectRoot, file));

assert.ok(exists("visualResearchWorkspace.js"), "visualResearchWorkspace.js should exist");

const { createVisualResearchWorkspace } = require(path.join(projectRoot, "visualResearchWorkspace.js"));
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
    dispatch(type, target) {
      return listeners.get(type)?.({ target, preventDefault() {} });
    },
    listenerCount: () => listeners.size
  };
}

function eventTarget(selector, extraDataset = {}) {
  const match = selector.match(/^\[data-([a-z0-9-]+)(?:="([^"]+)")?\]$/);
  assert.ok(match, `Unsupported test selector: ${selector}`);
  const property = match[1].replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
  return {
    dataset: { [property]: match[2] || "", ...extraDataset },
    matches: (candidate) => candidate === selector
  };
}

const baseSamples = [
  { sampleId: "sample-1", referenceAssetId: "asset-1", status: "ready", attempts: 1 },
  { sampleId: "sample-2", referenceAssetId: "asset-2", status: "waiting", attempts: 0 },
  { sampleId: "sample-3", referenceAssetId: "asset-3", status: "waiting", attempts: 0 },
  { sampleId: "sample-4", referenceAssetId: "asset-4", status: "waiting", attempts: 0 }
];

function runFixture(overrides = {}) {
  return {
    id: "run-1",
    projectId: "project-1",
    ownerUserId: "owner-1",
    researchQuestion: "总结商品主图的视觉规律",
    status: "awaiting_remaining_approval",
    model: { provider: "mock", requestedModel: "vision-test" },
    approvals: {
      smoke: { imageCount: 1, estimatedCalls: 1, estimatedCostCny: 0.1 },
      remaining: null
    },
    counts: { total: 4, waiting: 3, pending: 0, running: 0, ready: 1, failed: 0, excluded: 0, analysisDenominator: 4 },
    denominators: { curated: 4, included: 4, ready: 1, failed: 0, excluded: 0 },
    samples: baseSamples,
    synthesis: null,
    decisions: [],
    knowledgeSnapshotId: null,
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
  }
});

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
    if (requestPath.endsWith("/compile-preview")) {
      throw Object.assign(new Error("Generation requires a separate explicit approval"), { code: "GENERATION_APPROVAL_REQUIRED" });
    }
    return { run: currentRun, knowledgeSnapshot: { payloadDigest: "digest-1" } };
  };

  const controller = createVisualResearchWorkspace({ root, request, pollDelayMs: 25 });
  assert.match(navigationHtml, /AI 视觉研究/);
  assert.match(root.innerHTML, /图片集/);
  assert.match(root.innerHTML, /AI 分析/);
  assert.match(root.innerHTML, /规律总结/);
  assert.match(root.innerHTML, /应用验证/);
  assert.doesNotMatch(root.innerHTML, /D01\.F001/);
  assert.match(root.innerHTML, /查看分析细节/);

  await controller.loadRun("run-1");
  assert.match(root.innerHTML, /确认调用剩余 3 张图片（预计 3 次模型调用）/);
  await root.dispatch("click", eventTarget("[data-visual-research-smoke]"));
  assert.deepEqual(requests.at(-1).options.body, { confirm: true });
  await root.dispatch("click", eventTarget("[data-visual-research-remaining]"));
  assert.deepEqual(requests.at(-1).options.body, { confirm: true });

  currentRun = decisionRun;
  await controller.loadRun("run-1");
  const workspaceHtml = root.innerHTML;
  assert.match(workspaceHtml, /data-visual-research-stage="rules" aria-selected="true"/, "a decision-ready run should open on its rule cards");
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
  assert.match(workspaceHtml, /data-visual-research-retry="sample-4"/);
  assert.match(workspaceHtml, /data-visual-research-exclude="sample-4"/);
  assert.match(workspaceHtml, /重试或排除后才能发布/);
  assert.match(workspaceHtml, /生成需单独审批/);
  assert.match(workspaceHtml, /本体检查器（只读）/);
  assert.doesNotMatch(workspaceHtml, /D01\.F001/);

  await root.dispatch("click", eventTarget('[data-rule-decision="accepted"]', { ruleId: "rule-hero-centered" }));
  assert.match(requests.at(-1).path, /\/rules\/rule-hero-centered\/decision$/);
  assert.deepEqual(requests.at(-1).options.body, { decision: "accepted" });

  const requestCountBeforeBlankEdit = requests.length;
  await root.dispatch("click", eventTarget('[data-rule-decision="edited"]', { ruleId: "rule-hero-centered" }));
  assert.equal(requests.length, requestCountBeforeBlankEdit, "a blank edited statement must not send a decision");
  assert.match(root.innerHTML, /编辑后的规律不能为空/);
  inputs['[data-rule-edit-statement="rule-hero-centered"]'].value = "主图主体居中，并在四周保留均衡留白。";
  await root.dispatch("click", eventTarget('[data-rule-decision="edited"]', { ruleId: "rule-hero-centered" }));
  assert.deepEqual(requests.at(-1).options.body, {
    decision: "edited",
    editedStatement: "主图主体居中，并在四周保留均衡留白。",
    rationale: "保留更多呼吸感"
  });

  await root.dispatch("click", eventTarget('[data-visual-research-retry="sample-4"]'));
  assert.match(requests.at(-1).path, /\/samples\/sample-4\/retry$/);
  await root.dispatch("click", eventTarget('[data-visual-research-exclude="sample-4"]'));
  assert.match(requests.at(-1).path, /\/samples\/sample-4\/exclude$/);
  await root.dispatch("click", eventTarget("[data-visual-research-generation-preview]"));
  assert.match(requests.at(-1).path, /\/compile-preview$/);
  assert.match(root.innerHTML, /生成需要单独明确审批/);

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
  pollingController.show();
  assert.equal(timers.length, 2, "showing active work should resume polling");
  pollingController.destroy();
  assert.deepEqual(cleared, [1, 2], "destroying should stop polling");
  assert.equal(pollingRoot.listenerCount(), 0, "destroying should detach controller listeners");

  assert.equal(annotationWorkspace.isStrictModeAllowed({ role: "admin" }), true);
  assert.equal(annotationWorkspace.isStrictModeAllowed({ role: "operator" }), false);
  assert.match(navigationHtml, /data-view="visualAnnotation"[^>]+data-admin-visual-annotation[^>]+hidden[\s\S]*?严格标注模式/);
  assert.match(app, /FrameVisualResearchWorkspace\.createVisualResearchWorkspace/);
  assert.match(app, /visualResearchWorkspace\?\.hide\(\)/);
  assert.match(server, /"\/visualResearchWorkspace\.js"/);
  assert.equal(packageJson.scripts["verify:visual-research-ui"], "node server/scripts/verifyVisualResearchUi.js");
  assert.match(css, /\.visual-research-stage-tabs\s*\{/);
  assert.match(css, /\.visual-research-analysis-progress\s*\{/);
  assert.match(css, /\.visual-research-rule-card\s*\{/);
  assert.match(css, /\.visual-research-evidence-thumbnail\s*\{/);
  assert.match(css, /\.visual-research-decision-state\s*\{/);
  assert.match(css, /\.visual-research-confidence\s*\{/);
  assert.match(css, /@media\s*\(max-width:\s*760px\)[\s\S]*?\.visual-research-rule-layout\s*\{[^}]*grid-template-columns:\s*1fr/s);

  controller.destroy();
  console.log(JSON.stringify({ ok: true, stages: 4, evidenceThumbnails: 3, pollingLifecycle: "isolated" }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
