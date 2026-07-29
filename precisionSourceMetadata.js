(function precisionSourceMetadataModule() {
  const operationLabels = Object.freeze({
    object_replacement: "指定物体替换",
    product_retouch: "产品精修",
    background_change: "背景更换",
    model_change: "模特修改",
    local_effect: "局部效果",
    layout_refinement: "精确排版"
  });

  function positiveInteger(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? Math.round(number) : 0;
  }

  function normalizedDimensions(dimensions) {
    const width = positiveInteger(dimensions?.width);
    const height = positiveInteger(dimensions?.height);
    return width && height ? { width, height } : null;
  }

  function greatestCommonDivisor(left, right) {
    let a = left;
    let b = right;
    while (b) [a, b] = [b, a % b];
    return a;
  }

  function aspectRatio(width, height) {
    const dimensions = normalizedDimensions({ width, height });
    if (!dimensions) return "";
    const divisor = greatestCommonDivisor(dimensions.width, dimensions.height);
    return `${dimensions.width / divisor}:${dimensions.height / divisor}`;
  }

  function deliveryLabel(dimensions) {
    const normalized = normalizedDimensions(dimensions);
    if (!normalized) return "随原稿";
    return `${normalized.width} × ${normalized.height} · ${aspectRatio(normalized.width, normalized.height)}`;
  }

  function automaticBrief({ itemNumber = 1, operationType, dimensions } = {}) {
    const normalized = normalizedDimensions(dimensions);
    const sequence = String(Math.max(1, positiveInteger(itemNumber) || 1)).padStart(2, "0");
    const operationLabel = operationLabels[operationType] || "按需精修";
    return {
      title: `精修项 ${sequence} · ${operationLabel}`,
      imageType: "main",
      outputSize: normalized ? `${normalized.width} × ${normalized.height}` : "随原稿"
    };
  }

  const api = { aspectRatio, automaticBrief, deliveryLabel };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.PrecisionSourceMetadata = api;
})();
