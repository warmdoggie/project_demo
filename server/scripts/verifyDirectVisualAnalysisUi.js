const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const projectRoot = path.join(__dirname, "..", "..");
const read = (file) => fs.readFileSync(path.join(projectRoot, file), "utf8");
const exists = (file) => fs.existsSync(path.join(projectRoot, file));

assert.ok(exists("directVisualAnalysisWorkspace.js"), "directVisualAnalysisWorkspace.js should exist");

const { createController } = require(path.join(projectRoot, "directVisualAnalysisWorkspace.js"));
const html = read("index.html");
const app = read("app.js");
const css = read("styles.css");
const server = read("server/index.js");
const packageJson = JSON.parse(read("package.json"));

function rootDouble(inputs = {}) {
  const listeners = new Map();
  return {
    hidden: false,
    innerHTML: "",
    addEventListener(type, listener) { listeners.set(type, listener); },
    removeEventListener(type, listener) { if (listeners.get(type) === listener) listeners.delete(type); },
    querySelector(selector) { return inputs[selector] || null; },
    dispatch(type, target, event = {}) {
      return listeners.get(type)?.({ target, preventDefault() {}, ...event });
    },
    listenerCount: () => listeners.size
  };
}

function actionTarget(action, dataset = {}) {
  const target = {
    dataset: { directVisualAction: action, ...dataset },
    closest: (selector) => selector === "[data-direct-visual-action]" ? target : null
  };
  return target;
}

function inputTarget(selector) {
  return { matches: (candidate) => candidate === selector };
}

function deferred() {
  let resolve;
  const promise = new Promise((onResolve) => { resolve = onResolve; });
  return { promise, resolve };
}

const assets = [
  { id: "asset-1", fileName: "one.png", url: "/uploads/one.png" },
  { id: "asset-2", fileName: "two.png", url: "/uploads/two.png" }
];
const report = {
  summary: "整体结论",
  composition: ["构图规律"],
  layout: ["版式层级"],
  visualElements: ["视觉元素"],
  colorAndLighting: ["色彩光线"],
  copyAndTypography: ["文案字体"],
  reusablePatterns: [{ pattern: "可复用规律", imageIndexes: [1, 2], confidence: 0.82 }],
  differences: ["差异与例外"],
  perImage: [{ imageIndex: 1, note: "图 1 说明" }, { imageIndex: 2, note: "图 2 说明" }]
};

