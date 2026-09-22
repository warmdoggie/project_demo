/**
 * L0 — shade family fact (multishade mode).
 *
 * The single-shade pipeline treats the shade as one frozen scalar fact. Multishade promotes it to a
 * list: one product line, N sellable shades, every shade the user declared is a fact the compiler must
 * reproduce, never invent.
 *
 * Hard rule inherited from the single-shade rebuild (Gelly's standing constraint): **never refuse, never
 * let one edge break the run.** The old pipeline turned ambiguity into 409s and died at the first edge.
 * So this module never throws and never returns an error for a bad shade — it *degrades*: a missing
 * name gets generated, a missing colour is left for the model to infer from the reference, a duplicate
 * name gets a suffix. Every degradation is reported in `degradations` so the caller can tell the user
 * "what you typed became what", instead of a wall.
 *
 * Self-contained: no single-shade module is required, so the multishade directory deletes as one unit.
 */

const SHADE_ENTRY_KEYS = Object.freeze(["shadeName", "shadeColor", "sku", "swatchRule"]);

const DEGRADATION_CODES = Object.freeze({
  EMPTY: "SHADE_FAMILY_EMPTY",
  ENTRY_SKIPPED: "SHADE_ENTRY_SKIPPED",
  NAME_GENERATED: "SHADE_NAME_GENERATED",
  COLOR_MISSING: "SHADE_COLOR_MISSING",
  NAME_DEDUPED: "SHADE_NAME_DEDUPED"
});

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Normalize one shade entry, degrading instead of refusing. Returns null only for an entry that is not
 * an object at all (it is skipped and reported); otherwise returns a usable shade.
 */
function normalizeShadeEntry(raw, index, degradations) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    degradations.push({ code: DEGRADATION_CODES.ENTRY_SKIPPED, message: "第 " + (index + 1) + " 个色号不是有效对象，已跳过", details: { index } });
    return null;
  }
  let shadeName = text(raw.shadeName);
  if (!shadeName) {
    shadeName = "色号" + (index + 1);
    degradations.push({ code: DEGRADATION_CODES.NAME_GENERATED, message: "第 " + (index + 1) + " 个色号缺少名称，已自动命名为「" + shadeName + "」", details: { index, shadeName } });
  }
  const shadeColor = text(raw.shadeColor);
  if (!shadeColor) {
    degradations.push({ code: DEGRADATION_CODES.COLOR_MISSING, message: "色号「" + shadeName + "」缺少色值，生成时将从参考图推断", details: { shadeName } });
  }
  const value = { shadeName, shadeColor };
  if (text(raw.sku)) value.sku = text(raw.sku);
  if (text(raw.swatchRule)) value.swatchRule = text(raw.swatchRule);
  return value;
}

/**
 * Normalize the whole shade family. Never throws, never returns an error shape: an empty or non-array
 * input yields `shades: []` plus a degradation, and the caller decides (degrade to single-shade).
 *
 * A shade name is kept unique by suffixing duplicates, because it is the storage/archive key — two
 * shades with one name would silently overwrite each other, the self-overwrite defect this project has
 * hit four times. Suffixing keeps every shade while keeping the key collision-free.
 */
function normalizeShadeFamily(input) {
  const degradations = [];
  if (!Array.isArray(input) || input.length === 0) {
    return {
      ok: true,
      shades: [],
      degradations: [{ code: DEGRADATION_CODES.EMPTY, message: "未提供色号，将降级为单色号模式", details: {} }]
    };
  }
  const shades = [];
  const used = new Map();
  for (let index = 0; index < input.length; index += 1) {
    const entry = normalizeShadeEntry(input[index], index, degradations);
    if (!entry) continue;
    const baseName = entry.shadeName;
    const seen = used.get(baseName) || 0;
    if (seen > 0) {
      const deduped = baseName + " (" + (seen + 1) + ")";
      degradations.push({ code: DEGRADATION_CODES.NAME_DEDUPED, message: "色号名「" + baseName + "」重复，已重命名为「" + deduped + "」", details: { shadeName: baseName, renamedTo: deduped } });
      entry.shadeName = deduped;
    }
    used.set(baseName, seen + 1);
    shades.push(entry);
  }
  return { ok: true, shades, degradations };
}

/**
 * Produce the L0 fact the compiler injects. Returns null when there are no shades after normalization —
 * the honest "no multishade data" signal the caller uses to fall back to single-shade, not an error.
 */
function shadeFamilyFactFromInput(input) {
  const result = normalizeShadeFamily(input);
  if (!result.shades.length) return null;
  return {
    type: "shade_family",
    shades: result.shades,
    count: result.shades.length,
    lockLevel: "exact",
    source: "user_declared",
    degradations: result.degradations
  };
}

module.exports = {
  DEGRADATION_CODES,
  SHADE_ENTRY_KEYS,
  normalizeShadeEntry,
  normalizeShadeFamily,
  shadeFamilyFactFromInput
};
