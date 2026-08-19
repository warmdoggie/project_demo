const { findCommercialCopySemantics } = require("./commercialCopySemantics");

const FORBID_KIND = "object_or_property";
const MAX_FORBID_ITEMS = 12;
const MAX_FORBID_LENGTH = 80;
const VERIFIED_IDENTITY_NEGATIVE = "Do not alter verified product components, relations, text, logos, colors, materials, or product-identity asset roles.";
const COMMAND_PREFIX = /^(?:render|add|write|create|generate|insert|overlay|渲染|添加|写入|写出|生成|插入|叠加|打出)(?:[ -]|$)/iu;
const COPY_CONTROL_TOKEN = /(?:^|[ -])(?:headline|callout|tagline|slogan|caption|wordmark|buy)(?:[ -]|$)|(?:标题|标注文字|广告文案|宣传语|口号|字标|购买)/iu;
const PHRASE_GRAMMAR = /^[\p{L}\p{N}]+(?:[ -][\p{L}\p{N}]+)*$/u;

function policyError(message, details = {}) {
  const error = new Error(message);
  error.code = "UNSAFE_IDENTITY_NEGATIVE";
  error.details = details;
  return error;
}

function normalizeForbiddenPhrase(value) {
  if (typeof value !== "string") throw policyError("Forbidden phrase must be text", { valueType: typeof value });
  const normalized = value.normalize("NFKC").trim();
  if (!normalized || [...normalized].length > MAX_FORBID_LENGTH) {
    throw policyError("Forbidden phrase is empty or too long", { maxLength: MAX_FORBID_LENGTH });
  }
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(normalized)) {
    throw policyError("Forbidden phrase contains an instruction boundary", { value: normalized });
  }
  const phrase = normalized.replace(/ +/g, " ");
  if (!PHRASE_GRAMMAR.test(phrase)) {
    throw policyError("Forbidden phrase must be a plain object or property noun phrase", { value: phrase });
  }
  if (COMMAND_PREFIX.test(phrase) || COPY_CONTROL_TOKEN.test(phrase) || findCommercialCopySemantics(phrase, "forbiddenPhrase").length) {
    throw policyError("Forbidden phrase contains instruction or commercial-copy semantics", { value: phrase });
  }
  return phrase;
}

function buildForbiddenPhraseIr(values) {
  if (!Array.isArray(values)) return [];
  if (values.length > MAX_FORBID_ITEMS) throw policyError("Too many forbidden phrases", { maxItems: MAX_FORBID_ITEMS });
  if (values.length && values.every((value) => value && typeof value === "object" && !Array.isArray(value))) {
    return forbiddenPhraseValues(values).map((phrase) => ({ kind: FORBID_KIND, phrase }));
  }
  if (values.some((value) => value && typeof value === "object")) {
    throw policyError("Forbidden phrase input cannot mix raw text and structured IR");
  }
  const phrases = values.map((value) => normalizeForbiddenPhrase(value));
  return [...new Set(phrases)].map((phrase) => ({ kind: FORBID_KIND, phrase }));
}

function forbiddenPhraseValues(values, { allowRaw = false } = {}) {
  if (!Array.isArray(values)) return [];
  if (allowRaw && values.every((value) => typeof value === "string")) {
    return buildForbiddenPhraseIr(values).map((item) => item.phrase);
  }
  if (values.length > MAX_FORBID_ITEMS) throw policyError("Too many forbidden phrases", { maxItems: MAX_FORBID_ITEMS });
  const phrases = values.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)
      || Object.keys(item).length !== 2 || item.kind !== FORBID_KIND) {
      throw policyError("Forbidden phrase IR is invalid", { item });
    }
    const phrase = normalizeForbiddenPhrase(item.phrase);
    if (phrase !== item.phrase) throw policyError("Forbidden phrase IR is not canonical", { item });
    return phrase;
  });
  if (new Set(phrases).size !== phrases.length) throw policyError("Forbidden phrase IR contains duplicates");
  return phrases;
}

function canonicalForbidNegative(phrase) {
  return `Do not include ${normalizeForbiddenPhrase(phrase)}.`;
}

function canonicalPreserveNegative(values) {
  const allowed = new Set(["product_identity", "logo", "packaging_text", "color", "material", "structure"]);
  if (!Array.isArray(values) || !values.length || new Set(values).size !== values.length || values.some((value) => !allowed.has(value))) {
    throw policyError("Preserved identity targets are invalid", { values });
  }
  return `Do not alter user-preserved identity targets: ${values.join(", ")}.`;
}

function assertCanonicalNegativeTexts(values) {
  if (!Array.isArray(values)) throw policyError("Identity negative instructions must be an array");
  return values.map((value) => {
    if (typeof value !== "string" || !value || /[\r\n\u2028\u2029]/u.test(value)) {
      throw policyError("Identity negative instruction contains a hidden boundary", { value });
    }
    if (value === VERIFIED_IDENTITY_NEGATIVE) return value;
    const forbidMatch = /^Do not include (.+)\.$/u.exec(value);
    if (forbidMatch && value === canonicalForbidNegative(forbidMatch[1])) return value;
    const preserveMatch = /^Do not alter user-preserved identity targets: (.+)\.$/u.exec(value);
    if (preserveMatch) {
      const targets = preserveMatch[1].split(", ");
      if (value === canonicalPreserveNegative(targets)) return value;
    }
    throw policyError("Identity negative instruction is not canonical", { value });
  });
}

function assertCanonicalNegativeEntries(values) {
  if (!Array.isArray(values)) throw policyError("Identity forbiddenChanges must be an array");
  return values.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw policyError("Identity negative entry must be structured", { entry });
    const text = String(entry.text || "");
    const keys = Object.keys(entry).sort().join(",");
    if (entry.field === "verified_identity" && entry.source === "verified_identity" && text === VERIFIED_IDENTITY_NEGATIVE
      && keys === "field,source,text,values") return entry;
    if (entry.field === "user_forbidden" && entry.source === "user_requirement") {
      const phrase = normalizeForbiddenPhrase(entry.value);
      if (text === canonicalForbidNegative(phrase) && keys === "field,source,text,value") return entry;
    }
    if (entry.field === "user_preserve_identity" && entry.source === "user_requirement"
      && text === canonicalPreserveNegative(entry.values) && keys === "field,source,text,values") return entry;
    throw policyError("Identity negative entry is not canonical", { entry });
  });
}

function mustAvoidTexts(prompt) {
  const source = String(prompt || "");
  const marker = "\n\n[Must avoid]\n";
  if (source.split(marker).length !== 2) throw policyError("Final identity prompt must contain exactly one Must avoid section");
  const section = source.split(marker)[1];
  if (!section || /\r|\u2028|\u2029/u.test(section)) throw policyError("Final Must avoid section contains an invalid boundary");
  const lines = section.split("\n");
  if (lines.some((line) => !line)) throw policyError("Final Must avoid section contains an empty instruction");
  return assertCanonicalNegativeTexts(lines);
}

module.exports = {
  FORBID_KIND,
  VERIFIED_IDENTITY_NEGATIVE,
  assertCanonicalNegativeEntries,
  assertCanonicalNegativeTexts,
  buildForbiddenPhraseIr,
  canonicalForbidNegative,
  canonicalPreserveNegative,
  forbiddenPhraseValues,
  mustAvoidTexts,
  normalizeForbiddenPhrase
};
