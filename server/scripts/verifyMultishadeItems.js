const assert = require("node:assert/strict");

const { compileMultishadeItems } = require("../multishade/compileMultishadeItems");

/**
 * Multishade item compiler — expanded cells become compiled items, degrade-not-refuse.
 *
 * These cases pin the compile-side fan-out: 12 cells become 12 items, each item's slotInstanceId is the
 * cell id (anti-overwrite), its pipelineVersion stays identity_creative_v1 (the generated-image path is
 * unchanged), and a cell whose compiler throws is recorded and skipped rather than killing the run. The
 * compiler is a mock, so no LLM is involved.
 */

const SLOTS = ["hero", "core_selling_point", "usage_scene", "product_detail", "comparison", "dimensions"];
const SHADES = [
  { shadeName: "豆沙玫瑰", shadeColor: "#B57A7A" },
  { shadeName: "#02", shadeColor: "coral" },
  { shadeName: "#03", shadeColor: "berry" }
];
const IDENTITY = {
  components: [
    { componentId: "c_tube", type: "包材", name: "管身", color: "#888888" },
    { componentId: "c_bullet", type: "料体", name: "膏体", color: "#A95C69" }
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
    diversityAssignment: { slotType, slotInstanceId, slotIndex: index + 1 },
    layoutIr: { layoutFamily: "grid" },
    copy: { source: "none", text: null, factRef: null }
  };
}

async function main() {
  const plannedSuite = { items: SLOTS.map(plannedItem) };

  const result = await compileMultishadeItems({
    plannedSuite,
    shades: SHADES,
    identity: IDENTITY,
    category: "唇釉",
    compileCell: async ({ cell, injectedIdentity, injectedIdentities }) => ({
      renderedPromptText: `prompt for ${cell.cellId}`,
      identityColor: cell.mode === "per_shade" ? injectedIdentity.components[1].color : injectedIdentities.map((id) => id.components[1].color)
    })
  });

  assert.equal(result.items.length, 12, "12 cells become 12 items");
  assert.equal(result.degradations.length, 0, "A clean compile reports nothing");

  const heroRosette = result.items.find((item) => item.slotType === "hero" && item.shadeNames[0] === "豆沙玫瑰");
  assert.equal(heroRosette.slotInstanceId, "hero:豆沙玫瑰", "The item's slotInstanceId is the cell id");
  assert.equal(heroRosette.pipelineVersion, "identity_creative_v1", "The item stays identity_creative_v1");
  assert.equal(heroRosette.shadeScope, "per_shade", "The item records its shade scope");
  assert.equal(heroRosette.identityColor, "#B57A7A", "The per-shade item carries the injected shade colour");

  const comparison = result.items.find((item) => item.slotType === "comparison");
  assert.equal(comparison.slotInstanceId, "comparison:#02+#03+豆沙玫瑰", "The combined item sorts its shades");
  assert.equal(comparison.shadeScope, "combined", "The combined item records its scope");
  assert.deepEqual(comparison.identityColor, ["#B57A7A", "coral", "berry"], "The combined item carries one colour per shade");

  const ids = new Set(result.items.map((item) => item.slotInstanceId));
  assert.equal(ids.size, 12, "Every item's slotInstanceId is unique — no two cells share a key");

  // --- a failing cell is recorded and the rest proceed --------------------------------------
  const degraded = await compileMultishadeItems({
    plannedSuite,
    shades: SHADES,
    identity: IDENTITY,
    category: "唇釉",
    compileCell: async ({ cell }) => {
      if (cell.cellId === "hero:#02") throw new Error("boom");
      return { renderedPromptText: cell.cellId };
    }
  });
  assert.equal(degraded.items.length, 11, "The other eleven cells still compile");
  assert.ok(degraded.degradations.some((entry) => entry.code === "CELL_COMPILE_FAILED"), "The failure is reported");

  console.log(JSON.stringify({ ok: true, cases: 12, items: result.items.length }, null, 2));
}

try {
  main().then(() => {}).catch((error) => {
    console.error(error);
    process.exit(1);
  });
} catch (error) {
  console.error(error);
  process.exit(1);
}
