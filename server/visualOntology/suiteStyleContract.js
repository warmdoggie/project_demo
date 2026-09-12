const { createHash } = require("node:crypto");
const { createHttpError } = require("../utils/errors");

/**
 * L1 — the suite style contract.
 *
 * One contract per suite, shared by all six slot prompts. It is the carrier of "these six images are
 * one family": the palette, the light, the material rendering, the typography voice, the graphic
 * language and the background family are decided **once for the suite** rather than restated per
 * image, because a per-image restatement of the same style drifts.
 *
 * ## Style values are free text on purpose
 *
 * An earlier revision expressed every style field as a small closed enum — six key lights, nine
 * background types. That was wrong twice over. It locked the style itself, which is exactly the
 * "唯一合法集" anti-pattern this design exists to avoid. And the evidence says the free-text fields
 * carried the value: the background members ("深棕到近黑径向渐变", "暖棕哑光纯色配胶片颗粒") and the
 * structure description ("圆形金属罐身配半球形膏体，膏体表面有珠光闪粉") say far more than any token
 * like `softbox_left`. Small enums also push all six images onto the same handful of words, which is
 * its own source of sameness.
 *
 * So the contract fixes the **dimension set** — which fields exist and what each one must say — and
 * leaves every **value** free. `REFERENCE_VOCABULARY` is handed to the model as inspiration, never as
 * a validation set. Structural rules remain: a field must be present, non-empty, within a length
 * bound, and lists must not repeat.
 *
 * ## What stays closed, and why
 *
 * Platform compliance is not a style choice, so the negatives a suite must avoid are injected by code
 * (`PLATFORM_REQUIRED_NEGATIVES`) rather than trusted to the model. Everything the model says about
 * style is advisory; the compliance floor is guaranteed.
 */

const SUITE_STYLE_CONTRACT_VERSION = "suite-style-contract-v2";

/**
 * Reference vocabulary — inspiration for the model, NOT a validation set.
 *
 * These are the words the existing creative IR already uses, listed so the model can lean on phrasing
 * the image generator has seen before when it helps. Choosing something else is entirely allowed.
 */
const REFERENCE_VOCABULARY = Object.freeze({
  paletteRoles: Object.freeze(["品牌主色", "品牌辅助色", "中性底色", "强调色"]),
  lightingSetup: Object.freeze(["左前柔光箱", "右上柔光箱", "顶部柔光", "侧窗光", "正面平光", "侧逆光轮廓"]),
  lightQuality: Object.freeze(["柔光", "中等硬度", "硬光", "自然窗光"]),
  contrast: Object.freeze(["低反差，暗部保留细节", "中等反差", "高反差，明暗分明"]),
  shadow: Object.freeze(["柔和落地影", "有方向的软影", "几乎无影", "自然投影"]),
  surface: Object.freeze(["哑光", "缎面", "高光", "金属反射", "半透明", "细腻颗粒"]),
  typography: Object.freeze(["极简无衬线", "编辑感衬线", "粗几何", "纤细高级", "圆润亲和", "手写体"]),
  graphicLanguage: Object.freeze(["无图形", "细线元素", "几何色块", "渐变光晕", "缎带", "徽章", "肌理叠加"]),
  density: Object.freeze(["疏朗留白多", "信息密度中等", "画面饱满"]),
  backgroundFamily: Object.freeze(["纯色棚拍", "渐变棚拍", "材质台面", "生活场景", "编辑感布景", "户外自然"])
});

/**
 * Platform compliance floor. Injected by the compile step, never left to the model: a missing
 * competitor-identity ban is a platform violation, not a stylistic preference.
 */
const PLATFORM_REQUIRED_NEGATIVES = Object.freeze([
  "no competitor brand, mark or packaging",
  "no unproven efficacy or certification claim",
  "no incorrect shade, specification or SKU information"
]);

const PALETTE_ROLE_KEYS = Object.freeze(["primary", "secondary", "neutral", "accent"]);
const MIN_BACKGROUND_MEMBERS = 3;
const MAX_BACKGROUND_MEMBERS = 5;
const MIN_MOOD = 2;
const MAX_MOOD = 3;
const MIN_NEGATIVES = 1;
const MAX_NEGATIVES = 6;
/**
 * Length bounds are a runaway-text guard, not a style rule, and they are calibrated on English because
 * that is the language the values are written in. The earlier 60/400 pair was tuned on Chinese, where
 * 60 characters already carries a full clause; English needs roughly two and a half times the
 * characters for the same information, and the English example legitimately needed 105 characters for
 * a single brightness description.
 */
