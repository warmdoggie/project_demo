/**
 * Multishade pipeline — registers `multishade_v1` onto the existing pipeline registry.
 *
 * The single-shade pipeline already has two registered versions (legacy_v5, identity_creative_v1).
 * Multishade is a third version, not a fork: `compilePrompt` and `startItemGeneration` reuse the
 * identity_creative machinery unchanged — a multishade item is compiled and generated exactly like a
 * single-shade item, because the shade is just a fact inside `verifiedFacts`. Only `compilePlanItems`
 * differs: it fans one plan out into the (slot × shade) matrix.
 *
 * Isolation notes:
 * - This file lives under server/multishade/ and is the *only* multishade module the registry touches.
 * - `startItemGeneration` uses a lazy require (inside the function), matching the identity_creative_v1
 *   entry, so loading this module never loads promptOptimizationService and no require cycle forms.
 * - `compilePlanItems` currently stops after reading the suite and building the matrix; the per-cell
 *   planning (L1 colour-split) is the next work item and throws a named error rather than pretending.
 */

const { compileIdentityCreativePrompt } = require("../services/identityCreativePromptCompiler");
const { resolveIdentityCreativeConstraints } = require("../services/identityCreativeConstraintResolver");
const { getMultishadeSuite } = require("./multishadeRepository");
const { buildGenerationMatrix } = require("./matrixBuilder");

function compileMultishadePrompt(input = {}) {
  const resolution = input.constraintInput
    ? resolveIdentityCreativeConstraints(input.constraintInput)
    : {
      allowedChanges: input.allowedChanges || [],
      forbiddenChanges: input.forbiddenChanges || [],
      resolvedCreative: input.resolvedCreative || {},
      decisions: input.decisions || []
    };
  return compileIdentityCreativePrompt({
    ...input,
    allowedChanges: resolution.allowedChanges,
    forbiddenChanges: resolution.forbiddenChanges,
    resolvedCreative: resolution.resolvedCreative,
    constraintDecisions: resolution.decisions
  });
}

async function compileMultishadePlanItems({ planId, actorInput }) {
  const suite = await getMultishadeSuite(planId);
  // No shades is not an error — it degrades to the single-shade path, exactly as the single-shade
  // framework would have run. Only a populated shade family takes the multishade route.
  if (!suite || !Array.isArray(suite.shades) || suite.shades.length === 0) {
    return require("../services/promptOptimizationService").compileIdentityPlanItems({ planId, actorInput });
  }
  const matrix = buildGenerationMatrix({ shades: suite.shades, shadeScope: suite.shadeScope });
  // matrix.degradations is surfaced to the caller, never used to block the run.
  // Next work item: per-cell planning with the L1 colour-split. See
  // docs/superpowers/specs/2026-09-22-suite-multishade-design.md. Until then the pipeline is
  // registered but unreachable (no plan yet carries pipelineVersion "multishade_v1").
  throw Object.assign(new Error("多色号格子规划尚未实现（L1 裂两半）"), { code: "MULTISHADE_PLANNING_NOT_IMPLEMENTED" });
}

const multishadePipeline = {
  version: "multishade_v1",
  compilePrompt: compileMultishadePrompt,
  compilePlanItems: compileMultishadePlanItems,
  startItemGeneration(context) {
    return require("../services/promptOptimizationService").startIdentityItemGeneration(context);
  }
};

module.exports = { multishadePipeline, compileMultishadePlanItems, compileMultishadePrompt };
