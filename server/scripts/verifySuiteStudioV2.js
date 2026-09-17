// Verifies the 新套图生成 wizard's planning (视觉策划) and delivery (生成与交付) steps:
// field validation, step state machine, request body assembly, and readable error handling.
// It never touches verifySuiteStudio.js (the frozen 126-case contract) — only adds coverage.
const assert = require("assert/strict");
const fs = require("fs/promises");
const http = require("http");
const path = require("path");
const { pathToFileURL } = require("url");
const { chromium } = require("playwright-core");

const projectRoot = path.join(__dirname, "..", "..");
const browserCandidates = [
  process.env.CHROME_PATH,
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe"
].filter(Boolean);
let persistenceTestOrigin = "";

async function findBrowser() {
  for (const candidate of browserCandidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch { /* try the next installed browser */ }
  }
  throw new Error("Chrome or Edge is required for suite studio verification");
}

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64"
);

const BRIEF = "要大胆、丰富，不要保守。场景不要真人，但要有道具和丰富的光影层次；背景用暖调配色，必须保留包装上的品牌 logo。";
const CLAIMS = ["12 小时持妆不脱色", "添加保湿成分不拔干"];
const PRESERVE = "包装上的品牌 logo\n色号名\n瓶身形状";
const FORBID = "真人模特\n促销角标";
const SLOT_IDS = ["hero", "core_selling_point", "usage_scene", "product_detail", "comparison", "dimensions"];
const EIGHT_CHARS = "正好八个字啦哈哈"; // exactly BRIEF_MIN_CHARS characters

const SUCCESS_BODY = {
  success: true,
  data: {
    suite: {
      contractFingerprint: "fp_should_never_be_visible",
      styleSummary: {
        mood: ["温柔", "高级"],
        graphicLanguage: "暖调色块与轻盈留白",
        negatives: ["不要促销角标"],
        degraded: false,
        repaired: false
      },
      warnings: []
    },
    prompts: SLOT_IDS.map((slotId, index) => ({ slotId, headline: `图位文案 ${index + 1}`, imagePromptChars: 300 + index })),
    jobs: SLOT_IDS.map((slotId, index) => ({ slotId, jobId: `job_${index + 1}` })),
    gate: { passed: 6, failed: 0 },
    warnings: [{ stage: "copy", code: "COPY_DEGRADED", message: "卖点图文案被压缩，建议补充卖点" }]
  }
};

// · 输入侧 -------------------------------------------------------------------------------------
// 第一步是多个各自独立的字段：产品图、参考图，以及「补充提示词」。补充提示词是用户自己写的补充要求，它必须
// 真的被发出去——那个框从前从来没有被任何代码读过，设计师把一整段风格简报写进去，一个字都没进提示词。
//
// 所以这里给它一段有辨识度的原文，后面逐字核对它到底进没进请求体：这是本次改动的核心回归断言。
const SUPPLEMENT = "内料是豆沙玫瑰色，外壳磨砂；必须出现包装上的色号名，场景里不要真人模特。";

let cases = 0;
function ok(value, message) { cases += 1; assert.ok(value, message); }
function eq(actual, expected, message) { cases += 1; assert.equal(actual, expected, message); }
function deep(actual, expected, message) { cases += 1; assert.deepEqual(actual, expected, message); }
function throws(fn, pattern, message) { cases += 1; assert.throws(fn, pattern, message); }

