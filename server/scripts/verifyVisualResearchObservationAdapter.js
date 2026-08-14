const assert = require("node:assert/strict");
const { selectApplicableFields } = require("../visualOntology/annotationSchema");
const { VISUAL_ONTOLOGY_VERSION } = require("../visualOntology/ontologyCatalog");
const { createVisualResearchObservationAdapter } = require("../agents/visualResearchObservationAdapter");
const { analyzeResearchImage } = require("../agents/promptVisualAnalyzer");

const context = { category: "face", slotId: "hero", hasCopy: true, hasPerson: true, hasProps: false, isSuite: true, isComparison: false, isSkuSeries: false };
const sample = { id: "sample-1" };
const asset = { id: "asset-1", mimeType: "image/png", url: "data:image/png;base64,iVBORw0KGgo=" };
const fields = selectApplicableFields(context);
const fieldContract = fields.map(({ fieldId, nameZh, definition, evidenceType, dataType, allowedValues }) => ({ fieldId, nameZh, definition, evidenceType, dataType, allowedValues }));
const validModelPayload = {
  schemaVersion: "visual-research-observation-v1",
  sampleId: "sample-1",
  ontologyVersion: VISUAL_ONTOLOGY_VERSION,
  openDescription: "A centered cosmetics hero image with a person and product.",
  values: fields.map((field) => ({ fieldId: field.fieldId, state: "unknown", value: null, confidence: 0, evidenceRegions: [] })),
  anomalies: [],
  modelMeta: { provider: "model", requestedModel: "model", resolvedModel: "model", latencyMs: 0, usage: { totalTokens: 0 } }
};

async function expectCode(action, code, message) {
  await assert.rejects(action, (error) => error?.code === code, message);
}

async function main() {
  let captured;
  let calls = 0;
  const adapter = createVisualResearchObservationAdapter({
    requestVisionContract: async (request) => {
      calls += 1;
      captured = request;
      return { data: validModelPayload, meta: { provider: "mock", requestedModel: "vision-test", resolvedModel: "vision-test", latencyMs: 9, usage: { totalTokens: 12 } } };
    },
    clock: () => new Date("2026-08-14T00:00:00.000Z")
  });
  const result = await adapter.analyzeVisualResearchImage({ sample, asset, context, providerConfig: { provider: "mock", model: "vision-test" } });
  assert.equal(calls, 1, "the successful observation uses one vision request");
  assert.equal(captured.assets.length, 1);
  assert.equal(captured.assets[0], asset);
  assert.equal(captured.task.fields.length, selectApplicableFields(context).length);
  assert.deepEqual(captured.task.fields, fieldContract, "the request includes the exact applicable ontology definitions and allowed values");
  assert.equal(captured.task.sampleId, "sample-1");
  assert.deepEqual(captured.task.context, context);
  assert.equal(captured.task.requestedAt, "2026-08-14T00:00:00.000Z");
  assert.match(captured.task.instructions, /direct visual observations only/i);
  assert.match(captured.task.instructions, /normalized evidenceRegions rectangles/i);
  assert.match(captured.task.instructions, /commercial-causality/i);
  assert.equal(result.schemaVersion, "visual-research-observation-v1");
  assert.equal(result.modelMeta.provider, "mock", "transport provenance replaces model-provided metadata");

  let deterministicCalls = 0;
  const mockTransportResult = await analyzeResearchImage({
    assets: [asset], task: captured.task, providerConfig: { provider: "mock", model: "vision-test" },
    deterministicAnalyzer: async (request) => {
      deterministicCalls += 1;
      assert.equal(request.task.sampleId, "sample-1");
      return { data: validModelPayload, meta: { provider: "mock", requestedModel: "vision-test", resolvedModel: "vision-test", latencyMs: 0, usage: { totalTokens: 0 } } };
    }
  });
  assert.equal(deterministicCalls, 1, "mock research analysis uses the injected deterministic analyzer");
  assert.equal(mockTransportResult.data.sampleId, "sample-1");

  const configKeys = ["VISUAL_ANALYZER_PROVIDER", "VISUAL_ANALYZER_MODEL", "PROMPT_PROVIDER_VISION_PROVIDER_BASE_URL", "PROMPT_PROVIDER_VISION_PROVIDER_API_KEY"];
  const originalConfig = Object.fromEntries(configKeys.map((key) => [key, process.env[key]]));
  configKeys.forEach((key) => delete process.env[key]);
  let providerRequest;
  try {
    const configuredResult = await createVisualResearchObservationAdapter().analyzeVisualResearchImage({
      sample,
      asset,
      context,
      providerConfig: {
        provider: "vision-provider",
        baseUrl: "https://caller.example/v1",
        apiKey: "test-key",
        model: "caller-model",
        fetchImpl: async (url, options) => {
          providerRequest = { url, body: JSON.parse(options.body) };
          return { ok: true, status: 200, json: async () => ({ model: "vision-resolved", choices: [{ message: { content: JSON.stringify(validModelPayload) }, finish_reason: "stop" }] }) };
        }
      }
    });
    assert.equal(providerRequest.url, "https://caller.example/v1/chat/completions", "public analysis uses the caller-supplied provider endpoint");
    assert.equal(providerRequest.body.model, "caller-model", "public analysis uses the caller-supplied model");
    assert.equal(providerRequest.body.messages[1].content.length, 2, "configured analysis sends one text task and one image block through the existing transport");
    assert.equal(providerRequest.body.messages[1].content[1].type, "image_url");
    assert.equal(configuredResult.modelMeta.requestedModel, "caller-model");
    assert.equal(configuredResult.modelMeta.resolvedModel, "vision-resolved");
    assert.ok(Number.isFinite(configuredResult.modelMeta.latencyMs));
  } finally {
    configKeys.forEach((key) => {
      if (originalConfig[key] === undefined) delete process.env[key];
      else process.env[key] = originalConfig[key];
    });
  }

  const missingFieldAdapter = createVisualResearchObservationAdapter({
    requestVisionContract: async () => ({
      data: { ...validModelPayload, values: validModelPayload.values.slice(1) },
      meta: { provider: "mock", requestedModel: "vision-test", resolvedModel: "vision-test", latencyMs: 9, usage: { totalTokens: 12 } }
    }),
    clock: () => new Date("2026-08-14T00:00:00.000Z")
  });
  await expectCode(() => missingFieldAdapter.analyzeVisualResearchImage({ sample, asset, context, providerConfig: { provider: "mock", model: "vision-test" } }), "VISUAL_RESEARCH_OBSERVATION_INVALID", "missing ontology field response is rejected");

  console.log(JSON.stringify({ ok: true, fields: fields.length, validTransportCalls: calls, deterministicCalls, configuredProviderCalls: 1, rejectedResponses: 1 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
