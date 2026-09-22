const assert = require("node:assert/strict");

const {
  DEGRADATION_CODES: FAMILY_DEGRADATIONS,
  normalizeShadeFamily,
  shadeFamilyFactFromInput
} = require("../multishade/shadeFamilyFacts");
const {
  DEFAULT_SHADE_SCOPE,
  DEGRADATION_CODES: SCOPE_DEGRADATIONS,
  SHADE_SCOPE_MODES,
  SUITE_SLOT_IDS,
  resolveShadeScopeSuite,
  resolveSlotShadeScope
} = require("../multishade/shadeScopeConfig");
const { buildGenerationMatrix, canonicalShadeNames } = require("../multishade/matrixBuilder");
const { shadeFamilyToSkuFacts, selectSkuFacts, shadeToSkuFact } = require("../multishade/shadeFactMapper");
const { normalizeMultishadeSuite } = require("../multishade/multishadeRepository");
const { MULTISHADE_SCHEMA_SQL } = require("../multishade/multishadeSchema");

/**
 * Multishade facts, scope & matrix — the pure, isolated layer, degrade-not-refuse edition.
 *
 * The single-shade rebuild's standing rule is "never refuse, never let one edge break the run". These
 * cases pin the degrade behaviour: a bad shade or a bad scope adjusts and is *reported*, not thrown.
 * The only thing that never degrades is the storage-key uniqueness — duplicate shade names get a
 * suffix, because a shared key is the self-overwrite defect this project has hit four times.
 */

function codes(degradations) {
  return (degradations || []).map((entry) => entry.code);
}

