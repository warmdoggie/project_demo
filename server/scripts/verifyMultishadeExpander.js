const assert = require("node:assert/strict");

const { expandPlannedSuite } = require("../multishade/multishadePlanExpander");

/**
 * Multishade plan expander — the single-shot plan fans out to the matrix, degrade-not-refuse.
 *
 * concept + layout are planned once (six items) and shared; this module copies each slot's item into
 * every cell naming that slot, rebinds slotInstanceId to the cell id, and injects the cell's shade into
 * the identity. These cases pin the fan-out count, the anti-overwrite rebinding, the per-shade identity
 * injection, and that the input plan is never mutated.
 */

const SLOTS = ["hero", "core_selling_point", "usage_scene", "product_detail", "comparison", "dimensions"];
const SHADES = [
  { shadeName: "豆沙玫瑰", shadeColor: "#B57A7A" },
  { shadeName: "#02", shadeColor: "coral" },
  { shadeName: "#03", shadeColor: "berry" }
];
const IDENTITY = {
  components: [
    { componentId: "c_tube", type: "包材", name: "管身", material: "金属", color: "#888888" },
    { componentId: "c_bullet", type: "料体", name: "膏体", material: "膏状", color: "#A95C69" }
  ],
  colorRegions: []
};

function plannedItem(slotType, index) {
  const slotInstanceId = `suite_slot_0${index + 1}`;
  return {
    slotType,
    slotInstanceId,
    slotIndex: index + 1,
    conceptId: "identity-material",
    diversityAssignment: { slotType, slotInstanceId, slotIndex: index + 1, commercialObjective: "obj", productState: "s", narrativeMode: "n", shotScale: "s", viewAngle: "a", compositionFamily: "c", interaction: "i", contactMode: "m", environment: "e", light: "l", informationDensity: "d", copyRole: "optional_or_none" },
    layoutIr: { layoutFamily: "grid" },
    copy: { source: "none", text: null, factRef: null }
  };
}

function main() {
  const plannedSuite = { items: SLOTS.map(plannedItem) };

  const expanded = expandPlannedSuite({ plannedSuite, shades: SHADES, identity: IDENTITY, category: "唇釉" });
  assert.equal(expanded.cells.length, 12, "3 per-shade slots × 3 shades + 3 combined slots = 12 cells");
  assert.equal(expanded.summary.totalCells, 12, "The summary reports the cell count");
  assert.equal(expanded.degradations.length, 0, "A clean plan expands without degradations");

  const perShade = expanded.cells.filter((cell) => cell.mode === "per_shade");
  const combined = expanded.cells.filter((cell) => cell.mode === "combined");
  assert.equal(perShade.length, 9, "Nine per-shade cells");
  assert.equal(combined.length, 3, "Three combined cells");

  const heroRosette = perShade.find((cell) => cell.cell.slotType === "hero" && cell.cell.shadeNames[0] === "豆沙玫瑰");
  assert.equal(heroRosette.creativeItem.slotInstanceId, "hero:豆沙玫瑰", "The per-shade item is rebound to the cell id");
  assert.equal(heroRosette.creativeItem.diversityAssignment.slotInstanceId, "hero:豆沙玫瑰", "The assignment keeps the same cell id");
  assert.equal(heroRosette.injectedIdentity.components[1].color, "#B57A7A", "The bullet takes the declared shade");
  assert.equal(heroRosette.injectedIdentity.components[0].color, "#888888", "The tube keeps its colour");

  const comparison = combined.find((cell) => cell.cell.slotType === "comparison");
  assert.equal(comparison.creativeItem.slotInstanceId, "comparison:#02+#03+豆沙玫瑰", "The combined item id sorts its shades");
  assert.equal(comparison.injectedIdentities.length, 3, "A combined cell carries one injected identity per shade");
  assert.equal(comparison.injectedIdentities[1].components[1].color, "coral", "Each combined identity carries its own shade");

  // --- the input plan is never mutated -----------------------------------------------------
  assert.equal(plannedSuite.items[0].slotInstanceId, "suite_slot_01", "The original slot plan is untouched");
  assert.equal(plannedSuite.items[0].diversityAssignment.slotInstanceId, "suite_slot_01", "The original assignment is untouched");

  // --- a slot with no planned item is skipped, not fatal -----------------------------------
  const partial = expandPlannedSuite({ plannedSuite: { items: [plannedItem("hero", 0)] }, shades: SHADES, identity: IDENTITY, category: "唇釉" });
  assert.equal(partial.cells.length, 3, "Only the hero slot has a template, so only its three shades expand");
  assert.ok(partial.degradations.some((entry) => entry.code === "SLOT_TEMPLATE_MISSING"), "The missing templates are reported");

  console.log(JSON.stringify({ ok: true, cases: 13, cells: expanded.cells.length }, null, 2));
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exit(1);
}
