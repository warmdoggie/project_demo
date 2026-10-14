const assert = require("node:assert/strict");
const sharp = require("sharp");

const {
  BACKGROUND_TOLERANCE,
  MIN_PRODUCT_COVERAGE,
  assessColourConfidence,
  buildProductColorProfile,
  describeColour,
  productColourFactFromProfile
} = require("../visualOntology/productColorProfile");
const { compileSuitePrompts } = require("../visualOntology/promptSegmentCompiler");
const { buildSlotRoleCards } = require("../visualOntology/slotRoleCards");
const { PLATFORM_REQUIRED_NEGATIVES, createSuiteStyleContract } = require("../visualOntology/suiteStyleContract");

/**
 * Product colour profile — the guard matters more than the extraction.
 *
 * The first version of the module returned the dominant colours of whatever it was handed, which
 * quietly assumed that every product photo is a well-lit SKU shot with the product filling the frame.
 * Gelly's objection on 2026-09-14 was exactly that: users also send lifestyle shots and plain photos,
 * so the system must not assume the informative kind. A colour read off a backdrop or a highlight, and
 * then written into the prompt as a fact, is worse than no colour at all.
 *
 * So these cases are mostly about **refusing to answer**: a synthetic scene photo where the product is
 * small, and a near-monochrome photo where the product is the same tone as its backdrop, must both come
 * back `low` and must both produce **no fact**.
 *
 * Synthetic images are used rather than the real reference photo so the expectations are exact and the
 * suite does not depend on a file outside the repository.
 */

function solid(width, height, background) {
  return sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();
}

async function withInset(scene, inset, { top, left }) {
  return sharp(scene).composite([{ input: inset, top, left }]).png().toBuffer();
}

const ROSE = { r: 170, g: 90, b: 105 };
const BLACK = { r: 10, g: 10, b: 12 };
const GREY_SCENE = { r: 150, g: 148, b: 145 };
const WHITE = { r: 240, g: 240, b: 242 };