const MAX_SHORT_TEXT = 160;
const MAX_LONG_TEXT = 800;

/**
 * Three times now a field has been moved from an enum to free text and its length bound was left at the
 * value that suited a token: `brightness` at 60 characters, then 160, both of which a real description
 * overran. The rule to apply when freeing a field is to give it `MAX_LONG_TEXT` unless it is genuinely
 * a label.
 */

const CONTRACT_KEYS = Object.freeze([
  "contractVersion", "targetMarket", "copyLanguage", "userStyleBrief", "palette", "lighting",
  "materialRendering", "typography", "graphicLanguage", "backgroundFamily", "density", "mood",
  "negatives", "fingerprint"
]);

/**
 * Language and market are configuration, not creative decisions, so they are inputs the caller states
 * and the contract records — never something the model invents.
 *
 * `copyLanguage` governs the text that ends up **inside the image**, and it governs the unit of
 * `textSlot.maxWords`: words for a Latin script, characters for Chinese. Getting this wrong is not a
 * style preference — a suite for the North-American market with Chinese on-image text is unusable.
 */
const DEFAULT_TARGET_MARKET = "north_america";
const DEFAULT_COPY_LANGUAGE = "en";
const SUPPORTED_COPY_LANGUAGES = Object.freeze(["en", "zh"]);

function fail(code, message, details) {
  const info = details || {};
  throw createHttpError(400, "VALIDATION_ERROR", message, {
    ...info,
    repairable: true,
    contractCode: code,
    issues: [{ field: typeof info.path === "string" ? info.path : "suiteStyleContract", issueType: "invalid_value", contractCode: code }]
  });
}

