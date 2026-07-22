const { createHttpError } = require("../utils/errors");

function fail(message, details = {}) {
  throw createHttpError(400, "VALIDATION_ERROR", message, {
    ...details,
    repairable: true,
    issues: details.issues || [{ field: "creativeSuite", issueType: "semantic" }]
  });
}

function coreDimensions(item) {
  return [
    item.composition?.layoutType,
    item.composition?.productCount,
    item.composition?.productAnchor,
    `${item.camera?.shotType}/${item.camera?.viewAngle}`,
    `${item.background?.type}/${item.background?.environment || "none"}`
  ];
}

function validateSlotSemantics(item, slot) {
  const direction = `${item.creativeDirection || ""} ${slot.userDirection || ""}`.toLowerCase();
  if (slot.slotType === "usage_scene" && !["human_interaction", "contextual_use"].includes(item.composition?.layoutType)) {
    fail("使用场景图必须包含真实人物或环境交互，不能退化为普通产品摆拍", { slotInstanceId: slot.slotInstanceId });
  }
  if (slot.slotType === "comparison" && /(使用前后|佩戴前后|before\s*\/?\s*after)/i.test(slot.userDirection || "")) {
    const hasBeforeAfterNarrative = /(使用前|佩戴前|before)/i.test(direction) && /(使用后|佩戴后|after)/i.test(direction);
    if (!hasBeforeAfterNarrative) {
      fail("使用前后对比必须呈现同一对象的前后状态，不能用两个颜色或 SKU 代替", { slotInstanceId: slot.slotInstanceId });
    }
  }
  if (slot.slotType === "product_detail" && !["macro_detail", "detail_inset"].includes(item.composition?.layoutType)) {
    fail("产品细节图必须使用微距或局部放大构图", { slotInstanceId: slot.slotInstanceId });
  }
}

function validatePromptSuiteDiversity(items = [], slots = []) {
  const slotsById = new Map(slots.map((slot) => [slot.slotInstanceId || slot.id, slot]));
  for (const item of items) {
    const slot = slotsById.get(item.slotInstanceId || item.slotId) || { slotType: item.slotType || item.slotId };
    validateSlotSemantics(item, slot);
  }
  for (let leftIndex = 0; leftIndex < items.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < items.length; rightIndex += 1) {
      const left = items[leftIndex];
      const right = items[rightIndex];
      const leftCore = coreDimensions(left);
      const rightCore = coreDimensions(right);
      const sameCount = leftCore.filter((value, index) => value === rightCore[index]).length;
      if (sameCount >= 4) {
        fail("套图创意过度相似，请改变构图、主体位置、镜头或背景", {
          conflictingSlotIds: [left.slotInstanceId || left.slotId, right.slotInstanceId || right.slotId],
          matchingDimensions: sameCount
        });
      }
    }
  }
  return items;
}

module.exports = { validatePromptSuiteDiversity };