async function main() {
  // --- describeColour -------------------------------------------------------------------------
  assert.equal(describeColour([170, 90, 105]), "rose", "A desaturated 350° tone is a rose, not a red");
  assert.equal(describeColour([199, 115, 125]), "rose", "The same family must not change name across the arc");
  assert.equal(describeColour([230, 30, 30]), "red", "A saturated 350° tone is a red");
  assert.equal(describeColour([61, 26, 59]), "near-black berry", "A very dark colour keeps its depth word");
  assert.equal(describeColour([232, 117, 26]), "orange", "Pumpkin orange reads as orange");
  assert.equal(describeColour([242, 237, 228]), "warm off-white", "A very light warm tone is named by temperature, not hue");
  // The assertion here was written the other way round first and the code was right: [235,235,240] carries
  // a slight blue cast, so "cool off-white" is a better answer than a plain "off-white". Naming by
  // temperature is the point of that branch, so the test pins the temperature, not the neutrality.
  assert.equal(describeColour([235, 235, 240]), "cool off-white", "A very light cool tone is named by temperature");
  assert.equal(describeColour([240, 240, 240]), "near-white", "A pure neutral very light tone is near-white, not off-white");
  assert.equal(describeColour([245, 240, 240]), "off-white", "A barely tinted light tone gets the plain off-white");
  assert.equal(describeColour([45, 45, 45]), "near-black", "Dark neutral is near-black, not a hue");

  // --- a clean product shot: readable ---------------------------------------------------------
  const clean = await withInset(
    await solid(600, 600, BLACK),
    await solid(300, 500, ROSE),
    { top: 50, left: 150 }
  );
  const cleanProfile = await buildProductColorProfile({ buffer: clean });
  assert.equal(cleanProfile.confidence.level, "high", "A product filling its own frame is readable");
  assert.equal(cleanProfile.colours[0].name, "rose", "The product colour is the top cluster");
  assert.equal(cleanProfile.confidence.signals.productCoverage > 0.15, true,
    "Coverage is reported so a caller can see why the verdict was reached");
  const cleanFact = productColourFactFromProfile(cleanProfile);
  assert.equal(cleanFact.type, "product_colour", "A readable profile produces a product_colour fact");
  assert.equal(cleanFact.lockLevel, "exact", "The colour is an exact fact, not a preference");
  assert.equal(cleanFact.confidence, "high", "The fact carries the confidence it was derived at");
  assert.match(cleanFact.value, /as photographed/, "The fact attributes the colour to the photo");
  assert.match(cleanFact.value, new RegExp(cleanProfile.colours[0].hex), "The fact carries the measured hex");

  // --- a scene photo: the product is too small to speak for -----------------------------------
  const scene = await withInset(
    await solid(1000, 1000, GREY_SCENE),
    await solid(120, 120, ROSE),
    { top: 440, left: 440 }
  );
  const sceneProfile = await buildProductColorProfile({ buffer: scene });
  assert.equal(sceneProfile.confidence.level, "low", "A product at a few percent of the frame is not readable");
  assert.equal(sceneProfile.confidence.reasons.length > 0, true, "A low verdict must say why");
  assert.match(sceneProfile.confidence.reasons.join(" "), /占画面|场景/, "The reason names the coverage problem");
  assert.equal(productColourFactFromProfile(sceneProfile), null,
    "An unreadable photo must produce no fact — asking the user beats asserting a guess");

  // --- a near-monochrome product: nothing left after the backdrop is removed -------------------
  const flat = await withInset(
    await solid(600, 600, WHITE),
    await solid(300, 400, { r: 236, g: 236, b: 240 }),
    { top: 100, left: 150 }
  );
  const flatProfile = await buildProductColorProfile({ buffer: flat });
  assert.equal(flatProfile.confidence.level, "low", "A product the same tone as its backdrop is not readable");
  assert.equal(productColourFactFromProfile(flatProfile), null, "A silver/white product yields no colour fact");
  assert.equal(flatProfile.confidence.signals.backdropSeparation !== undefined, true,
    "Signals are present even on the early-return path");

  // --- the backdrop is estimated, not assumed -------------------------------------------------
  const framed = await withInset(
    await solid(600, 600, GREY_SCENE),
    await solid(300, 400, ROSE),
    { top: 100, left: 150 }
  );
  const framedProfile = await buildProductColorProfile({ buffer: framed });
  const backdropGap = Math.abs(framedProfile.background.rgb[0] - GREY_SCENE.r) + Math.abs(framedProfile.background.rgb[1] - GREY_SCENE.g);
  assert.equal(backdropGap < 30, true, "The border ring recovers the real backdrop colour");
  assert.equal(framedProfile.coverage.backdropDiscarded > 0, true, "Backdrop pixels are counted and discarded");

  // --- no colours at all ----------------------------------------------------------------------
  const empty = assessColourConfidence({
    colours: [],
    background: null,
    coverage: { sampled: 1000, backdropDiscarded: 0, productConsidered: 1000 }
  });
  assert.equal(empty.level, "low", "No clusters is a low verdict, not a crash");
  assert.equal(empty.signals.saturation, null, "The empty path still returns the signals shape");

  // --- the compiled prompt must carry the reference authority ---------------------------------
  //
  // This is the defect the whole change exists for: the compiler used to pass the product photo to the
  // image model and never mention it, while spending 95% of the prompt on style. The reference has to
  // outrank the model's idea of what the product looks like, in the prompt itself.
  const contract = createSuiteStyleContract({
    contractVersion: "suite-style-contract-v2",
    targetMarket: "north_america",
    copyLanguage: "en",
    userStyleBrief: "test",
    palette: { roles: { primary: "a", secondary: "b", neutral: "c", accent: "d" }, brightness: "e" },
    lighting: { keyLight: "a", fillLight: "b", shadowStyle: "c", contrast: "d" },
    materialRendering: ["m"],
    typography: { voice: "v", scaleRatio: "s", alignment: "a" },
    graphicLanguage: "g",
    backgroundFamily: { description: "d", members: ["1", "2", "3"] },
    density: "d",
    mood: ["m1", "m2"],
    negatives: ["n"],
    fingerprint: "0123456789abcdef"
  });
  const cards = buildSlotRoleCards({});
  const plans = Object.entries(cards).map(([slotId, card]) => ({
    slotId,
    job: card.job,
    rationale: `why ${slotId}`,
    locked: [],
    expressions: {
      layoutGrammar: `layout ${slotId}`,
      productPlacement: "placement",
      productBase: `base ${slotId}`,
      props: [],
      graphicTreatment: `graphic ${slotId}`,
      themeExpression: `theme treatment ${slotId}`
    },
    variations: []
  }));
  const compiled = compileSuitePrompts({
    cards,
    plans,
    contract,
    productFacts: { identityLocks: ["brand_name"], facts: [cleanFact] },
    platformNegatives: [...PLATFORM_REQUIRED_NEGATIVES]
  });
  assert.equal(compiled.prompts.length, 6, "Six prompts compile");
  compiled.prompts.forEach((prompt) => {
    assert.match(prompt.imagePrompt, /attached product photo is the single source of truth/i,
      `${prompt.slotId} must state that the photo outranks the model's idea of the product`);
    assert.match(prompt.imagePrompt, new RegExp(cleanProfile.colours[0].hex),
      `${prompt.slotId} must carry the measured product colour`);
    assert.match(prompt.imagePrompt, /do not redesign, recolour, restyle or substitute/i,
      `${prompt.slotId} must forbid restyling the product`);
  });
  const withoutFacts = compileSuitePrompts({
    cards, plans, contract, platformNegatives: [...PLATFORM_REQUIRED_NEGATIVES]
  });
  assert.equal(/attached product photo is the single source of truth/i.test(withoutFacts.prompts[0].imagePrompt), false,
    "A suite with no product facts does not claim a reference it was not given");

  console.log(JSON.stringify({
    ok: true,
    cases: 25,
    BACKGROUND_TOLERANCE,
    MIN_PRODUCT_COVERAGE,
    profileConfidence: cleanProfile.confidence.level
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
