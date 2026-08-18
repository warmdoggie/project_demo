const COPY_LABEL = /(?:headline|callout|tagline|slogan|caption|typography\s*text|graphic\s*text|advertising\s*copy|ad\s*copy|copy\s*text|广告标题|标题|标注文字|排版文字|图形文字|广告文案|宣传语|口号)/iu;
const RENDER_DIRECTIVE = /(?:render|add|display|show|write|place|include|insert|overlay|print|呈现|添加|展示|写入|放置|插入|叠加|生成)/iu;
const COMMERCIAL_CLAIM = /(?:buy\s*now|shop\s*now|best\s*seller|bestseller|limited\s*offer|guaranteed\s*results?|#\s*1(?:\s+choice)?|number\s+one|must[-\s]?have|立即购买|马上购买|热销|畅销|销量第一|限时优惠|限时特惠|保证(?:效果|结果)|第一选择|首选)/iu;
const LABELED_COPY = /(?:headline|callout|tagline|slogan|caption|typography\s*text|graphic\s*text|广告标题|标题|标注文字|排版文字|图形文字|广告文案|宣传语|口号)\s*[:：=]\s*\S+/iu;
const VISIBLE_WORDING = /(?:visible\s+(?:words?|text|wording|letterforms?|lettering)|(?:words?|text|wording|letterforms?|lettering|wordmark)\s+(?:that\s+)?(?:spell|spells|spelling|read|reads|reading|say|says|saying)|(?:可见|显示|呈现|写有|写着|拼出|拼写)(?:的)?(?:文字|字样|文案|词句|字形))/iu;
const WORDMARK_VALUE = /\bwordmark\s+(?!(?:inspired|style|shape|geometry|motif|rhythm|treatment)\b)["'“”‘’\p{L}\p{N}]/iu;
const QUOTED_COPY_INTENT = /(?:headline|callout|tagline|slogan|caption|wordmark|visible\s+(?:words?|text)|标题|标注文字|宣传语|口号)[^\n]{0,80}["“‘][^"”’\n]+["”’]/iu;

function stringsWithPaths(value, path = "value", result = []) {
  if (typeof value === "string") {
    result.push({ path, text: value });
    return result;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => stringsWithPaths(item, `${path}.${index}`, result));
    return result;
  }
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) stringsWithPaths(item, `${path}.${key}`, result);
  }
  return result;
}

function findCommercialCopySemantics(value, path = "value") {
  return stringsWithPaths(value, path).filter(({ text }) => {
    const normalized = text.normalize("NFKC");
    return COMMERCIAL_CLAIM.test(normalized)
      || LABELED_COPY.test(normalized)
      || VISIBLE_WORDING.test(normalized)
      || WORDMARK_VALUE.test(normalized)
      || QUOTED_COPY_INTENT.test(normalized)
      || (COPY_LABEL.test(normalized) && RENDER_DIRECTIVE.test(normalized));
  });
}

module.exports = { findCommercialCopySemantics };
