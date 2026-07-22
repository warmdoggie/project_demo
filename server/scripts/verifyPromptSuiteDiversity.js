const { validatePromptSuiteDiversity } = require("../services/promptSuiteDiversity");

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

console.log(JSON.stringify({ ok: true, cases }, null, 2));
