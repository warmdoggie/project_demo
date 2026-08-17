const PRIVATE_TEXT = /https?:\/\/|\b(?:api[_ -]?key|authorization|bearer\s+\S+|secret|password|object[_ -]?key|storage[_ -]?key|access[_ -]?key(?:[_ -]?id)?|accesskeyid|private[_ -]?(?:key|url|uri|link|address))\b|私有(?:链接|地址|密钥)|存储(?:键|密钥)|访问密钥/i;
const COMMERCIAL_CAUSALITY = /\b(?:will sell better|higher conversion|purchase behavior)\b|\b(?:increase[sd]?|improve[sd]?|boosts?|drives?|raises?|grows?|higher|better)\b.{0,24}\b(?:ctr|click[- ]?through rate|conversion(?:s| rate)?|sales?|gmv|revenue|roi|purchase(?:s| intent| behavior)?)\b|\b(?:ctr|click[- ]?through rate|conversion(?:s| rate)?|sales?|gmv|revenue|roi|purchase(?:s| intent| behavior)?)\b.{0,24}\b(?:increase[sd]?|improve[sd]?|boosts?|drives?|raises?|grows?|growth|higher|better)\b|(?:点击率|转化率).{0,6}(?:更高|提高|提升|增长|增加|改善|更好)|(?:提高|提升|增加|推动|带来|促进|改善|拉动).{0,8}(?:点击率|转化率|购买(?:意愿)?|销量|销售额|营收|GMV)|(?:购买(?:意愿)?|销量|销售额|营收|GMV).{0,8}(?:提高|提升|增加|增长|更高|更好)|购买行为|商业因果/i;
const CHINESE_TEXT = /[\u3400-\u9fff]/u;

function invalid(reason) {
  const error = new Error(reason);
  error.code = "SAFE_TEXT_INVALID";
  return error;
}

function normalizeSafeText(value, {
  allowEmpty = false,
  maxLength = 4000,
  rejectCommercialCausality = false,
  requireChinese = false
} = {}) {
  if (typeof value !== "string") throw invalid("must be a string");
  const normalized = value.trim();
  if (!allowEmpty && !normalized) throw invalid("must be non-empty");
  if (normalized.length > maxLength || PRIVATE_TEXT.test(normalized)) throw invalid("contains private or unsupported text");
  if (rejectCommercialCausality && COMMERCIAL_CAUSALITY.test(normalized)) throw invalid("contains commercial causality");
  if (normalized && requireChinese && !CHINESE_TEXT.test(normalized)) throw invalid("must be Chinese");
  return normalized;
}

module.exports = { normalizeSafeText };
