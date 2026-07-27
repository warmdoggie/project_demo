const assert = require("node:assert/strict");
process.env.PROMPT_AGENT_PROVIDER = "mock";
const { generateSinglePromptDraft } = require("../services/singlePromptDraftService");

async function verify() {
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
      inputAssets: [{ assetId: "asset_1", role: "product_identity" }]
    },
    productFacts: {
      productName: "Shimmer Tinted Lip Balm",
      packageText: ["LIP BALM STICK"]
    }
  });
  assert.equal(retouch.assistSkill, "product-image-retouching");
  assert.match(retouch.promptText, /【产品保真锁定】/);
  assert.match(retouch.promptText, /RGB 255,255,255/);
  assert.match(retouch.negativePrompt, /不得改变产品形状/);
  assert.equal(retouch.skillVersion, "product-image-retouching-v1");
  assert.equal(retouch.policyVersion, "product-retouch-policy-v1");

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
  console.log(JSON.stringify({ ok: true, cases: 18 }, null, 2));
}

verify();
