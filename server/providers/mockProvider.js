function generateMockUrl(index, size) {
  const encodedSize = encodeURIComponent(size || "1:1");
  return `/mock/generated-${index + 1}.svg?size=${encodedSize}`;
}

async function generate(input) {
  const count = input.requestedCount || 1;

  return {
    outputs: Array.from({ length: count }, (_, index) => ({
      fileName: `mock-generated-${index + 1}.svg`,
      mimeType: "image/svg+xml",
      size: 0,
      storageType: "local",
      url: generateMockUrl(index, input.modelConfig?.size),
      thumbnailUrl: generateMockUrl(index, input.modelConfig?.size),
      metadata: {
        provider: "mock",
        imageType: input.imageType,
        promptPreview: input.prompt?.userPrompt?.slice(0, 120) || ""
      }
    }))
  };
}

module.exports = {
  generate
};
