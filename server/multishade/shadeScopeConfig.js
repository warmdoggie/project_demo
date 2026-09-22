/**
 * L2 — per-slot shade scope config (multishade mode).
 *
 * In single-shade every slot shows the one shade. In multishade the user decides, per slot, which
 * shades appear. This module owns that decision's shape and defaults. Self-contained on purpose.
 *
 * Two things are deliberately *not* constrained here, per Gelly's standing rule ("不要设置可选项几个
 * 这种，让模型自己发挥"):
 * - The combined-slot layout is free text, not a closed enum. If the user writes none, the model
 *   decides how to arrange N shades; if the user writes a preference, it is a hint, not a wall.
 * - An unknown mode degrades to the slot's default instead of failing the run.
 */

const SUITE_SLOT_IDS = Object.freeze([
  "hero",
  "core_selling_point",
  "usage_scene",
  "product_detail",
  "comparison",
  "dimensions"
]);

/** How one slot relates to the shade family. The only closed set here — it is functional, not creative. */
const SHADE_SCOPE_MODES = Object.freeze(["per_shade", "combined"]);

const DEGRADATION_CODES = Object.freeze({
  MODE_INVALID: "SHADE_SCOPE_MODE_INVALID"
});

/**
 * Defaults adopted on Gelly's word (2026-09-22): the three storytelling slots are per-shade, the three
 * informational slots are combined. Combined slots carry no default layout — the model arranges them.
 */
const DEFAULT_SHADE_SCOPE = Object.freeze({
  hero: Object.freeze({ mode: "per_shade" }),
  core_selling_point: Object.freeze({ mode: "per_shade" }),
  usage_scene: Object.freeze({ mode: "per_shade" }),
  product_detail: Object.freeze({ mode: "combined" }),
  comparison: Object.freeze({ mode: "combined" }),
  dimensions: Object.freeze({ mode: "combined" })
});

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Resolve one slot's shade scope, degrading instead of refusing. `degradations` collects what changed
 * so the caller can report it.
 */
function resolveSlotShadeScope(slotType, userOverride, degradations) {
  const base = DEFAULT_SHADE_SCOPE[slotType] || { mode: "per_shade" };
  const override = userOverride && typeof userOverride === "object" ? userOverride : {};
  const mode = SHADE_SCOPE_MODES.includes(override.mode) ? override.mode : base.mode;
  if (override.mode && !SHADE_SCOPE_MODES.includes(override.mode)) {
    degradations.push({ code: DEGRADATION_CODES.MODE_INVALID, message: "图位「" + slotType + "」的色号范围「" + text(override.mode) + "」无效，已回退为「" + mode + "」", details: { slotType, mode: text(override.mode), fallback: mode } });
  }
  const resolved = { mode };
  const layout = text(override.layout);
  if (mode === "combined" && layout) resolved.layout = layout;
  const shades = Array.isArray(override.shades) && override.shades.length ? override.shades.map(text).filter(Boolean) : null;
  if (shades && shades.length) resolved.shades = shades;
  return resolved;
}

/**
 * Resolve every slot, applying defaults where the user left a slot unconfigured.
 * Returns `{ scopes, degradations }`.
 */
function resolveShadeScopeSuite(userConfig = {}) {
  const scopes = {};
  const degradations = [];
  SUITE_SLOT_IDS.forEach((slotType) => {
    scopes[slotType] = resolveSlotShadeScope(slotType, userConfig && userConfig[slotType], degradations);
  });
  return { scopes, degradations };
}

module.exports = {
  DEFAULT_SHADE_SCOPE,
  DEGRADATION_CODES,
  SHADE_SCOPE_MODES,
  SUITE_SLOT_IDS,
  resolveShadeScopeSuite,
  resolveSlotShadeScope
};
