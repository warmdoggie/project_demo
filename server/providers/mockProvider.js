function generateMockUrl(index, size) {
  const encodedSize = encodeURIComponent(size || "1:1");
  return `/mock/generated-${index + 1}.svg?size=${encodedSize}`;
}

async function generate(input) {
  const count = input.requestedCount || 1;
  const delay = Number(process.env.MOCK_GENERATION_DELAY_MS || 0);
  if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  if (Number(process.env.MOCK_FAIL_SLOT_INDEX) === Number(input.slotIndex)) {
    throw new Error(`Mock slot ${input.slotIndex} failed`);
  }

  return {
    outputs: Array.from({ length: count }, (_, index) => ({
      fileName: `mock-generated-${index + 1}.svg`,
      mimeType: "image/svg+xml",
      size: 0,
      storageType: "local",
      url: generateMockUrl((input.slotIndex || index + 1) - 1, input.modelConfig?.size),
      thumbnailUrl: generateMockUrl((input.slotIndex || index + 1) - 1, input.modelConfig?.size),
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
