const { SLOT_CATALOG } = require("../services/temuSlotCatalog");
const { getSlotSkill, TEMU_SKILL_CATALOG_VERSION } = require("../services/temuSlotSkills");
const { routeSlots } = require("../services/promptSlotRouter");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

expect(TEMU_SKILL_CATALOG_VERSION === "temu-skill-catalog-v1", "Skill catalog should be versioned");
for (const slot of SLOT_CATALOG) {
  const skill = getSlotSkill(slot.id);
  expect(["planner", "deterministic", "hybrid"].includes(skill.executorType), `${slot.id} should define an executor`);
  expect(Array.isArray(skill.requiredFactTypes), `${slot.id} should define required fact types`);
  expect(skill.requiredAssetRoles.includes("product_identity"), `${slot.id} should require a product identity asset`);
  expect(skill.compositionRules.productScaleRange.min <= skill.compositionRules.productScaleRange.max, `${slot.id} should define a valid product scale range`);
  expect(skill.compositionRules.allowedLayoutTypes.length > 0, `${slot.id} should define layout allowlists`);
  expect(skill.compositionRules.allowedProductAnchors.length > 0, `${slot.id} should define anchor allowlists`);
  expect(skill.copyRules.safeZones.length > 0, `${slot.id} should define copy safe zones`);
  expect(skill.variationAxes.length > 0, `${slot.id} should define variation axes`);
  expect(skill.suiteConsistencyAxes.includes("productIdentity"), `${slot.id} should preserve product identity across the suite`);
  expect(skill.negativeElements.includes("altered_packaging"), `${slot.id} should forbid altered packaging`);
  expect(Object.isFrozen(skill), `${slot.id} skill should be immutable`);
}

const routes = routeSlots(SLOT_CATALOG.map((slot) => slot.id));
expect(routes.planner.length === 6, "Six creative slots should use the planner");
expect(routes.deterministic.length === 7, "Seven factual slots should compile deterministically");
expect(routes.hybrid.length === 4, "Four mixed slots should use hybrid execution");
expect(new Set([...routes.planner, ...routes.deterministic, ...routes.hybrid]).size === 17, "Every slot should route exactly once");
expect(routeSlots(["dimensions"]).deterministic[0] === "dimensions", "Dimensions should not call the planner");
expect(routeSlots(["hero"]).planner[0] === "hero", "Hero should call the planner");

console.log(JSON.stringify({ ok: true, cases: 213 }, null, 2));
