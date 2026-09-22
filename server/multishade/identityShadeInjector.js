/**
 * Identity shade injector — puts a user-declared shade into a ProductIdentityIR (坎二).
 *
 * The only path a shade reaches the final image prompt is `identityLines`, which renders
 * `components[].color` and `colorRegions[].value`. In single-shade that colour is measured from the
 * reference photo and backed by `evidence`. In multishade the shade is user-declared and the photo may
 * show only one shade, so the colour of the *shade-carrying* component (the bullet/膏体/粉体) must be
 * rewritten per shade while the packaging (管身/包材) keeps its measured colour.
 *
 * Which component is the shade carrier is inferred by category (Gelly's call: program-default, user
 * overridable), not hard-wired. When no carrier is recognised the injector degrades — it appends a
 * `colorRegions` entry declaring the shade — instead of refusing.
 *
 * Self-contained: pure, no single-shade module required. It never throws.
 */

const CATEGORY_SHADE_HINTS = Object.freeze({
  "唇釉": ["膏", "料", "芯", "液"],
  "口红": ["膏", "料", "芯"],
  "唇彩": ["膏", "料", "芯", "液"],
  "染唇液": ["膏", "料", "芯", "液"],
  "唇油": ["膏", "料", "芯", "液", "油"],
  "粉底": ["膏", "料", "粉", "芯"],
  "粉饼": ["粉", "料", "芯"],
  "遮瑕": ["膏", "料", "粉"],
  "眼影": ["粉", "料", "芯"],
  "腮红": ["粉", "料", "芯"],
  "指甲油": ["液", "料", "芯"],
  "睫毛膏": ["膏", "料", "芯"]
});

const DEFAULT_SHADE_HINTS = Object.freeze(["膏", "料", "芯", "粉", "液"]);

const DEGRADATION_CODES = Object.freeze({
  SHADE_COMPONENT_NOT_FOUND: "SHADE_COMPONENT_NOT_FOUND"
});

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

/**
 * Decide whether a component is the shade carrier for the given category.
 */
function isShadeComponent(component, category) {
  const hints = CATEGORY_SHADE_HINTS[String(category || "").trim()] || DEFAULT_SHADE_HINTS;
  const name = `${component?.name || ""} ${component?.type || ""}`;
  return hints.some((hint) => name.includes(hint));
}

/**
 * Inject a shade into an identity, returning a new identity (the input is not mutated).
 *
 * @param {object} input `{ identity, shade, category }`. `shade` is one normalized shade entry
 *   `{ shadeName, shadeColor, sku, swatchRule }`.
 * @returns `{ identity, degradations, replacedShadeComponents }`.
 */
function injectShadeIntoIdentity(input = {}) {
  const degradations = [];
  const identity = input.identity && typeof input.identity === "object" ? input.identity : {};
  const shade = input.shade && typeof input.shade === "object" ? input.shade : {};
  const shadeLabel = String(shade.shadeName || "色号").trim();
  const shadeColor = String(shade.shadeColor || shadeLabel).trim();
  const next = clone(identity);
  next.components = Array.isArray(next.components) ? next.components : [];

  let replaced = 0;
  for (const component of next.components) {
    if (isShadeComponent(component, input.category)) {
      component.color = shadeColor;
      replaced += 1;
    }
  }

  if (replaced === 0) {
    next.colorRegions = Array.isArray(next.colorRegions) ? next.colorRegions : [];
    next.colorRegions.push({
      anchorId: `shade_${shadeLabel}`,
      value: shadeColor,
      evidence: []
    });
    degradations.push({
      code: DEGRADATION_CODES.SHADE_COMPONENT_NOT_FOUND,
      message: `未识别出色号组件，已新增 colorRegion 声明色号「${shadeLabel}」`,
      details: { shadeName: shadeLabel, category: input.category || null }
    });
  }

  return { identity: next, degradations, replacedShadeComponents: replaced };
}

module.exports = {
  CATEGORY_SHADE_HINTS,
  DEFAULT_SHADE_HINTS,
  DEGRADATION_CODES,
  injectShadeIntoIdentity,
  isShadeComponent
};
