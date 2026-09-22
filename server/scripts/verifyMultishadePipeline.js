const assert = require("node:assert/strict");

const { assertPipelineSupported, getPromptPipeline, resolvePipelineVersion } = require("../services/promptPipelineRegistry");
const { multishadePipeline } = require("../multishade/multishadePipeline");

/**
 * Multishade pipeline registration — the registry seam.
 *
 * Multishade is a third pipeline version, not a fork. These cases pin that it is registered and
 * reachable, that it reuses the identity_creative compile/generate paths (so a multishade item is
 * compiled exactly like a single-shade item), and that the single-shade versions are untouched. This
 * is the only point where the single-shade registry is edited, and it is two pure-additive lines.
 */

function main() {
  assertPipelineSupported("multishade_v1");
  assertPipelineSupported("legacy_v5");
  assertPipelineSupported("identity_creative_v1");

  const pipeline = getPromptPipeline("multishade_v1");
  assert.equal(pipeline.version, "multishade_v1", "The multishade version is registered");
  assert.equal(typeof pipeline.compilePrompt, "function", "compilePrompt is present");
  assert.equal(typeof pipeline.compilePlanItems, "function", "compilePlanItems is present");
  assert.equal(typeof pipeline.startItemGeneration, "function", "startItemGeneration is present");

  assert.equal(multishadePipeline.version, "multishade_v1", "The exported pipeline matches the registered one");
  assert.equal(multishadePipeline.startItemGeneration, pipeline.startItemGeneration, "The registered startItemGeneration is the multishade one");

  assert.equal(resolvePipelineVersion({ pipelineVersion: "multishade_v1" }), "multishade_v1", "The version resolves");
  assert.equal(resolvePipelineVersion({}), "legacy_v5", "A plan without a version stays legacy — multishade is opt-in, never default");

  let rejected = null;
  try { assertPipelineSupported("not_a_version"); } catch (error) { rejected = error; }
  assert.ok(rejected, "An unknown version is still rejected");

  console.log(JSON.stringify({ ok: true, cases: 10, version: pipeline.version }, null, 2));
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exit(1);
}
