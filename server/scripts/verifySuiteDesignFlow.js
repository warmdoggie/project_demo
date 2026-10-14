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
    globalThis.fetch = async (endpoint, options) => {
      assert.match(endpoint, /^https:\/\/suite-test\.invalid\/v1\/chat\/completions$/);
      calls += 1;
      const body = JSON.parse(options.body);
      const content = body.messages[1].content;
      const task = JSON.parse(Array.isArray(content) ? content[0].text : content);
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
          productBase: "a real contact shadow", props: ["A small placard with text 'Invented Prop Claim'."], graphicTreatment: `${slot.slotType}-specific ${planningRound > 1 ? "pumpkin silhouette" : "dark palette"}; Small text 'Invented Claim' sits below the product.`,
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
          const passed = !failReview && prompt.imagePrompt.includes("pumpkin silhouette");
          return { slotId: prompt.slotId, passed, issues: passed ? [] : ["Add visible Halloween cues instead of colour alone"] };
        }) };
      }
      return { ok: true, headers: { get: () => "suite-test" }, json: async () => ({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(result) } }] }) };
    };
    const result = await generateSuiteFromInput({ input, actorInput: { id: "designer", role: "designer" } });
    assert.equal(reviewCount, 2);
    assert.equal(result.designReview.repaired, true);
    assert.equal(result.jobs.filter((job) => job.jobId).length, 2);
    const after = await readDatabase();
    assert.equal(after.generationJobs.length, 2);
    for (const job of after.generationJobs) {
      assert.match(job.prompt.renderedPromptText, /pumpkin silhouette/);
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
    console.log(JSON.stringify({ ok: true, suiteDesignFlow: true, automaticRepair: true, failedReviewQueuesNothing: true }));
  } finally {
    globalThis.fetch = previousFetch;
    for (const key of Object.keys(process.env)) if (!(key in previousEnv)) delete process.env[key];
    Object.assign(process.env, previousEnv);
    if (path.dirname(temporaryStorage) === os.tmpdir() && path.basename(temporaryStorage).startsWith("frame-suite-design-")) await fs.rm(temporaryStorage, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
