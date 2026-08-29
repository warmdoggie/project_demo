const { createHttpError } = require("../utils/errors");

const HAN = /[\u3400-\u9fff]/u;
const HAN_CHARACTER = /[\u3400-\u9fff]/gu;
const LATIN_WORD = /[A-Za-z]{2,}/u;

const REVIEW_LABELS = Object.freeze({
  product_name: "产品名称", brand: "品牌", package_text: "包装文字", selling_point: "产品卖点", ingredient: "产品成分", accessory: "配件", craft: "工艺", usage_advice: "使用建议", after_sales: "售后服务", specification: "规格", dimensions: "产品尺寸", model_profile: "模特信息", registered_sku: "已登记商品编号", sku_label: "商品编号标签", sku_color: "商品编号颜色", sku_specification: "商品编号规格", sku_specific_fact: "商品编号专属事实",
  hero: "高端产品主视觉", usage_scene: "真实使用场景", multi_angle: "多角度展示", ambient_scene: "氛围场景", model: "模特效果", core_selling_point: "核心卖点", product_detail: "产品细节", comparison: "效果对比", dimensions: "尺寸规格", specification_table: "规格参数", accessories: "配件展示", craft: "工艺说明", sku_series: "商品编号系列", ingredients: "成分说明", usage_advice: "使用方法", after_sales: "售后保障", purchase_guide: "购买指引",
  single_focus: "单一视觉中心", human_interaction: "人物与产品互动", contextual_use: "真实环境使用", angle_grid: "多角度网格", radial_angles: "放射式多角度", atmospheric_focus: "氛围主视觉", layered_still_life: "分层静物", model_interaction: "模特互动", beauty_closeup: "美妆局部特写", benefit_callout: "卖点标注", macro_detail: "微距细节", detail_inset: "局部放大框", split_comparison: "左右分栏对比", paired_comparison: "成对对比", dimension_diagram: "尺寸标注图", specification_panel: "规格信息面板", included_items_grid: "内含物网格", process_steps: "工艺步骤", craft_detail: "工艺细节", sku_lineup: "商品编号陈列", sku_grid: "商品编号网格", ingredient_callouts: "成分标注", instruction_steps: "使用步骤", service_badges: "服务标识", purchase_steps: "购买步骤", choice_guide: "选择指南",
  center: "画面中心", center_left: "画面左中部", center_right: "画面右中部", distributed: "均匀分布", lower_center: "画面下方中心", top_left: "左上方", top_right: "右上方", top_center: "上方中心", bottom_center: "下方中心", bottom_left: "左下方", bottom_right: "右下方", side_panel: "侧边信息区", foreground_left: "前景左侧", foreground_right: "前景右侧", background_left: "背景左侧", background_right: "背景右侧",
  foreground_product: "前景产品", foreground_prop: "前景道具", midground_product: "中景产品", midground_prop: "中景道具", background_graphics: "背景图形", background_environment: "背景环境",
  medium_closeup: "中近景", closeup: "近景", wide: "广角全景", full: "完整全景", macro: "微距", detail: "细节特写", grid: "网格式镜头", front: "正面", front_three_quarter: "正面四分之三角度", side: "侧面", top_down: "俯拍", low_angle: "低角度仰拍", eye_level: "平视", multiple: "多个有效角度", low: "低", medium: "中等", high: "高", shallow: "浅景深", deep: "深景深", commercial_product: "商业产品镜头", macro_product: "微距产品镜头", lifestyle: "生活方式镜头", portrait: "人像镜头",
  softbox_left: "柔光箱左侧主光", softbox_right: "柔光箱右侧主光", soft_top: "顶部柔光", window_left: "左侧窗光", window_right: "右侧窗光", frontal_soft: "正面柔光", soft_front: "正面柔和补光", soft_left: "左侧柔和补光", soft_right: "右侧柔和补光", bounce_front: "正面反射补光", none: "无补光", soft_ground_shadow: "柔和落地阴影", soft_directional_shadow: "柔和方向阴影", minimal_shadow: "极简阴影", natural_shadow: "自然阴影",
  studio_gradient: "摄影棚渐变背景", studio_solid: "纯色摄影棚背景", contextual: "真实语境场景", split: "分割背景", infographic: "信息图背景", transparent: "透明背景", white: "纯白背景", texture: "材质纹理背景", studio: "摄影棚", tabletop: "桌面", vanity: "梳妆台", bathroom: "浴室", interior: "室内", outdoor: "户外",
  brand_primary: "品牌主色", brand_secondary: "品牌辅助色", soft_white: "柔和白", pure_white: "纯白", neutral_gray: "中性灰", warm_neutral: "暖中性色", cool_neutral: "冷中性色", black: "黑色", clean: "干净细腻", matte: "哑光", glossy: "光泽", paper: "纸张", stone: "石材", fabric: "织物", subtle_grain: "细微颗粒",
  decorative: "装饰性道具", surface: "承托表面", contextual: "场景道具", "soft acrylic pedestal": "柔和亚克力展台", "acrylic pedestal": "亚克力展台", "mirror pedestal": "镜面展台", "stone surface": "石材表面", "fabric surface": "织物表面", single: "单件展示", paired: "成对展示", compact: "紧凑展示", series: "系列展示", partial: "部分遮挡", left: "左对齐", right: "右对齐",
  LOGO: "标志", Logo: "标志", SKU: "商品编号", TEMU: "特木平台"
});

