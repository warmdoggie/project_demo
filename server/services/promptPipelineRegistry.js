const { createHttpError } = require("../utils/errors");
const { resolveIdentityCreativeConstraints } = require("./identityCreativeConstraintResolver");
const { compileIdentityCreativePrompt } = require("./identityCreativePromptCompiler");

const PIPELINES = new Map();

function normalize(value) {
  return String(value || "").trim();
}

function resolvePipelineVersion(plan = {}, env = process.env) {
  return normalize(plan.pipelineVersion) || normalize(env.PROMPT_PIPELINE_DEFAULT) || "legacy_v5";
}

function pipelineError(status, code, message) {
  return Object.assign(createHttpError(status, code, message), { failureCategory: "validation" });
}

function assertPipelineSupported(version) {
  if (!["legacy_v5", "identity_creative_v1", "multishade_v1"].includes(version)) {
    throw pipelineError(400, "UNSUPPORTED_PIPELINE", `Unsupported prompt pipeline: ${version}`);
  }
  return version;
}

function assertPipelineCreationEnabled(version, env = process.env) {
  assertPipelineSupported(version);
  if (version === "identity_creative_v1" && String(env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED).trim().toLowerCase() !== "true") {
    throw pipelineError(409, "PIPELINE_DISABLED", "identity_creative_v1 is disabled");
  }
  return version;
}

function assertPipelineExecutionEnabled(version, env = process.env) {
  return assertPipelineCreationEnabled(version, env);
}

function registerPromptPipeline(pipeline) {
  PIPELINES.set(pipeline.version, Object.freeze(pipeline));
}

function getPromptPipeline(version) {
  const pipeline = PIPELINES.get(version);
  if (!pipeline) throw pipelineError(400, "UNSUPPORTED_PIPELINE", `Unsupported prompt pipeline: ${version}`);
  return pipeline;
}

registerPromptPipeline({
  version: "legacy_v5",
  compilePrompt(input) {
    return require("./promptCompiler").compilePromptItem(input);
  },
  compilePlanItems(context) {
    return require("./promptOptimizationService").compileLegacyPlanItems(context);
  },
  startItemGeneration(context) {
    return require("./promptOptimizationService").startLegacyItemGeneration(context);
  }
});

registerPromptPipeline({
  version: "identity_creative_v1",
  compilePrompt(input = {}) {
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
  },
  compilePlanItems(context) {
    return require("./promptOptimizationService").compileIdentityPlanItems(context);
  },
  startItemGeneration(context) {
    return require("./promptOptimizationService").startIdentityItemGeneration(context);
  }
});

registerPromptPipeline(require("../multishade/multishadePipeline").multishadePipeline);

module.exports = {
  assertPipelineCreationEnabled,
  assertPipelineExecutionEnabled,
  assertPipelineSupported,
  getPromptPipeline,
  registerPromptPipeline,
  resolvePipelineVersion
};
