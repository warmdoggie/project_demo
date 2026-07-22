const { buildSuiteDiversityBlueprint, validatePromptSuiteDiversity } = require("../services/promptSuiteDiversity");
const { getSlotSkill } = require("../services/temuSlotSkills");

let cases = 0;
function expect(condition, message) { cases += 1; if (!condition) throw new Error(message); }
function item(slotId, overrides = {}) {
  return {
    slotId,
    slotInstanceId: `slot_${slotId}`,
    creativeDirection: "清晰呈现当前图位的独特销售叙事",
    composition: { layoutType: "single_focus", productCount: 1, productAnchor: "center" },
    camera: { shotType: "medium_closeup", viewAngle: "front_three_quarter" },
    background: { type: "studio_gradient", environment: null },
    ...overrides
  };
}
function rejects(items, slots, expected) {
  try { validatePromptSuiteDiversity(items, slots); } catch (error) { return error.code === "VALIDATION_ERROR" && error.message.includes(expected); }
  return false;
}

const duplicateA = item("hero", { slotInstanceId: "suite_slot_01" });
const duplicateB = item("core_selling_point", { slotInstanceId: "suite_slot_02" });
expect(rejects([duplicateA, duplicateB], [{ slotInstanceId: "suite_slot_01", slotType: "hero" }, { slotInstanceId: "suite_slot_02", slotType: "core_selling_point" }], "相似"), "Near-identical cross-slot plans must fail");

expect(rejects([item("usage_scene", { slotInstanceId: "suite_slot_01" })], [{ slotInstanceId: "suite_slot_01", slotType: "usage_scene" }], "使用场景"), "Usage scene cannot degrade into a studio product pose");

const beforeAfter = item("comparison", {
  slotInstanceId: "suite_slot_01",
  creativeDirection: "展示两个不同色号并排",
  composition: { layoutType: "paired_comparison", productCount: 2, productAnchor: "distributed" }
});
expect(rejects([beforeAfter], [{ slotInstanceId: "suite_slot_01", slotType: "comparison", userDirection: "同一模特使用前后对比" }], "前后"), "Before-after request cannot be replaced by two SKUs");

const valid = [
  item("hero", { slotInstanceId: "suite_slot_01" }),
  item("usage_scene", { slotInstanceId: "suite_slot_02", creativeDirection: "模特手持产品完成真实佩戴动作", composition: { layoutType: "human_interaction", productCount: 1, productAnchor: "center_left" }, camera: { shotType: "closeup", viewAngle: "side" }, background: { type: "lifestyle", environment: "vanity" } }),
  item("multi_angle", { slotInstanceId: "suite_slot_03", composition: { layoutType: "angle_grid", productCount: 4, productAnchor: "distributed" }, camera: { shotType: "grid", viewAngle: "multiple" }, background: { type: "white", environment: null } }),
  item("product_detail", { slotInstanceId: "suite_slot_04", creativeDirection: "微距展示根部纤维和弧度细节", composition: { layoutType: "macro_detail", productCount: 1, productAnchor: "center" }, camera: { shotType: "macro", viewAngle: "front" }, background: { type: "studio_solid", environment: null } })
];
expect(validatePromptSuiteDiversity(valid, [
  { slotInstanceId: "suite_slot_01", slotType: "hero" },
  { slotInstanceId: "suite_slot_02", slotType: "usage_scene" },
  { slotInstanceId: "suite_slot_03", slotType: "multi_angle" },
  { slotInstanceId: "suite_slot_04", slotType: "product_detail" }
]).length === 4, "A differentiated four-image beauty suite must pass");

const blueprintSlots = ["hero", "core_selling_point", "usage_scene", "product_detail", "comparison", "dimensions"].map((slotType, index) => ({
  slotType,
  slotInstanceId: `suite_slot_${String(index + 1).padStart(2, "0")}`,
  slotIndex: index + 1
}));
const blueprint = buildSuiteDiversityBlueprint(blueprintSlots);
expect(Object.keys(blueprint).length === blueprintSlots.length, "Every suite slot receives a global diversity directive");
for (const slot of blueprintSlots) {
  const directive = blueprint[slot.slotInstanceId];
  const skill = getSlotSkill(slot.slotType);
  expect(skill.compositionRules.allowedLayoutTypes.includes(directive.layoutType), "Blueprint layout stays inside the slot skill allowlist");
  expect(skill.compositionRules.allowedProductAnchors.includes(directive.productAnchor), "Blueprint anchor stays inside the slot skill allowlist");
  expect(directive.productCount >= skill.compositionRules.productCount.min && directive.productCount <= skill.compositionRules.productCount.max, "Blueprint count stays inside the slot skill range");
  expect(Boolean(directive.shotType && directive.viewAngle && directive.backgroundType && directive.instruction), "Blueprint contains camera, background and readable instructions");
}
const directives = Object.values(blueprint);
for (let leftIndex = 0; leftIndex < directives.length; leftIndex += 1) {
  for (let rightIndex = leftIndex + 1; rightIndex < directives.length; rightIndex += 1) {
    const left = directives[leftIndex];
    const right = directives[rightIndex];
    const sameCount = [
      left.layoutType === right.layoutType,
      left.productCount === right.productCount,
      left.productAnchor === right.productAnchor,
      `${left.shotType}/${left.viewAngle}` === `${right.shotType}/${right.viewAngle}`,
      `${left.backgroundType}/${left.backgroundEnvironment || "none"}` === `${right.backgroundType}/${right.backgroundEnvironment || "none"}`
    ].filter(Boolean).length;
    expect(sameCount < 4, "Global blueprint never assigns an over-similar pair");
  }
}

console.log(JSON.stringify({ ok: true, cases }, null, 2));