const FIELD_REVIEW_LABELS = Object.freeze({
  "productPresentation.contactSurface.soft acrylic pedestal": "柔和亚克力展台",
  "productPresentation.contactSurface.acrylic pedestal": "亚克力展台",
  "productPresentation.contactSurface.mirror pedestal": "镜面展台",
  "productPresentation.contactSurface.stone surface": "石材表面",
  "productPresentation.contactSurface.fabric surface": "织物表面",
  "productPresentation.contactSurface.none": "无接触面",
  "productPresentation.contactSurface.handheld": "手持",
  "productPresentation.contactSurface.in_use": "使用中",
  "productPresentation.contactSurface.natural_surface": "自然承托面",
  "productPresentation.contactSurface.designed_surface": "设计承托面",
  "background.type.contextual": "真实语境场景",
  "background.type.lifestyle": "生活方式场景",
  "background.texture.texture": "材质纹理",
  "props.type.contextual": "场景道具",
  "lighting.fillLight.none": "无补光",
  "productPresentation.occlusion.none": "无遮挡",
  "camera.depthOfField.medium": "中等景深",
  "copy.alignment.center": "居中对齐"
});

const DEFAULT_COPY_MEANINGS = Object.freeze({
  hero: "发现产品细节", usage_scene: "专为日常使用而设计", multi_angle: "查看每个角度", ambient_scene: "生来出众", model: "查看完整效果", core_selling_point: "探索产品", product_detail: "近距离查看", comparison: "比较产品细节", dimensions: "产品尺寸", specification_table: "产品规格", accessories: "包装内含物", craft: "用心制作", sku_series: "探索产品系列", ingredients: "产品成分", usage_advice: "使用方法", after_sales: "客户支持", purchase_guide: "选择适合的选项"
});

function scrubAllowedOriginals(value, { allowedOriginals = [], allowedIdentifiers = [], originalSources = [] } = {}) {
  let scrubbed = String(value || "");
  [...new Set([...allowedOriginals, ...allowedIdentifiers, ...sourceAuthorizedFragments(value, originalSources)].map((item) => String(item || "").trim()).filter(Boolean))]
    .sort((left, right) => right.length - left.length)
    .forEach((original) => {
      let cursor = 0;
      let next = "";
      while (cursor < scrubbed.length) {
        const index = scrubbed.indexOf(original, cursor);
        if (index < 0) {
          next += scrubbed.slice(cursor);
          break;
        }
        const startsWithLatin = /[A-Za-z0-9]/.test(original[0]);
        const endsWithLatin = /[A-Za-z0-9]/.test(original.at(-1));
        const bounded = (!startsWithLatin || !/[A-Za-z0-9]/.test(scrubbed[index - 1] || ""))
          && (!endsWithLatin || !/[A-Za-z0-9]/.test(scrubbed[index + original.length] || ""));
        if (bounded) {
          next += scrubbed.slice(cursor, index);
          cursor = index + original.length;
        } else {
          next += scrubbed.slice(cursor, index + 1);
          cursor = index + 1;
        }
      }
      scrubbed = next;
    });
  return scrubbed;
}

