const { createHttpError } = require("../utils/errors");
const { getSlotSkill } = require("./temuSlotSkills");

const CAMERA_PAIRS = Object.freeze([
  ["medium_closeup", "front_three_quarter"],
  ["closeup", "side"],
  ["wide", "top_down"],
  ["macro", "front"],
  ["detail", "low_angle"],
  ["full", "eye_level"],
  ["grid", "multiple"]
]);
const BACKGROUND_PAIRS = Object.freeze([
  ["studio_gradient", "studio"],
  ["lifestyle", "vanity"],
  ["white", null],
  ["studio_solid", "tabletop"],
  ["contextual", "bathroom"],
  ["split", null],
  ["infographic", null],
  ["texture", "interior"],
  ["transparent", null]
]);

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

function coreDimensionEntries(item) {
  const values = coreDimensions(item);
  return ["layoutType", "productCount", "productAnchor", "camera", "background"]
    .map((key, index) => ({ key, value: values[index] }));
}

function directiveCore(directive) {
  return [
    directive.layoutType,
    directive.productCount,
    directive.productAnchor,
    `${directive.shotType}/${directive.viewAngle}`,
    `${directive.backgroundType}/${directive.backgroundEnvironment || "none"}`
  ];
}

function candidateScore(candidate, assigned) {
  const candidateValues = directiveCore(candidate);
  const matches = assigned.map((existing) => {
    const existingValues = directiveCore(existing);
    return candidateValues.filter((value, index) => value === existingValues[index]).length;
  });
  return {
    maximum: matches.length ? Math.max(...matches) : 0,
    total: matches.reduce((sum, count) => sum + count, 0)
  };
}

function buildSuiteDiversityBlueprint(slots = []) {
  const blueprint = {};
  const assigned = [];
  [...slots]
    .sort((left, right) => Number(left.slotIndex || 0) - Number(right.slotIndex || 0))
    .forEach((slot) => {
      const slotInstanceId = slot.slotInstanceId || slot.id;
      const skill = slot.skill || getSlotSkill(slot.slotType || slot.id);
      const countRange = skill.compositionRules.productCount;
      const productCounts = countRange.min === countRange.max ? [countRange.min] : [countRange.min, countRange.max];
      const candidates = [];
      for (const layoutType of skill.compositionRules.allowedLayoutTypes) {
        for (const productAnchor of skill.compositionRules.allowedProductAnchors) {
          for (const productCount of productCounts) {
            for (const [shotType, viewAngle] of CAMERA_PAIRS) {
              for (const [backgroundType, backgroundEnvironment] of BACKGROUND_PAIRS) {
                candidates.push({
                  slotInstanceId,
                  layoutType,
                  productAnchor,
                  productCount,
                  shotType,
                  viewAngle,
                  backgroundType,
                  backgroundEnvironment
                });
              }
            }
          }
        }
      }
      candidates.sort((left, right) => {
        const leftScore = candidateScore(left, assigned);
        const rightScore = candidateScore(right, assigned);
        return leftScore.maximum - rightScore.maximum || leftScore.total - rightScore.total;
      });
      const selected = candidates[0];
      selected.instruction = `本图必须采用 ${selected.layoutType} 构图，产品位于 ${selected.productAnchor}，使用 ${selected.shotType}/${selected.viewAngle} 镜头和 ${selected.backgroundType} 背景，并与其他图位形成明显构图区分。`;
      blueprint[slotInstanceId] = selected;
      assigned.push(selected);
    });
  return blueprint;
}

function describeSuiteDiversityConflict(error) {
  return {
    conflictingSlotIds: error?.details?.conflictingSlotIds || [],
    matchingDimensionKeys: error?.details?.matchingDimensionKeys || []
  };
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
      const leftEntries = coreDimensionEntries(left);
      const rightEntries = coreDimensionEntries(right);
      const matchingDimensionKeys = leftEntries
        .filter((entry, index) => entry.value === rightEntries[index].value)
        .map((entry) => entry.key);
      const sameCount = matchingDimensionKeys.length;
      if (sameCount >= 4) {
        fail("套图创意过度相似，请改变构图、主体位置、镜头或背景", {
          conflictingSlotIds: [left.slotInstanceId || left.slotId, right.slotInstanceId || right.slotId],
          matchingDimensions: sameCount,
          matchingDimensionKeys
        });
      }
    }
  }
  return items;
}

module.exports = {
  buildSuiteDiversityBlueprint,
  describeSuiteDiversityConflict,
  validatePromptSuiteDiversity
};
