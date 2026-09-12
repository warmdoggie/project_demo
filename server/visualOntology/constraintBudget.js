/**
 * Constraint budget — the guard against over-constrained generation.
 *
 * The failure this exists to prevent, observed in the previous suite pipeline: `parseDirection` in
 * `identityCreativeHardRequirements` scans the user's natural-language direction and, when it spots
 * two camera views in the same sentence, throws `409 UNRESOLVABLE_CONSTRAINT` — the whole generation
 * request dies. Nothing was actually contradictory; the user simply mentioned two things, or phrased
 * one thing two ways, and ambiguity was treated as an unsatisfiable constraint set.
 *
 * Two lessons are encoded here:
 *
 * 1. **Ambiguity is not conflict.** Natural language will always offer more than one reading. A
 *    resolver picks the best-supported reading, records the alternatives and proceeds. It never
 *    refuses to continue because the input was not already unambiguous.
 * 2. **Too many hard constraints is itself the defect.** When every nice-to-have is `hard`, the
 *    probability that any single generation violates one approaches certainty, and the generator has
 *    no freedom left to be good. So hard constraints are budgeted, and the excess is demoted to
 *    `target` in ascending priority order rather than allowed to fail the run.
 *
 * The contract of `applyConstraintBudget` is that it ALWAYS returns a usable pack. It never throws.
 */

const SECTION_KEYS = Object.freeze([
  "identityLocks", "requiredVisuals", "compositionTargets", "styleDirections",
  "copyRules", "negativeConstraints", "evaluationRules", "manualReviewTriggers"
]);

/** Sections whose `hard` entries constrain what must be *shown*, and can therefore crowd out creativity. */
const POSITIVE_SECTIONS = Object.freeze(["identityLocks", "requiredVisuals", "compositionTargets"]);

/**
 * How many *discretionary* hard constraints one image may carry.
 *
 * Deliberately small, because each hard constraint is a way for a generation to fail. If every
 * constraint holds with probability p, a run with n of them succeeds with p^n: at p = 0.95, thirteen
 * hard constraints fail about half the time. That arithmetic is the mechanism behind "it errors on
 * every generation".
 *
 * Only discretionary constraints are budgeted. The protected core — product facts (600) and platform
 * rules (500) — is measured separately, because the cure for that layer is not demotion but deciding
 * which of them genuinely need to be exact.
 */
const MAX_HARD_CONSTRAINTS_PER_IMAGE = 6;

/**
 * The irreversible core, measured rather than budgeted. Today this floor is reached easily: the
 * platform alone contributes 8 identity locks (shape, structure, proportions, color, material, logo,
 * packaging_text, sku) and every product fact defaults to `lockLevel: "exact"`. Exceeding this is a
 * signal that locks need merging or downgrading — it is never resolved by demoting them here.
 */
const MAX_PROTECTED_HARD_CONSTRAINTS = 12;

/**
 * Priority floor below which a hard constraint may be demoted (`style` 100 / `pattern` 200 /
 * `commercial` 300 / `slot` 400). Product facts (600) and platform rules (500) are never demoted:
 * a wrong product or a platform violation is not a stylistic trade-off.
 */
const NEVER_DEMOTE_PRIORITY = 500;

const DEMOTED_STRENGTH = "target";

function priorityOf(rule) {
  return Number.isFinite(rule?.priority) ? rule.priority : 0;
}

/**
 * Thaw a compiled pack so it can be adjusted. The compiler returns `deepFreeze`d artifacts, and the
 * budget must not mutate the caller's artifact.
 */
function thaw(pack) {
  const next = {};
  SECTION_KEYS.forEach((section) => {
    next[section] = Array.isArray(pack?.[section]) ? pack[section].map((rule) => ({ ...rule })) : [];
  });
  return next;
}

function hardPositiveEntries(pack) {
  return POSITIVE_SECTIONS.flatMap((section) => (pack[section] || [])
    .map((rule, index) => ({ section, index, rule }))
    .filter((entry) => entry.rule?.strength === "hard"));
}