function buildAuthorizedOriginals(groups = {}) {
  return [...new Set(Object.values(groups).flatMap((values) => (
    Array.isArray(values) ? values : [values]
  )).map((value) => String(value || "").trim()).filter(Boolean))];
}

function containsBoundedOriginal(value, original) {
  let cursor = 0;
  while (cursor < value.length) {
    const index = value.indexOf(original, cursor);
    if (index < 0) return false;
    const startsWithLatin = /[A-Za-z0-9]/.test(original[0]);
    const endsWithLatin = /[A-Za-z0-9]/.test(original.at(-1));
    if ((!startsWithLatin || !/[A-Za-z0-9]/.test(value[index - 1] || ""))
      && (!endsWithLatin || !/[A-Za-z0-9]/.test(value[index + original.length] || ""))) return true;
    cursor = index + 1;
  }
  return false;
}

function sourceAuthorizedFragments(value, sources = []) {
  const target = String(value || "");
  const sourceValues = sources.map((source) => String(source?.value || "").trim()).filter(Boolean);
  if (!target || !sourceValues.length) return [];
  const words = [...target.matchAll(/[A-Za-z][A-Za-z0-9]*/g)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length
  }));
  const fragments = [];
  let start = 0;
  while (start < words.length) {
    let longest = null;
    let longestEnd = start - 1;
    for (let end = start; end < words.length; end += 1) {
      if (end > start && !/^[\s-]+$/.test(target.slice(words[end - 1].end, words[end].start))) break;
      const candidate = target.slice(words[start].start, words[end].end);
      if (sourceValues.some((source) => containsBoundedOriginal(source, candidate))) {
        longest = candidate;
        longestEnd = end;
      }
    }
    if (longest) fragments.push(longest);
    start = longest ? longestEnd + 1 : start + 1;
  }
  return buildAuthorizedOriginals({ fragments });
}

function userOriginalSource({ sourceType = "user_direction", sourceId, value } = {}) {
  const normalizedId = String(sourceId || "").trim();
  const normalizedValue = String(value || "").trim();
  if (!normalizedId || !normalizedValue) return null;
  return {
    sourceType,
    sourceId: normalizedId,
    value: normalizedValue
  };
}

function buildCreativeOriginalSources(slots = [], { visualStyle } = {}) {
  return Object.fromEntries(slots.map((slot) => {
    const sourceId = String(slot?.slotInstanceId || slot?.id || "").trim();
    return [sourceId, [
      userOriginalSource({ sourceId, value: slot?.userDirection }),
      userOriginalSource({ sourceType: "user_visual_style", sourceId: "suite_visual_style", value: visualStyle })
    ].filter(Boolean)];
  }).filter(([sourceId]) => sourceId));
}

function originalSourceValues(sources = [], value = "") {
  return sourceAuthorizedFragments(value, sources);
}

function canonicalizeAllowedOriginalFragments(value, { allowedOriginals = [], allowedIdentifiers = [] } = {}) {
  const originals = [...new Set(allowedOriginals.map((item) => String(item || "").trim()).filter(Boolean))];
  const protectedValues = [...new Set([
    ...originals,
    ...allowedIdentifiers.map((item) => String(item || "").trim()).filter(Boolean)
  ])].sort((left, right) => right.length - left.length);
  const canonicalizeSegment = (segment) => segment.replace(/[A-Za-z]{2,}(?:[\s-]+[A-Za-z]{2,})+/g, (candidate) => {
    const candidateWords = candidate.match(/[A-Za-z]{2,}/g) || [];
    const matches = originals.filter((original) => {
      const originalWords = original.match(/[A-Za-z]{2,}/g) || [];
      return originalWords.some((word, start) => candidateWords.every((candidateWord, offset) => (
        originalWords[start + offset] === candidateWord
      )));
    });
    return matches.length === 1 ? matches[0] : candidate;
  });
  const input = String(value || "");
  let cursor = 0;
  let canonicalized = "";
  while (cursor < input.length) {
    let nextMatch = null;
    protectedValues.forEach((original) => {
      const index = input.indexOf(original, cursor);
      if (index < 0) return;
      if (!nextMatch || index < nextMatch.index || (index === nextMatch.index && original.length > nextMatch.original.length)) {
        nextMatch = { index, original };
      }
    });
    if (!nextMatch) return canonicalized + canonicalizeSegment(input.slice(cursor));
    canonicalized += canonicalizeSegment(input.slice(cursor, nextMatch.index)) + nextMatch.original;
    cursor = nextMatch.index + nextMatch.original.length;
  }
  return canonicalized;
}

