"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  PRODUCT_RETOUCH_POLICY_VERSION,
  PRODUCT_RETOUCH_TASK_TYPES
} = require("../services/productRetouchPolicy");
const {
  PRODUCT_RETOUCH_SKILL_VERSION,
  PRODUCT_RETOUCH_SKILL_META,
  runProductRetouchSkill
} = require("../skills/product-image-retouching");

let cases = 0;

function expect(condition, message) {
  cases += 1;
  assert.ok(condition, message);
}

function expectValidationError(action, message) {
  cases += 1;
  assert.throws(action, (error) => error?.code === "VALIDATION_ERROR", message);
}

expect(
  PRODUCT_RETOUCH_SKILL_VERSION === "product-image-retouching-v1",
  "Skill version is exact"
);
expect(Object.isFrozen(PRODUCT_RETOUCH_SKILL_META), "Skill metadata is frozen");
expect(
  ["id", "name", "description", "taskTypes", "outputModes"].every((key) => Object.hasOwn(PRODUCT_RETOUCH_SKILL_META, key)),
  "Skill metadata exposes the required keys"
);
expect(PRODUCT_RETOUCH_SKILL_META.id === "product-image-retouching", "Skill metadata id is exact");
expect(PRODUCT_RETOUCH_SKILL_META.name === "产品图精修提示词助手", "Skill metadata name is exact");
expect(Object.isFrozen(PRODUCT_RETOUCH_SKILL_META.taskTypes), "Task types are frozen");
expect(
  PRODUCT_RETOUCH_SKILL_META.taskTypes === PRODUCT_RETOUCH_TASK_TYPES,
  "Task types come directly from the shared policy"
);
expect(Object.isFrozen(PRODUCT_RETOUCH_SKILL_META.outputModes), "Output modes are frozen");
expect(
  PRODUCT_RETOUCH_SKILL_META.outputModes.join(",") === "prompt_only,prompt_and_generate",
  "Output modes are exact"
);

const whiteResult = runProductRetouchSkill({
  outputMode: "prompt_only",
  productFacts: { productName: "旅行水杯" },
  retouch: {
    taskType: "white_background_single",
    inputAssets: [{ assetId: "asset_1", role: "product_identity", order: 0 }]
  }
});
expect(whiteResult.assistSkill === "product-image-retouching", "Runtime result identifies its skill");
expect(whiteResult.skillVersion === PRODUCT_RETOUCH_SKILL_VERSION, "Runtime result carries the skill version");
expect(whiteResult.policyVersion === PRODUCT_RETOUCH_POLICY_VERSION, "Runtime result carries the shared policy version");
expect(whiteResult.outputMode === "prompt_only", "Runtime result preserves the requested output mode");
expect(whiteResult.promptText.includes("RGB 255,255,255"), "White-background result specifies exact RGB white");
expect(
  ["任务与目标", "输入参考资产", "产品事实", "产品保真锁定", "允许修改范围", "精修要求", "构图与位置", "镜头与灯光", "背景与材质", "禁止事项", "输出规格"].every((title) => whiteResult.promptText.includes(`【${title}】`)),
  "White-background result contains the 11-section prompt"
);

const rootRequestResult = runProductRetouchSkill({
  taskType: "preserve_background_single",
  inputAssets: [{ assetId: "asset_2", role: "product_identity", order: 0 }]
});
expect(rootRequestResult.outputMode === "prompt_only", "Runtime defaults to prompt_only mode");
expect(rootRequestResult.promptText.includes("保留原始背景"), "Root-level requests are normalized through the shared policy");

expectValidationError(
  () => runProductRetouchSkill({ outputMode: "unsupported", retouch: { taskType: "commercial_retouch_general" } }),
  "Unknown output modes are rejected"
);
for (const outputMode of ["", false, 0]) {
  expectValidationError(
    () => runProductRetouchSkill({ outputMode, retouch: { taskType: "commercial_retouch_general" } }),
    `Explicit ${JSON.stringify(outputMode)} output mode is rejected instead of defaulted`
  );
}

const skillDocument = fs.readFileSync(path.join(__dirname, "../skills/product-image-retouching/SKILL.md"), "utf8");
expect(/^---\s*\n[\s\S]*?^name:\s*.+\n[\s\S]*?^description:\s*.+\n---/m.test(skillDocument), "Skill document has name and description frontmatter");
for (const keyword of [
  "产品精修",
  "修图/去瑕",
  "白底",
  "保留背景",
  "多图批量",
  "锁定位置、颜色、Logo、包装文字、材质",
  "商业光影质感",
  "识别图数与绑定",
  "选择背景任务",
  "判断是否重新构图",
  "收集产品事实",
  "不臆造文字、结构、功效、配件、认证",
  "风格图不贡献产品身份",
  "白底与保留背景无法消解",
  "多图绑定不完整",
  "改变产品身份",
  "缺少身份图",
  "模糊包装文字",
  "未验证结构修复",
  "生成前必须人工确认",
  "server/services/productRetouchPolicy.js"
]) {
  expect(skillDocument.includes(keyword), `Skill document includes ${keyword}`);
}
expect(!skillDocument.includes("【任务与目标】"), "Skill document does not duplicate the full 11-section prompt template");

console.log(JSON.stringify({ ok: true, cases }, null, 2));
