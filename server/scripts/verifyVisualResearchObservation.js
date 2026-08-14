const assert = require("node:assert/strict");
const { selectApplicableFields, validateAnnotationRecord } = require("../visualOntology/annotationSchema");
const { VISUAL_ONTOLOGY_VERSION } = require("../visualOntology/ontologyCatalog");
const { validateVisualResearchObservation } = require("../visualResearch/observationSchema");

const context = { category: "face", slotId: "hero", hasCopy: true, hasPerson: true, hasProps: false, isSuite: true, isComparison: false, isSkuSeries: false };
const fields = selectApplicableFields(context);
const values = fields.map((field) => ({ fieldId: field.fieldId, state: "unknown", value: null, confidence: 0, evidenceRegions: [] }));
const input = {
  schemaVersion: "visual-research-observation-v1",
  sampleId: "sample-1",
  ontologyVersion: VISUAL_ONTOLOGY_VERSION,
  openDescription: "A centered cosmetics hero image.",
  values,
  anomalies: [],
  modelMeta: { provider: "mock", requestedModel: "vision-test", resolvedModel: "vision-test", latencyMs: 12, usage: { totalTokens: 10 } }
};
const observation = validateVisualResearchObservation(input, { sampleId: "sample-1", context });
assert.equal(observation.values.length, fields.length);
assert.deepEqual(validateAnnotationRecord(observation, context).values, observation.values);

function copy(value) { return JSON.parse(JSON.stringify(value)); }
function expectError(mutate, message) {
  assert.throws(() => validateVisualResearchObservation(mutate(copy(input)), { sampleId: "sample-1", context }), message);
}

expectError((value) => { value.values.pop(); return value; }, "missing fields must fail");
expectError((value) => { value.values.push(value.values[0]); return value; }, "duplicate fields must fail");
expectError((value) => { value.values.push({ fieldId: "D99.F999", state: "unknown", value: null, confidence: 0, evidenceRegions: [] }); return value; }, "extra fields must fail");
expectError((value) => { value.values[0] = { ...value.values[0], state: "observed", value: "invalid" }; return value; }, "invalid ontology values must fail");
expectError((value) => { value.values[0].evidenceRegions = [{ x: 0.9, y: 0, width: 0.2, height: 1 }]; return value; }, "invalid evidence regions must fail");
expectError((value) => { value.modelMeta.privateUrl = "https://private.example/image"; return value; }, "private URLs must fail");
expectError((value) => { value.openDescription = "This image increases conversion."; return value; }, "causal claims must fail");
expectError((value) => { value.modelMeta.usage.token = "provider-token"; return value; }, "restricted usage keys must fail");
expectError((value) => { value.modelMeta.usage.payload = { choices: [{ message: "raw provider response" }] }; return value; }, "raw usage payloads must fail");
expectError((value) => { value.modelMeta.usage.imageUrl = "https://private.example/image"; return value; }, "usage URLs must fail");
expectError((value) => { value.openDescription = "Source: https://private.example/image"; return value; }, "free-text URLs must fail");
expectError((value) => { value.anomalies = [{ code: "source", fieldId: null, note: "C:\\private\\image.png" }]; return value; }, "free-text paths must fail");
expectError((value) => { value.openDescription = "This design makes users more likely to buy."; return value; }, "purchase-likelihood claims must fail");
expectError((value) => { value.openDescription = "The composition will sell better."; return value; }, "sales-superiority claims must fail");

console.log(JSON.stringify({ ok: true, validObservationFieldCount: observation.values.length, rejectedMutationCount: 14 }, null, 2));