function isPlainObject(value) {
  return !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

function hasExactKeys(value, keys) {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

/** A style value is free text. The only rules are that it exists and stays a usable length. */
function requireText(value, path, maximum = MAX_SHORT_TEXT) {
  if (typeof value !== "string" || !value.trim()) {
    fail("SUITE_STYLE_TEXT_REQUIRED", `${path} 必须是一段非空的描述`, { path });
  }
  const trimmed = value.trim();
  if (trimmed.length > maximum) {
    fail("SUITE_STYLE_TEXT_TOO_LONG", `${path} 最长 ${maximum} 字`, { path, length: trimmed.length });
  }
  return trimmed;
}

function requireTextList(value, { path, minimum, maximum, maximumItemLength = MAX_SHORT_TEXT }) {
  if (!Array.isArray(value) || value.length < minimum || value.length > maximum) {
    fail("SUITE_STYLE_LIST_INVALID", `${path} 需要 ${minimum}–${maximum} 条描述`, { path, length: Array.isArray(value) ? value.length : null });
  }
  const items = value.map((item, index) => requireText(item, `${path}[${index}]`, maximumItemLength));
  if (new Set(items).size !== items.length) {
    fail("SUITE_STYLE_LIST_DUPLICATE", `${path} 不应有重复条目`, { path });
  }
  return items;
}

function requireFreeObject(value, keys, label) {
  if (!isPlainObject(value) || !hasExactKeys(value, keys)) {
    fail("SUITE_STYLE_SCHEMA_INVALID", `${label} 必须恰好包含 ${keys.join("、")}`, {
      keys: isPlainObject(value) ? Object.keys(value) : null
    });
  }
  return value;
}

function validateSuiteStyleContract(contract) {
  if (!isPlainObject(contract) || !hasExactKeys(contract, CONTRACT_KEYS)) {
    fail("SUITE_STYLE_SCHEMA_INVALID", "风格契约必须恰好包含契约字段", {
      keys: isPlainObject(contract) ? Object.keys(contract) : null
    });
  }
  if (contract.contractVersion !== SUITE_STYLE_CONTRACT_VERSION) {
    fail("SUITE_STYLE_VERSION_INVALID", "风格契约版本不匹配", { expected: SUITE_STYLE_CONTRACT_VERSION, actual: contract.contractVersion });
  }
  const targetMarket = requireText(contract.targetMarket || DEFAULT_TARGET_MARKET, "targetMarket", MAX_SHORT_TEXT);
  const copyLanguage = requireText(contract.copyLanguage || DEFAULT_COPY_LANGUAGE, "copyLanguage", 16);
  if (!SUPPORTED_COPY_LANGUAGES.includes(copyLanguage)) {
    fail("SUITE_STYLE_COPY_LANGUAGE_UNSUPPORTED", `copyLanguage 只支持 ${SUPPORTED_COPY_LANGUAGES.join(" / ")}`, { actual: copyLanguage });
  }
  const userStyleBrief = requireText(contract.userStyleBrief, "userStyleBrief", 2000);

  // The four palette roles stay structural: six images sharing one palette need to agree on which
  // colour plays which part. What colour that is stays entirely free.
  const paletteDraft = requireFreeObject(contract.palette, ["roles", "brightness"], "palette");
  requireFreeObject(paletteDraft.roles, PALETTE_ROLE_KEYS, "palette.roles");
  const palette = {
    roles: Object.freeze(Object.fromEntries(PALETTE_ROLE_KEYS.map((role) => [
      role,
      requireText(paletteDraft.roles[role], `palette.roles.${role}`, MAX_LONG_TEXT)
    ]))),
    // Every style field is free description now, so every one of them gets the same budget. A field
    // that is still an enum carries no text at all; a field that is prose needs room for prose.
    brightness: requireText(paletteDraft.brightness, "palette.brightness", MAX_LONG_TEXT)
  };

  const lightingDraft = requireFreeObject(contract.lighting, ["keyLight", "fillLight", "shadowStyle", "contrast"], "lighting");
  const lighting = Object.freeze({
    keyLight: requireText(lightingDraft.keyLight, "lighting.keyLight", MAX_LONG_TEXT),
    fillLight: requireText(lightingDraft.fillLight, "lighting.fillLight", MAX_LONG_TEXT),
    shadowStyle: requireText(lightingDraft.shadowStyle, "lighting.shadowStyle", MAX_LONG_TEXT),
    contrast: requireText(lightingDraft.contrast, "lighting.contrast", MAX_LONG_TEXT)
  });

  const materialRendering = Object.freeze(requireTextList(contract.materialRendering, {
    path: "materialRendering", minimum: 1, maximum: 4, maximumItemLength: MAX_LONG_TEXT
  }));

  const typographyDraft = requireFreeObject(contract.typography, ["voice", "scaleRatio", "alignment"], "typography");
  const typography = Object.freeze({
    voice: requireText(typographyDraft.voice, "typography.voice", MAX_LONG_TEXT),
    scaleRatio: requireText(typographyDraft.scaleRatio, "typography.scaleRatio", MAX_LONG_TEXT),
    alignment: requireText(typographyDraft.alignment, "typography.alignment", MAX_LONG_TEXT)
  });

  const graphicLanguage = requireText(contract.graphicLanguage, "graphicLanguage", MAX_LONG_TEXT);

  const backgroundDraft = requireFreeObject(contract.backgroundFamily, ["description", "members"], "backgroundFamily");
  const backgroundFamily = Object.freeze({
    // The description keeps the six images recognisably related; the members keep them from being the
    // same backdrop six times. One member is assigned per slot downstream.
    description: requireText(backgroundDraft.description, "backgroundFamily.description", MAX_LONG_TEXT),
    members: Object.freeze(requireTextList(backgroundDraft.members, {
      path: "backgroundFamily.members",
      minimum: MIN_BACKGROUND_MEMBERS,
      maximum: MAX_BACKGROUND_MEMBERS,
      maximumItemLength: MAX_LONG_TEXT
    }))
  });

  const density = requireText(contract.density, "density", MAX_LONG_TEXT);
  const mood = Object.freeze(requireTextList(contract.mood, { path: "mood", minimum: MIN_MOOD, maximum: MAX_MOOD }));
  const negatives = Object.freeze(requireTextList(contract.negatives, {
    path: "negatives", minimum: MIN_NEGATIVES, maximum: MAX_NEGATIVES, maximumItemLength: MAX_LONG_TEXT
  }));
  if (typeof contract.fingerprint !== "string" || !/^[a-f0-9]{16}$/.test(contract.fingerprint)) {
    fail("SUITE_STYLE_FINGERPRINT_INVALID", "风格契约必须带 16 位十六进制指纹", { actual: contract.fingerprint });
  }

  return Object.freeze({
    contractVersion: SUITE_STYLE_CONTRACT_VERSION,
    targetMarket,
    copyLanguage,
    userStyleBrief,
    palette: Object.freeze(palette),
    lighting,
    materialRendering,
    typography,
    graphicLanguage,
    backgroundFamily,
    density,
    mood,
    negatives,
    fingerprint: contract.fingerprint
  });
}

function normalizeText(value) {
  return String(value || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/[，。、；：,.;:!！?？'"“”‘’()（）【】\[\]]/g, "");
}

/** Normalise the text values only — the surrounding JSON structure must stay intact. */
function normalizeDeep(value) {
  if (typeof value === "string") return normalizeText(value);
  if (Array.isArray(value)) return value.map(normalizeDeep);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalizeDeep(item)]));
  }
  return value;
}