function installFetchStub(generateConfig) {
  window.__calls = [];
  window.__generateConfig = generateConfig;
  window.__holdUrl = null;
  window.__release = null;
  window.__jobCalls = {};
  // Fake per-job status feeds for GET /api/generation-jobs/:id.
  //
  // 出图后的 asset 跟 job 详情一起返回（真实的 generationService.buildGenerationJobDetail 就是这么做的：
  // job + versions + assets），所以这里也带上 assets，用来验「生成后要能直接看到图」。
  const assetUrl = (assetId) => `/api/stored-objects/assets/${assetId}`;
  const succeededDetail = (jobId) => {
    const assetId = `asset_out_${jobId}`;
    return {
      job: {
        id: jobId, status: "succeeded", progress: 100, requestedCount: 1, terminalCount: 1,
        succeededCount: 1, failedCount: 0, slots: [{ id: `${jobId}-slot`, status: "succeeded", assetId }]
      },
      assets: [{ id: assetId, url: assetUrl(assetId), thumbnailUrl: assetUrl(assetId) }]
    };
  };
  const runningDetail = (jobId) => ({
    job: {
      id: jobId, status: "running", progress: 0, requestedCount: 1, terminalCount: 0,
      succeededCount: 0, failedCount: 0, slots: [{ id: `${jobId}-slot`, status: "running" }]
    },
    assets: []
  });
  const failedDetail = (jobId) => ({
    job: {
      id: jobId, status: "failed", progress: 100, requestedCount: 1, terminalCount: 1,
      succeededCount: 0, failedCount: 1,
      slots: [{ id: `${jobId}-slot`, status: "failed", errorMessage: "供应商返回失败，请重试" }]
    },
    assets: []
  });
  function jobDetail(jobId, index) {
    const scenario = generateConfig.jobScenario;
    if (scenario === "complete") return index === 0 ? runningDetail(jobId) : succeededDetail(jobId);
    if (scenario === "missing_asset") {
      if (index === 0) return runningDetail(jobId);
      return jobId === "job_3" ? { ...succeededDetail(jobId), assets: [] } : succeededDetail(jobId);
    }
    if (scenario === "failure") {
      if (index === 0) return runningDetail(jobId);
      return jobId === "job_6" ? failedDetail(jobId) : succeededDetail(jobId);
    }
    // default: still running, so the first render shows a live non-terminal state.
    return runningDetail(jobId);
  }
  window.fetch = async (url, options = {}) => {
    const body = options.body;
    const record = {
      url: String(url),
      method: String(options.method || "GET").toUpperCase(),
      json: typeof body === "string" ? JSON.parse(body) : null,
      form: null
    };
    if (typeof FormData !== "undefined" && body instanceof FormData) {
      record.form = {
        type: body.get("type"),
        files: body.getAll("files").length,
        metadata: body.get("metadata")
      };
    }
    window.__calls.push(record);

    if (window.__holdUrl && record.url === window.__holdUrl) {
      await new Promise((resolve, reject) => {
        window.__release = resolve;
        options.signal?.addEventListener?.("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      });
    }

    let status = 200;
    let payload = { success: true, data: {} };
    if (record.url === "/api/tasks") {
      status = 201;
      payload = { success: true, data: { task: { id: "task_v2" } } };
    } else if (record.url.endsWith("/assets/upload")) {
      const type = record.form?.type || "";
      const count = record.form?.files || 0;
      const prefix = type === "product_white_bg" ? "asset_p" : "asset_r";
      status = 201;
      payload = {
        success: true,
        data: { assets: Array.from({ length: count }, (_, index) => ({ id: `${prefix}_${index + 1}`, type })) }
      };
    } else if (record.url.startsWith("/api/generation-jobs/")) {
      const jobId = decodeURIComponent(record.url.slice("/api/generation-jobs/".length));
      const index = window.__jobCalls[jobId] || 0;
      window.__jobCalls[jobId] = index + 1;
      payload = { success: true, data: jobDetail(jobId, index) };
    } else if (record.url === "/api/suite-studio/generate") {
      if (window.__generateConfig.throw) throw new TypeError("Failed to fetch");
      status = window.__generateConfig.status;
      payload = window.__generateConfig.body;
      if (window.__generateConfig.status >= 300) payload = window.__generateConfig.body;
    } else if (record.url.endsWith("/generation-cancellation")) {
      payload = { success: true, data: { taskId: "task_v2", cancelledSlotCount: 6, continuingSlotCount: 0 } };
    } else {
      status = 404;
      payload = { success: false, error: { code: "NOT_FOUND", message: `No route for ${record.url}` } };
    }
    return { ok: status >= 200 && status < 300, status, json: async () => payload };
  };
}

async function setupPage(browser, generateConfig = {}, mountOptions = {}) {
  const config = { status: 200, body: SUCCESS_BODY, ...generateConfig };
  const page = await browser.newPage();
  await page.setViewportSize({ width: 1280, height: 900 });
  if (mountOptions.realPersistence && persistenceTestOrigin) {
    await page.goto(`${persistenceTestOrigin}/`);
    await page.evaluate(() => {
      document.body.innerHTML = '<main class="main" style="height:900px;overflow:auto"><div class="view active"><section id="fixture"></section></div></main>';
    });
  } else {
    await page.setContent('<main class="main" style="height:900px;overflow:auto"><div class="view active"><section id="fixture"></section></div></main>');
  }
  await page.addStyleTag({ path: path.join(projectRoot, "styles.css") });
  await page.addScriptTag({ path: path.join(projectRoot, "uploadFileCollection.js") });
  await page.addScriptTag({ path: path.join(projectRoot, "imageModelSelection.js") });
  await page.addScriptTag({ path: path.join(projectRoot, "suiteStudio.js") });
  await page.evaluate(installFetchStub, config);
  if (mountOptions.realPersistence) {
    await page.evaluate(() => new Promise((resolve, reject) => {
      const deletion = indexedDB.deleteDatabase("frame-suite-studio");
      deletion.onsuccess = deletion.onerror = deletion.onblocked = () => resolve();
    }));
  }
  await page.evaluate(async (options) => {
    const models = [
      { id: "gpt-image-2", label: "GPT Image 2", provider: "apimart" },
      { id: "gpt-image-2.5-flare", label: "GPT Image 2.5 Flare", provider: "apimart" },
      { id: "tos:gpt-image-2", label: "GPT Image 2 · tos.run", provider: "tos" }
    ];
    const imageModelSelection = window.FrameImageModelSelection.create({
      request: async () => ({ models, defaultModelId: "gpt-image-2" }),
      getCurrentUser: () => ({ id: "suite-designer", isLocalDemo: false })
    });
    await imageModelSelection.load();
    window.__suiteImageModelSelection = imageModelSelection;
    const persistWorkspace = options.persistWorkspace === true;
    const realPersistence = options.realPersistence === true;
    delete options.persistWorkspace;
    delete options.realPersistence;
    const persistence = persistWorkspace && !realPersistence ? {
      load: async () => window.__savedSuiteWorkspace || null,
      save: async (_ownerKey, workspace) => { window.__savedSuiteWorkspace = workspace; }
    } : null;
    window.__suitePersistence = persistence;
    window.__suite = window.FrameSuiteStudio.mount({
      root: document.querySelector("#fixture"),
      taskId: "v2-task",
      imageModelSelection,
      persistence,
      ownerKey: "suite-test-user",
      ...options
    });
    await window.__suite.ready;
  }, mountOptions);
  return page;
}

/**
 * 出图的图片 URL 指向 `/api/stored-objects/assets/<id>`，那是个真实接口。测试里由 Playwright 直接接住这些
 * 请求：默认回一张 1x1 的 PNG，`brokenJobs` 里的那几个直接 abort，用来验「图片加载失败要有可见占位」。
 */
async function stubAssetImages(page, { brokenJobs = [] } = {}) {
  await page.route("**/api/stored-objects/assets/**", async (route) => {
    const url = route.request().url();
    if (brokenJobs.some((jobId) => url.endsWith(`asset_out_${jobId}`))) {
      await route.abort();
      return;
    }
    await route.fulfill({ status: 200, contentType: "image/png", body: PNG_1X1 });
  });
}

function generationJobCalls(page) {
  return page.evaluate(() => window.__calls.filter((call) => call.url.startsWith("/api/generation-jobs/")).length);
}

/** Everything the generation chain sends: task creation, uploads, generate. Job polling is not it. */
function submissionCalls(page) {
  return page.evaluate(() => window.__calls.filter((call) => !call.url.startsWith("/api/generation-jobs/")).length);
}

async function buildBasicInfo(page, { references = true, supplement = SUPPLEMENT } = {}) {
  await page.setInputFiles('[data-suite-image-input="product"]',
    [{ name: "product.png", mimeType: "image/png", buffer: PNG_1X1 }]);
  if (references) {
    await page.setInputFiles('[data-suite-image-input="reference"]',
      [{ name: "reference.png", mimeType: "image/png", buffer: PNG_1X1 }]);
  }
  await page.locator("[data-suite-prompt]").fill(supplement);
  await page.getByRole("button", { name: /保存并进入下一步/ }).click();
}

async function fillPlanning(page) {
  await page.locator("[data-suite-brief]").fill(BRIEF);
  // 没有提炼回填了，所以卖点是从零条开始一条条加的：这里保证「正好两条、就是这两条」。
  const rows = await page.locator("[data-suite-claim]").count();
  for (let index = rows; index < CLAIMS.length; index += 1) {
    await page.locator("[data-suite-claim-add]").click();
  }
  for (const [index, claim] of CLAIMS.entries()) {
    await page.locator("[data-suite-claim]").nth(index).fill(claim);
  }
  await page.locator("[data-suite-forbid]").fill(FORBID);
  await page.getByRole("button", { name: /保存并进入下一步/ }).click();
}

async function driveToDelivery(page, options) {
  await page.getByRole("button", { name: "选择单色号模式" }).click();
  await buildBasicInfo(page, options);
  await fillPlanning(page);
  await page.locator('[data-suite-identity="productName"]').fill("丝绒雾面唇釉");
  await page.locator('[data-suite-identity="brand"]').fill("YOUR BRAND");
  await page.locator('[data-suite-identity="volume"]').fill("3.5g");
}

async function main() {
  const studio = require(path.join(projectRoot, "suiteStudio"));
  const appSource = await fs.readFile(path.join(projectRoot, "app.js"), "utf8");
  ok(/suiteStudioWorkspace(?:\?\.|\.)destroy\(\)/.test(appSource),
    "changing signed-in identity tears down the previous user's in-memory suite workspace");

  // ---- pure helpers -------------------------------------------------------------------------
  eq(typeof studio.buildSuiteGeneratePayload, "function", "buildSuiteGeneratePayload is exported");
  eq(typeof studio.buildSuiteTaskPayload, "function", "buildSuiteTaskPayload is exported");
  eq(typeof studio.createSuiteStudioPersistence, "function",
    "the suite studio exposes its dedicated persistent workspace store");
  eq(studio.PRODUCT_ASSET_TYPE, "product_white_bg", "product uploads use the existing suite product type");
  eq(studio.REFERENCE_ASSET_TYPE, "reference_layout", "reference uploads use the existing layout type");
  ok(!Object.prototype.hasOwnProperty.call(studio.SLOT_LABELS, "product_identity"),
    "product_identity is not a valid server asset type and must not be used");
  eq(studio.slotLabel("hero"), "首屏主视觉", "known slot ids get a designer-facing name");
  eq(studio.slotLabel("dimensions"), "尺寸规格图");
  eq(studio.slotLabel("unknown_slot"), "unknown_slot", "unknown slot ids fall back to the raw id");
  eq(studio.slotLabel(""), "图位", "a blank slot id still renders something readable");

  // ---- generation progress: terminal detection, labels, overall percentage -------------------
  // The terminal set is the server's own (generationState.js TERMINAL_STATUSES), not a front-end guess.
  deep([...studio.TERMINAL_STATUSES].sort(), ["cancelled", "failed", "manual_review_required", "succeeded"],
    "terminal statuses match server/services/generationState.js");
  for (const status of ["queued", "running", "submitting", "polling", "waiting_recovery", "saving", "verifying"]) {
    eq(studio.isTerminalStatus(status), false, `${status} is not terminal while in flight`);
  }
  for (const status of ["succeeded", "failed", "cancelled", "manual_review_required"]) {
    eq(studio.isTerminalStatus(status), true, `${status} is terminal`);
  }
  eq(studio.isTerminalJob({ status: "running", requestedCount: 1, terminalCount: 0 }), false,
    "a running single-slot job is not finished");
  eq(studio.isTerminalJob({ status: "running", requestedCount: 1, terminalCount: 1 }), true,
    "a job whose slots are all terminal is finished even before status flips");
  eq(studio.isTerminalJob({ status: "partial_failed", requestedCount: 2, terminalCount: 2 }), true,
    "the server-computed terminalCount keeps polling bounded for multi-slot jobs");

  eq(studio.slotStatusLabel("queued"), "排队中");
  eq(studio.slotStatusLabel("running"), "生成中");
  eq(studio.slotStatusLabel("succeeded"), "已完成");
  eq(studio.slotStatusLabel("failed"), "失败");
  eq(studio.slotStatusLabel("manual_review_required"), "需人工确认");
  eq(studio.slotStatusLabel("something_unknown"), "排队中", "an unknown status degrades to a readable default");

  eq(studio.suiteOverallProgress([{ progress: 0 }, { progress: 0 }]), 0);
  eq(studio.suiteOverallProgress([{ progress: 100 }, { progress: 0 }, { progress: 0 }]), 33,
    "overall progress is the rounded average of every slot's own progress");
  eq(studio.suiteOverallProgress([{ progress: 100 }, { progress: 100 }]), 100, "six finished slots read as 100%");
  eq(studio.suiteOverallProgress([]), 0, "no slots means no progress, never NaN");
  eq(studio.suiteFinishedCount([{ finished: true }, { finished: false }]), 1);
  eq(studio.suiteFailedCount([{ failed: true }, { failed: false }, { failed: true }]), 2);
  eq(studio.formatDuration(0), "已等待 0 秒");
  eq(studio.formatDuration(75), "已等待 1 分 15 秒");
  eq(studio.formatStyleSummary({ mood: ["温柔", "高级"], graphicLanguage: "暖调色块与轻盈留白", negatives: ["不要促销角标"], degraded: false }),
    "氛围：温柔、高级；图形语言：暖调色块与轻盈留白；避免：不要促销角标",
    "The real object response is rendered as a concise human summary");
  eq(studio.formatStyleSummary("暖调高级感"), "暖调高级感", "A legacy string summary remains readable");
  eq(studio.formatStyleSummary({ degraded: true, repaired: true }), "", "Internal status flags are not rendered as style");

  deep(studio.parseLineList("  a \n\n b \r\n a \n"), ["a", "b"], "lines are trimmed, de-duplicated and blank-dropped");
  deep(studio.parseLineList(["x", "", "  ", "y"]), ["x", "y"], "arrays are normalized the same way");
  deep(studio.parseLineList(null), [], "an absent value is an empty list");

  // ---- generate payload assembly -------------------------------------------------------------
  const valid = {
    taskId: " task_1 ",
    productName: " 丝绒雾面唇釉 ",
    brand: " YOUR BRAND ",
    volume: "",
    brief: ` ${BRIEF} `,
    supplement: ` ${SUPPLEMENT} `,
    claims: ["  12 小时持妆不脱色 ", "", "添加保湿成分不拔干"],
    preserve: PRESERVE,
    forbid: FORBID,
    productAssetIds: ["asset_p_1", "asset_p_1", ""],
    referenceAssetIds: ["asset_r_1"],
    modelConfig: { provider: "apimart", model: "gpt-image-2.5-flare" }
  };
  const body = studio.buildSuiteGeneratePayload(valid);
  deep(Object.keys(body),
    ["taskId", "productName", "brand", "brief", "supplement", "claims", "forbid", "productAssetIds", "referenceAssetIds", "modelConfig"],
    "the generate body uses exactly the agreed field names");
  eq(body.taskId, "task_1", "taskId is trimmed");
  eq(body.productName, "丝绒雾面唇釉");
  eq(body.brand, "YOUR BRAND");
  eq(body.brief, BRIEF.trim(), "the brief is trimmed before it is sent");
  // 补充提示词必须有自己的键。它从前根本没有键——值在客户端就断了，所以「有没有这个键」本身就是回归断言。
  eq(body.supplement, SUPPLEMENT.trim(), "补充提示词 is sent under its own key, verbatim and trimmed only at the edges");
  deep(body.claims, CLAIMS, "claims are trimmed and blank entries dropped");
  eq("preserve" in body, false, "product preservation is internal and is not a user request field");
  deep(body.forbid, ["真人模特", "促销角标"], "forbid is split one entry per line");
  deep(body.productAssetIds, ["asset_p_1"], "product asset ids are de-duplicated and never blank");
  deep(body.referenceAssetIds, ["asset_r_1"]);
  deep(body.modelConfig, { provider: "apimart", model: "gpt-image-2.5-flare" },
    "the selected image provider and model reach the suite generation request");
  eq("volume" in body, false, "a blank volume is omitted rather than sent empty");
  eq("slotIds" in body, false, "slotIds is omitted so the server returns the full six-slot suite");
  // 空补充提示词也照样带上这个键：它的缺席不该让请求体的形状随内容变化。
  eq(studio.buildSuiteGeneratePayload({ ...valid, supplement: "" }).supplement, "",
    "an empty 补充提示词 is sent as an empty string rather than dropped");

  // · 每一个能打字的字段，值都必须真的进请求体 ---------------------------------------------------
  // 这是这次改动最该被钉住的一件事：一个用户能打字、值却出不了输入框的字段，只能靠测试发现。
  // 下面这张表把界面上每一个可输入字段和它在请求体里的位置一一对应，逐个核对值本身。
  const typedFields = [
    ["补充提示词", "supplement", SUPPLEMENT.trim()],
    ["风格简报", "brief", BRIEF.trim()],
    ["产品名称", "productName", "丝绒雾面唇釉"],
    ["品牌", "brand", "YOUR BRAND"]
  ];
  typedFields.forEach(([label, key, expected]) => {
    eq(body[key], expected, `${label} 的值逐字进了 generate 请求体`);
  });
  deep(body.claims, CLAIMS, "卖点 的值逐条进了 generate 请求体");
  eq("preserve" in body, false, "保持 does not enter the generate request body");
  deep(body.forbid, FORBID.split("\n"), "禁止 的值逐条进了 generate 请求体");
  // 规格是选填的，填了就必须发出去。
  eq(studio.buildSuiteGeneratePayload({ ...valid, volume: "3.5g" }).volume, "3.5g", "规格 的值填了就发出去");
  // 两条通路都在：补充提示词没有被当成风格简报的别名，风格简报也没有被吞进补充提示词。
  eq(body.supplement === body.brief, false, "补充提示词 与 风格简报 是两条独立通路，不互相代替");
  ok(!body.brief.includes(SUPPLEMENT) && !body.supplement.includes(BRIEF),
    "两个框的内容不会混到一起");

  const withOptionals = studio.buildSuiteGeneratePayload({ ...valid, volume: " 3.5g ", slotIds: ["hero", "dimensions"] });
  eq(withOptionals.volume, "3.5g", "a filled volume is included");
  deep(withOptionals.slotIds, ["hero", "dimensions"], "slotIds is included only when explicitly chosen");
  eq(studio.buildSuiteGeneratePayload({ taskId: "t", productName: "p", brand: "b", brief: BRIEF, productAssetIds: ["a"] })
    .referenceAssetIds.length, 0, "referenceAssetIds defaults to an empty list");

  throws(() => studio.buildSuiteGeneratePayload({ productName: "p", brand: "b", brief: BRIEF, productAssetIds: ["a"] }),
    /缺少套图任务/, "a missing taskId is rejected");
  throws(() => studio.buildSuiteGeneratePayload({ taskId: "t", brand: "b", brief: BRIEF, productAssetIds: ["a"] }),
    /产品名称/, "a missing productName is rejected");
  throws(() => studio.buildSuiteGeneratePayload({ taskId: "t", productName: "p", brief: BRIEF, productAssetIds: ["a"] }),
    /品牌/, "a missing brand is rejected");
  throws(() => studio.buildSuiteGeneratePayload({ taskId: "t", productName: "p", brand: "b", brief: "太短了", productAssetIds: ["a"] }),
    /风格简报/, "a brief shorter than the minimum is rejected");
  throws(() => studio.buildSuiteGeneratePayload({ taskId: "t", productName: "p", brand: "b", brief: "          ", productAssetIds: ["a"] }),
    /风格简报/, "a whitespace-only brief is rejected");
  throws(() => studio.buildSuiteGeneratePayload({ taskId: "t", productName: "p", brand: "b", brief: BRIEF, productAssetIds: ["  ", ""] }),
    /产品图/, "at least one product asset is required");
  eq(studio.BRIEF_MIN_CHARS, 8, "the brief minimum is 8 characters");
  eq(studio.buildSuiteGeneratePayload({ taskId: "t", productName: "p", brand: "b", brief: EIGHT_CHARS, productAssetIds: ["a"] })
    .brief.length, 8, "a brief of exactly the minimum is accepted");

  // ---- create-task payload -------------------------------------------------------------------
  const taskBody = studio.buildSuiteTaskPayload({
    productName: "丝绒雾面唇釉", volume: "3.5g", brief: BRIEF, claims: CLAIMS,
    preserve: PRESERVE, forbid: FORBID
  });
  eq(taskBody.workflowType, "suite", "the new module reuses the existing suite workflow type");
  eq(taskBody.title, "丝绒雾面唇釉");
  eq(taskBody.productName, "丝绒雾面唇釉");
  eq(taskBody.sku, "3.5g");
  eq(taskBody.brief.promptText, BRIEF, "the style brief becomes the task prompt text");
  eq(taskBody.brief.sellingPoints, CLAIMS.join("\n"), "claims become the task selling points");
  ok(!taskBody.brief.notes.includes("保持："), "product preservation is not recorded as a user note");
  ok(taskBody.brief.notes.includes("禁止：真人模特"), "forbid is recorded as a forbid note");
  ok(Array.isArray(taskBody.constraints) && taskBody.constraints.length > 0, "task constraints are sent");
  eq(studio.buildSuiteTaskPayload({}).productName, "未命名产品", "a blank product name still yields a valid task");

  // ---- planning/delivery state machine -------------------------------------------------------
  const state = studio.createSuiteStudioState();
  eq(typeof state.restoreTask, "function", "suite task state can be restored after a page reload");
  const created = state.createTask("task-v2");
  deep(created, {
    id: "task-v2", mode: null, currentStep: 0, totalSteps: 0, productImages: [], referenceImages: [], prompt: ""
  }, "readTask keeps its exact public shape: planning fields stay out of it");
  deep(state.readPlanning("task-v2"), { brief: "", claims: [], forbid: "" }, "planning starts empty");
  deep(state.readDelivery("task-v2"), { productName: "", brand: "", volume: "" }, "delivery identity starts empty");

  state.createTask("task-v2-mode");
  eq(state.planningBlockingReason(state.readTask("task-v2-mode")), "请先选择套图模式",
    "without a mode the first block is the mode, not the brief");
  state.selectMode("task-v2", "single");
  eq(state.isPlanningReady(state.readTask("task-v2")), false, "an empty brief does not unlock generation");
  ok(/风格简报/.test(state.planningBlockingReason(state.readTask("task-v2"))), "the block reason mentions the brief");

  state.setBrief("task-v2", "太短");
  eq(state.isPlanningReady(state.readTask("task-v2")), false, "a short brief still blocks");
  state.setBrief("task-v2", EIGHT_CHARS);
  eq(state.isPlanningReady(state.readTask("task-v2")), true, "an eight-character brief unlocks the step");

  eq(state.setBrief("task-v2", "字".repeat(1500)).length, studio.BRIEF_LIMIT, "the brief is capped at the limit");
  state.setBrief("task-v2", "   ");
  eq(state.isPlanningReady(state.readTask("task-v2")), false, "a whitespace-only brief does not unlock generation");
  state.setBrief("task-v2", BRIEF);

  state.addClaim("task-v2", CLAIMS[0]);
  state.addClaim("task-v2", CLAIMS[1]);
  deep(state.readPlanning("task-v2").claims, CLAIMS, "claims can be added");
  state.updateClaim("task-v2", 1, "改成另一条卖点");
  eq(state.readPlanning("task-v2").claims[1], "改成另一条卖点", "claims can be edited");
  eq(state.updateClaim("task-v2", 0, "字".repeat(400)).claims[0].length, studio.CLAIM_LIMIT, "each claim is capped");
  deep(state.removeClaim("task-v2", 1), ["改成另一条卖点"], "claims can be removed");
  eq(state.readPlanning("task-v2").claims.length, 1, "one claim remains after removal");
  eq(state.readPlanning("task-v2").claims[0].length, studio.CLAIM_LIMIT, "the surviving claim is the edited one");
  throws(() => state.removeClaim("task-v2", 9), /卖点序号无效/, "an out-of-range claim index is rejected");
  throws(() => state.updateClaim("task-v2", -1, "x"), /卖点序号无效/, "a negative claim index is rejected");

  state.setPlanningText("task-v2", "forbid", FORBID);
  eq(state.readPlanning("task-v2").forbid, FORBID, "forbid lines are stored verbatim");
  throws(() => state.setPlanningText("task-v2", "preserve", "x"), /视觉策划字段无效/, "preserve is not a user-editable planning field");
  throws(() => state.setPlanningText("task-v2", "brief", "x"), /视觉策划字段无效/, "only forbid is a line field");

  eq(state.setDeliveryField("task-v2", "productName", "丝绒雾面唇釉"), "丝绒雾面唇釉");
  eq(state.setDeliveryField("task-v2", "brand", "YOUR BRAND"), "YOUR BRAND");
  eq(state.setDeliveryField("task-v2", "volume", "字".repeat(300)).length, 120, "identity fields are capped");
  throws(() => state.setDeliveryField("task-v2", "sku", "x"), /生成字段无效/, "unknown delivery fields are rejected");
  throws(() => state.setDeliveryField("ghost", "brand", "x"), /套图任务不存在/, "an unknown task cannot receive identity data");

  state.createTask("task-v2-b");
  state.selectMode("task-v2-b", "multi");
  deep(state.readPlanning("task-v2-b"), { brief: "", claims: [], forbid: "" }, "planning never leaks across tasks");
  eq(state.readDelivery("task-v2-b").brand, "", "identity never leaks across tasks");
  eq(state.readTask("task-v2-b").totalSteps, 4, "multi mode still has four steps");

  // The legacy step machine must stay untouched: the planning gate lives in the wizard UI and the
  // generate request, never inside nextStep (verifySuiteStudio.js depends on that).
  state.addImages("task-v2", "product", [new File([PNG_1X1], "p.png", { type: "image/png", lastModified: 1 })]);
  state.setPrompt("task-v2", "主推豆沙色号");
  const ready = state.readTask("task-v2");
  ok(state.isBasicInfoReady(ready), "basic info can be completed");
  state.nextStep("task-v2");
  eq(state.readTask("task-v2").currentStep, 2, "the wizard advances to planning");
  state.setBrief("task-v2", "");
  state.nextStep("task-v2");
  eq(state.readTask("task-v2").currentStep, 3, "nextStep is not gated by planning, preserving the frozen 126-case contract");

  // ---- browser: planning step, delivery step, request assembly, error handling ---------------
  const persistenceServer = http.createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end("<!doctype html><html><body></body></html>");
  });
  await new Promise((resolve) => persistenceServer.listen(0, "127.0.0.1", resolve));
  persistenceTestOrigin = `http://127.0.0.1:${persistenceServer.address().port}`;
  const browser = await chromium.launch({ executablePath: await findBrowser(), headless: true });
  try {
    const page = await setupPage(browser, {}, { persistWorkspace: true });
    await page.getByRole("button", { name: "选择单色号模式" }).click();
    eq(await page.locator("[data-suite-brief]").count(), 0, "planning stays out of the first step");
    eq(await page.locator("[data-suite-claims]").count(), 0, "claims stay out of the first step");

    // ---- 第一步：多字段，右侧是「补充提示词」 ---------------------------------------------------
    // 提炼已经放弃：输入侧回到多个各自独立、各自写清楚的字段，模型不再替你整理。右侧那一格就是补充提示词，
    // 它有自己的名字和自己的通路（请求体的 supplement），不再是一个含糊的「输入资料」大框。
    eq(await page.locator("[data-suite-prompt]").count(), 1, "基础资料 carries exactly one 补充提示词 field");
    ok(await page.locator("[data-suite-prompt]").evaluate((element) => element.tagName === "TEXTAREA"),
      "补充提示词 is a multi-line textarea");
    ok(await page.locator(".suite-studio-supplement").boundingBox().then((box) => box.height >= 270),
      "补充提示词 keeps the roomy multi-line area it always had");
    ok(await page.locator("[data-suite-prompt]").getAttribute("maxlength") === "1000",
      "补充提示词 is capped, with the counter showing the same limit");
    const promptColumn = await page.locator('[data-suite-basic-column="prompt"]').innerText();
    ok(/补充提示词/.test(promptColumn), "the field is named 补充提示词, not a vague 'input'");
    for (const hint of ["内料颜色", "场景", "道具"]) {
      ok(promptColumn.includes(hint) || (await page.locator("[data-suite-prompt]").getAttribute("placeholder") || "").includes(hint),
        `the copy invites the user to write ${hint}`);
    }
    ok(/不改写|不翻译/.test(promptColumn),
      "and says the user's own words are passed through untouched — no rewriting, no translating");
    // 提炼那一整套必须真的没了，而不是藏起来。
    eq(await page.locator("[data-suite-parse-panel]").count(), 0, "提炼面板已经移除");
    eq(await page.locator("[data-suite-parse-button]").count(), 0, "解析按钮已经移除");
    eq(await page.locator("[data-suite-parsed]").count(), 0, "没有任何回显字段");
    eq(await page.locator("[data-suite-parse-stale]").count(), 0, "也没有 stale 提示");
    ok(!/解析/.test(await page.locator('[data-suite-basic-column="prompt"]').innerText()),
      "第一步的文案里不再出现「解析」");

    await page.setInputFiles('[data-suite-image-input="product"]',
      [{ name: "product.png", mimeType: "image/png", buffer: PNG_1X1 }]);
    await page.setInputFiles('[data-suite-image-input="reference"]',
      [{ name: "reference.png", mimeType: "image/png", buffer: PNG_1X1 }]);
    await page.locator("[data-suite-prompt]").fill(SUPPLEMENT);
    eq(await page.locator("[data-suite-prompt-count]").innerText(), `${SUPPLEMENT.length} / 1000`,
      "the counter tracks 补充提示词 with the same 1000-character limit as before");
    ok(/已填写/.test(await page.locator("[data-suite-prompt-hint]").innerText()), "the hint flips to ready");
    // 打字本身不发任何请求：没有提炼，就没有「点一下解析」这一步。
    eq(await submissionCalls(page), 0, "typing alone sends nothing");
    eq(await page.evaluate(() => window.__calls.length), 0, "and no request at all is made while the user types");

    await page.getByRole("button", { name: /保存并进入下一步/ }).click();

    eq(await page.locator("[data-suite-step]").count(), 3, "single mode keeps three steps");
    eq(await page.locator('[data-suite-step="2"]').getAttribute("aria-current"), "step", "step two is 视觉策划");
    eq(await page.locator("[data-suite-brief]").count(), 1, "视觉策划 renders the style brief");
    eq(await page.locator("[data-suite-claims]").count(), 1);
    eq(await page.locator("[data-suite-preserve]").count(), 0, "保持 is absent because product identity is preserved internally");
    eq(await page.locator("[data-suite-forbid]").count(), 1);
    eq(await page.locator('[data-suite-planning-column="brief"] [data-suite-brief]').count(), 1,
      "the brief owns the left column, like 基础资料 keeps media on the left");
    eq(await page.locator('[data-suite-planning-column="notes"] [data-suite-claims]').count(), 1,
      "claims live in the right column");
    ok(await page.locator(".suite-studio-brief").boundingBox().then((box) => box.height >= 280),
      "the brief gets a roomy multi-line area");
    const planningIntro = await page.locator(".suite-studio-stage-card").innerText();
    ok(/风格/.test(planningIntro), "the planning step explains itself in designer language");
    ok(!/视觉策划区域/.test(planningIntro), "the placeholder copy is gone from the planning step");

    // 回到多字段之后，这里每个字段都从空白开始：没有再「替你读一遍」，用户写什么就是什么。
    eq(await page.locator("[data-suite-brief]").inputValue(), "", "风格简报 从空白开始");
    eq(await page.locator("[data-suite-claim]").count(), 0, "卖点 从零条开始");
    eq(await page.locator("[data-suite-forbid]").inputValue(), "", "禁止 从空白开始");
    // 补充提示词留在第一步，没有被带进视觉策划（它是第一步的字段，不是第二个风格简报）。
    eq(await page.locator("[data-suite-prompt]").count(), 0, "补充提示词 不属于视觉策划步");

    const planningNext = page.getByRole("button", { name: /保存并进入下一步/ });
    await page.locator("[data-suite-brief]").fill("");
    eq(await planningNext.isDisabled(), true, "an empty brief blocks advancing");
    await page.locator("[data-suite-brief]").fill("太短");
    eq(await planningNext.isDisabled(), true, "a brief shorter than eight characters still blocks");
    ok(/必填/.test(await page.locator("[data-suite-brief-hint]").innerText()), "the brief hint says it is required");
    await page.locator("[data-suite-brief]").fill(BRIEF);
    eq(await planningNext.isDisabled(), false, "a full brief unlocks the next step");
    eq(await page.locator("[data-suite-brief-count]").innerText(), `${BRIEF.length} / 1000`, "the brief counter tracks length");
    ok(/已填写/.test(await page.locator("[data-suite-brief-hint]").innerText()), "the hint flips to ready");

    // 卖点在这个步里自己填：从零条起，能加、能改、能删，顺序就是用户输入的顺序。
    eq(await page.locator(".suite-studio-claim-add").count(), 1, "卖点提供「添加一条」");
    for (let index = 0; index < CLAIMS.length; index += 1) {
      await page.locator(".suite-studio-claim-add").click();
    }
    eq(await page.locator("[data-suite-claim]").count(), 2, "每条卖点是一行可编辑输入");
    eq(await page.locator("[data-suite-claim-count]").innerText(), "2 条");
    for (const [index, claim] of CLAIMS.entries()) {
      await page.locator("[data-suite-claim]").nth(index).fill(claim);
    }
    deep(await page.evaluate(() => window.__suite.readPlanning().claims), [CLAIMS[0], CLAIMS[1]],
      "卖点按用户输入的顺序存下来");
    await page.locator("[data-suite-claim]").nth(1).fill("改成另一条卖点");
    deep(await page.evaluate(() => window.__suite.readPlanning().claims), [CLAIMS[0], "改成另一条卖点"],
      "卖点可以直接改");
    await page.locator("[data-suite-claim-remove]").nth(0).click();
    eq(await page.locator("[data-suite-claim]").count(), 1, "claims can be removed");
    deep(await page.evaluate(() => window.__suite.readPlanning().claims), ["改成另一条卖点"],
      "the removed claim is the right one");
    await page.locator(".suite-studio-claim-add").click();
    await page.locator("[data-suite-claim]").nth(1).fill(CLAIMS[1]);
    deep(await page.evaluate(() => window.__suite.readPlanning().claims), ["改成另一条卖点", CLAIMS[1]],
      "claims keep input order");
    // 收尾把这一行改回正式卖点，后面逐字核对请求体用的是这份值。
    await page.locator("[data-suite-claim]").nth(0).fill(CLAIMS[0]);
    deep(await page.evaluate(() => window.__suite.readPlanning().claims), [CLAIMS[0], CLAIMS[1]],
      "卖点最终就是用户填的那两条");

    ok(await page.locator("[data-suite-forbid]").isEditable(), "禁止 is a free-form multi-line field");
    ok(await page.locator("[data-suite-brief]").evaluate((element) => element.tagName === "TEXTAREA"),
      "the brief is a textarea, not a dropdown");

    await page.locator("[data-suite-forbid]").fill(FORBID);
    eq(await page.locator('[data-suite-line-count="forbid"]').innerText(), "2 条");
    await planningNext.click();

    eq(await page.locator('[data-suite-step="3"]').getAttribute("aria-current"), "step", "step three is 生成与交付");
    eq(await page.locator("[data-suite-next]").count(), 0, "the delivery step uses the generate button, not a plain advance button");
    eq(await page.locator("[data-suite-generate]").count(), 1, "the generate button exists");
    eq(await page.locator('[data-suite-identity="productName"]').count(), 1);
    eq(await page.locator('[data-suite-identity="brand"]').count(), 1);
    eq(await page.locator('[data-suite-identity="volume"]').count(), 1);
    eq(await page.locator("[data-suite-image-model]").count(), 1,
      "delivery exposes a per-suite image model selector");
    deep(await page.locator("[data-suite-image-model] option").evaluateAll((options) => options.map((option) => option.value)),
      ["", "gpt-image-2", "gpt-image-2.5-flare", "tos:gpt-image-2"],
      "the suite selector offers the reviewed APIMart and TOS GPT Image routes");
    await page.locator("[data-suite-image-model]").selectOption("gpt-image-2.5-flare");
    eq(await submissionCalls(page), 0, "nothing is submitted before the user asks to generate");

    // Pre-flight validation must be readable and must not touch the network.
    // 没有提炼回填了，产品名与品牌本来就空着——这里删掉品牌，验的是必填拦截本身。
    await page.locator('[data-suite-identity="productName"]').fill("");
    await page.locator('[data-suite-identity="brand"]').fill("");
    await page.locator("[data-suite-generate]").click();
    eq(await page.locator("[data-suite-error]").count(), 1, "a missing product name surfaces a readable error");
    ok(/产品名称/.test(await page.locator("[data-suite-error]").innerText()), "the error names the missing field");
    eq(await submissionCalls(page), 0, "a failed pre-flight never hits the network");
    await page.locator('[data-suite-identity="brand"]').fill("YOUR BRAND");
    await page.locator("[data-suite-generate]").click();
    eq(await submissionCalls(page), 0, "a missing brand is still caught before the network");

    // 生成前自检不放过任何一个空着的输入框：把第一步的补充提示词清空，生成必须被拦下、点名是哪一个框，
    // 并且一个请求都不发。这条路径是这次改动的重点——那个框从前就算写满了也进不了请求体。
    await page.evaluate(() => window.__suite.setPrompt(""));
    await page.locator("[data-suite-generate]").click();
    await page.waitForSelector("[data-suite-error]");
    ok(/补充提示词/.test(await page.locator("[data-suite-error]").innerText()),
      "空着的补充提示词会被拦住，而且点名是哪一个框");
    eq(await submissionCalls(page), 0, "被拦住时一个请求都没发出去");
    await page.evaluate((value) => window.__suite.setPrompt(value), SUPPLEMENT);

    await page.locator('[data-suite-identity="productName"]').fill("丝绒雾面唇釉");
    await page.locator('[data-suite-identity="brand"]').fill("YOUR BRAND");
    await page.locator('[data-suite-identity="volume"]').fill("3.5g");
    await page.waitForFunction(() => window.__savedSuiteWorkspace?.tasks?.[0]?.delivery?.volume === "3.5g");
    await page.evaluate(async () => {
      window.__suite.destroy();
      const replacement = document.createElement("section");
      replacement.id = "fixture";
      document.querySelector("#fixture").replaceWith(replacement);
      window.__suite = window.FrameSuiteStudio.mount({
        root: replacement,
        taskId: "fresh-id-that-must-not-replace-the-saved-task",
        imageModelSelection: window.__suiteImageModelSelection,
        persistence: window.__suitePersistence,
        ownerKey: "suite-test-user"
      });
      await window.__suite.ready;
    });
    eq(await page.locator('[data-suite-identity="productName"]').inputValue(), "丝绒雾面唇釉",
      "a remounted suite restores its product name instead of asking for it again");
    eq(await page.locator('[data-suite-identity="brand"]').inputValue(), "YOUR BRAND",
      "a remounted suite restores its brand");
    eq(await page.locator('[data-suite-identity="volume"]').inputValue(), "3.5g",
      "a remounted suite restores its spec");
    eq(await page.evaluate(() => window.__suite.readTask("v2-task").productImages.length), 1,
      "a remounted suite restores the uploaded product File from persistent storage");
    eq(await page.locator("[data-suite-image-model]").inputValue(), "gpt-image-2.5-flare",
      "a remounted suite restores the per-task model selection");

    // 真实浏览器 IndexedDB：不是接口替身，刷新式重挂载仍应保留文本、模型和 File 对象。
    const realIdb = await setupPage(browser, {}, { realPersistence: true, ownerKey: "real-idb-user" });
    await driveToDelivery(realIdb);
    await realIdb.locator('[data-suite-identity="productName"]').fill("真实存储测试产品");
    await realIdb.locator('[data-suite-identity="brand"]').fill("IDB BRAND");
    await realIdb.locator("[data-suite-image-model]").selectOption("gpt-image-2.5-flare");
    await realIdb.waitForFunction(async () => {
      const store = window.FrameSuiteStudio.createSuiteStudioPersistence({ indexedDB });
      const workspace = await store.load("real-idb-user");
      return workspace?.tasks?.[0]?.delivery?.productName === "真实存储测试产品";
    });
    await realIdb.evaluate(async () => {
      window.__suite.destroy();
      const replacement = document.createElement("section");
      replacement.id = "fixture";
      document.querySelector("#fixture").replaceWith(replacement);
      window.__suite = window.FrameSuiteStudio.mount({
        root: replacement,
        taskId: "another-new-id",
        imageModelSelection: window.__suiteImageModelSelection,
        ownerKey: "real-idb-user"
      });
      await window.__suite.ready;
    });
    eq(await realIdb.locator('[data-suite-identity="productName"]').inputValue(), "真实存储测试产品",
      "real IndexedDB restores the current user's product name");
    eq(await realIdb.locator('[data-suite-identity="brand"]').inputValue(), "IDB BRAND",
      "real IndexedDB restores the current user's brand");
    eq(await realIdb.locator("[data-suite-image-model]").inputValue(), "gpt-image-2.5-flare",
      "real IndexedDB restores the current user's selected image model");
    eq(await realIdb.evaluate(() => window.__suite.readTask("v2-task").productImages.length), 1,
      "real IndexedDB restores the uploaded product File");
    await realIdb.evaluate(async () => {
      window.__suite.destroy();
      const userBRoot = document.createElement("section");
      userBRoot.id = "fixture";
      document.querySelector("#fixture").replaceWith(userBRoot);
      window.__suite = window.FrameSuiteStudio.mount({
        root: userBRoot,
        taskId: "user-b-task",
        imageModelSelection: window.__suiteImageModelSelection,
        ownerKey: "real-idb-user-b"
      });
      await window.__suite.ready;
    });
    eq(await realIdb.locator("[data-suite-mode-picker]").count(), 1,
      "a different owner receives a fresh suite workspace instead of the previous user's task");
    await realIdb.evaluate(async () => {
      window.__suite.destroy();
      const userARoot = document.createElement("section");
      userARoot.id = "fixture";
      document.querySelector("#fixture").replaceWith(userARoot);
      window.__suite = window.FrameSuiteStudio.mount({
        root: userARoot,
        taskId: "user-a-new-task-id",
        imageModelSelection: window.__suiteImageModelSelection,
        ownerKey: "real-idb-user"
      });
      await window.__suite.ready;
    });
    eq(await realIdb.locator('[data-suite-identity="productName"]').inputValue(), "真实存储测试产品",
      "returning to the first owner restores only that owner's suite workspace");
    await realIdb.close();

    // 生成中 state + duplicate-click guard.
    await page.evaluate(() => { window.__holdUrl = "/api/tasks"; });
    await page.locator("[data-suite-generate]").click();
    await page.waitForFunction(() => typeof window.__release === "function");
    eq(await page.locator("[data-suite-generate]").isDisabled(), true, "the button is disabled while generating");
    eq(await page.locator("[data-suite-generate] > span").count(), 0, "the running button drops its arrow");
    eq(await page.locator("[data-suite-progress]").count(), 1, "an in-progress panel is shown");
    ok(/创建任务/.test(await page.locator("[data-suite-generate-status]").innerText()),
      "the status line names the current stage");
    // 阶段一（编译）没有真实百分比可查，所以只给已用时长 + 正在做什么 + 诚实预期。
    eq(await page.locator("[data-suite-elapsed]").count(), 1, "phase one shows an elapsed clock");
    ok(/已等待/.test(await page.locator("[data-suite-elapsed]").innerText()), "the elapsed clock is human readable");
    const compileText = await page.locator("[data-suite-progress]").innerText();
    ok(/风格|图位|文案/.test(compileText), "phase one names what it is doing");
    ok(/2–4 分钟/.test(compileText), "phase one states an honest expectation");
    ok(!/\d+\s*%/.test(compileText), "phase one never fakes a percentage");
    await page.evaluate(() => {
      document.querySelector("[data-suite-generate]").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    eq(await page.evaluate(() => window.__calls.filter((call) => call.url === "/api/tasks").length), 1,
      "a second click must not create a second task");
    await page.evaluate(() => { window.__release(); window.__holdUrl = null; });
    await page.waitForSelector("[data-suite-result-slot]");

    const allCalls = await page.evaluate(() => window.__calls.map((call) => ({ url: call.url, method: call.method, json: call.json, form: call.form })));
    // Progress polling adds GET /api/generation-jobs/:id calls on top of the four-step submission flow.
    const calls = allCalls.filter((call) => !call.url.startsWith("/api/generation-jobs/"));
    eq(calls.length, 4, "the flow is: create task, upload product images, upload reference images, generate");
    // 提炼那一次调用已经不存在了：输入侧现在一个模型调用都不发。
    eq(allCalls.filter((call) => call.url === "/api/suite-studio/parse-input").length, 0,
      "没有任何请求打向提炼端点");
    eq(calls[0].url, "/api/tasks");
    eq(calls[0].method, "POST");
    eq(calls[0].json.workflowType, "suite", "task creation uses the existing suite workflow type");
    eq(calls[0].json.brief.promptText, BRIEF, "the style brief reaches the task brief");
    eq(calls[0].json.brief.sellingPoints, CLAIMS.join("\n"),
      "the claim list the user typed reaches the task selling points");
    eq(calls[0].json.productName, "丝绒雾面唇釉");

    eq(calls[1].url, "/api/tasks/task_v2/assets/upload", "product images upload against the created task");
    eq(calls[1].form.type, "product_white_bg", "product images use the suite product asset type");
    eq(calls[1].form.files, 1);
    eq(calls[2].url, "/api/tasks/task_v2/assets/upload");
    eq(calls[2].form.type, "reference_layout", "reference images use the layout asset type");
    eq(calls[2].form.files, 1);

    eq(calls[3].url, "/api/suite-studio/generate", "the new generate endpoint is called last");
    deep(Object.keys(calls[3].json),
      ["taskId", "productName", "brand", "brief", "supplement", "claims", "forbid", "productAssetIds", "referenceAssetIds", "volume", "modelConfig"],
      "the generate body includes the selected image model alongside the suite inputs");
    eq(calls[3].json.taskId, "task_v2", "the generate call targets the newly created task");
    eq(calls[3].json.productName, "丝绒雾面唇釉");
    eq(calls[3].json.brand, "YOUR BRAND");
    eq(calls[3].json.brief, BRIEF, "the style brief generation receives is the one the user typed");
    eq(calls[3].json.volume, "3.5g", "the filled spec is sent too, instead of being dropped");
    deep(calls[3].json.claims, CLAIMS, "generation sends the claims the user typed");
    eq("preserve" in calls[3].json, false, "保持 is absent from the request");
    deep(calls[3].json.forbid, ["真人模特", "促销角标"]);
    deep(calls[3].json.productAssetIds, ["asset_p_1"], "uploaded product asset ids are forwarded");
    deep(calls[3].json.referenceAssetIds, ["asset_r_1"], "uploaded reference asset ids are forwarded");
    deep(calls[3].json.modelConfig, { provider: "apimart", model: "gpt-image-2.5-flare" },
      "the chosen APIMart model is forwarded to all suite jobs");
    eq("slotIds" in calls[3].json, false, "slotIds stays omitted so the server returns six slots");

    // · 每一个能打字的字段，值都必须真的进请求体 ---------------------------------------------------
    // 本次改动的核心回归断言，走真实浏览器路径再核一遍：界面上的每一个可输入字段，值都必须能在
    // generate 请求体里逐字找到。死字段（能打字、值却出不去）只能靠这一条被发现。
    const typedOnScreen = [
      ["补充提示词", "supplement", SUPPLEMENT],
      ["风格简报", "brief", BRIEF],
      ["产品名称", "productName", "丝绒雾面唇釉"],
      ["品牌", "brand", "YOUR BRAND"],
      ["规格", "volume", "3.5g"]
    ];
    typedOnScreen.forEach(([label, key, value]) => {
      eq(calls[3].json[key], value, `${label} 的值逐字进了 generate 请求体`);
    });
    deep(calls[3].json.claims, CLAIMS, "卖点 的值进了 generate 请求体");
    eq("preserve" in calls[3].json, false, "保持 的值不进入 generate 请求体");
    deep(calls[3].json.forbid, FORBID.split("\n"), "禁止 的值进了 generate 请求体");

    eq(await page.locator("[data-suite-result-slot]").count(), 6, "all six slots are reported back");
    eq(await page.locator('[data-suite-result-slot="hero"] .suite-studio-slot-name').innerText(), "首屏主视觉");
    eq(await page.locator('[data-suite-result-slot="hero"]').getAttribute("data-suite-slot-job"), "job_1",
      "each slot keeps its job reference as a machine-readable attribute, not as visible jargon");
    ok(!/job_\d/.test(await page.locator('[data-suite-result-slot="hero"]').innerText()),
      "the raw job id is never shown as designer-facing text");
    ok(/排队中|生成中|正在提交|正在生成|正在保存|正在核验|已完成|失败|需人工确认|已取消|网络波动，正在重试/.test(
      await page.locator('[data-suite-result-slot="comparison"]').innerText()),
    "each slot shows a plain-language state");
    ok(/通过/.test(await page.locator("[data-suite-gate]").innerText()), "a passing gate is reported in plain language");
    ok(/卖点图文案被压缩/.test(await page.locator("[data-suite-warnings]").innerText()), "warnings are shown as readable text");
    eq(await page.locator("[data-suite-generate-status]").innerText().then((text) => /提交/.test(text)), true,
      "the status line confirms the submission");
    const deliveryText = await page.locator(".suite-studio-stage-card").innerText();
    ok(!/suite_ontology|contractFingerprint|style IR|L1\b|L4\b/i.test(deliveryText), "no internal vocabulary leaks into the UI");
    ok(!/fp_should_never_be_visible/.test(deliveryText), "the contract fingerprint is never rendered");
    eq(await page.locator("[data-suite-style-summary]").innerText(),
      "风格摘要：氛围：温柔、高级；图形语言：暖调色块与轻盈留白；避免：不要促销角标",
      "The object style summary is readable and never becomes [object Object]");
    eq(await page.locator("[data-suite-generate]").isDisabled(), false, "the button is usable again after success");
    eq(await page.locator("[data-suite-generate] > span").count(), 1, "the button restores its arrow after success");
    // 交付前的那份清单也把补充提示词列出来了：用户看得到它真的进了这一次生成。
    const deliverySummary = await page.locator('[data-suite-delivery-column="summary"]').innerText();
    ok(/补充提示词/.test(deliverySummary), "「这次会用到什么」列出补充提示词");
    ok(new RegExp(`${SUPPLEMENT.length} 字`).test(deliverySummary), "并给出它的字数，证明它没被丢掉");

    // ---- 阶段二：逐图位真实进度轮询 ------------------------------------------------------------
    // The response carries six job ids; the wizard must query them in parallel, right away.
    await page.waitForFunction(() => window.__calls.filter((call) => call.url.startsWith("/api/generation-jobs/")).length >= 6);
    eq((await generationJobCalls(page)) >= 6, true, "all six slots are polled in parallel once the response arrives");
    eq(await page.locator("[data-suite-overall]").count(), 1, "an overall progress block is shown during generation");
    ok(/\d+\s*%/.test(await page.locator("[data-suite-overall-percent]").innerText()), "the overall block shows a percentage");
    eq(await page.locator('[data-suite-result-slot="hero"] [data-suite-slot-progress]').count(), 1,
      "each slot shows its own progress");

    // 轮询必须停下：六个图位全部进入终态后不再请求。
    // 这一轮同时验「生成后要能直接看到图」：出图的图位必须自己把那一次生成的图显示出来。
    const settled = await setupPage(browser, { status: 200, body: SUCCESS_BODY, jobScenario: "complete" },
      { pollIntervalMs: 25 });
    await stubAssetImages(settled);
    await driveToDelivery(settled);
    await settled.locator("[data-suite-generate]").click();
    await settled.waitForFunction(() => document.querySelector("[data-suite-overall-percent]")?.textContent === "100%");
    eq(await settled.locator("[data-suite-overall-percent]").innerText(), "100%",
      "overall progress reaches 100% when every slot is terminal");
    eq(await settled.locator('[data-suite-result-slot="hero"] .suite-studio-slot-state').innerText(), "已完成",
      "a finished slot reads 已完成");
    eq(await settled.locator('[data-suite-slot-state="succeeded"]').count(), 6, "terminal detection maps every job to 已完成");
    eq(await settled.locator("[data-suite-poll-failed]").count(), 0, "a healthy run shows no failure note");

    // 图真的画在结果区里：不是只在生成历史里能看到。
    eq(await settled.locator("[data-suite-result] [data-suite-slot-image]").count(), 6,
      "六个图位出图后各自把图显示在结果区");
    const heroImageSrc = await settled.locator('[data-suite-result-slot="hero"] [data-suite-slot-image]').getAttribute("src");
    ok(/\/api\/stored-objects\/assets\/asset_out_job_1$/.test(heroImageSrc),
      `图的地址用的是既有的 stored-objects 方案，实际："${heroImageSrc}"`);
    ok(/^https?:\/\//.test(heroImageSrc), "相对地址补上了 API base，交给 <img> 的是绝对地址");
    eq(await settled.locator('[data-suite-result-slot="hero"] .suite-studio-slot-name').innerText(), "首屏主视觉",
      "每一格都还带着中文槽位名");
    // 图确实加载出来了：占位不该露面。
    await settled.waitForFunction(() => {
      const image = document.querySelector('[data-suite-result-slot="hero"] [data-suite-slot-image]');
      return image && image.complete && image.naturalWidth > 0;
    });
    eq(await settled.locator('[data-suite-result-slot="hero"] [data-suite-slot-figure]').evaluate(
      (element) => element.classList.contains("is-broken")), false, "加载成功的图不会被当成坏图");
    eq(await settled.locator('[data-suite-result-slot="hero"] [data-suite-slot-placeholder]').isVisible(), false,
      "出好图的那一格不显示占位文案");

    await settled.waitForTimeout(150);
    const settledCalls = await generationJobCalls(settled);
    await settled.waitForTimeout(250);
    eq(await generationJobCalls(settled), settledCalls, "polling stops once all six jobs are terminal");
    await settled.close();

    // 图加载不出来时不能留一块空白：必须有一句看得见的话。
    const broken = await setupPage(browser, { status: 200, body: SUCCESS_BODY, jobScenario: "complete" },
      { pollIntervalMs: 25 });
    await stubAssetImages(broken, { brokenJobs: ["job_2"] });
    await driveToDelivery(broken);
    await broken.locator("[data-suite-generate]").click();
    await broken.waitForFunction(() => document.querySelector("[data-suite-overall-percent]")?.textContent === "100%");
    await broken.waitForFunction(() => {
      const figure = document.querySelector('[data-suite-result-slot="core_selling_point"] [data-suite-slot-figure]');
      return figure?.classList.contains("is-broken");
    });
    eq(await broken.locator('[data-suite-result-slot="core_selling_point"] [data-suite-slot-placeholder]').isVisible(), true,
      "图加载失败的格子露出占位文案，而不是留白");
    ok(/加载不出来|生成历史/.test(await broken.locator('[data-suite-result-slot="core_selling_point"] [data-suite-slot-placeholder]').innerText()),
      "占位文案说清发生了什么、下一步去哪看");
    eq(await broken.locator('[data-suite-result-slot="hero"] [data-suite-slot-placeholder]').isVisible(), false,
      "同一轮里加载成功的那些格子不受影响");
    await broken.close();

    // A succeeded job without an asset URL is inconsistent data, but the result area must still explain
    // the gap instead of becoming an empty white tile.
    const missingAsset = await setupPage(browser, { status: 200, body: SUCCESS_BODY, jobScenario: "missing_asset" },
      { pollIntervalMs: 25 });
    await stubAssetImages(missingAsset);
    await driveToDelivery(missingAsset);
    await missingAsset.locator("[data-suite-generate]").click();
    await missingAsset.waitForFunction(() => document.querySelector("[data-suite-overall-percent]")?.textContent === "100%");
    eq(await missingAsset.locator('[data-suite-result-slot="usage_scene"] [data-suite-slot-image]').count(), 0,
      "A succeeded slot with no asset address does not render a broken img element");
    eq(await missingAsset.locator('[data-suite-result-slot="usage_scene"] [data-suite-slot-placeholder]').isVisible(), true,
      "A succeeded slot with no asset address shows a visible placeholder");
    ok(/没有可显示的图片|生成历史/.test(await missingAsset.locator('[data-suite-result-slot="usage_scene"] [data-suite-slot-placeholder]').innerText()),
      "The missing-address placeholder explains what happened and where else to look");
    eq(await missingAsset.locator("[data-suite-result] [data-suite-slot-image]").count(), 5,
      "The five slots with valid asset addresses still display normally");
    await missingAsset.close();

    // 失败要能看见：失败图位不能只停在「生成中」，也不能靠总进度掩盖过去。
    const failed = await setupPage(browser, { status: 200, body: SUCCESS_BODY, jobScenario: "failure" },
      { pollIntervalMs: 25 });
    await stubAssetImages(failed);
    await driveToDelivery(failed);
    await failed.locator("[data-suite-generate]").click();
    await failed.waitForFunction(() => document.querySelector("[data-suite-overall-percent]")?.textContent === "100%");
    eq(await failed.locator('[data-suite-result-slot="dimensions"] .suite-studio-slot-state').innerText(), "失败",
      "a failed slot is labelled 失败, never left saying 生成中");
    eq(await failed.locator("[data-suite-poll-failed]").count(), 1, "failures are summarised above the slot list");
    ok(/1 张图生成失败/.test(await failed.locator("[data-suite-poll-failed]").innerText()),
      "the failure note counts the failed slot");
    // 失败必须标红，而不是只换一个字。
    const failedState = failed.locator('[data-suite-result-slot="dimensions"] .suite-studio-slot-state');
    eq(await failedState.evaluate((element) => element.classList.contains("is-failed")), true, "失败态的类别是 is-failed");
    const failedColour = await failedState.evaluate((element) => getComputedStyle(element).color);
    const [red, green, blue] = (failedColour.match(/\d+/g) || []).map(Number);
    ok(red > green && red > blue, `失败态的文字是红的，实际色值 ${failedColour}`);
    eq(await failed.locator('[data-suite-result-slot="dimensions"] [data-suite-slot-figure]').evaluate(
      (element) => element.classList.contains("is-failed")), true, "失败图位那一格也标红");
    ok(/没有生成成功/.test(await failed.locator('[data-suite-result-slot="dimensions"] [data-suite-slot-placeholder]').innerText()),
      "失败的那一格说明这一张没成，而不是空着");
    eq(await failed.locator("[data-suite-result] [data-suite-slot-image]").count(), 5, "成功的那五张照样显示出来");
    await failed.waitForTimeout(150);
    const failedCalls = await generationJobCalls(failed);
    await failed.waitForTimeout(250);
    eq(await generationJobCalls(failed), failedCalls, "polling stops even when a slot failed");
    await failed.close();

    const partialBody = JSON.parse(JSON.stringify(SUCCESS_BODY));
    partialBody.data.jobs[1] = {
      slotId: "core_selling_point",
      slotInstanceId: "suite_slot_02",
      jobId: null,
      status: "failed",
      errorCode: "QUEUE_DOWN",
      errorMessage: "生成队列暂时不可用"
    };
    partialBody.data.warnings.push({ code: "SUITE_SLOT_JOB_CREATE_FAILED", message: "core_selling_point 提交生成失败：生成队列暂时不可用" });
    const partial = await setupPage(browser, { status: 200, body: partialBody });
    await driveToDelivery(partial);
    await partial.locator("[data-suite-generate]").click();
    await partial.waitForSelector('[data-suite-result-slot="core_selling_point"]');
    eq(await partial.locator('[data-suite-result-slot="core_selling_point"]').getAttribute("data-suite-slot-state"), "failed",
      "A slot that failed to enter the queue is shown as failed, not queued");
    ok(/生成队列暂时不可用/.test(await partial.locator('[data-suite-result-slot="core_selling_point"]').innerText()),
      "The failed slot shows its own queue error while the other jobs remain visible");
    eq(await partial.locator("[data-suite-result-slot]").count(), 6,
      "A queue failure does not hide the other five slot results");
    await partial.close();

    // 用户可以在提示词编译阶段停止等待；服务端任务同时收到取消请求，不能继续静默创建六张图。
    const cancellable = await setupPage(browser);
    await driveToDelivery(cancellable);
    await cancellable.evaluate(() => { window.__holdUrl = "/api/suite-studio/generate"; });
    await cancellable.locator("[data-suite-generate]").click();
    await cancellable.waitForFunction(() => typeof window.__release === "function");
    eq(await cancellable.locator("[data-suite-cancel]").count(), 1,
      "prompt compilation exposes a cancel control while it is running");
    await cancellable.locator("[data-suite-cancel]").click();
    await cancellable.waitForFunction(() => window.__calls.some((call) => call.url === "/api/tasks/task_v2/generation-cancellation"));
    ok(/已取消|已停止/.test(await cancellable.locator("[data-suite-generate-status]").innerText()),
      "cancelling prompt compilation immediately returns the workspace to an honest stopped state");
    eq(await cancellable.locator("[data-suite-generate]").isDisabled(), false,
      "the suite can be generated again after cancellation");
    await cancellable.close();

    const interrupted = await setupPage(browser, {}, { persistWorkspace: true });
    await interrupted.evaluate(async () => {
      window.__suite.destroy();
      window.__savedSuiteWorkspace = {
        version: 1,
        activeTaskId: "saved-running-task",
        tasks: [{
          id: "saved-running-task",
          task: { id: "saved-running-task", mode: "single", currentStep: 3, totalSteps: 3, productImages: [], referenceImages: [], prompt: "补充要求" },
          planning: { brief: "大胆的暗黑万圣节美妆视觉", claims: [], forbid: "" },
          delivery: { productName: "双头唇釉", brand: "YOYCY BEAUTY", volume: "" },
          generation: { status: "running", stage: "生成中", serverTaskId: "server-task-after-refresh" },
          selectedImageModelId: "gpt-image-2"
        }]
      };
      const replacement = document.createElement("section");
      replacement.id = "fixture";
      document.querySelector("#fixture").replaceWith(replacement);
      window.__suite = window.FrameSuiteStudio.mount({
        root: replacement,
        taskId: "unused-task",
        imageModelSelection: window.__suiteImageModelSelection,
        persistence: window.__suitePersistence,
        ownerKey: "suite-test-user"
      });
      await window.__suite.ready;
    });
    eq(await interrupted.locator("[data-suite-cancel]:visible").count(), 1,
      "a refreshed compilation keeps a cancellation control for its persisted server task");
    eq(await interrupted.locator("[data-suite-generate]").isDisabled(), true,
      "a refreshed compilation cannot be duplicated before it is cancelled");
    await interrupted.locator("[data-suite-cancel]").click();
    await interrupted.waitForFunction(() => window.__calls.some((call) => call.url === "/api/tasks/server-task-after-refresh/generation-cancellation"));
    await interrupted.close();

    // 离开视图／切换任务必须停止轮询（这里用永不终态的任务证明不是碰巧停下）。
    const leaving = await setupPage(browser, { status: 200, body: SUCCESS_BODY }, { pollIntervalMs: 25 });
    await driveToDelivery(leaving);
    await leaving.locator("[data-suite-generate]").click();
    await leaving.waitForFunction(() => window.__calls.filter((call) => call.url.startsWith("/api/generation-jobs/")).length >= 6);
    await leaving.evaluate(() => document.querySelector(".view").classList.remove("active"));
    await leaving.waitForTimeout(120);
    const leftCalls = await generationJobCalls(leaving);
    await leaving.waitForTimeout(250);
    eq(await generationJobCalls(leaving), leftCalls, "leaving the view stops polling");
    await leaving.evaluate(() => document.querySelector(".view").classList.add("active"));
    await leaving.waitForFunction((count) => window.__calls.filter((call) => call.url.startsWith("/api/generation-jobs/")).length > count, leftCalls);
    eq((await generationJobCalls(leaving)) > leftCalls, true, "returning to the view resumes polling");
    await leaving.locator(".suite-studio-task-rail").hover();
    await leaving.getByRole("button", { name: "＋ 新建套图" }).click();
    await leaving.waitForTimeout(120);
    const switchedCalls = await generationJobCalls(leaving);
    await leaving.waitForTimeout(250);
    eq(await generationJobCalls(leaving), switchedCalls, "switching tasks stops polling for the task left behind");
    await leaving.close();

    // A generation that finishes after the user switched tasks must land on the task that asked
    // for it, never on whatever task happens to be active when the response arrives.
    const isolated = await setupPage(browser);
    await driveToDelivery(isolated);
    await isolated.evaluate(() => { window.__holdUrl = "/api/suite-studio/generate"; });
    await isolated.locator("[data-suite-generate]").click();
    await isolated.waitForFunction(() => typeof window.__release === "function");
    await isolated.locator(".suite-studio-task-rail").hover();
    await isolated.getByRole("button", { name: "＋ 新建套图" }).click();
    eq(await isolated.locator("[data-suite-mode-picker]").count(), 1, "a new task opens the mode picker");
    eq(await isolated.locator("[data-suite-result-slot]").count(), 0, "the in-flight generation must not leak into the new task");
    await isolated.evaluate(() => { window.__release(); window.__holdUrl = null; });
    await isolated.waitForTimeout(200);
    eq(await isolated.locator("[data-suite-result-slot]").count(), 0, "the untouched task stays empty when the request finishes");
    await isolated.locator(".suite-studio-task-rail").hover();
    await isolated.locator("[data-suite-task]").nth(1).click();
    await isolated.waitForSelector("[data-suite-result-slot]");
    eq(await isolated.locator("[data-suite-result-slot]").count(), 6, "the result lands on the task that requested it");
    await isolated.close();

    // 404: the new endpoint is not deployed yet. It must degrade to a readable message.
    const missing = await setupPage(browser, {
      status: 404,
      body: { success: false, error: { code: "NOT_FOUND", message: "Cannot POST /api/suite-studio/generate" } }
    });
    await driveToDelivery(missing);
    await missing.locator("[data-suite-generate]").click();
    await missing.waitForSelector("[data-suite-error]");
    const notFoundText = await missing.locator("[data-suite-error]").innerText();
    ok(/暂时不可用|还没上线/.test(notFoundText), `a 404 must read as a readable notice, got "${notFoundText}"`);
    ok(!/Cannot POST|404|NOT_FOUND/.test(notFoundText), "a 404 must not leak the raw server error");
    eq(await missing.locator("[data-suite-generate]").isDisabled(), false, "a failed request re-enables the button");
    eq(await submissionCalls(missing), 4, "the whole chain was still attempted before failing");
    eq(await missing.locator("[data-suite-result-slot]").count(), 0, "a failure renders no slot rows");
    await missing.close();

    // 409: the server says the switch is off / the task is in the wrong state.
    const conflicting = await setupPage(browser, {
      status: 409,
      body: { success: false, error: { code: "SUITE_STUDIO_DISABLED", message: "套图生成开关尚未打开，请联系管理员" } }
    });
    await driveToDelivery(conflicting);
    await conflicting.locator("[data-suite-generate]").click();
    await conflicting.waitForSelector("[data-suite-error]");
    ok(/套图生成开关尚未打开/.test(await conflicting.locator("[data-suite-error]").innerText()),
      "a 409 surfaces the server's readable reason");
    await conflicting.close();

    // 500: an unexpected server fault must not crash the wizard.
    const faulty = await setupPage(browser, { status: 500, body: { success: false, error: { code: "INTERNAL", message: "" } } });
    await driveToDelivery(faulty);
    await faulty.locator("[data-suite-generate]").click();
    await faulty.waitForSelector("[data-suite-error]");
    ok(/生成服务出错了/.test(await faulty.locator("[data-suite-error]").innerText()),
      "a 500 falls back to a friendly message when the server sends none");
    eq(await faulty.locator("[data-suite-generate]").isDisabled(), false);
    await faulty.close();

    // Network failure.
    const offline = await setupPage(browser, { throw: true, status: 0, body: null });
    await driveToDelivery(offline);
    await offline.locator("[data-suite-generate]").click();
    await offline.waitForSelector("[data-suite-error]");
    ok(/网络异常/.test(await offline.locator("[data-suite-error]").innerText()), "a network failure is reported as a network problem");
    await offline.close();

    // ---- multi mode: 色号编排 stays an honest placeholder, planning moves to step three -------
    const multi = await setupPage(browser);
    await multi.getByRole("button", { name: "选择多色号模式" }).click();
    await buildBasicInfo(multi);
    eq(await multi.locator("[data-suite-step]").count(), 4, "multi mode keeps four steps");
    eq(await multi.locator('[data-suite-step="2"]').getAttribute("aria-current"), "step");
    eq(await multi.locator("[data-suite-color-placeholder]").count(), 1, "色号编排 renders its own placeholder");
    const colorText = await multi.locator("[data-suite-color-placeholder]").innerText();
    ok(/多色号/.test(colorText), "the placeholder explains it belongs to the multi-colour flow");
    ok(/尚未接入/.test(colorText), "the placeholder states it is not wired up yet");
    ok(/不能配置/.test(colorText), "the placeholder does not pretend the step works");
    ok(!/已经可用|可以在这里配置/.test(colorText), "the placeholder never claims to be usable");
    eq(await multi.locator("[data-suite-brief]").count(), 0, "planning is not on the colour step");
    eq(await multi.locator("[data-suite-next]").isDisabled(), false, " 色号编排 does not block the wizard");

    await multi.getByRole("button", { name: /保存并进入下一步/ }).click();
    eq(await multi.locator('[data-suite-step="3"]').getAttribute("aria-current"), "step", "planning is step three in multi mode");
    eq(await multi.locator("[data-suite-brief]").count(), 1);
    await multi.locator("[data-suite-brief]").fill(BRIEF);
    await multi.getByRole("button", { name: /保存并进入下一步/ }).click();
    eq(await multi.locator('[data-suite-step="4"]').getAttribute("aria-current"), "step", "generation is step four in multi mode");
    eq(await multi.locator("[data-suite-generate]").count(), 1);
    eq(await multi.locator("[data-suite-next]").count(), 0, "the last step never shows a plain advance button");
    await multi.close();

    // ---- integration: the new steps must render inside the real app shell ----------------------
    const integration = await browser.newPage();
    const indexUrl = pathToFileURL(path.join(projectRoot, "index.html"));
    await integration.goto(indexUrl.href);
    await integration.addStyleTag({ content: "#authModal { display: none !important; } .app-dock { transform: translate(-50%, -12px) !important; }" });
    await integration.locator('[data-view="suiteStudio"]').click();
    eq(await integration.locator("#suiteStudioView.active").count(), 1, "the 新套图生成 view opens");
    await integration.getByRole("button", { name: "选择单色号模式" }).click();
    await integration.setInputFiles('[data-suite-image-input="product"]',
      [{ name: "product.png", mimeType: "image/png", buffer: PNG_1X1 }]);
    await integration.locator("[data-suite-prompt]").fill(SUPPLEMENT);
    // 输入侧不再有任何模型调用，所以「后端不可达」在这里只影响生成那一步。
    await integration.getByRole("button", { name: /保存并进入下一步/ }).click();
    eq(await integration.locator("[data-suite-brief]").count(), 1, "视觉策划 renders inside the real app shell");
    eq(await integration.locator("[data-suite-prompt]").count(), 0, "补充提示词 留在第一步，不重复出现");
    await integration.locator("[data-suite-brief]").fill(BRIEF);
    await integration.getByRole("button", { name: /保存并进入下一步/ }).click();
    eq(await integration.locator("[data-suite-generate]").count(), 1, "生成与交付 renders inside the real app shell");
    eq(await integration.locator("[data-suite-identity]").count(), 3, "all three identity fields render");
    await integration.locator('[data-suite-identity="productName"]').fill("丝绒雾面唇釉");
    await integration.locator('[data-suite-identity="brand"]').fill("YOUR BRAND");
    await integration.locator("[data-suite-generate]").click();
    await integration.waitForSelector("[data-suite-error]");
    const integrationError = await integration.locator("[data-suite-error]").innerText();
    ok(integrationError.length > 0, "the wizard degrades to a readable message when the backend is unreachable");
    ok(!/undefined|\[object Object\]|NaN/.test(integrationError), `the error copy must be human, got "${integrationError}"`);
    eq(await integration.locator("[data-suite-generate]").isDisabled(), false,
      "the wizard stays usable after a failed request in the real shell");
    eq(await integration.locator("[data-suite-step]").count(), 3, "the wizard is still intact after a failure");
    await integration.close();
  } finally {
    await browser.close();
    await new Promise((resolve) => persistenceServer.close(resolve));
  }

  process.stdout.write(`${JSON.stringify({ ok: true, cases })}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