function main() {
  // --- shade family: happy path --------------------------------------------------------------
  const three = normalizeShadeFamily([
    { shadeName: "豆沙玫瑰", shadeColor: "#B57A7A" },
    { shadeName: "#02", shadeColor: "coral", sku: "SKU-02" },
    { shadeName: "#03", shadeColor: "berry", swatchRule: "干后浅两度、色相不变" }
  ]);
  assert.equal(three.ok, true, "Three valid shades normalize");
  assert.equal(three.shades.length, 3, "The family keeps every shade");
  assert.equal(three.degradations.length, 0, "A clean family produces no degradations");
  assert.equal(three.shades[2].swatchRule, "干后浅两度、色相不变", "swatchRule passes through verbatim");

  const single = normalizeShadeFamily([{ shadeName: "仅一色", shadeColor: "#A95C69" }]);
  assert.equal(single.shades.length, 1, "N=1 is the single-shade case");

  // --- degrade, never refuse -----------------------------------------------------------------
  const empty = normalizeShadeFamily([]);
  assert.equal(empty.ok, true, "An empty family does not throw");
  assert.deepEqual(empty.shades, [], "An empty family yields no shades");
  assert.ok(codes(empty.degradations).includes(FAMILY_DEGRADATIONS.EMPTY), "The empty family reports why");

  const noName = normalizeShadeFamily([{ shadeColor: "#A95C69" }]);
  assert.equal(noName.ok, true, "A shade without a name does not throw");
  assert.equal(noName.shades[0].shadeName, "色号1", "A missing name is generated, not refused");
  assert.ok(codes(noName.degradations).includes(FAMILY_DEGRADATIONS.NAME_GENERATED), "The generated name is reported");

  const noColor = normalizeShadeFamily([{ shadeName: "豆沙" }]);
  assert.equal(noColor.ok, true, "A shade without a colour does not throw");
  assert.equal(noColor.shades[0].shadeColor, "", "A missing colour is left for the model to infer");
  assert.ok(codes(noColor.degradations).includes(FAMILY_DEGRADATIONS.COLOR_MISSING), "The missing colour is reported");

  const dup = normalizeShadeFamily([
    { shadeName: "豆沙", shadeColor: "#A95C69" },
    { shadeName: "豆沙", shadeColor: "#B57A7A" }
  ]);
  assert.equal(dup.ok, true, "Duplicate names do not throw");
  assert.deepEqual(dup.shades.map((shade) => shade.shadeName), ["豆沙", "豆沙 (2)"], "The duplicate gets a suffix, keeping the key unique");
  assert.ok(codes(dup.degradations).includes(FAMILY_DEGRADATIONS.NAME_DEDUPED), "The dedup is reported");

  const skipped = normalizeShadeFamily(["not-an-object", { shadeName: "豆沙", shadeColor: "#A95C69" }]);
  assert.equal(skipped.shades.length, 1, "A non-object entry is skipped, not fatal");
  assert.ok(codes(skipped.degradations).includes(FAMILY_DEGRADATIONS.ENTRY_SKIPPED), "The skip is reported");

  assert.equal(shadeFamilyFactFromInput([]), null, "No shades after normalization → no fact → single-shade fallback");
  const fact = shadeFamilyFactFromInput([{ shadeName: "仅一色", shadeColor: "#A95C69" }]);
  assert.equal(fact.type, "shade_family", "A valid family produces a shade_family fact");
  assert.equal(fact.source, "user_declared", "The shade is user-declared, not measured");

  // --- shade scope: defaults + degrade -------------------------------------------------------
  assert.equal(SUITE_SLOT_IDS.length, 6, "Six slots");
  assert.deepEqual(SHADE_SCOPE_MODES, ["per_shade", "combined"], "Two functional modes");
  assert.deepEqual(DEFAULT_SHADE_SCOPE.hero, { mode: "per_shade" }, "hero defaults to per-shade");
  assert.equal(DEFAULT_SHADE_SCOPE.product_detail.mode, "combined", "product_detail defaults to combined");

  const suite = resolveShadeScopeSuite();
  assert.equal(suite.scopes.hero.mode, "per_shade", "Resolved hero is per-shade");
  assert.equal(suite.scopes.comparison.mode, "combined", "Resolved comparison is combined");
  assert.equal("layout" in suite.scopes.comparison, false, "A combined slot with no user layout stays open — the model arranges it");
  assert.equal(suite.degradations.length, 0, "Defaults alone produce no degradations");

  const badMode = resolveSlotShadeScope("hero", { mode: "nonsense" }, []);
  assert.equal(badMode.mode, "per_shade", "An unknown mode degrades to the slot default");
  const modeDeg = [];
  resolveSlotShadeScope("hero", { mode: "nonsense" }, modeDeg);
  assert.ok(codes(modeDeg).includes(SCOPE_DEGRADATIONS.MODE_INVALID), "The degraded mode is reported");

  const freeLayout = resolveSlotShadeScope("hero", { mode: "combined", layout: "手腕并排三条试色" }, []);
  assert.equal(freeLayout.layout, "手腕并排三条试色", "A combined layout is free text, kept verbatim");
  const noLayout = resolveSlotShadeScope("hero", { mode: "combined" }, []);
  assert.equal("layout" in noLayout, false, "No layout → the model decides");

  // --- matrix --------------------------------------------------------------------------------
  const FAMILY = [
    { shadeName: "豆沙玫瑰", shadeColor: "#B57A7A" },
    { shadeName: "#02", shadeColor: "coral" },
    { shadeName: "#03", shadeColor: "berry" }
  ];
  const matrix = buildGenerationMatrix({ shades: FAMILY });
  assert.equal(matrix.summary.totalCells, 12, "3 per-shade slots × 3 shades + 3 combined slots = 12 cells");
  assert.equal(matrix.summary.perShadeCells, 9, "Nine per-shade cells");
  assert.equal(matrix.summary.combinedCells, 3, "Three combined cells");
  const heroCells = matrix.cells.filter((cell) => cell.slotType === "hero");
  assert.deepEqual(heroCells.map((cell) => cell.shadeNames[0]), ["豆沙玫瑰", "#02", "#03"], "Per-shade order follows the family order");

  const singleMatrix = buildGenerationMatrix({ shades: [{ shadeName: "仅一色", shadeColor: "#A95C69" }] });
  assert.equal(singleMatrix.summary.totalCells, 6, "N=1 yields six cells");
  assert.equal(singleMatrix.cells.every((cell) => cell.cellId.indexOf("+") === -1), true, "A single shade never produces a multi-shade id");

  assert.deepEqual(canonicalShadeNames(["#03", "#02", "豆沙玫瑰"]), ["#02", "#03", "豆沙玫瑰"], "Shade names canonicalize by sort");
  const ids = new Set(matrix.cells.map((cell) => cell.cellId));
  assert.equal(ids.size, matrix.cells.length, "Every cell id is unique — no two cells share a storage key");

  const unknownShade = buildGenerationMatrix({ shades: FAMILY, shadeScope: { hero: { shades: ["#02", "不存在的色号"] } } });
  assert.equal(unknownShade.cells.filter((cell) => cell.slotType === "hero").length, 1, "An unknown shade is dropped, not fatal");
  assert.equal(unknownShade.cells.find((cell) => cell.slotType === "hero").shadeNames[0], "#02", "The known shade survives");
  assert.ok(codes(unknownShade.degradations).includes("SHADE_UNKNOWN"), "The dropped shade is reported");

  const allUnknown = buildGenerationMatrix({ shades: FAMILY, shadeScope: { hero: { shades: ["甲", "乙"] } } });
  assert.equal(allUnknown.cells.filter((cell) => cell.slotType === "hero").length, 3, "A fully invalid subset falls back to all shades");
  assert.ok(codes(allUnknown.degradations).includes("SHADE_SUBSET_EMPTY"), "The fallback is reported");

  const emptyMatrix = buildGenerationMatrix({ shades: [] });
  assert.deepEqual(emptyMatrix.cells, [], "No shades → no cells → single-shade fallback");

  // --- shade → skuFact mapping ---------------------------------------------------------------
  const mapped = shadeFamilyToSkuFacts([
    { shadeName: "豆沙玫瑰", shadeColor: "#B57A7A" },
    { shadeName: "#02", shadeColor: "coral", sku: "SKU-02", swatchRule: "干后浅两度" }
  ]);
  assert.equal(mapped.skuFacts.length, 2, "Two shades become two skuFacts");
  assert.equal(mapped.skuFacts[0].skuId, "豆沙玫瑰", "skuId is the shadeName");
  assert.equal(mapped.skuFacts[0].color, "#B57A7A", "shadeColor becomes the skuFact colour");
  assert.equal(mapped.skuFacts[1].skuCode, "SKU-02", "The user's sku becomes skuCode");
  assert.equal(mapped.skuFacts[1].swatchRule, undefined, "swatchRule never enters the skuFact");
  assert.deepEqual(mapped.swatchRules, { "#02": "干后浅两度" }, "swatchRule is pulled out as per-shade direction");
  assert.equal(selectSkuFacts(mapped.skuFacts, ["#02"]).length, 1, "selectSkuFacts picks the per-shade subset");
  assert.equal(shadeFamilyToSkuFacts([]).skuFacts.length, 0, "An empty family maps to no skuFacts, no throw");

  const singleFact = shadeToSkuFact({ shadeName: "仅一色", shadeColor: "#A95C69" });
  assert.equal(singleFact.skuId, "仅一色", "A single shade maps to one skuFact");

  // --- multishade suite normalization + dedicated storage ------------------------------------
  assert.match(MULTISHADE_SCHEMA_SQL, /CREATE TABLE IF NOT EXISTS multishade_suites/, "The schema owns a dedicated table");
  assert.match(MULTISHADE_SCHEMA_SQL, /plan_id TEXT PRIMARY KEY/, "The table is keyed by plan");

  const normalizedSuite = normalizeMultishadeSuite({ shades: FAMILY, shadeScope: { hero: { mode: "per_shade" } } });
  assert.equal(normalizedSuite.ok, true, "A valid suite normalizes");
  assert.equal(normalizedSuite.value.shades.length, 3, "The suite keeps the shade family");
  assert.equal(normalizedSuite.degradations.length, 0, "A clean suite reports nothing");

  const emptySuite = normalizeMultishadeSuite({});
  assert.equal(emptySuite.ok, true, "A suite with no shades does not throw");
  assert.deepEqual(emptySuite.value.shades, [], "It yields no shades");
  assert.ok(codes(emptySuite.degradations).includes(FAMILY_DEGRADATIONS.EMPTY), "It reports the empty family");

  const badScopeSuite = normalizeMultishadeSuite({ shades: FAMILY, shadeScope: { hero: { mode: "nonsense" } } });
  assert.equal(badScopeSuite.ok, true, "A bad scope does not throw");
  assert.ok(codes(badScopeSuite.degradations).includes(SCOPE_DEGRADATIONS.MODE_INVALID), "It reports the degraded mode");

  console.log(JSON.stringify({
    ok: true,
    cases: 54,
    slotCount: SUITE_SLOT_IDS.length,
    modes: SHADE_SCOPE_MODES,
    matrixCells: matrix.summary.totalCells
  }, null, 2));
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exit(1);
}
