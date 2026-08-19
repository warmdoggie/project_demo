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

async function analyzeProductIdentity({ assets }) {
  const legacy = await analyzeProduct({ assets });
  const canonical = assets[0];
  return {
    data: {
      productVisualIr: legacy.data,
      visualAnalysis: {
        productCount: 1,
        referenceAssets: assets.map((asset, index) => ({
          assetId: asset.id,
          role: index === 0 ? "canonical_product_identity" : "product_identity_detail",
          view: index === 0 ? "front" : "detail",
          confidence: 1
        })),
        components: [{
          componentId: "product_body", type: "body", name: "参考图所示产品主体", parentComponentId: null,
          geometry: "参考图所示瓶身", material: "参考图所示材质", color: "参考图所示颜色",
          evidence: [{ assetId: canonical.id, region: [0, 0, 1, 1], confidence: 1 }]
        }],
        relations: [], textAnchors: [], logoAnchors: [], colorRegions: [], materialRegions: [],
        visualObservations: [], uncertainties: [], blockingIssues: []
      }
    },
    meta: { ...legacy.meta, contractVersion: "product_identity_analysis.v1" },
    sourceAssetIds: legacy.sourceAssetIds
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

module.exports = { analyzeDirect, analyzeProduct, analyzeProductIdentity, analyzeStyle };
