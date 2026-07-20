async function analyzeProduct({ assets }) {
  return {
    data: {
      productCount: 1,
      geometry: { containerShape: "reference-defined", capShape: "reference-defined", proportions: "reference-defined" },
      materials: ["reference-defined"], colors: [], identityAnchors: [], uncertainties: []
    },
    meta: { provider: "mock", requestedModel: "mock", resolvedModel: "mock", providerLatencyMs: 0 },
    sourceAssetIds: assets.map((asset) => asset.id)
  };
}

async function analyzeStyle({ assets }) {
  return {
    data: {
      sourceType: "image_reference",
      composition: { layoutFamily: "clean commercial", visualDensity: "low", negativeSpace: "top_left" },
      camera: { viewAngle: "front_three_quarter", lensCharacter: "commercial product" },
      lighting: { key: "soft upper left", contrast: "medium", shadow: "soft grounded" },
      palette: { dominant: ["soft white"], accent: [], relationship: "neutral" },
      materials: [], typography: { hierarchy: "single headline", character: "modern sans serif" },
      graphicMotifs: [], sourceAssetIds: assets.map((asset) => asset.id),
      excludedIdentity: ["reference product", "reference logo", "reference package text"]
    },
    meta: { provider: "mock", requestedModel: "mock", resolvedModel: "mock", providerLatencyMs: 0 }
  };
}

module.exports = { analyzeProduct, analyzeStyle };
