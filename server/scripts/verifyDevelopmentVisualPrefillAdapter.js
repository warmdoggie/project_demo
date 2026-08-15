const assert = require("node:assert/strict");
const { getOntologyCatalog, VISUAL_ONTOLOGY_VERSION } = require("../visualOntology/ontologyCatalog");
const { selectApplicableFields } = require("../visualOntology/annotationSchema");
const { analyzeVisualAnnotation } = require("../agents/visualAnnotationModelAdapter");
const { assertDevelopmentAdmin, reviewFlags } = require("../services/developmentVisualPrefillPolicy");

const context = { category: "face", slotId: "hero", hasCopy: false, hasPerson: false, hasProps: false, isSuite: false, isComparison: false, isSkuSeries: false };
const applicableFields = selectApplicableFields(context);
const observedValue = (field) => field.dataType === "number" ? (field.allowedValues.includes("positive_integer") ? 1 : 0.5) : field.dataType === "array" ? [field.allowedValues[0]] : field.allowedValues[0];
const validValues = applicableFields.map((field) => ({ fieldId: field.fieldId, state: "observed", value: observedValue(field), confidence: 0.9, evidenceRegions: [{ x: 0, y: 0, width: 1, height: 1 }], note: "visible" }));
const input = { asset: { id: "asset_001", url: "https://example.test/image.png" }, sampleId: "sample_001", context, applicableFields };

async function expectAdapterError(values, code) {
  await assert.rejects(() => analyzeVisualAnnotation(input, {
    config: { provider: "mock" },
    requestStructuredVision: async ({ validate }) => ({ data: validate({ values }), meta: { attempts: [] } })
  }), (error) => error.code === code);
}

