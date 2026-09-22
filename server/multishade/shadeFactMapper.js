/**
 * Shade fact mapper — the bridge between the multishade shade family and the single-shade fact model.
 *
 * The single-shade pipeline already models "one product, several sellable shades" as a `skuFacts`
 * array: one entry per SKU, each carrying its own `color`. Single-shade is just the N=1 case. So a
 * multishade shade family maps onto that existing shape 1:1 — the compiler is not taught a new fact
 * type, and it keeps using the "reproduce the colour of this SKU" machinery it already has.
 *
 * One field is deliberately kept out of the skuFact: `swatchRule`. It is a per-shade *instruction*
 * ("dries two shades lighter, same hue") telling the model how the applied colour differs from the
 * formula colour, so it must flow into the prompt as direction — not as `specification`, which the
 * existing normalizer treats as locked on-pack text the image should reproduce. Mapping it there would
 * ask the model to render the rule as visible wording.
 *
 * Self-contained: requires only the sibling shadeFamilyFacts module, nothing from single-shade.
 */

const { normalizeShadeFamily } = require("./shadeFamilyFacts");

/**
 * One shade → one skuFact. shadeName is unique by construction, so it is the stable primary key
 * (skuId); the user's sku, when present, becomes skuCode.
 */
function shadeToSkuFact(shade) {
  return {
    skuId: shade.shadeName,
    skuCode: shade.sku || shade.shadeName,
    label: shade.shadeName,
    color: shade.shadeColor,
    specification: "",
    facts: { claims: [] }
  };
}

/**
 * Map a shade family onto the single-shade `skuFacts` shape, and pull the per-shade swatch rules out
 * into their own table for the compiler to inject as direction.
 *
 * @returns `{ ok: true, skuFacts, swatchRules, shades }` or `{ ok: false, error }`.
 */
function shadeFamilyToSkuFacts(input) {
  const family = normalizeShadeFamily(input);
  const swatchRules = {};
  family.shades.forEach((shade) => {
    if (shade.swatchRule) swatchRules[shade.shadeName] = shade.swatchRule;
  });
  return {
    ok: true,
    skuFacts: family.shades.map(shadeToSkuFact),
    swatchRules,
    shades: family.shades,
    degradations: family.degradations
  };
}

/**
 * Pick the skuFacts that belong to a set of shade names — the per_shade cell takes one, the combined
 * cell takes all. Matches on skuId, which equals shadeName.
 */
function selectSkuFacts(skuFacts, shadeNames) {
  const wanted = new Set(shadeNames);
  return (skuFacts || []).filter((fact) => wanted.has(fact.skuId));
}

module.exports = {
  selectSkuFacts,
  shadeFamilyToSkuFacts,
  shadeToSkuFact
};
