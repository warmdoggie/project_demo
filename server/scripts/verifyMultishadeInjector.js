const assert = require("node:assert/strict");

const {
  DEFAULT_SHADE_HINTS,
  DEGRADATION_CODES,
  injectShadeIntoIdentity,
  isShadeComponent
} = require("../multishade/identityShadeInjector");

/**
 * Identity shade injector — the 坎二 seam, degrade-not-refuse.
 *
 * The shade reaches the prompt only through components[].color / colorRegions[].value. These cases pin
 * that a declared shade rewrites only the shade-carrying component (膏体/粉体) while the packaging
 * (管身) keeps its measured colour, that the input identity is never mutated, and that an identity with
 * no recognisable carrier degrades to a new colorRegion instead of failing.
 */

const LIPSTICK_IDENTITY = {
  components: [
    { componentId: "c_tube", type: "包材", name: "管身", material: "金属", color: "#888888" },
    { componentId: "c_bullet", type: "料体", name: "膏体", material: "膏状", color: "#A95C69" }
  ],
  colorRegions: []
};

function main() {
  // --- shade carrier is inferred and rewritten, packaging is kept ----------------------------
  assert.equal(isShadeComponent({ name: "膏体", type: "料体" }, "唇釉"), true, "膏体 is the shade carrier for 唇釉");
  assert.equal(isShadeComponent({ name: "管身", type: "包材" }, "唇釉"), false, "管身 is not the shade carrier");
  assert.equal(isShadeComponent({ name: "粉芯", type: "料体" }, null), true, "A default hint matches when no category is given");
  assert.equal(DEFAULT_SHADE_HINTS.includes("粉"), true, "The default hints include the cosmetic families");

  const injected = injectShadeIntoIdentity({
    identity: LIPSTICK_IDENTITY,
    shade: { shadeName: "豆沙玫瑰", shadeColor: "#B57A7A" },
    category: "唇釉"
  });
  assert.equal(injected.replacedShadeComponents, 1, "Exactly one shade carrier is rewritten");
  assert.equal(injected.identity.components[1].color, "#B57A7A", "The bullet takes the declared shade");
  assert.equal(injected.identity.components[0].color, "#888888", "The tube keeps its measured colour");
  assert.equal(injected.degradations.length, 0, "A recognised carrier produces no degradation");

  // --- the input identity is never mutated -----------------------------------------------
  assert.equal(LIPSTICK_IDENTITY.components[1].color, "#A95C69", "The original identity is untouched");
  assert.equal(LIPSTICK_IDENTITY.components[0].color, "#888888", "The packaging is untouched too");

  // --- no carrier → degrade to a colorRegion, never fail ----------------------------------
  const tubeOnly = { components: [{ componentId: "c_tube", type: "包材", name: "管身", material: "金属", color: "#888888" }], colorRegions: [] };
  const degraded = injectShadeIntoIdentity({
    identity: tubeOnly,
    shade: { shadeName: "#02", shadeColor: "coral" },
    category: "唇釉"
  });
  assert.equal(degraded.replacedShadeComponents, 0, "No carrier is rewritten");
  assert.equal(degraded.identity.components[0].color, "#888888", "The tube still keeps its colour");
  assert.equal(degraded.identity.colorRegions.length, 1, "A colorRegion declares the shade instead");
  assert.equal(degraded.identity.colorRegions[0].value, "coral", "The region carries the declared shade");
  assert.equal(degraded.identity.colorRegions[0].anchorId, "shade_#02", "The region id names the shade");
  assert.ok(degraded.degradations.some((entry) => entry.code === DEGRADATION_CODES.SHADE_COMPONENT_NOT_FOUND), "The degrade is reported");

  // --- a missing shade colour degrades to the shade name -----------------------------------
  const noColor = injectShadeIntoIdentity({
    identity: LIPSTICK_IDENTITY,
    shade: { shadeName: "豆沙" },
    category: "唇釉"
  });
  assert.equal(noColor.identity.components[1].color, "豆沙", "A shade with no colour falls back to its name");

  console.log(JSON.stringify({ ok: true, cases: 15, replaced: injected.replacedShadeComponents }, null, 2));
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exit(1);
}
