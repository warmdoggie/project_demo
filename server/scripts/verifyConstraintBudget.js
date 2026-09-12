const assert = require("node:assert/strict");
const {
  DEMOTED_STRENGTH,
  MAX_HARD_CONSTRAINTS_PER_IMAGE,
  MAX_PROTECTED_HARD_CONSTRAINTS,
  NEVER_DEMOTE_PRIORITY,
  SECTION_KEYS,
  applyConstraintBudget,
  isUsablePack,
  priorityOf
} = require("../visualOntology/constraintBudget");

function rule(code, strength, priority) {
  return { code, text: `rule ${code}`, strength, priority, fieldId: null, sourceRef: `test:${code}` };
}

function pack(overrides = {}) {
  const base = Object.fromEntries(SECTION_KEYS.map((section) => [section, []]));
  return { ...base, ...overrides };
}

function hardCountIn(result) {
  return ["identityLocks", "requiredVisuals", "compositionTargets"]
    .flatMap((section) => result.pack[section])
    .filter((entry) => entry.strength === "hard").length;
}

function main() {
  // --- a pack inside the budget is returned unchanged -------------------------------
  const small = pack({
    identityLocks: [rule("identity_lock_1", "hard", 600), rule("identity_lock_2", "hard", 600)],
    compositionTargets: [rule("slot_layout", "target", 400)],
    negativeConstraints: [rule("competitor_identity", "negative", 400)]
  });
  const within = applyConstraintBudget(small);
  assert.equal(within.demotedCount, 0, "A pack inside the budget must not be demoted");
  assert.equal(within.overBudget, false, "A pack inside the budget is not over budget");
  assert.deepEqual(within.demotions, [], "No demotions are recorded when nothing is demoted");
  assert.deepEqual(within.pack, small, "The pack must pass through unchanged");
  assert.equal(within.pack.identityLocks[0].strength, "hard", "Protected locks keep their strength");

  // --- overflow demotes the lowest priority first ------------------------------------
  const crowded = pack({
    identityLocks: [rule("lock_a", "hard", 600), rule("lock_b", "hard", 600)],
    requiredVisuals: [rule("fabe_visual_1", "hard", 300), rule("style_pin_1", "hard", 100)],
    compositionTargets: [rule("slot_layout", "hard", 400), rule("pattern_target", "hard", 200), rule("pattern_extra", "hard", 200)]
  });
  const budgeted = applyConstraintBudget(crowded, { maxHardConstraints: 4 });
  assert.equal(budgeted.hardCount, 7, "Every positive hard constraint is counted");
  assert.equal(budgeted.protectedHardCount, 2, "Product facts form the protected core");
  assert.equal(budgeted.discretionaryHardCount, 5, "The budget counts everything below the protected floor");
  assert.equal(budgeted.overBudget, true, "Five discretionary hard constraints exceed a budget of four");
  assert.equal(budgeted.demotedCount, 1, "Exactly the overflow is demoted");
  assert.equal(budgeted.remainingDiscretionaryHard, 4, "The discretionary set ends up at the budget");
  assert.equal(hardCountIn(budgeted), 6, "Only the demoted constraint leaves the hard set");
  assert.deepEqual(budgeted.demotions.map((entry) => entry.code), ["style_pin_1"],
    "The single lowest priority loses first, so the budget is reproducible");
  assert.equal(budgeted.demotions.every((entry) => entry.to === DEMOTED_STRENGTH && entry.from === "hard"), true,
    "Demotions record both ends of the change");
  assert.equal(budgeted.pack.requiredVisuals.find((entry) => entry.code === "style_pin_1").strength, "target",
    "A demoted constraint survives as a target rather than disappearing");
  assert.equal(budgeted.warnings.some((warning) => warning.code === "CONSTRAINT_BUDGET_DEMOTED"), true,
    "A demotion is reported so the caller can see what was traded away");

  // --- facts and platform rules are never demoted --------------------------------------
  const protectedOnly = pack({
    identityLocks: Array.from({ length: 9 }, (_, index) => rule(`lock_${index}`, "hard", 600)),
    compositionTargets: [rule("style_pin", "hard", 100), rule("pattern_a", "hard", 200), rule("pattern_b", "hard", 200)]
  });
  const protectedResult = applyConstraintBudget(protectedOnly, { maxHardConstraints: 2, maxProtectedHardConstraints: 5 });
  assert.equal(protectedResult.demotions.some((entry) => entry.code.startsWith("lock_")), false,
    "Product facts must never be demoted");
  assert.equal(protectedResult.pack.identityLocks.every((entry) => entry.strength === "hard"), true,
    "Every product fact keeps its hard strength");
  assert.equal(protectedResult.pack.compositionTargets[0].strength, "target", "The stylistic constraint is still demoted");
  assert.equal(protectedResult.discretionaryHardCount, 3, "The budget counts only discretionary constraints");
  assert.equal(protectedResult.protectedHardCount, 9, "The irreversible core is measured separately");
  assert.equal(protectedResult.protectedOverBudget, true, "An oversized protected core is reported");
  assert.equal(protectedResult.overBudget, true, "Three discretionary constraints exceed a budget of two");
  assert.equal(protectedResult.warnings.some((warning) => warning.code === "CONSTRAINT_PROTECTED_CORE_LARGE"), true,
    "The oversized core is surfaced as guidance, not as a failure");

  const platformPinned = pack({ requiredVisuals: [rule("platform_retouch", "hard", NEVER_DEMOTE_PRIORITY), rule("style_pin", "hard", 100)] });
  const platformResult = applyConstraintBudget(platformPinned, { maxHardConstraints: 1 });
  assert.equal(platformResult.pack.requiredVisuals.find((entry) => entry.code === "platform_retouch").strength, "hard",
    "Platform rules sit exactly on the protected floor and are kept");
  assert.equal(platformResult.pack.requiredVisuals.find((entry) => entry.code === "style_pin").strength, "hard",
    "One discretionary constraint fits a budget of one and needs no demotion");
  assert.equal(platformResult.protectedHardCount, 1, "Platform rules belong to the protected core");

  // --- negatives and evaluations never consume the hard budget -------------------------
  const withNegatives = pack({
    negativeConstraints: Array.from({ length: 20 }, (_, index) => rule(`negative_${index}`, "negative", 400)),
    evaluationRules: Array.from({ length: 20 }, (_, index) => rule(`evaluate_${index}`, "evaluation", 400)),
    compositionTargets: [rule("slot_layout", "hard", 400)]
  });
  const negativeResult = applyConstraintBudget(withNegatives);
  assert.equal(negativeResult.overBudget, false, "Forbidding things does not crowd out the hard budget");
  assert.equal(negativeResult.pack.negativeConstraints.length, 20, "Every negative constraint is kept");
  assert.equal(negativeResult.pack.evaluationRules.length, 20, "Every evaluation rule is kept");

  // --- the budget never throws and never returns an unusable pack ----------------------
  const hostile = [
    undefined, null, {}, [], "not a pack", 42,
    pack({ identityLocks: null, requiredVisuals: "x", compositionTargets: [{ code: "no_strength" }] }),
    pack({ compositionTargets: [null, { code: "broken" }, rule("ok", "hard", 100)] })
  ];
  hostile.forEach((candidate) => {
    const result = applyConstraintBudget(candidate);
    assert.equal(isUsablePack(result.pack), true, "The budget must always return a usable pack");
    assert.equal(Array.isArray(result.demotions), true, "A demotion log is always present");
  });
  assert.equal(applyConstraintBudget(undefined).pack.negativeConstraints.length, 0, "A missing section becomes an empty list");
  assert.equal(applyConstraintBudget(pack({ compositionTargets: [null, { code: "broken" }] })).discretionaryHardCount, 0,
    "Entries without a hard strength are simply not hard");

  // --- input is never mutated ------------------------------------------------------------
  const original = pack({ compositionTargets: [rule("style_pin", "hard", 100), rule("slot_layout", "hard", 400)] });
  const snapshot = JSON.parse(JSON.stringify(original));
  applyConstraintBudget(original, { maxHardConstraints: 1 });
  assert.deepEqual(original, snapshot, "The caller's artifact must not be mutated");

  // --- the shape the real pipeline produces: a large protected core plus a few discretionary ----
  const realShape = pack({
    identityLocks: [...Array.from({ length: 8 }, (_, index) => rule(`identity_lock_${index}`, "hard", 500)),
      ...Array.from({ length: 6 }, (_, index) => rule(`fact_${index}`, "hard", 600))],
    compositionTargets: [rule("slot_layout", "hard", 400), rule("slot_anchor", "hard", 400), rule("pattern_a", "hard", 200)],
    requiredVisuals: [rule("fabe_visual", "hard", 300)]
  });
  const realResult = applyConstraintBudget(realShape);
  assert.equal(realResult.protectedHardCount, 14, "Eight platform locks plus six exact facts form the protected core");
  assert.equal(realResult.protectedOverBudget, true, "That core alone exceeds the advisory ceiling");
  assert.equal(realResult.protectedHardBudget, MAX_PROTECTED_HARD_CONSTRAINTS, "The core ceiling is the declared advisory");
  assert.equal(realResult.pack.identityLocks.every((entry) => entry.strength === "hard"), true,
    "A crowded pipeline never silently drops a product fact");
  assert.equal(realResult.overBudget, false, "Four discretionary constraints sit inside a budget of six");
  assert.equal(realResult.demotions.length, 0, "Nothing discretionary needs demoting when the budget is met");
  assert.equal(realResult.warnings.length, 1, "A crowded core produces guidance, not a failure");
  assert.equal(realResult.warnings[0].code, "CONSTRAINT_PROTECTED_CORE_LARGE",
    "The crowded pipeline is flagged on its protected core, which is where the real problem is");

  // Tightening the budget trims the layer we own and leaves the facts alone.
  const tightened = applyConstraintBudget(realShape, { maxHardConstraints: 2 });
  assert.equal(tightened.demotions.map((entry) => entry.code).join(","), "pattern_a,fabe_visual",
    "The lowest-priority discretionary constraints are trimmed first");
  assert.equal(tightened.pack.identityLocks.every((entry) => entry.strength === "hard"), true,
    "Tightening the budget never touches the protected core");
  assert.equal(tightened.pack.compositionTargets.find((entry) => entry.code === "slot_layout").strength, "hard",
    "The highest-priority discretionary constraints survive the trim");

  // --- defaults and helpers ------------------------------------------------------------------
  assert.equal(MAX_HARD_CONSTRAINTS_PER_IMAGE, 6, "The hard budget is small on purpose and pinned");
  assert.equal(priorityOf({ priority: 300 }), 300, "Priority is read straight off the rule");
  assert.equal(priorityOf({}), 0, "A rule without a priority sorts lowest");
  assert.equal(applyConstraintBudget(pack(), { maxHardConstraints: 0 }).hardBudget, MAX_HARD_CONSTRAINTS_PER_IMAGE,
    "An unusable budget falls back to the default instead of disabling the guard");
  assert.equal(applyConstraintBudget(pack()).hardBudget, MAX_HARD_CONSTRAINTS_PER_IMAGE, "The default budget applies");
  console.log(JSON.stringify({ ok: true, cases: 36 }, null, 2));
}

main();