async function main() {
  let request;
  const complete = await analyzeVisualAnnotation(input, {
    config: { provider: "mock" },
    requestStructuredVision: async (value) => {
      request = value;
      return { data: value.validate({ values: validValues }), meta: { attempts: [{ attemptNumber: 1 }], providerRequestId: "request_001", rawResponse: "secret" } };
    }
  });
  assert.deepEqual(complete.values, validValues, "A complete valid annotation result must be returned");
  assert.equal(complete.repaired, false, "A first-attempt response must not be marked repaired");
  assert.deepEqual(complete.provenance, { attempts: [{ attemptNumber: 1 }], providerRequestId: "request_001" }, "Provenance must omit raw provider content");
  assert.equal(request.contractName, "visual_annotation_v2", "The reusable annotation contract must be requested");
  assert.equal(request.task.fields.every((field) => typeof field.errorSeverity === "string" && field.errorSeverity), true,
    "Every model field prompt must include its public error severity");
  assert.deepEqual(Object.keys(request.validate({ values: validValues })), ["sampleId", "ontologyVersion", "values"], "Model payload validation must return the canonical annotation record");

  const repaired = await analyzeVisualAnnotation(input, {
    config: { provider: "mock" },
    requestStructuredVision: async ({ validate }) => ({
      data: validate({ values: validValues }),
      meta: { attempts: [{ attemptNumber: 1 }, { attemptNumber: 2, repairAttempt: true }], providerCallCount: 2 }
    })
  });
  assert.equal(repaired.repaired, true, "A second contract attempt must mark the adapter result repaired");
  assert.equal(repaired.provenance.providerCallCount, 2, "The adapter must preserve the actual repaired-success provider-call count");

  await assert.rejects(() => analyzeVisualAnnotation(input, {
    config: { provider: "mock" },
    requestStructuredVision: async ({ validate }) => {
      try {
        validate({ values: validValues.slice(1) });
      } catch (error) {
        error.rawResponse = "SECRET INVALID MODEL RESPONSE";
        error.responsePreview = "SECRET RESPONSE PREVIEW";
        error.content = "SECRET CONTENT";
        throw error;
      }
    }
  }), (error) => !Object.values(error).some((value) => String(value).includes("SECRET")) && !Object.prototype.hasOwnProperty.call(error, "rawResponse"));

  await assert.rejects(() => analyzeVisualAnnotation(input, {
    config: { provider: "mock" },
    requestStructuredVision: async () => {
      throw Object.assign(new Error("SECRET upstream message"), {
        code: "INCOMPLETE_RESPONSE",
        failureCategory: "invalid_response",
        finishReason: "length",
        providerRequestId: "request-safe-1",
        providerCallCount: 2,
        responseKeys: ["code", "data"],
        rawResponse: "SECRET response",
        imageUrl: "https://private.invalid/image.png?signature=SECRET"
      });
    }
  }), (error) => {
    assert.deepEqual({
      code: error.code,
      failureCategory: error.failureCategory,
      finishReason: error.finishReason,
      providerRequestId: error.providerRequestId,
      providerCallCount: error.providerCallCount,
      responseKeys: error.responseKeys
    }, {
      code: "INCOMPLETE_RESPONSE",
      failureCategory: "invalid_response",
      finishReason: "length",
      providerRequestId: "request-safe-1",
      providerCallCount: 2,
      responseKeys: ["code", "data"]
    });
    assert.equal(JSON.stringify(error).includes("SECRET"), false);
    assert.equal(Object.hasOwn(error, "rawResponse"), false);
    return true;
  });

  let requests = 0;
  const countRequest = async () => { requests += 1; return { data: { values: validValues }, meta: { attempts: [] } }; };
  await assert.rejects(() => analyzeVisualAnnotation({ ...input, applicableFields: applicableFields.slice(1) }, { config: { provider: "mock" }, requestStructuredVision: countRequest }), /applicable fields/i);
  await assert.rejects(() => analyzeVisualAnnotation({ ...input, applicableFields: applicableFields.map((field, index) => index ? field : { ...field, definition: "private prompt detail" }) }, { config: { provider: "mock" }, requestStructuredVision: countRequest }), /applicable fields/i);
  assert.equal(requests, 0, "Omitted or altered caller metadata must fail before a provider request");

  await expectAdapterError(validValues.slice(1), "VISUAL_ANNOTATION_FIELD_SET_INVALID");
  await expectAdapterError([...validValues, validValues[0]], "VISUAL_ANNOTATION_FIELD_SET_INVALID");
  await expectAdapterError(validValues.map((entry, index) => index ? entry : Object.fromEntries(Object.entries(entry).filter(([key]) => key !== "note"))), "VALIDATION_ERROR");
  await expectAdapterError(validValues.map((entry, index) => index ? entry : { ...entry, unexpected: "silently dropped before this regression" }), "VALIDATION_ERROR");
  await expectAdapterError(validValues.map((entry, index) => index ? entry : { ...entry, value: false }), "VISUAL_ANNOTATION_VALUE_TYPE_INVALID");
  await expectAdapterError(validValues.map((entry, index) => index ? entry : { ...entry, confidence: 1.01 }), "VISUAL_ANNOTATION_CONFIDENCE_INVALID");
  await expectAdapterError(validValues.map((entry, index) => index ? entry : { ...entry, evidenceRegions: [{ x: 0.9, y: 0, width: 0.2, height: 1 }] }), "VISUAL_ANNOTATION_EVIDENCE_REGIONS_INVALID");

  const fields = [
    { fieldId: "D01.F001", dataType: "enum", allowedValues: ["single_product", "set"], evidenceType: "observation", errorSeverity: "major" },
    { fieldId: "D14.F106", dataType: "enum", allowedValues: ["none", "minor", "critical"], evidenceType: "evaluation", errorSeverity: "critical" }
  ];
  const values = [
    { fieldId: "D01.F001", state: "observed", value: "single_product", confidence: 0.79, evidenceRegions: [{ x: 0.1, y: 0.1, width: 0.4, height: 0.4 }], note: "single item" },
    { fieldId: "D14.F106", state: "observed", value: "none", confidence: 0.99, evidenceRegions: [], note: "no artifact" }
  ];
  assert.deepEqual(reviewFlags({ values, fields, repaired: false }), [
    { fieldId: "D01.F001", reasons: ["low_confidence"] },
    { fieldId: "D14.F106", reasons: ["critical"] }
  ], "Review flags must use stable reasons in annotation order");
  assert.deepEqual(reviewFlags({ values: [{ ...values[0], state: "unknown", evidenceRegions: [] }, { ...values[1], state: "not_observable" }], fields, repaired: true }), [
    { fieldId: "D01.F001", reasons: ["low_confidence", "unknown", "contract_repaired"] },
    { fieldId: "D14.F106", reasons: ["not_observable", "critical", "contract_repaired"] }
  ], "Unknown, not-observable, critical, and repaired values must be reviewed");
  assert.deepEqual(reviewFlags({ values: [{ ...values[0], confidence: 0.9, evidenceRegions: [] }], fields, repaired: false }), [
    { fieldId: "D01.F001", reasons: ["missing_evidence"] }
  ], "Observed visual fields without evidence must be reviewed");
  assert.throws(() => assertDevelopmentAdmin({ role: "operator" }, { NODE_ENV: "development" }), /development administrator/i);
  assert.throws(() => assertDevelopmentAdmin({ role: "admin" }, { NODE_ENV: "production" }), /development administrator/i);
  assert.doesNotThrow(() => assertDevelopmentAdmin({ role: "admin" }, { NODE_ENV: "development" }));
  assert.equal(VISUAL_ONTOLOGY_VERSION, getOntologyCatalog().version, "The adapter must use the public ontology version");
  console.log(JSON.stringify({ ok: true, cases: 20 }, null, 2));
}

main().catch((error) => { console.error(error); process.exit(1); });
