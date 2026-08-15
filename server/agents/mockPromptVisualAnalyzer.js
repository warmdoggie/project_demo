async function analyzeProduct({ assets }) {
  return {
    data: {
      productCount: 1,
      geometry: { containerShape: "参考图所示瓶身", capShape: "参考图所示瓶盖", proportions: "参考图所示比例" },
      materials: ["参考图所示材质"], colors: [], identityAnchors: [], uncertainties: []
    },
    meta: { provider: "mock", requestedModel: "mock", resolvedModel: "mock", providerLatencyMs: 0 },
    sourceAssetIds: assets.map((asset) => asset.id)
  };
}

async function analyzeStyle({ assets }) {
  return {
    data: {
      sourceType: "image_reference",
      composition: { layoutFamily: "简洁商业构图", visualDensity: "low", negativeSpace: "top_left" },
      camera: { viewAngle: "front_three_quarter", lensCharacter: "商业产品镜头" },
      lighting: { key: "左上方柔光", contrast: "medium", shadow: "柔和落地阴影" },
      palette: { dominant: ["柔和白色"], accent: [], relationship: "中性关系" },
      materials: [], typography: { hierarchy: "单行标题", character: "现代无衬线" },
      graphicMotifs: [], sourceAssetIds: assets.map((asset) => asset.id),
      excludedIdentity: ["参考产品", "参考标志", "参考包装文字"]
    },
    meta: { provider: "mock", requestedModel: "mock", resolvedModel: "mock", providerLatencyMs: 0 }
  };
}

module.exports = { analyzeProduct, analyzeStyle };
