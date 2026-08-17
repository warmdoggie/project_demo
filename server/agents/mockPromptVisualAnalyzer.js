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

async function analyzeDirect({ assets }) {
  const imageIndexes = assets.map((_, index) => index + 1);
  return {
    data: {
      summary: `这组图片包含 ${assets.length} 张有序素材，报告仅描述可见画面。`,
      composition: ["主体与留白形成清晰稳定的构图关系。"],
      layout: ["信息按视觉层级有序排列。"],
      visualElements: ["画面元素与背景保持明确区分。"],
      colorAndLighting: ["色彩与光线共同维持统一的视觉氛围。"],
      copyAndTypography: ["可见文案与主体之间保持清晰间距。"],
      reusablePatterns: [{ pattern: "主体、留白与文案区保持清晰层级", imageIndexes, confidence: 1 }],
      differences: ["各图差异按输入顺序在逐图简述中记录。"],
      perImage: imageIndexes.map((imageIndex) => ({ imageIndex, note: `图 ${imageIndex} 保持清晰的主体层级。` }))
    },
    meta: { provider: "mock", requestedModel: "mock", resolvedModel: "mock", providerLatencyMs: 0 },
    sourceAssetIds: assets.map((asset) => asset.id)
  };
}

module.exports = { analyzeDirect, analyzeProduct, analyzeStyle };
