const assert = require("node:assert/strict");

const { orchestrateMultishade } = require("../multishade/multishadeOrchestrator");

/**
 * Multishade orchestrator — one compile per cell, right shade slice per cell, degrade-not-refuse.
 *
 * The orchestration is the seam between the matrix and the compiler. These cases pin that every cell
 * gets exactly the skuFacts it names (one for per_shade, all for combined), that swatch rules reach
 * only the shades that declared them, and — the hard rule — that one failed cell does not kill the
 * run: it is recorded and the rest proceed. The compiler is a mock, so no LLM is involved.
 */

async function main() {
  const FAMILY = [
    { shadeName: "豆沙玫瑰", shadeColor: "#B57A7A" },
    { shadeName: "#02", shadeColor: "coral", sku: "SKU-02", swatchRule: "干后浅两度" },
    { shadeName: "#03", shadeColor: "berry" }
  ];

  const calls = [];
  const compileCell = async ({ cell, skuFacts, swatchRules }) => {
    calls.push({ cell, skuFacts, swatchRules });
    return { compiledFor: cell.cellId };
  };

  const result = await orchestrateMultishade({ shades: FAMILY, compileCell });
  assert.equal(result.results.length, 12, "12 cells become 12 results");
  assert.equal(result.failures.length, 0, "No failures on the happy path");
  assert.equal(calls.length, 12, "compileCell is called once per cell");
  assert.equal(result.summary.totalCells, 12, "The summary reports the cell count");
  assert.equal(result.degradations.length, 0, "A clean run reports no degradations");

  const heroRosette = calls.find((c) => c.cell.slotType === "hero" && c.cell.shadeNames[0] === "豆沙玫瑰");
  assert.equal(heroRosette.skuFacts.length, 1, "A per_shade cell gets one skuFact");
  assert.equal(heroRosette.skuFacts[0].skuId, "豆沙玫瑰", "The per_shade cell gets its own shade");
  assert.deepEqual(heroRosette.swatchRules, {}, "A shade with no rule gets an empty rule table");

  const heroTwo = calls.find((c) => c.cell.slotType === "hero" && c.cell.shadeNames[0] === "#02");
  assert.deepEqual(heroTwo.swatchRules, { "#02": "干后浅两度" }, "A per_shade cell carries its own swatch rule");

  const comparison = calls.find((c) => c.cell.slotType === "comparison");
  assert.equal(comparison.cell.mode, "combined", "comparison is a combined cell");
  assert.equal(comparison.skuFacts.length, 3, "A combined cell gets all three skuFacts");
  assert.deepEqual(comparison.swatchRules, { "#02": "干后浅两度" }, "The combined cell carries only the shades that declared a rule");

  // --- one bad cell does not kill the run -----------------------------------------------------
  const degraded = await orchestrateMultishade({
    shades: FAMILY,
    compileCell: async ({ cell }) => {
      if (cell.cellId === "hero:#02") throw new Error("boom");
      return { compiledFor: cell.cellId };
    }
  });
  assert.equal(degraded.results.length, 11, "The other eleven cells still compile");
  assert.equal(degraded.failures.length, 1, "The failed cell is recorded");
  assert.equal(degraded.failures[0].cellId, "hero:#02", "The failure names its cell");
  assert.equal(degraded.failures[0].error.message, "boom", "The failure keeps the reason");

  // --- a missing compiler degrades, not throws ------------------------------------------------
  const noCompiler = await orchestrateMultishade({ shades: FAMILY });
  assert.deepEqual(noCompiler.results, [], "No compiler → no results");
  assert.deepEqual(noCompiler.failures, [], "No compiler → no failures either");
  assert.ok(noCompiler.degradations.some((entry) => entry.code === "COMPILE_CELL_MISSING"), "The missing compiler is reported");

  console.log(JSON.stringify({ ok: true, cases: 17, cells: result.summary.totalCells }, null, 2));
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
