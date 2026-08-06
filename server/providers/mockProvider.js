const MOCK_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+3n0YVQAAAABJRU5ErkJggg==", "base64");

async function generate(input) {
  const count = input.requestedCount || 1;
  const delay = Number(process.env.MOCK_GENERATION_DELAY_MS || 0);
  if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  if (Number(process.env.MOCK_FAIL_SLOT_INDEX) === Number(input.slotIndex)) {
    throw new Error(`Mock slot ${input.slotIndex} failed`);
  }

  return {
    outputs: Array.from({ length: count }, (_, index) => ({
      body: MOCK_PNG,
      fileName: `mock-generated-${index + 1}.png`,
      mimeType: "image/png",
      size: MOCK_PNG.length,
      metadata: {
        provider: "mock",
        imageType: input.imageType,
        promptPreview: input.prompt?.userPrompt?.slice(0, 120) || "",
        operationMode: input.operationMode,
        sourceAssetId: input.assetRoles?.sourceImageId,
        replacementReferenceIds: input.assetRoles?.replacementReferenceIds || [],
        editRegion: input.editRegion,
        precisionFidelityChecks: input.operationMode === "exact_edit" ? [
          { key: "source_preservation", state: "match", score: 1, reason: "Mock exact-edit contract preserved the source" },
          { key: "product_facts", state: "match", score: 1, reason: "Mock exact-edit contract preserved product facts" },
          { key: "replacement_match", state: "match", score: 1, reason: "Mock exact-edit contract used the replacement role" },
          { key: "local_blend", state: "match", score: 1, reason: "Mock exact-edit contract completed the local edit" }
        ] : undefined
      }
    }))
  };
}

module.exports = {
  generate
};
