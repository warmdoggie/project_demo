const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { createSingleWorkspaceState } = require("../../app");
process.env.STORAGE_DRIVER = "json";
process.env.CREATIVE_PLANNER_PROVIDER = "mock";

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

function createHandlerElement() {
  return {
    disabled: false,
    hidden: false,
    listeners: {},
    textContent: "",
    addEventListener(name, handler) { this.listeners[name] = handler; }
  };
}

async function verifySingleAsyncHandlersRejectLateResponses(appSource) {
  const elements = new Map();
  const elementFor = (selector) => {
    if (!elements.has(selector)) elements.set(selector, createHandlerElement());
    return elements.get(selector);
  };
  const document = { querySelector: elementFor };

  const reportRequest = deferred();
  const reportStarted = deferred();
  const reportRuntime = { openToken: 1 };
  let reportFeedback = "";
  const reportContext = {
    apiRequest: () => {
      reportStarted.resolve();
      return reportRequest.promise;
    },
    currentSingleVersion: () => ({ id: "version_a" }),
    document,
    setSingleFeedback: (message) => { reportFeedback = message; },
    singleWorkspaceRuntime: reportRuntime
  };
  const reportHandlerSource = appSource.slice(
    appSource.indexOf('document.querySelector("#singleFidelityReport").addEventListener'),
    appSource.indexOf("async function generateSingle()")
  );
  vm.runInNewContext(reportHandlerSource, reportContext, { filename: "singleFidelity.behavior.js" });
  const staleReport = elementFor("#singleFidelityReport").listeners.click();
  await reportStarted.promise;
  reportRuntime.openToken += 1;
  reportFeedback = "workspace-b-feedback";
  reportRequest.resolve({ report: { checks: [], score: 1 } });
  await staleReport;
  assert.equal(reportFeedback, "workspace-b-feedback", "Late A fidelity response cannot replace B feedback");

  const saveRequest = deferred();
  const saveStarted = deferred();
  const generationA = { versions: [{ id: "version_a" }] };
  const generationB = { versions: [{ id: "version_b" }] };
  const saveRuntime = { generation: generationA, openToken: 1 };
  let saveFeedback = "";
  let saveButtonRefreshes = 0;
  const saveContext = {
    activeGenerationReadOnly: false,
    apiRequest: () => {
      saveStarted.resolve();
      return saveRequest.promise;
    },
    currentSingleVersion: () => ({ id: "version_a" }),
    document,
    setSingleFeedback: (message) => { saveFeedback = message; },
    singleWorkspaceRuntime: saveRuntime,
    updateSingleSaveButton: () => { saveButtonRefreshes += 1; }
  };
  const saveHandlerSource = appSource.slice(
    appSource.indexOf('document.querySelector("#approveSingle").addEventListener'),
    appSource.indexOf("function collectFormData")
  );
  vm.runInNewContext(saveHandlerSource, saveContext, { filename: "approveSingle.behavior.js" });
  const staleSave = elementFor("#approveSingle").listeners.click();
  await saveStarted.promise;
  saveRuntime.openToken += 1;
  saveRuntime.generation = generationB;
  saveFeedback = "workspace-b-save";
  elementFor("#singleCanvasStatus").textContent = "workspace-b-canvas";
  saveRequest.resolve({ version: { id: "version_a", isSelected: true } });
  await staleSave;
  assert.strictEqual(saveRuntime.generation, generationB, "Late A save cannot mutate B generation versions");
  assert.equal(saveFeedback, "workspace-b-save", "Late A save cannot replace B feedback");
  assert.equal(elementFor("#singleCanvasStatus").textContent, "workspace-b-canvas", "Late A save cannot replace B canvas status");
  assert.equal(saveButtonRefreshes, 0, "Late A save cannot refresh B controls");
}