function applyConstraintBudget(pack, options = {}) {
  const maxHard = Number.isInteger(options.maxHardConstraints) && options.maxHardConstraints >= 1
    ? options.maxHardConstraints
    : MAX_HARD_CONSTRAINTS_PER_IMAGE;
  const maxProtected = Number.isInteger(options.maxProtectedHardConstraints) && options.maxProtectedHardConstraints >= 1
    ? options.maxProtectedHardConstraints
    : MAX_PROTECTED_HARD_CONSTRAINTS;
  const demoteFloor = Number.isFinite(options.neverDemotePriority) ? options.neverDemotePriority : NEVER_DEMOTE_PRIORITY;
  const next = thaw(pack);
  const hard = hardPositiveEntries(next);
  const isProtected = (entry) => priorityOf(entry.rule) >= demoteFloor;
  const protectedEntries = hard.filter(isProtected);
  const discretionary = hard
    .filter((entry) => !isProtected(entry))
    // Lowest priority loses first, and ties break on the constraint code so one pack always demotes
    // the same constraints — an unstable budget would make generations irreproducible.
    .sort((left, right) => priorityOf(left.rule) - priorityOf(right.rule)
      || String(left.rule.code).localeCompare(String(right.rule.code)));
  const excess = Math.max(0, discretionary.length - maxHard);
  const demotions = [];

  for (let index = 0; index < excess; index += 1) {
    const entry = discretionary[index];
    next[entry.section][entry.index] = { ...entry.rule, strength: DEMOTED_STRENGTH };
    demotions.push({
      section: entry.section,
      code: entry.rule.code,
      priority: priorityOf(entry.rule),
      from: "hard",
      to: DEMOTED_STRENGTH
    });
  }

  const warnings = [];
  if (demotions.length) {
    warnings.push({
      code: "CONSTRAINT_BUDGET_DEMOTED",
      message: `${demotions.length} discretionary hard constraint(s) were demoted to ${DEMOTED_STRENGTH}: ${demotions.map((entry) => entry.code).join(", ")}`
    });
  }
  // Never resolved by demoting: the irreversible core is reported so the lock set itself gets fixed.
  if (protectedEntries.length > maxProtected) {
    warnings.push({
      code: "CONSTRAINT_PROTECTED_CORE_LARGE",
      message: `${protectedEntries.length} protected hard constraints exceed the advisory ${maxProtected}; merge or downgrade product locks instead of demoting facts`,
      codes: protectedEntries.map((entry) => entry.rule.code)
    });
  }

  return {
    pack: next,
    hardCount: hard.length,
    hardBudget: maxHard,
    demotedCount: demotions.length,
    remainingHard: hard.length - demotions.length,
    // The budget governs what we are free to trade away. Both flags are reported, never thrown: a
    // crowded pack is still a usable pack, and refusing to continue is what turned one into an outage.
    overBudget: discretionary.length > maxHard,
    discretionaryHardCount: discretionary.length,
    remainingDiscretionaryHard: discretionary.length - demotions.length,
    protectedHardCount: protectedEntries.length,
    protectedHardBudget: maxProtected,
    protectedOverBudget: protectedEntries.length > maxProtected,
    warnings,
    demotions
  };
}

/** A pack is usable as long as every section exists and carries its rules, hard or not. */
function isUsablePack(pack) {
  if (!pack || typeof pack !== "object") return false;
  return SECTION_KEYS.every((section) => Array.isArray(pack[section]));
}

module.exports = {
  DEMOTED_STRENGTH,
  MAX_HARD_CONSTRAINTS_PER_IMAGE,
  MAX_PROTECTED_HARD_CONSTRAINTS,
  NEVER_DEMOTE_PRIORITY,
  POSITIVE_SECTIONS,
  SECTION_KEYS,
  applyConstraintBudget,
  isUsablePack,
  priorityOf
};