/**
 * Fingerprint over the normalised style text.
 *
 * Honest limitation: with free-text style values this is an **exact-match detector**, not a similarity
 * measure. Re-running the same brief reproduces the same fingerprint, and two suites only collide when
 * the model words the style the same way. Detecting "these two suites look alike but are phrased
 * differently" requires semantic comparison, which belongs to the cross-suite diversity work rather
 * than here. It deliberately excludes `userStyleBrief` so the same style reached from differently
 * worded briefs still collides.
 */
function suiteStyleFingerprint(contract) {
  const style = {
    palette: { roles: contract.palette.roles, brightness: contract.palette.brightness },
    lighting: contract.lighting,
    materialRendering: contract.materialRendering,
    typography: contract.typography,
    graphicLanguage: contract.graphicLanguage,
    backgroundFamily: contract.backgroundFamily,
    density: contract.density,
    mood: contract.mood,
    negatives: contract.negatives
  };
  return createHash("sha256").update(JSON.stringify(normalizeDeep(style))).digest("hex").slice(0, 16);
}

function assertFingerprintMatches(contract) {
  const expected = suiteStyleFingerprint(contract);
  if (contract.fingerprint !== expected) {
    fail("SUITE_STYLE_FINGERPRINT_MISMATCH", "风格契约指纹与其内容不匹配", { expected, actual: contract.fingerprint });
  }
  return true;
}

/** Fill in the fingerprint and validate. The model returns every field except the fingerprint. */
function createSuiteStyleContract(input) {
  const draft = {
    targetMarket: DEFAULT_TARGET_MARKET,
    copyLanguage: DEFAULT_COPY_LANGUAGE,
    ...input,
    contractVersion: SUITE_STYLE_CONTRACT_VERSION
  };
  draft.fingerprint = suiteStyleFingerprint(draft);
  return validateSuiteStyleContract(draft);
}

/**
 * Assign one background family member per slot, deterministically.
 *
 * Members are consumed in order and cycle only when a suite has more slots than members, so the same
 * contract always produces the same assignment and adjacent slots never get an identical backdrop.
 */
function assignBackgroundMembers(contract, slotInstanceIds = []) {
  const { members } = contract.backgroundFamily;
  return Object.fromEntries(slotInstanceIds.map((slotInstanceId, index) => [slotInstanceId, members[index % members.length]]));
}

module.exports = {
  CONTRACT_KEYS,
  DEFAULT_COPY_LANGUAGE,
  DEFAULT_TARGET_MARKET,
  SUPPORTED_COPY_LANGUAGES,
  MAX_BACKGROUND_MEMBERS,
  MIN_BACKGROUND_MEMBERS,
  PALETTE_ROLE_KEYS,
  PLATFORM_REQUIRED_NEGATIVES,
  REFERENCE_VOCABULARY,
  SUITE_STYLE_CONTRACT_VERSION,
  assertFingerprintMatches,
  assignBackgroundMembers,
  createSuiteStyleContract,
  normalizeText,
  suiteStyleFingerprint,
  validateSuiteStyleContract
};
