const assert = require("node:assert/strict");
const { getOntologyCatalog, VISUAL_ONTOLOGY_VERSION } = require("../visualOntology/ontologyCatalog");
const { selectApplicableFields } = require("../visualOntology/annotationSchema");
const { ANNOTATION_POLICY, EXAMPLE_VALUE_PLACEHOLDER, analyzeVisualAnnotation, buildContractExample, exampleValueForField, publicFieldPrompt } = require("../agents/visualAnnotationModelAdapter");
const { ROLE_SPECS, getPromptRoleConfig, roleMaxTokens, roleTimeoutMs } = require("../config/promptModelRoles");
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
  // The contract example is what the model mirrors. An example whose every entry is `unknown` was
  // measured to produce 66/66 unknown answers, so the demonstrated branch must stay `observed` and
  // must show a real normalized evidence rectangle.
  const example = exampleValueForField(applicableFields[0]);
  assert.equal(example.state, "observed", "The contract example must demonstrate the observed branch");
  assert.ok(Array.isArray(example.evidenceRegions) && example.evidenceRegions.length > 0,
    "The contract example must demonstrate a normalized evidence rectangle");
  const region = example.evidenceRegions[0];
  assert.ok(["x", "y", "width", "height"].every((key) => Number.isFinite(region[key]))
    && region.x >= 0 && region.y >= 0 && region.width > 0 && region.height > 0
    && region.x + region.width <= 1 && region.y + region.height <= 1,
    "The demonstrated evidence region must be a valid normalized rectangle");
  assert.ok(applicableFields.every((field) => !field.allowedValues.includes(EXAMPLE_VALUE_PLACEHOLDER)),
    "The example placeholder must never be a legal enum value, so copying it cannot pass validation silently");
  assert.match(ANNOTATION_POLICY, /every fieldId listed in task\.fields/i, "The policy must demand one entry per applicable field");
  assert.match(ANNOTATION_POLICY, /never copy them/i, "The policy must forbid copying the example placeholders");
  assert.match(ANNOTATION_POLICY, /Prefer state \\?"observed\\?"/i, "The policy must prefer observed over missing-value states");

  // The annotation path needs its own output ceiling: `requestStructuredVision` falls back to 3000
  // tokens when the role carries no maxTokens, which truncates a 66-entry annotation mid-JSON.
  const visualTokens = getPromptRoleConfig("visual_analyzer").maxTokens;
  assert.ok(Number.isInteger(visualTokens) && visualTokens >= 12000,
    `visual_analyzer must declare an annotation-sized output budget, got ${visualTokens}`);
  assert.equal(roleMaxTokens(ROLE_SPECS.visual_analyzer, {}), ROLE_SPECS.visual_analyzer.defaultMaxTokens,
    "An unset override must fall back to the declared default");
  assert.equal(roleMaxTokens(ROLE_SPECS.visual_analyzer, { VISUAL_ANALYZER_MAX_TOKENS: "20000" }), 20000,
    "An explicit override must win");
  assert.equal(roleMaxTokens(ROLE_SPECS.visual_analyzer, { VISUAL_ANALYZER_MAX_TOKENS: "abc" }), ROLE_SPECS.visual_analyzer.defaultMaxTokens,
    "An unusable override must fall back instead of disabling the budget");
  assert.equal(getPromptRoleConfig("copy_agent").maxTokens, undefined,
    "Text agent roles must keep their previous behaviour");
  // Filling 66 entries with values, evidence rectangles and notes takes far longer than a text call,
  // so the role must also own its request deadline instead of inheriting the 120s text-agent default.
  const visualTimeout = getPromptRoleConfig("visual_analyzer").timeoutMs;
  assert.ok(Number.isInteger(visualTimeout) && visualTimeout >= 240000,
    `visual_analyzer must declare an annotation-sized request deadline, got ${visualTimeout}`);
  assert.equal(roleTimeoutMs(ROLE_SPECS.visual_analyzer, {}), ROLE_SPECS.visual_analyzer.defaultTimeoutMs,
    "An unset deadline override must fall back to the declared default");
  assert.equal(roleTimeoutMs(ROLE_SPECS.visual_analyzer, { VISUAL_ANALYZER_TIMEOUT_MS: "450000" }), 450000,
    "An explicit deadline override must win");
  assert.equal(roleTimeoutMs(ROLE_SPECS.visual_analyzer, { VISUAL_ANALYZER_TIMEOUT_MS: "0" }), ROLE_SPECS.visual_analyzer.defaultTimeoutMs,
    "An unusable deadline override must fall back instead of disabling the deadline");
  assert.equal(getPromptRoleConfig("copy_agent").timeoutMs, undefined,
    "Text agent roles must keep their previous deadline behaviour");
  // Every other contract in this codebase demos its shape with one entry; the annotation example must
  // stay short for the same reason, so it never scales with the applicable field count.
  const contractExample = buildContractExample(applicableFields);
  assert.equal(contractExample.values.length, 2, "The contract example must stay a short shape demo");
  assert.equal(contractExample.values[0].state, "observed", "The example must demonstrate the observed branch");
  assert.equal(contractExample.values[1].state, "not_applicable", "The example must demonstrate the missing-value branch");
  assert.equal(contractExample.values[1].value, null, "A missing-value example must carry a null value");
  assert.ok(JSON.stringify(contractExample).length < 600,
    "The contract example must not scale with the applicable field count");
  // `allowedValues` is overloaded: only enum fields hold legal values there. Number and array fields
  // hold constraints such as "0_to_1" or "positive_integer", and leaking them as choices made the
  // model emit those tokens as values, which the ontology then rejected as a value-type error.
  const numberPrompt = publicFieldPrompt(applicableFields.find((field) => field.dataType === "number"));
  assert.equal(numberPrompt.allowedValues, undefined,
    "Non-enum fields must not expose constraint tokens as allowed values");
  assert.match(numberPrompt.valueShape, /^JSON (number|integer)/, "Number fields must advertise a numeric shape");
  const enumPrompt = publicFieldPrompt(applicableFields.find((field) => field.dataType === "enum"));
  assert.ok(Array.isArray(enumPrompt.allowedValues) && enumPrompt.allowedValues.length > 0,
    "Enum fields must still expose their real allowed values");
  assert.equal(enumPrompt.valueShape, undefined, "Enum fields must not advertise a value shape");
  assert.equal(publicFieldPrompt(applicableFields.find((field) => field.dataType === "string")).valueShape, "free-form string",
    "String fields must advertise free text");
  assert.match(publicFieldPrompt(applicableFields.find((field) => field.dataType === "array")).valueShape, /^JSON array/,
    "Array fields must advertise a JSON array shape");
  assert.equal(VISUAL_ONTOLOGY_VERSION, getOntologyCatalog().version, "The adapter must use the public ontology version");
  console.log(JSON.stringify({ ok: true, cases: 47 }, null, 2));
}

main().catch((error) => { console.error(error); process.exit(1); });
