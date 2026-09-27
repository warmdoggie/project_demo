/**
 * Multishade item compiler — turns expanded cells into compiled prompt items.
 *
 * This is the compile-side heart of multishade `compilePlanItems`: it fans the single-shot slot plan
 * out to the matrix (via the expander), compiles each cell with an injected compiler, and assembles the
 * item envelope — slotInstanceId = cell id (anti-overwrite), pipelineVersion = identity_creative_v1
 * (the generated image path stays the single-shade one; the shade only differs inside the identity).
 *
 * The compiler is injected (`compileCell`) for the same reasons as the orchestrator: isolation and
 * testability. It never throws — a failed cell is recorded and the rest proceed.
 */

const { expandPlannedSuite } = require("./multishadePlanExpander");

/**
 * @param {object} input `{ plannedSuite, shades, shadeScope, identity, category, compileCell, versions }`.
 *   `compileCell({ cell, creativeItem, injectedIdentity, injectedIdentities })` returns the compiled
 *   prompt package for one cell.
 * @returns `{ items, degradations, summary }`.
 */
async function compileMultishadeItems(input = {}) {
  const expanded = expandPlannedSuite({
    plannedSuite: input.plannedSuite,
    shades: input.shades,
    shadeScope: input.shadeScope,
    identity: input.identity,
    category: input.category
  });
  const degradations = [...expanded.degradations];

  if (typeof input.compileCell !== "function") {
    degradations.push({ code: "COMPILE_CELL_MISSING", message: "缺少编译函数，已跳过所有图位", details: {} });
    return { items: [], degradations, summary: expanded.summary };
  }

  const items = [];
  for (const entry of expanded.cells) {
    try {
      const compiled = await input.compileCell(entry);
      items.push({
        pipelineVersion: "identity_creative_v1",
        slotType: entry.cell.slotType,
        slotInstanceId: entry.cell.cellId,
        shadeNames: entry.cell.shadeNames,
        shadeScope: entry.mode,
        ...compiled
      });
    } catch (error) {
      degradations.push({ code: "CELL_COMPILE_FAILED", message: error?.message || "格子编译失败", details: { cellId: entry.cell.cellId } });
    }
  }

  return { items, degradations, summary: expanded.summary };
}

module.exports = { compileMultishadeItems };
