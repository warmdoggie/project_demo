const assert = require("node:assert/strict");
const {
  MAX_SUITE_BRIEF_LENGTH,
  applySuiteBriefTemplateToForm,
  createSuiteBriefDraft,
  listSuiteBriefTemplates,
  readSuiteBriefForm,
  resolveSuiteImageCount,
  resolveSuiteCreativeDirection
} = require("../../suiteBriefTemplates");

const templates = listSuiteBriefTemplates();

assert.deepEqual(
  templates.map(({ id }) => id),
  ["charm_lip_oil", "mature_foundation_stick", "pastel_makeup_case", "watermelon_lip_tint", "soft_glam_shimmer_lip_oil"],
  "The curated path exposes the five approved suite brief templates in a stable order"
);
assert.equal(new Set(templates.map(({ id }) => id)).size, templates.length, "Template identifiers remain unique");

const lipOilDraft = createSuiteBriefDraft({
  templateId: "charm_lip_oil",
  targetMarket: "欧美市场",
  imageCount: 6,
  shadeCount: 1,
  customDetails: "挂件改为樱桃；模特使用浅棕色自然卷。"
});
assert.match(lipOilDraft, /马卡龙果冻感唇油/);
assert.match(lipOilDraft, /欧美市场/);
assert.match(lipOilDraft, /6 张/);
assert.match(lipOilDraft, /1 个色号/);
assert.match(lipOilDraft, /挂件改为樱桃/);
assert.match(lipOilDraft, /Logo、字体、包装文字、图案、结构、比例、材质与颜色/,
  "Every curated draft carries the shared reference-fidelity boundary");
assert.match(lipOilDraft, /每个图位分别规划不同的构图、妆效展示和英文电商文案/,
  "Every curated draft asks the text planner to differentiate image slots");
assert.ok([...lipOilDraft].length <= MAX_SUITE_BRIEF_LENGTH, "A generated draft fits the existing planner input limit");

const foundationDraft = createSuiteBriefDraft({ templateId: "mature_foundation_stick" });
assert.match(foundationDraft, /50 岁左右欧美女性/);
assert.match(foundationDraft, /高遮瑕/);
assert.match(foundationDraft, /不能厚重假面/);

assert.equal(
  resolveSuiteCreativeDirection({
    mode: "freeform",
    freeformDirection: "原流程的一句话创意方向",
    templateDraft: lipOilDraft
  }),
  "原流程的一句话创意方向",
  "The default freeform path is isolated from every curated template value"
);
assert.equal(
  resolveSuiteCreativeDirection({
    mode: "curated_template",
    freeformDirection: "不应混入模板路径",
    templateDraft: `  ${lipOilDraft}  `
  }),
  lipOilDraft,
  "The curated path submits only the explicitly editable template draft"
);
assert.throws(
  () => resolveSuiteCreativeDirection({ mode: "curated_template", templateDraft: "   " }),
  /请选择模板并确认套图概括提示词/,
  "The curated path does not silently fall back to the old freeform value"
);
assert.throws(
  () => createSuiteBriefDraft({ templateId: "unknown_template" }),
  /未知的套图模板/,
  "Unknown template identifiers cannot select an accidental fallback"
);

function formDocument(values = {}) {
  const elements = new Map(Object.entries(values).map(([id, value]) => [id, { value: String(value), hidden: false }]));
  return {
    getElementById(id) { return elements.get(id) || null; },
    element(id) { return elements.get(id); }
  };
}

const freeformDocument = formDocument({
  temuCreativeInputMode: "freeform",
  temuCreativeDirection: "保留原有自由描述",
  temuSuiteTemplateDraft: "不应泄漏"
});
assert.deepEqual(readSuiteBriefForm(freeformDocument), {
  mode: "freeform",
  freeformDirection: "保留原有自由描述",
  templateDraft: "不应泄漏"
});
assert.equal(resolveSuiteImageCount(readSuiteBriefForm(freeformDocument), 6), 6,
  "Freeform planning keeps the existing six-slot behavior");

const templateDocument = formDocument({
  temuCreativeInputMode: "curated_template",
  temuSuiteTemplateId: "watermelon_lip_tint",
  temuSuiteTemplateMarket: "韩国市场",
  temuSuiteTemplateImageCount: "5",
  temuSuiteTemplateShadeCount: "4",
  temuSuiteTemplateCustomDetails: "加入透明亚克力",
  temuSuiteTemplateDraft: ""
});
const appliedDraft = applySuiteBriefTemplateToForm(templateDocument);
assert.equal(templateDocument.element("temuSuiteTemplateDraft").value, appliedDraft,
  "Applying editable fields writes the compiled draft only into the isolated template textarea");
assert.match(appliedDraft, /韩国市场/);
assert.match(appliedDraft, /加入透明亚克力/);
assert.equal(resolveSuiteImageCount(readSuiteBriefForm(templateDocument), 6), 5,
  "Curated planning uses its explicitly selected image count");
assert.throws(
  () => resolveSuiteImageCount({ mode: "curated_template", imageCount: 7 }, 6),
  /1 到 6/,
  "Curated planning respects the suite planner's supported slot boundary"
);

console.log("Suite brief template verification passed.");
