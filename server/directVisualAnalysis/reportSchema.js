const ROOT_KEYS = [
  "summary", "composition", "layout", "visualElements",
  "colorAndLighting", "copyAndTypography", "reusablePatterns",
  "differences", "perImage"
];

const TEXT_KEYS = ROOT_KEYS.filter((key) => !["summary", "reusablePatterns", "perImage"].includes(key));
const COMMERCIAL_CAUSALITY = /\b(?:ctr|conversion|conversions|sales?|gmv|revenue|roi|purchase(?:s| rate)?|will sell better|higher conversion)\b|提高转化|转化率|提升销量|提高销量|销售额|商业因果/i;
const PRIVATE_TEXT = /https?:\/\/|\b(?:api[_ -]?key|authorization|bearer\s+\S+|secret|password|object[_ -]?key|storage[_ -]?key)\b|私有(?:链接|地址|密钥)|存储(?:键|密钥)/i;

function invalid(message) {
  const error = new Error(message);
  error.code = "DIRECT_VISUAL_REPORT_INVALID";
  return error;
}

function safeText(value, label) {
  if (typeof value !== "string" || !value.trim()) throw invalid(`${label} must be a non-empty string`);
  const normalized = value.trim();
  if (normalized.length > 4000 || COMMERCIAL_CAUSALITY.test(normalized) || PRIVATE_TEXT.test(normalized)) {
    throw invalid(`${label} contains unsafe text`);
  }
  return normalized;
}

function exactKeys(value, keys, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid(`${label} must be an object`);
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw invalid(`${label} has unexpected keys`);
  }
}

function safeTextList(value, label) {
  if (!Array.isArray(value)) throw invalid(`${label} must be an array`);
  return value.map((item, index) => safeText(item, `${label}[${index}]`));
}

function imageCountValue(imageCount) {
  const count = Number(imageCount);
  if (!Number.isInteger(count) || count < 1 || count > 12) throw invalid("imageCount must be between 1 and 12");
  return count;
}

function reusablePatterns(value, count) {
  if (!Array.isArray(value)) throw invalid("reusablePatterns must be an array");
  return value.map((item, index) => {
    exactKeys(item, ["pattern", "imageIndexes", "confidence"], `reusablePatterns[${index}]`);
    const imageIndexes = item.imageIndexes;
    if (!Array.isArray(imageIndexes) || !imageIndexes.length) throw invalid(`reusablePatterns[${index}].imageIndexes must be non-empty`);
    const seen = new Set();
    const normalizedIndexes = imageIndexes.map((imageIndex) => {
      if (!Number.isInteger(imageIndex) || imageIndex < 1 || imageIndex > count || seen.has(imageIndex)) {
        throw invalid(`reusablePatterns[${index}].imageIndexes is invalid`);
      }
      seen.add(imageIndex);
      return imageIndex;
    });
    if (!Number.isFinite(item.confidence) || item.confidence < 0 || item.confidence > 1) {
      throw invalid(`reusablePatterns[${index}].confidence must be between 0 and 1`);
    }
    return { pattern: safeText(item.pattern, `reusablePatterns[${index}].pattern`), imageIndexes: normalizedIndexes, confidence: item.confidence };
  });
}

function perImage(value, count) {
  if (!Array.isArray(value) || value.length !== count) throw invalid("perImage must include every input image exactly once");
  const seen = new Set();
  return value.map((item, index) => {
    exactKeys(item, ["imageIndex", "note"], `perImage[${index}]`);
    if (!Number.isInteger(item.imageIndex) || item.imageIndex < 1 || item.imageIndex > count || seen.has(item.imageIndex) || item.imageIndex !== index + 1) {
      throw invalid(`perImage[${index}].imageIndex is invalid`);
    }
    seen.add(item.imageIndex);
    return { imageIndex: item.imageIndex, note: safeText(item.note, `perImage[${index}].note`) };
  });
}

function validateDirectVisualReport(value, imageCount) {
  const count = imageCountValue(imageCount);
  exactKeys(value, ROOT_KEYS, "report");
  const result = {};
  for (const key of ROOT_KEYS) {
    if (key === "summary") result[key] = safeText(value[key], key);
    else if (key === "reusablePatterns") result[key] = reusablePatterns(value[key], count);
    else if (key === "perImage") result[key] = perImage(value[key], count);
    else result[key] = safeTextList(value[key], key);
  }
  return result;
}

function balancedObject(raw) {
  const start = raw.indexOf("{");
  if (start === -1) throw invalid("response does not contain JSON");
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let index = start; index < raw.length; index += 1) {
    const character = raw[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') quoted = false;
      continue;
    }
    if (character === '"') quoted = true;
    else if (character === "{") depth += 1;
    else if (character === "}" && --depth === 0) return raw.slice(start, index + 1);
  }
  throw invalid("response JSON is incomplete");
}

function rootKeysFromJson(json) {
  const keys = [];
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let index = 0; index < json.length; index += 1) {
    const character = json[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') quoted = false;
      continue;
    }
    if (character === '"') {
      if (depth !== 1) {
        quoted = true;
        continue;
      }
      let cursor = index;
      let stringEscaped = false;
      do {
        cursor += 1;
        if (stringEscaped) stringEscaped = false;
        else if (json[cursor] === "\\") stringEscaped = true;
      } while (cursor < json.length && (stringEscaped || json[cursor] !== '"'));
      const key = JSON.parse(json.slice(index, cursor + 1));
      let after = cursor + 1;
      while (/\s/.test(json[after] || "")) after += 1;
      if (json[after] === ":") keys.push(key);
      index = cursor;
      continue;
    }
    if (character === "{") depth += 1;
    else if (character === "}") depth -= 1;
  }
  return keys;
}

function extractAndValidateDirectVisualReport(raw, imageCount) {
  if (typeof raw !== "string") throw invalid("response must be text");
  const fenced = raw.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const json = balancedObject(fenced ? fenced[1] : raw);
  const rootKeys = rootKeysFromJson(json);
  if (new Set(rootKeys).size !== rootKeys.length) throw invalid("response contains duplicate root keys");
  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw invalid("response JSON is malformed");
  }
  return validateDirectVisualReport(parsed, imageCount);
}

module.exports = { ROOT_KEYS, extractAndValidateDirectVisualReport, validateDirectVisualReport };
