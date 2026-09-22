/**
 * Matrix builder — the one piece of multishade logic single-shade has no equivalent for.
 *
 * Single-shade compiles six items, one per slot. Multishade compiles one item per (slot, shade-set)
 * cell. This module turns the shade family + per-slot shade scope into that cell list.
 *
 * Every cell carries a stable `cellId` — the storage/archive key. Stability is correctness: the same
 * slot and shades must always map to the same id, and different shade-sets must never collide. This is
 * the guard against the self-overwrite defect this project has hit four times.
 *
 * Like the rest of multishade, this never refuses: an unknown shade in a slot's subset is dropped and
 * reported, a subset that ends up empty falls back to "all shades", and an empty family yields no cells
 * (the caller degrades to single-shade). Self-contained — requires only the sibling pure modules.
 */

const { normalizeShadeFamily } = require("./shadeFamilyFacts");
const { resolveShadeScopeSuite, SUITE_SLOT_IDS } = require("./shadeScopeConfig");

const DEGRADATION_CODES = Object.freeze({
  SHADE_UNKNOWN: "SHADE_UNKNOWN",
  SUBSET_EMPTY: "SHADE_SUBSET_EMPTY"
});

/** Sort a list of names so a shade-set maps to one canonical id regardless of input order. */
function canonicalShadeNames(names) {
  return [...names].sort((a, b) => a.localeCompare(b));
}

/**
 * Build the generation matrix.
 *
 * @param {object} input `{ shades, shadeScope }` — the raw user shade family and per-slot config.
 * @returns `{ cells, summary, degradations }`; an empty family yields `cells: []`.
 */
function buildGenerationMatrix(input = {}) {
  const degradations = [];
  const family = normalizeShadeFamily(input.shades);
  degradations.push(...family.degradations);
  const scopeResult = resolveShadeScopeSuite(input.shadeScope);
  degradations.push(...scopeResult.degradations);
  const scopes = scopeResult.scopes;

  const shades = family.shades;
  const shadeByName = new Map(shades.map((shade) => [shade.shadeName, shade]));

  const cells = [];
  if (shades.length) {
    for (const slotType of SUITE_SLOT_IDS) {
      const scope = scopes[slotType];
      let names = scope.shades || shades.map((shade) => shade.shadeName);
      if (scope.shades) {
        const known = names.filter((name) => shadeByName.has(name));
        const unknown = names.filter((name) => !shadeByName.has(name));
        unknown.forEach((name) => {
          degradations.push({ code: DEGRADATION_CODES.SHADE_UNKNOWN, message: "图位「" + slotType + "」引用了不存在的色号「" + name + "」，已忽略", details: { slotType, shadeName: name } });
        });
        if (!known.length) {
          names = shades.map((shade) => shade.shadeName);
          degradations.push({ code: DEGRADATION_CODES.SUBSET_EMPTY, message: "图位「" + slotType + "」指定的色号全部无效，已回退为全部色号", details: { slotType } });
        } else {
          names = known;
        }
      }
      if (scope.mode === "combined") {
        const ordered = names.map((name) => shadeByName.get(name)).filter(Boolean);
        const cell = {
          cellId: `${slotType}:${canonicalShadeNames(names).join("+")}`,
          slotType,
          mode: "combined",
          shadeNames: names,
          shades: ordered
        };
        if (scope.layout) cell.layout = scope.layout;
        cells.push(cell);
      } else {
        for (const name of names) {
          cells.push({
            cellId: `${slotType}:${name}`,
            slotType,
            mode: "per_shade",
            shadeNames: [name],
            shades: [shadeByName.get(name)]
          });
        }
      }
    }
  }

  const perShadeCount = cells.filter((cell) => cell.mode === "per_shade").length;
  const combinedCount = cells.length - perShadeCount;
  const summary = {
    totalCells: cells.length,
    perShadeCells: perShadeCount,
    combinedCells: combinedCount,
    shadeCount: shades.length,
    slotCount: SUITE_SLOT_IDS.length,
    cellIds: cells.map((cell) => cell.cellId)
  };
  return { cells, summary, degradations };
}

module.exports = {
  DEGRADATION_CODES,
  buildGenerationMatrix,
  canonicalShadeNames
};
