"use strict";

const assert = require("node:assert/strict");
const fixtures = require("../fixtures/product-retouch-golden-set.json");
const {
  PRODUCT_RETOUCH_POLICY_VERSION,
  normalizeProductRetouchRequest
} = require("../services/productRetouchPolicy");
const { compileProductRetouchPrompt } = require("../services/productRetouchPromptCompiler");

const sectionTitles = [
  "任务与目标",
  "输入参考资产",
  "产品事实",
  "产品保真锁定",
  "允许修改范围",
  "精修要求",
  "构图与位置",
  "镜头与灯光",
  "背景与材质",
  "禁止事项",
  "输出规格"
];

let cases = 0;

function expect(condition, message) {
  cases += 1;
  assert.ok(condition, message);
}

function reverseObjectKeys(value) {
  if (Array.isArray(value)) return value.map(reverseObjectKeys);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, reverseObjectKeys(item)]));
}

function compileFixture(fixture) {
  const constraints = normalizeProductRetouchRequest(fixture.input.request);
  return compileProductRetouchPrompt({ productFacts: fixture.input.productFacts, constraints });
}

expect(fixtures.length === 7, "Golden set contains exactly seven structured samples");

for (const fixture of fixtures) {
  if (fixture.expectedErrorCode) {
    cases += 1;
    assert.throws(
      () => normalizeProductRetouchRequest(fixture.input.request),
      (error) => error?.code === fixture.expectedErrorCode,
      `${fixture.id}: normalizer rejects the declared conflict`
    );
    continue;
  }

  const result = compileFixture(fixture);
  expect(result.policyVersion === PRODUCT_RETOUCH_POLICY_VERSION, `${fixture.id}: preserves the policy version`);
  expect(
    ["promptText", "negativePrompt", "negativeInstructions", "policyVersion", "requiresHumanReview", "reviewReasons"].every((key) => Object.hasOwn(result, key)),
    `${fixture.id}: returns the complete compiler contract`
  );
  expect(Array.isArray(result.negativeInstructions), `${fixture.id}: exposes structured negative instructions`);
  expect(
    result.negativePrompt === result.negativeInstructions.map((instruction) => instruction.text).join("，"),
    `${fixture.id}: derives the negative prompt from the structured instruction list`
  );

  for (const title of sectionTitles) {
    expect(result.promptText.includes(`【${title}】`), `${fixture.id}: includes ${title}`);
  }
  for (let index = 1; index < sectionTitles.length; index += 1) {
    expect(
      result.promptText.indexOf(`【${sectionTitles[index - 1]}】`) < result.promptText.indexOf(`【${sectionTitles[index]}】`),
      `${fixture.id}: keeps ${sectionTitles[index - 1]} before ${sectionTitles[index]}`
    );
  }
  for (const text of fixture.requiredText) {
    expect(result.promptText.includes(text), `${fixture.id}: includes required text ${text}`);
  }
  for (const text of fixture.forbiddenText) {
    expect(!result.promptText.includes(text), `${fixture.id}: excludes forbidden text ${text}`);
  }
  expect(
    result.reviewReasons.join(",") === fixture.expectedReviewReasons.join(","),
    `${fixture.id}: exposes the expected review reasons`
  );
  expect(
    result.requiresHumanReview === (fixture.expectedReviewReasons.length > 0),
    `${fixture.id}: derives human review from review reasons`
  );

  const reordered = compileProductRetouchPrompt({
    productFacts: reverseObjectKeys(fixture.input.productFacts),
    constraints: reverseObjectKeys(normalizeProductRetouchRequest(fixture.input.request))
  });
  expect(result.promptText === reordered.promptText, `${fixture.id}: is deterministic across object-key ordering`);
}

console.log(JSON.stringify({ ok: true, cases }, null, 2));