function isGeneratedChinese(value, options = {}) {
  const normalized = String(value || "");
  return HAN.test(normalized) && !LATIN_WORD.test(scrubAllowedOriginals(normalized, options));
}

function isArtistFacingChinese(value, { minHanCharacters = 4 } = {}) {
  const normalized = String(value || "");
  return (normalized.match(HAN_CHARACTER) || []).length >= minHanCharacters;
}

function assertArtistFacingChinese(value, field, options = {}) {
  const normalized = String(value || "").trim();
  if (isArtistFacingChinese(normalized, options)) return normalized;
  throw createHttpError(400, "VALIDATION_ERROR", `${field} must include readable Simplified Chinese`, {
    field,
    repairable: options.repairable !== false,
    issues: [{
      field,
      issueType: "language",
      expected: `at least ${options.minHanCharacters || 4} Chinese characters; English names and terms are allowed`,
      actual: normalized.slice(0, 120)
    }]
  });
}

function localizeRegisteredReviewTokens(value, registeredTokens = []) {
  let localized = String(value || "");
  [...new Set([
    ...Object.keys(REVIEW_LABELS).filter((token) => token.includes("_")),
    ...registeredTokens
  ])]
    .map((token) => String(token || "").trim())
    .filter((token) => token && REVIEW_LABELS[token])
    .sort((left, right) => right.length - left.length)
    .forEach((token) => {
      const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      localized = localized.replace(
        new RegExp(`(^|[^A-Za-z0-9_])${escaped}(?=$|[^A-Za-z0-9_])`, "g"),
        (match, prefix) => `${prefix}${REVIEW_LABELS[token]}`
      );
    });
  return localized;
}

function assertGeneratedChinese(value, field, options = {}) {
  const normalized = String(value || "").trim();
  if (isGeneratedChinese(normalized, options)) return normalized;
  throw createHttpError(400, "VALIDATION_ERROR", `${field} must use Simplified Chinese`, {
    field,
    repairable: true,
    issues: [{ field, issueType: "language", expected: "Simplified Chinese", actual: normalized.slice(0, 120) }]
  });
}

function reviewLabel(value, field) {
  const normalized = String(value || "");
  const label = FIELD_REVIEW_LABELS[`${field}.${normalized}`] || REVIEW_LABELS[normalized];
  if (label) return label;
  throw createHttpError(400, "VALIDATION_ERROR", `Missing Chinese review label for ${field}`, {
    field,
    value,
    repairable: false,
    issues: [{ field, issueType: "missing_localization", expected: "registered Chinese label", actual: value }]
  });
}

function defaultCopyMeaning(slotId) {
  const meaning = DEFAULT_COPY_MEANINGS[slotId];
  if (meaning) return meaning;
  reviewLabel(slotId, `default copy meaning for ${slotId}`);
}

function assertChineseReviewPrompt(prompt, { slotInstanceId } = {}) {
  assertArtistFacingChinese(prompt, `${slotInstanceId}.renderedPromptText`, { minHanCharacters: 4, repairable: false });
  return prompt;
}

module.exports = { assertGeneratedChinese, assertArtistFacingChinese, assertChineseReviewPrompt, buildAuthorizedOriginals, buildCreativeOriginalSources, canonicalizeAllowedOriginalFragments, defaultCopyMeaning, isArtistFacingChinese, isGeneratedChinese, localizeRegisteredReviewTokens, originalSourceValues, reviewLabel, sourceAuthorizedFragments, userOriginalSource };
