const assert = require("node:assert/strict");
process.env.PROMPT_AGENT_PROVIDER = "mock";
const { generateSinglePromptDraft } = require("../services/singlePromptDraftService");

async function verify() {
  const result = await generateSinglePromptDraft({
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
  assert.equal(result.requiresHumanReview, true);
  assert.match(result.promptText, /只生成 1 张/);
  assert.match(result.promptText, /唯一产品身份基准/);
  assert.match(result.promptText, /LIP BALM STICK/);
  await assert.rejects(() => generateSinglePromptDraft({ productFacts: {} }), /产品名/);
  console.log(JSON.stringify({ ok: true, cases: 5 }, null, 2));
}

verify();
