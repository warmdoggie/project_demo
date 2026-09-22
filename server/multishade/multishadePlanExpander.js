/**
 * Multishade plan expander — fans the single-shot planning result out into the (slot × shade) matrix.
 *
 * Single-shade plans six creative items (one per slot) and compiles them once. Multishade keeps that:
 * concept + layout are planned once and shared. This module copies each slot's creative item into every
 * cell that names that slot, rebinds the item's slotInstanceId to the cell id (anti-overwrite), and
 * injects the cell's shade into the identity — per_shade injects one, combined injects all.
 *
 * The heavy single-shade planning (planIdentityCreativeSuite) stays untouched; this is the pure,
 * testable bridge between its six items and the matrix cells. It never throws.
 */

const { buildGenerationMatrix } = require("./matrixBuilder");
const { injectShadeIntoIdentity } = require("./identityShadeInjector");

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

/** Copy a creative item for a cell and rebind its slotInstanceId (both top-level and inside the assignment). */
function bindTemplate(template, cell) {
  const item = clone(template);
  item.slotInstanceId = cell.cellId;
  if (item.diversityAssignment && typeof item.diversityAssignment === "object") {
    item.diversityAssignment = { ...item.diversityAssignment, slotInstanceId: cell.cellId };
  }
  return item;
}

/**
 * @param {object} input `{ plannedSuite, shades, shadeScope, identity, category }`.
 *   `plannedSuite.items` is the single-shot slot plan (one per slot type).
 * @returns `{ cells, degradations, summary }`. Each cell is `{ cell, creativeItem, mode, shade?,
 *   injectedIdentity? , injectedIdentities? }`.
 */
function expandPlannedSuite(input = {}) {
  const matrix = buildGenerationMatrix({ shades: input.shades, shadeScope: input.shadeScope });
  const degradations = [...matrix.degradations];
  const identity = input.identity && typeof input.identity === "object" ? input.identity : {};
  const plannedItems = Array.isArray(input.plannedSuite?.items) ? input.plannedSuite.items : [];
  const creativeBySlotType = new Map(plannedItems.map((item) => [item.slotType, item]));

  const cells = [];
  for (const cell of matrix.cells) {
    const template = creativeBySlotType.get(cell.slotType);
    if (!template) {
      degradations.push({ code: "SLOT_TEMPLATE_MISSING", message: "图位「" + cell.slotType + "」没有规划产物，已跳过", details: { slotType: cell.slotType } });
      continue;
    }
    if (cell.mode === "combined") {
      const injectedIdentities = cell.shades.map((shade) => injectShadeIntoIdentity({ identity, shade, category: input.category }).identity);
      cells.push({ cell, creativeItem: bindTemplate(template, cell), injectedIdentities, mode: "combined" });
    } else {
      const shade = cell.shades[0];
      const injected = injectShadeIntoIdentity({ identity, shade, category: input.category });
      degradations.push(...injected.degradations);
      cells.push({ cell, creativeItem: bindTemplate(template, cell), injectedIdentity: injected.identity, shade, mode: "per_shade" });
    }
  }

  return { cells, degradations, summary: matrix.summary };
}

module.exports = { bindTemplate, expandPlannedSuite };
