/**
 * Multishade orchestrator — turns the generation matrix into one compile per cell.
 *
 * Single-shade calls the concept planner once and gets six items. Multishade calls the compiler once
 * per (slot, shade-set) cell, handing each cell the right slice of the shade family: a per_shade cell
 * gets its one skuFact, a combined cell gets all of them, and each cell gets its own swatch rules.
 *
 * The compiler is injected (`compileCell`), not imported — for isolation (this file never learns how
 * the single-shade compiler works) and testability (a mock pins the orchestration without an LLM call).
 *
 * Never refuses: a cell that throws is recorded in `failures` and the loop continues, so one bad cell
 * cannot kill the whole run. A missing compiler degrades to "skip every cell" and reports it.
 */

const { buildGenerationMatrix } = require("./matrixBuilder");
const { shadeFamilyToSkuFacts, selectSkuFacts } = require("./shadeFactMapper");

/**
 * Run one `compileCell` per matrix cell, in cell order.
 *
 * @param {object} input `{ shades, shadeScope, compileCell }`. `compileCell({ cell, skuFacts, swatchRules })`
 *   returns a compiled item (or a promise of one) for that cell.
 * @returns `{ results, failures, degradations, summary }`. `results` holds successes, `failures` holds
 *   cells whose compiler threw, `degradations` carries everything adjusted along the way.
 */
async function orchestrateMultishade(input = {}) {
  const matrix = buildGenerationMatrix({ shades: input.shades, shadeScope: input.shadeScope });
  const mapped = shadeFamilyToSkuFacts(input.shades);
  const degradations = [...matrix.degradations, ...mapped.degradations];

  if (typeof input.compileCell !== "function") {
    degradations.push({ code: "COMPILE_CELL_MISSING", message: "缺少编译函数，已跳过所有图位", details: {} });
    return { results: [], failures: [], degradations, summary: matrix.summary };
  }

  const results = [];
  const failures = [];
  for (const cell of matrix.cells) {
    const swatchRules = {};
    cell.shadeNames.forEach((name) => {
      if (mapped.swatchRules[name]) swatchRules[name] = mapped.swatchRules[name];
    });
    try {
      const compiled = await input.compileCell({
        cell,
        skuFacts: selectSkuFacts(mapped.skuFacts, cell.shadeNames),
        swatchRules
      });
      results.push({ cellId: cell.cellId, cell, compiled });
    } catch (error) {
      failures.push({ cellId: cell.cellId, cell, error: { message: error?.message || "格子编译失败" } });
    }
  }
  return { results, failures, degradations, summary: matrix.summary };
}

module.exports = { orchestrateMultishade };
