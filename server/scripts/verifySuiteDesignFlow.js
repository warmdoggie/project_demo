const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const sharp = require("sharp");

async function main() {
  const temporaryStorage = await fs.mkdtemp(path.join(os.tmpdir(), "frame-suite-design-"));
  const previousEnv = { ...process.env };
  const previousFetch = globalThis.fetch;
  process.env.STORAGE_DRIVER = "json";
  process.env.STORAGE_DIR = temporaryStorage;
  process.env.PROMPT_PROVIDER_SUITE_TEST_BASE_URL = "https://suite-test.invalid/v1";
  process.env.PROMPT_PROVIDER_SUITE_TEST_API_KEY = "test-only";
  for (const prefix of ["CREATIVE_CONCEPT_PLANNER", "LAYOUT_PLANNER", "COPY_AGENT"]) {
    process.env[`${prefix}_PROVIDER`] = "suite-test";
    process.env[`${prefix}_MODEL`] = "suite-test-model";
  }
  try {
    const { readDatabase, writeDatabase } = require("../repositories/storageRepository");
    const { buildDefaultSuiteStyleContract } = require("../visualOntology/suiteStyleContract");
    const { generateSuiteFromInput } = require("../services/suiteOntologyPipelineService");
    const image = await sharp({ create: { width: 100, height: 100, channels: 3, background: "#ffffff" } }).composite([
      { input: await sharp({ create: { width: 35, height: 70, channels: 3, background: "#992244" } }).png().toBuffer(), left: 30, top: 15 }
    ]).png().toBuffer();
    const url = `data:image/png;base64,${image.toString("base64")}`;
    const db = await readDatabase();
    db.tasks.push({ id: "suite-task", ownerUserId: "designer", status: "draft", brief: {} });
    db.assets.push(...["p1", "p2", "r1"].map((id) => ({ id, taskId: "suite-task", url, mimeType: "image/png", assetType: "product" })));
    await writeDatabase(db);
    const input = { taskId: "suite-task", productName: "Travel brush", brand: "TEST", brief: "万圣节", forbid: ["不要蜘蛛网"], claims: ["Portable Design"],
      productAssetIds: ["p1", "p2"], referenceAssetIds: ["r1"], slotIds: ["hero", "core_selling_point"], modelConfig: { size: "4:5" } };
    let planningRound = 0;
    let reviewCount = 0;
    let failReview = false;
    let calls = 0;
    let copyRound = 0;
    const plannerInputs = [];
    assert.throws(() => require("../services/suiteOntologyPipelineService").validateSuiteGenerationInput({
      ...input, stepReferenceAssetIds: ["p1"]
    }), (error) => error.code === "VALIDATION_ERROR", "Only explicitly selected reference assets may authorize steps");
    globalThis.fetch = async (endpoint, options) => {
      assert.match(endpoint, /^https:\/\/suite-test\.invalid\/v1\/chat\/completions$/);
      calls += 1;
      const body = JSON.parse(options.body);
      const content = body.messages[1].content;
      const task = JSON.parse(Array.isArray(content) ? content[0].text : content);
      plannerInputs.push(structuredClone(task));
      if (task.kind === "slot_copy" || task.kind === "slot_creative_plans" || !task.kind) {
        assert.equal(task.usageEvidence.allowSteps, false, "Ordinary references and product photos must not authorize steps");
      }
      let result;
      if (task.kind === "suite_style_contract") {
        assert.equal(task.aspectRatio, "4:5");
        assert.deepEqual(task.userNegatives, ["不要蜘蛛网"]);
        assert.deepEqual(task.slots.map((slot) => slot.slotId), ["hero", "core_selling_point"]);
        planningRound += 1;
        assert.equal(content.filter((block) => block.type === "image_url").length, 3);
        if (planningRound === 2) assert.match(task.correctionFeedback.join(" "), /visible Halloween/);
        result = buildDefaultSuiteStyleContract({ userStyleBrief: task.userStyleBrief });
      } else if (task.kind === "slot_creative_plans") {
        assert.equal(task.aspectRatio, "4:5");
        assert.equal(copyRound, planningRound, "The layout must be grounded in this round's actual copy");
        assert.equal(task.slotCopy.hero.headline, "Travel Brush");
        assert.equal(task.slotCopy.core_selling_point.headline, "Portable Design");
        assert.equal(content.filter((block) => block.type === "image_url").length, 3);
        result = { plans: task.slots.map((slot) => ({ slotId: slot.slotType, rationale: "specific ecommerce evidence", variations: [], expressions: {
          layoutGrammar: slot.slotType === "hero" ? "whole product centred, title upper left" : "product left, benefit and handle closeup on the right",
          productPlacement: slot.slotType === "hero" ? "one brush in the centre, 55% of canvas" : "one brush left, 45% of canvas",
          productBase: "a real contact shadow", props: ["A small placard with text 'Invented Prop Claim'."], graphicTreatment: `${slot.slotType}-specific ${planningRound > 1 ? "pumpkin silhouette; TEST wordmark clearly readable in a clear margin" : "dark palette; TEST logo faintly watermarked in the background"}; Small text 'Invented Claim' sits below the product.`,
          themeExpression: planningRound > 1 ? "engraved Halloween pumpkin silhouette in the scene" : "dark colour atmosphere"
        } })) };
      } else if (task.kind === "slot_copy") {
        assert.equal(task.aspectRatio, "4:5");
        copyRound += 1;
        assert.equal(content.filter((block) => block.type === "image_url").length, 3, "The copy writer must inspect physical parts rather than infer them from the product name");
        assert.equal(task.slots.length, 2, "Copy should cover only requested supported slots");
        result = { slots: task.slots.map((slot) => ({ slotId: slot.slotId, headline: slot.slotId === "hero" ? "Travel Brush" : "Portable Design",
          supporting: [], badge: "", labels: [] })) };
      } else {
        reviewCount += 1;
        assert.equal(content.filter((block) => block.type === "image_url").length, 3);
        result = { slots: task.prompts.map((prompt) => {
          const passed = !failReview && prompt.imagePrompt.includes("pumpkin silhouette") && !prompt.imagePrompt.includes("faintly watermarked");
          return { slotId: prompt.slotId, passed, issues: passed ? [] : ["Add visible Halloween cues instead of colour alone", "Replace the faintly watermarked TEST logo with a clear, legible wordmark"],
            warnings: passed ? ["Ensure labels remain distinct and readable."] : [] };
        }) };
      }
      return { ok: true, headers: { get: () => "suite-test" }, json: async () => ({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(result) } }] }) };
    };
    const result = await generateSuiteFromInput({ input, actorInput: { id: "designer", role: "designer" } });
    const styleInputs = plannerInputs.filter((task) => task.kind === "suite_style_contract");
    const copyInputs = plannerInputs.filter((task) => task.kind === "slot_copy");
    const layoutInputs = plannerInputs.filter((task) => task.kind === "slot_creative_plans");
    assert.ok(styleInputs[1].previousContract,
      "Automatic correction must receive the previous style contract instead of starting a blind regeneration");
    assert.deepEqual(copyInputs[1].previousCopy.hero.headline, "Travel Brush",
      "Copy correction must see the exact previous copy");
    assert.match(layoutInputs[1].previousPlans[0].expressions.graphicTreatment, /TEST logo faintly watermarked/,
      "Layout correction must receive the offending design, not only a review sentence");
    assert.doesNotMatch(layoutInputs[1].previousPlans[0].expressions.graphicTreatment, /Invented Claim/,
      "Previous plans must reflect the sanitized design actually reviewed");
    assert.deepEqual(layoutInputs[1].productContext.mustAppear, ['the brand wordmark "TEST", spelled exactly and legible'],
      "The layout planner must receive the required wordmark rather than infer branding from a brand fact alone");
    assert.equal(reviewCount, 2);
    assert.equal(result.designReview.repaired, true);
    assert.equal(result.jobs.filter((job) => job.jobId).length, 2);
    assert.ok(result.warnings.some((warning) => warning.code === "SUITE_DESIGN_ADVICE" && warning.slotId === "hero"
      && warning.message === "Ensure labels remain distinct and readable."),
      "Passing design advice must be returned with the generated suite instead of being dropped or blocking submission");
    const after = await readDatabase();
    assert.equal(after.generationJobs.length, 2);
    for (const job of after.generationJobs) {
      assert.match(job.prompt.renderedPromptText, /pumpkin silhouette/);
      assert.doesNotMatch(job.prompt.renderedPromptText, /faintly watermarked/);
      assert.match(job.prompt.renderedPromptText, /TEST wordmark clearly readable/);
      assert.doesNotMatch(job.prompt.renderedPromptText, /Invented Claim/, "Layout-authored captions must not reach the image model");
      assert.doesNotMatch(job.prompt.renderedPromptText, /Invented Prop Claim/, "Prop captions must not bypass the official copy layer");
      assert.match(job.prompt.renderedPromptText, /4:5 portrait/);
      assert.equal(job.modelConfig.size, "4:5");
      assert.deepEqual(job.inputAssetIds, ["p1", "p2", "r1"]);
      assert.equal(Boolean(job.promptOptimizationItemId), false, "A standalone suite must not bind a nonexistent persisted Prompt Item");
    }
    failReview = true;
    await assert.rejects(generateSuiteFromInput({ input, actorInput: { id: "designer", role: "designer" } }), (error) => error.code === "SUITE_DESIGN_REVIEW_FAILED");
    assert.equal((await readDatabase()).generationJobs.length, 2, "A failed review must queue no images");
    const callsBefore = calls;
    await assert.rejects(generateSuiteFromInput({ input, actorInput: { id: "other", role: "designer" } }), (error) => error.status === 404);
    await assert.rejects(generateSuiteFromInput({ input: { ...input, productAssetIds: ["missing"] }, actorInput: { id: "designer", role: "designer" } }), (error) => error.code === "ASSET_REQUIRED");
    assert.equal(calls, callsBefore, "Invalid ownership and missing assets must fail before model calls");
    let inventSteps = false;
    let expectSteps = false;
    const { unsupportedUsageIssues } = require("../services/suiteUsageEvidence");
    for (const layoutGrammar of ["A single intact product; no step-by-step tutorial or triptych", "Product display triptych showing only supplied product views with descriptive copy"]) {
      assert.deepEqual(unsupportedUsageIssues({ plans: [{ slotId: "usage_scene", expressions: { layoutGrammar } }] }, { allowSteps: false }), [],
        "A prohibition or non-procedural multi-view display must not be mistaken for an invented tutorial");
    }
    const observedStages = new Set();
    let visibilityExpectation = null;
    globalThis.fetch = async (_endpoint, options) => {
      const body = JSON.parse(options.body);
      const content = body.messages[1].content;
      const task = JSON.parse(Array.isArray(content) ? content[0].text : content);
      if (visibilityExpectation) {
        const facts = task.productFacts || task.productContext;
        assert.equal(facts.showBrand, visibilityExpectation.showBrand);
        assert.equal(facts.showProductName, visibilityExpectation.showProductName);
        assert.equal(facts.facts.some((fact) => fact.type === "brand"), visibilityExpectation.showBrand);
        assert.equal(Boolean(facts.productName), visibilityExpectation.showProductName);
      }
      assert.equal(task.usageEvidence.allowSteps, expectSteps);
      assert.deepEqual(task.usageEvidence.stepReferenceAssetIds, expectSteps ? ["r1"] : []);
      assert.equal(content.filter((block) => block.type === "text").some((block) => /step_reference/.test(block.text)), expectSteps);
      observedStages.add(task.kind || "review");
      let result;
      if (task.kind === "suite_style_contract") {
        if (!expectSteps) assert.match(task.slots[0].job, /intact/);
        result = buildDefaultSuiteStyleContract({ userStyleBrief: task.userStyleBrief });
      } else if (task.kind === "slot_copy") {
        if (!expectSteps) assert.doesNotMatch(task.slots[0].mustHave.join(" "), /visible interaction|each supplied action/);
        result = { slots: [{ slotId: "usage_scene", headline: visibilityExpectation?.showProductName === false ? "Portable Design" : "Travel Brush", supporting: inventSteps || expectSteps ? ["1. Brush upward", "2. Shape brows"] : ["Compact Format"], labels: [], badge: "" }] };
      } else if (task.kind === "slot_creative_plans") {
        result = { plans: [{ slotId: "usage_scene", rationale: "evidence-based presentation", variations: [], expressions: {
          layoutGrammar: inventSteps || expectSteps ? "Horizontal triptych with three panels" : "Intact product centred with a descriptive headline",
          productPlacement: "the whole product in its photographed state", productBase: "natural contact shadow", props: [],
          graphicTreatment: "simple type on white", themeExpression: "clean white composition"
        } }] };
      } else {
        assert.match(body.messages[0].content, /Missing evidence requires removing an action/);
        result = { slots: [{ slotId: "usage_scene", passed: true, issues: [] }] };
      }
      return { ok: true, json: async () => ({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(result) } }] }) };
    };
    const usageInput = { ...input, brief: "简洁白底", forbid: [], slotIds: ["usage_scene"] };
    const display = await generateSuiteFromInput({ input: usageInput, actorInput: { id: "designer", role: "designer" } });
    assert.match(display.prompts[0].imagePrompt, /No user-designated step reference/);
    assert.doesNotMatch(display.prompts[0].imagePrompt, /holding the product nearby alone is insufficient|each supplied action caption/);
    assert.deepEqual([...observedStages].sort(), ["review", "slot_copy", "slot_creative_plans", "suite_style_contract"].sort());
    const beforeUnsupported = (await readDatabase()).generationJobs.length;
    inventSteps = true;
    await assert.rejects(generateSuiteFromInput({ input: usageInput, actorInput: { id: "designer", role: "designer" } }),
      (error) => error.code === "SUITE_DESIGN_REVIEW_FAILED", "A permissive model reviewer must not approve an unsupported numbered tutorial");
    assert.equal((await readDatabase()).generationJobs.length, beforeUnsupported);
    inventSteps = false;
    expectSteps = true;
    const referenced = await generateSuiteFromInput({ input: { ...usageInput, stepReferenceAssetIds: ["r1"] }, actorInput: { id: "designer", role: "designer" } });
    assert.match(referenced.prompts[0].imagePrompt, /Reference image 3 is user-designated step evidence only/);
    assert.doesNotMatch(referenced.prompts[0].imagePrompt, /Reference image 3 is style reference only/);
    assert.match(referenced.prompts[0].imagePrompt, /Do not copy another product's anatomy/);
    const referencedJob = (await readDatabase()).generationJobs.find((job) => job.id === referenced.jobs[0].jobId);
    assert.equal(referencedJob.prompt.assetManifest.find((asset) => asset.assetId === "r1").role, "step_reference",
      "Persist the step role all the way to generation execution, not only planner context");
    expectSteps = false;
    for (const showBrand of [true, false]) for (const showProductName of [true, false]) {
      visibilityExpectation = { showBrand, showProductName };
      const visible = await generateSuiteFromInput({ input: { ...usageInput, ...visibilityExpectation,
        brand: showBrand ? "TEST" : "", productName: showProductName ? "Travel brush" : "" }, actorInput: { id: "designer", role: "designer" } });
      const prompt = visible.prompts[0].imagePrompt;
      if (!showBrand) {
        assert.match(prompt, /Do not add extra brand names, logos or wordmarks outside the product/);
        assert.doesNotMatch(prompt, /brand wordmark "TEST"|place any required brand wordmark/);
      }
      if (!showProductName) {
        assert.match(prompt, /Do not add an extra product name outside the product/);
        assert.match(prompt, /Portable Design/, "Selling-point copy survives hidden names");
      }
      assert.equal(visible.jobs.filter((job) => job.jobId).length, 1);
    }
    console.log(JSON.stringify({ ok: true, suiteDesignFlow: true, automaticRepair: true, failedReviewQueuesNothing: true }));
  } finally {
    globalThis.fetch = previousFetch;
    for (const key of Object.keys(process.env)) if (!(key in previousEnv)) delete process.env[key];
    Object.assign(process.env, previousEnv);
    if (path.dirname(temporaryStorage) === os.tmpdir() && path.basename(temporaryStorage).startsWith("frame-suite-design-")) await fs.rm(temporaryStorage, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