async function verify() {
  const attachmentA = new Blob(["a"], { type: "image/png" });
  const workspaceA = createSingleWorkspaceState({
    productFacts: { productName: "A" }, prompt: "Prompt A", promptSource: "manual",
    selectedTargets: ["background"], revisionText: "More light", attachments: [attachmentA]
  });
  const workspaceB = createSingleWorkspaceState({
    productFacts: { productName: "B" }, prompt: "Prompt B", promptSource: "ai",
    selectedTargets: ["copy"], revisionText: "Less copy", attachments: []
  });
  assert.equal(workspaceA.capture().attachments[0], attachmentA);
  assert.equal(workspaceA.capture().revisionText, "More light");
  assert.equal(workspaceB.capture().productFacts.productName, "B");
  assert.deepEqual(workspaceB.capture().selectedTargets, ["copy"]);
  const appSource = await fs.readFile(path.join(__dirname, "..", "..", "app.js"), "utf8");
  const promptDraftHandler = appSource.slice(
    appSource.indexOf('document.querySelector("#generateSinglePromptDraft")'),
    appSource.indexOf("function currentSingleVersion")
  );
  const requestIndex = promptDraftHandler.indexOf('apiRequest("/api/single-prompt-drafts"');
  const responseGuardIndex = promptDraftHandler.indexOf("if (workspaceToken !== singleWorkspaceRuntime.openToken) return");
  assert.match(promptDraftHandler, /const workspaceToken = singleWorkspaceRuntime\.openToken/);
  assert(requestIndex > promptDraftHandler.indexOf("const workspaceToken = singleWorkspaceRuntime.openToken"));
  assert(responseGuardIndex > requestIndex, "The prompt response must be guarded after the request resolves");
  assert(
    responseGuardIndex < promptDraftHandler.indexOf('document.querySelector("#singlePrompt").value = data.promptText'),
    "The prompt response token must be checked before writing the active form"
  );
  assert.match(promptDraftHandler, /if \(workspaceToken === singleWorkspaceRuntime\.openToken\) \{\s*button\.disabled = false/);
  const fidelityReportHandler = appSource.slice(
    appSource.indexOf('document.querySelector("#singleFidelityReport")'),
    appSource.indexOf("async function generateSingle()")
  );
  assert.match(fidelityReportHandler, /const workspaceToken = singleWorkspaceRuntime\.openToken/);
  assert.match(fidelityReportHandler, /await apiRequest[\s\S]*if \(workspaceToken !== singleWorkspaceRuntime\.openToken\) return[\s\S]*setSingleFeedback/);
  assert.match(fidelityReportHandler, /catch \(error\) \{\s*if \(workspaceToken !== singleWorkspaceRuntime\.openToken\) return/);
  const approveSingleHandler = appSource.slice(
    appSource.indexOf('document.querySelector("#approveSingle").addEventListener'),
    appSource.indexOf("function collectFormData")
  );
  assert.match(approveSingleHandler, /const workspaceToken = singleWorkspaceRuntime\.openToken/);
  assert.match(approveSingleHandler, /await apiRequest[\s\S]*if \(workspaceToken !== singleWorkspaceRuntime\.openToken\) return[\s\S]*singleWorkspaceRuntime\.generation\.versions/);
  assert.match(approveSingleHandler, /catch \(error\) \{\s*if \(workspaceToken !== singleWorkspaceRuntime\.openToken\) return/);
  await verifySingleAsyncHandlersRejectLateResponses(appSource);
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-single-prompt-draft-"));
  const { ensureDatabase, updateDatabase } = require("../repositories/storageRepository");
  const { generateSinglePromptDraft } = require("../services/singlePromptDraftService");
  await ensureDatabase();
  await updateDatabase((db) => ({
    ...db,
    users: [
      { id: "designer_1", role: "designer" },
      { id: "designer_2", role: "designer" }
    ],
    tasks: [
      { id: "task_owned", workflowType: "single", createdBy: "designer_1" },
      { id: "task_foreign", workflowType: "single", createdBy: "designer_2" }
    ],
    assets: [
      { id: "asset_identity", taskId: "task_owned", type: "product_standard", createdBy: "designer_1" },
      { id: "asset_repair", taskId: "task_owned", type: "product_standard", createdBy: "designer_1" },
      { id: "asset_style", taskId: "task_owned", type: "reference_layout", createdBy: "designer_1" },
      { id: "asset_foreign", taskId: "task_foreign", type: "product_standard", createdBy: "designer_2" }
    ]
  }));
  const normal = await generateSinglePromptDraft({
    imageType: "selling_point",
    creativeDirection: "玫瑰金背景，单一产品主体",
    productFacts: {
      productName: "Shimmer Tinted Lip Balm",
      brand: "heei BEAUTY",
      dimensions: "11.6 × 1.4 cm",
      packageText: ["LIP BALM STICK"],
      skus: ["04 | Berry"],
      claims: ["镜面亮泽"]
    }
  });
  assert.equal(normal.source, "mock");
  assert.equal(normal.requiresHumanReview, true);
  assert.match(normal.promptText, /只生成 1 张/);
  assert.match(normal.promptText, /唯一产品身份基准/);
  assert.match(normal.promptText, /LIP BALM STICK/);

  const retouch = await generateSinglePromptDraft({
    assistSkill: "product-image-retouching",
    retouch: {
      taskType: "white_background_single",
      inputAssets: [{ assetId: "asset_identity", role: "product_identity" }]
    },
    productFacts: {
      productName: "Shimmer Tinted Lip Balm",
      packageText: ["LIP BALM STICK"],
      skus: ["04 | Berry"],
      claims: ["镜面亮泽"]
    }
  }, "designer_1");
  assert.equal(retouch.assistSkill, "product-image-retouching");
  assert.match(retouch.promptText, /【产品保真锁定】/);
  assert.match(retouch.promptText, /RGB 255,255,255/);
  assert.match(retouch.negativePrompt, /不得改变产品形状/);
  assert.equal(retouch.skillVersion, "product-image-retouching-v1");
  assert.equal(retouch.policyVersion, "product-retouch-policy-v1");
  assert.equal(retouch.requiresHumanReview, false);
  assert.match(retouch.promptText, /SKU：04 \| Berry/);
  assert.match(retouch.promptText, /已确认卖点：镜面亮泽/);

  await assert.rejects(
    () => generateSinglePromptDraft({
      assistSkill: "product-image-retouching",
      retouch: {
        taskType: "white_background_single",
        inputAssets: [{ assetId: "asset_missing", role: "product_identity" }]
      },
      productFacts: { productName: "Shimmer Tinted Lip Balm" }
    }, "designer_1"),
    (error) => error?.code === "NOT_FOUND"
  );
  await assert.rejects(
    () => generateSinglePromptDraft({
      assistSkill: "product-image-retouching",
      retouch: {
        taskType: "white_background_single",
        inputAssets: [{ assetId: "asset_foreign", role: "product_identity" }]
      },
      productFacts: { productName: "Shimmer Tinted Lip Balm" }
    }, "designer_1"),
    (error) => error?.code === "FORBIDDEN"
  );
  await assert.rejects(
    () => generateSinglePromptDraft({
      assistSkill: "product-image-retouching",
      retouch: {
        taskType: "white_background_single",
        inputAssets: [{ assetId: "asset_style", role: "product_identity" }]
      },
      productFacts: { productName: "Shimmer Tinted Lip Balm" }
    }, "designer_1"),
    (error) => error?.code === "VALIDATION_ERROR"
  );
  await assert.rejects(
    () => generateSinglePromptDraft({
      assistSkill: "product-image-retouching",
      retouch: {
        taskType: "commercial_retouch_general",
        inputAssets: [{ assetId: "asset_identity", role: "product_identity" }],
        repairMissingStructure: true,
        verifiedRepairAssetIds: ["asset_repair"]
      },
      productFacts: { productName: "Shimmer Tinted Lip Balm" }
    }, "designer_1"),
    (error) => error?.code === "VALIDATION_ERROR"
  );

  const repaired = await generateSinglePromptDraft({
    assistSkill: "product-image-retouching",
    retouch: {
      taskType: "commercial_retouch_general",
      inputAssets: [{ assetId: "asset_repair", role: "product_identity" }],
      repairMissingStructure: true,
      verifiedRepairAssetIds: ["asset_repair"]
    },
    productFacts: { productName: "Shimmer Tinted Lip Balm" }
  }, "designer_1");
  assert.match(repaired.promptText, /repair_structure/);

  const ordinaryMaterial = await generateSinglePromptDraft({
    assistSkill: "product-image-retouching",
    retouch: { taskType: "commercial_retouch_general", ordinaryMaterial: true },
    productFacts: { productName: "Shimmer Tinted Lip Balm" }
  });
  for (const guard of ["抑制镜面化", "抑制塑料化", "避免过度磨皮", "避免不真实高光"]) {
    assert.match(ordinaryMaterial.promptText, new RegExp(guard));
  }

  const directedRetouch = await generateSinglePromptDraft({
    assistSkill: "product-image-retouching",
    creativeDirection: "保持深蓝背景，使用柔和侧逆光",
    retouch: { taskType: "commercial_retouch_general" },
    productFacts: { productName: "Shimmer Tinted Lip Balm" }
  });
  assert.match(directedRetouch.promptText, /用户明确方向（优先于模板默认值）：保持深蓝背景，使用柔和侧逆光/);
  assert.match(directedRetouch.promptText, /锁定：形状、结构、比例、颜色、材质、Logo、包装原文、SKU/);

  const promptAndGenerate = await generateSinglePromptDraft({
    assistSkill: "product-image-retouching",
    outputMode: "prompt_and_generate",
    retouch: { taskType: "commercial_retouch_general" },
    productFacts: { productName: "Shimmer Tinted Lip Balm" }
  });
  assert.equal(promptAndGenerate.outputMode, "prompt_and_generate");
  assert.equal(promptAndGenerate.requiresHumanReview, true);
  assert.equal("generationJob" in promptAndGenerate, false);

  await assert.rejects(
    () => generateSinglePromptDraft({
      assistSkill: "unknown-skill",
      productFacts: { productName: "Shimmer Tinted Lip Balm" }
    }),
    (error) => error?.code === "VALIDATION_ERROR"
  );
  await assert.rejects(
    () => generateSinglePromptDraft({
      assistSkill: "",
      productFacts: { productName: "Shimmer Tinted Lip Balm" }
    }),
    (error) => error?.code === "VALIDATION_ERROR"
  );
  await assert.rejects(
    () => generateSinglePromptDraft({
      assistSkill: "product-image-retouching",
      retouch: { taskType: "commercial_retouch_general" },
      productFacts: { productName: "x".repeat(4001) }
    }),
    (error) => error?.code === "INPUT_TOO_LARGE"
  );
  await assert.rejects(() => generateSinglePromptDraft({ productFacts: {} }), /产品名/);
  console.log(JSON.stringify({ ok: true, cases: 42 }, null, 2));
}

verify().catch((error) => {
  console.error(error);
  process.exit(1);
});
