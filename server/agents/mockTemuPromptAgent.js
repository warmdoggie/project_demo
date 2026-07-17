const ENGLISH_COPY = {
  hero: "Beauty That Speaks for Itself",
  usage_scene: "Made for Your Everyday Look",
  multi_angle: "Designed in Every Detail",
  ambient_scene: "Elevate Your Beauty Routine",
  model: "See the Look Come Alive",
  core_selling_point: "Color Meets Comfortable Wear",
  product_detail: "A Closer Look at Every Detail",
  comparison: "See the Visible Difference",
  dimensions: "Sized for Your Daily Routine",
  specification_table: "Product Details at a Glance",
  accessories: "Everything Included",
  craft: "Crafted with Care",
  sku_series: "Find Your Perfect Match",
  ingredients: "Know What Is Inside",
  usage_advice: "Simple Steps for a Better Look",
  after_sales: "Shop with Confidence",
  purchase_guide: "Complete Your Look Today"
};

function buildChinesePrompt({ facts, slot, visualStyle }) {
  const lockedFacts = slot.requiredLockedFacts || facts.lockedText;
  const locked = lockedFacts.length ? lockedFacts.join("、") : "产品标准图中的全部文字";
  const claimConstraint = slot.restrictedClaim ? "仅表达已登记卖点，不得夸大或新增功效。" : "";
  return [
    `为 TEMU 商品 ${facts.productName} 制作${slot.title}。`,
    `视觉风格：${visualStyle || "干净、专业的商业彩妆摄影"}。`,
    `严格参考产品标准图，必须原样保留：${locked}。`,
    "包装形态、Logo、色号、容量、规格与标签位置保持一致，包装文字不得改写，不得新增 SKU、色号或功效。",
    claimConstraint,
    "画面中的广告文案使用英文，产品主体清晰，适合 TEMU 商品展示。"
  ].filter(Boolean).join("");
}

async function planSlots({ facts, slots, styleReferenceAssetIds = [], visualStyle = "" }) {
  return {
    items: slots.map((slot) => ({
      slotId: slot.id,
      objective: slot.description,
      composition: `${slot.title}构图，突出产品主体并预留英文文案安全区域`,
      englishAdCopy: ENGLISH_COPY[slot.id],
      chinesePrompt: buildChinesePrompt({ facts, slot, visualStyle }),
      negativePrompt: "错误 Logo，错误色号，错误包装文字，变形包装，新增配件，中文广告文案，拼写错误，夸大功效",
      lockedFacts: [...(slot.requiredLockedFacts || facts.lockedText)],
      standardAssetIds: [...facts.sourceAssetIds],
      styleReferenceAssetIds: [...styleReferenceAssetIds]
    }))
  };
}

module.exports = {
  planSlots
};