async function main() {
  const questionInput = { value: "比较两张图片" };
  const root = rootDouble({ "[data-direct-visual-question]": questionInput });
  const requests = [];
  let analyzeFailures = 0;
  const controller = createController({
    root,
    request: async (requestPath, options = {}) => {
      requests.push({ path: requestPath, options });
      if (requestPath.endsWith("/quote")) {
        return { quote: { provider: "test-provider", model: "vision-test", imageCount: 2, callCount: 1, maxEstimatedCost: 3.5 } };
      }
      if (requestPath.endsWith("/analyze") && analyzeFailures++ === 0) {
        throw new Error("暂时无法分析");
      }
      return { analysis: { report } };
    },
    upload: async (files) => ({ assets: files.map((file, index) => ({ id: `upload-${index + 1}`, fileName: file.name, url: `/uploads/${file.name}` })) })
  });

  await controller.addFiles([{ name: "one.png" }, { name: "two.png" }]);
  assert.match(root.innerHTML, /图 1[\s\S]*?图 2/, "thumbnails render in input order");
  await root.dispatch("click", actionTarget("move-left", { assetId: "upload-2" }));
  assert.deepEqual(controller.getState().assets.map((asset) => asset.id), ["upload-2", "upload-1"], "reordering updates asset IDs");
  await root.dispatch("click", actionTarget("remove", { assetId: "upload-1" }));
  assert.deepEqual(controller.getState().assets.map((asset) => asset.id), ["upload-2"], "removing updates asset IDs");

  controller.setAssets(assets);
  await root.dispatch("click", actionTarget("request-quote"));
  assert.deepEqual(requests.at(-1), {
    path: "/api/direct-visual-analysis/quote",
    options: { method: "POST", body: { assetIds: ["asset-1", "asset-2"], question: "比较两张图片" } }
  }, "quote receives ordered asset IDs and the optional question");
  assert.match(root.innerHTML, /test-provider[\s\S]*?vision-test[\s\S]*?2 张图片[\s\S]*?1 次模型调用[\s\S]*?¥3\.50/, "quote shows provider, model, image count, one call, and max cost");

  await root.dispatch("click", actionTarget("cancel-confirmation"));
  assert.equal(requests.filter(({ path }) => path.endsWith("/analyze")).length, 0, "cancelling does not analyze");
  await root.dispatch("click", actionTarget("request-quote"));
  await root.dispatch("click", actionTarget("confirm-analysis"));
  assert.equal(requests.filter(({ path }) => path.endsWith("/analyze")).length, 1, "only confirmation starts one analysis request");
  assert.match(root.innerHTML, /暂时无法分析[\s\S]*?重新获取报价/, "a failure keeps a visible retry");
  assert.deepEqual(controller.getState().assets.map((asset) => asset.id), ["asset-1", "asset-2"], "failure preserves assets");
  assert.equal(controller.getState().question, "比较两张图片", "failure preserves the question");

  await root.dispatch("click", actionTarget("retry"));
  assert.equal(requests.filter(({ path }) => path.endsWith("/analyze")).length, 1, "retry returns to quote rather than silently analyzing");
  await root.dispatch("click", actionTarget("confirm-analysis"));
  assert.equal(requests.filter(({ path }) => path.endsWith("/analyze")).length, 2, "a new confirmation issues one retry analysis request");
  for (const heading of ["总体结论", "构图规律", "版式与信息层级", "视觉元素", "色彩与光线", "文案与字体关系", "可复用规律", "差异与例外", "逐图简述"]) {
    assert.match(root.innerHTML, new RegExp(heading), `report renders ${heading}`);
  }
  assert.match(root.innerHTML, /图 1 说明[\s\S]*?图 2 说明/, "report renders every per-image note");
  await root.dispatch("click", actionTarget("reset"));
  assert.deepEqual(controller.getState(), { assets: [], question: "", quote: null, report: null, status: "idle", error: "" }, "reset clears only this page state");
  controller.destroy();

  const quoteInput = { value: "quoted question" };
  const quoteRoot = rootDouble({ "[data-direct-visual-question]": quoteInput });
  const staleQuote = deferred();
  const quoteRequests = [];
  const analyzeRequests = [];
  let quoteAttempt = 0;
  const quoteController = createController({
    root: quoteRoot,
    request: async (requestPath, options = {}) => {
      if (requestPath.startsWith("/api/reference-assets")) return { assets: [] };
      if (requestPath.endsWith("/quote")) {
        quoteRequests.push(options.body);
        quoteAttempt += 1;
        if (quoteAttempt === 1) return staleQuote.promise;
        return { quote: { provider: "test-provider", model: "vision-test", imageCount: 2, callCount: 1, maxEstimatedCost: 3.5 } };
      }
      analyzeRequests.push(options.body);
      return { analysis: { report } };
    }
  });
  quoteController.setAssets(assets);
  const pendingQuote = quoteRoot.dispatch("click", actionTarget("request-quote"));
  await new Promise((resolve) => setImmediate(resolve));
  await quoteRoot.dispatch("click", actionTarget("move-left", { assetId: "asset-2" }));
  quoteInput.value = "changed after quote";
  await quoteRoot.dispatch("change", inputTarget("[data-direct-visual-question]"));
  staleQuote.resolve({ quote: { provider: "test-provider", model: "vision-test", imageCount: 2, callCount: 1, maxEstimatedCost: 3.5 } });
  await pendingQuote;
  assert.equal(quoteController.getState().quote, null, "a stale quote is ignored after asset or question mutation");
  await quoteRoot.dispatch("click", actionTarget("confirm-analysis"));
  assert.equal(analyzeRequests.length, 0, "a stale quote cannot authorize analysis");
  await quoteRoot.dispatch("click", actionTarget("request-quote"));
  quoteInput.value = "question changed after confirmation panel";
  await quoteRoot.dispatch("change", inputTarget("[data-direct-visual-question]"));
  assert.equal(quoteController.getState().quote, null, "editing the question invalidates a visible confirmation quote");
  await quoteRoot.dispatch("click", actionTarget("request-quote"));
  await quoteRoot.dispatch("click", actionTarget("confirm-analysis"));
  assert.deepEqual(analyzeRequests, [{
    assetIds: ["asset-2", "asset-1"],
    question: "question changed after confirmation panel",
    confirm: true
  }], "confirmation analyzes the exact payload that received the quote");
  assert.deepEqual(quoteRequests.at(-1), {
    assetIds: ["asset-2", "asset-1"],
    question: "question changed after confirmation panel"
  }, "the final quote used the same ordered payload as analysis");
  quoteController.destroy();

  const capacityRoot = rootDouble();
  const capacityController = createController({
    root: capacityRoot,
    request: async () => ({ assets: [] }),
    upload: async (files) => ({ assets: files.map((file, index) => ({ id: `uploaded-${index + 1}`, fileName: file.name })) })
  });
  const twelveAssets = Array.from({ length: 12 }, (_, index) => ({ id: `capacity-${index + 1}`, fileName: `capacity-${index + 1}.png` }));
  capacityController.setAssets(twelveAssets);
  assert.equal(capacityController.getState().assets.length, 12, "twelve images are accepted");
  await assert.doesNotReject(() => capacityController.addFiles([{ name: "thirteenth.png" }]), "a thirteenth image is a recoverable UI error");
  assert.equal(capacityController.getState().assets.length, 12, "rejecting a thirteenth image preserves the existing selection");
  assert.match(capacityRoot.innerHTML, /最多可选择 12 张图片/, "capacity rejection is visible in the page");
  capacityController.destroy();

  const visualResearchStart = html.indexOf('id="visualResearchView"');
  const visualResearchEnd = html.indexOf('id="visualAnnotationView"', visualResearchStart);
  const visualResearchHtml = html.slice(visualResearchStart, visualResearchEnd);
  assert.match(visualResearchHtml, /输入图片[\s\S]*?分析要求[\s\S]*?分析结果/, "default visual research markup exposes the simplified page areas");
  assert.doesNotMatch(visualResearchHtml, /accept|edit|reject|uncertain|ontology|publication|signing|generation/i, "default visual research markup excludes legacy lifecycle controls");
  assert.match(app, /DirectVisualAnalysisWorkspace\.createController\(/, "app loads the direct workspace controller");
  assert.match(server, /"\/directVisualAnalysisWorkspace\.js"/, "server serves the direct workspace script");
  assert.equal(packageJson.scripts["verify:direct-visual-analysis-ui"], "node server/scripts/verifyDirectVisualAnalysisUi.js");
  assert.match(css, /\.direct-visual-analysis-thumbnail-grid\s*\{/);
  assert.match(css, /@media\s*\(max-width:\s*760px\)[\s\S]*?\.direct-visual-analysis-layout\s*\{[^}]*grid-template-columns:\s*1fr/s);
  console.log(JSON.stringify({ ok: true, thumbnails: 2, reportSections: 9, retry: "explicit-confirmation" }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
