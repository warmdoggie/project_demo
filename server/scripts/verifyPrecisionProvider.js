const assert = require("assert/strict");

async function main() {
  const {
    assertPrecisionCapabilities,
    getPrecisionCapabilities
  } = require("../providers/precisionProviderCapabilities");
  const generationProvider = require("../providers/generationProvider");

  assert.equal(getPrecisionCapabilities("mock").exactEdit, true);
  assert.equal(getPrecisionCapabilities("mock").multipleReferences, true);
  assert.throws(
    () => assertPrecisionCapabilities("gemini", {
      exactEdit: true,
      multipleReferences: true,
      roleAwareInputs: true,
      editRegion: true
    }),
    (error) => error.status === 409
      && error.code === "PROVIDER_CAPABILITY_UNSUPPORTED"
      && error.details.missingCapabilities.includes("exactEdit")
  );

  delete process.env.APIMART_EXACT_EDIT_ENABLED;
  assert.equal(getPrecisionCapabilities("apimart").exactEdit, false);
  process.env.APIMART_EXACT_EDIT_ENABLED = "true";
  assert.equal(getPrecisionCapabilities("apimart").exactEdit, true);

  await assert.rejects(
    generationProvider.generate({
      operationMode: "exact_edit",
      modelConfig: { provider: "gemini" },
      assetRoles: { sourceImageId: "asset-source", replacementReferenceIds: ["asset-apple"] },
      editRegion: { x: 0.5, y: 0.4, width: 0.2, height: 0.3 }
    }),
    (error) => error.code === "PROVIDER_CAPABILITY_UNSUPPORTED"
  );

  const mock = await generationProvider.generate({
    operationMode: "exact_edit",
    modelConfig: { provider: "mock", size: "1:1" },
    requestedCount: 1,
    slotIndex: 1,
    prompt: { userPrompt: "只替换苹果" },
    assetRoles: { sourceImageId: "asset-source", replacementReferenceIds: ["asset-apple"] },
    editRegion: { x: 0.5, y: 0.4, width: 0.2, height: 0.3 }
  });
  assert.equal(mock.outputs[0].metadata.operationMode, "exact_edit");
  assert.equal(mock.outputs[0].metadata.sourceAssetId, "asset-source");
  assert.deepEqual(mock.outputs[0].metadata.replacementReferenceIds, ["asset-apple"]);

  console.log(JSON.stringify({ ok: true, cases: 10 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
