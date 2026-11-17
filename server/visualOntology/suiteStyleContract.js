const { createHash } = require("node:crypto");
const { createHttpError } = require("../utils/errors");
const { findExampleReuse } = require("../agents/exampleGuard");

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
 * ## Why these lists are long, and why they contain extremes
 *
 * They were short and uniformly safe, and that turned out to be a **structural** cause of two complaints
 * that survived a change of brief. On 2026-09-14 the same device came back for a Halloween suite and then
 * for an island-resort suite: `one short rule in the accent colour under the product name, and a small
 * circular stamp at the lower right`. Both briefs had landed on the same two entries of the old list —
 * "细线元素" and "徽章" — and the backgrounds landed on "纯色棚拍", producing white studio sweeps for a
 * brief that asked for a beach. Gelly's standing objection ("不要设置可选项几个这种，太少了，让模型自己发挥")
 * is not about having a list at all; it is about a list that is short and safe enough to act as a cage.
 *
 * So the lists are deliberately wide, and deliberately uneven: a minimal brief still needs a minimal
 * option to reach for, and a brief that asks for bold needs something bolder than "几何色块" to reach for.
 * The extremes are in here on purpose — 手绘涂鸦, 高饱和撞色块, 粗野主义, 水面, 海滩 — because a model
 * choosing from a list it was told is optional still tends to choose from the list.
 *
 * Choosing something absent from every list is not merely allowed, it is expected: these exist to give the
 * model phrasing the image generator has already seen, for the cases where that helps. The note injected
 * alongside them says so, and the 76-character brief that produced the one suite Gelly approved took that
 * route — its style values are not entries in these lists.
 */
/**
 * Reference vocabulary — inspiration for the model, NOT a validation set.
 *
 * ⚠️ **This list was expanded to 178 entries on 2026-09-15 and rolled back the same day.** The expansion
 * was meant to cure "the model keeps choosing the same safe option", and it did not: two different briefs
 * went on producing the same device and the same plain backgrounds, because the real cause was elsewhere —
 * the worked example in `promptResponseContracts` was being copied almost verbatim (`backgroundFamily`
 * 89–100%, `density` 82%). What the expansion did do was double L1's payload (2,000 → 4,099 chars) and
 * lengthen its rule list, and after that the copy-guard started rejecting whole layers: the model's
 * cheapest way to satisfy a long list of demands is to reproduce an example it knows satisfies the schema.
 *
 * So the list is short again, and the example is the thing to fix — one variable at a time. What survives
 * from the attempt is only the shape of the injection (compact text rather than a JSON array), which
 * removed the per-entry quoting without changing a single word of the list itself.
 *
 * These are the words the existing creative IR already uses, listed so the model can lean on phrasing the
 * image generator has seen before when it helps. Choosing something else is entirely allowed, and the
 * note injected alongside says it is encouraged.
 */
const REFERENCE_VOCABULARY = Object.freeze({
  // Structural, not perceptual: these four role names are what the contract's `palette` is keyed by.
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
 * The Chinese axis name each vocabulary field is introduced by in the compact rendering.
 *
 * ## Why the vocabulary is rendered as prose instead of as the list it is
 *
 * Measured 2026-09-15 on the L1 call: the task payload was 4581 characters and `REFERENCE_VOCABULARY`
 * alone was 1535 of them (33.5%). Token count was never the problem — 178 entries against the previous
 * 45 added roughly 574 tokens — but latency nearly doubled (53–60s → 103s) and L1 started truncating
 * (`INCOMPLETE_RESPONSE`) once a brief reached the wider list. What costs that is the *shape*: an
 * object of JSON arrays holding 178 separately quoted named strings reads as a checklist the model
 * works through item by item, while the same 178 entries as running prose read as background.
 *
 * So every entry of every field is still here, in the same order. Only the envelope goes: no per-entry
 * quotes, no brackets, no repeated field names. The lists keep their full width — the width is the
 * whole point of them (see the long note above) — and the byte count drops because the envelope was
 * never carrying information.
 *
 * The note injected alongside (`referenceVocabularyNote` in the agent) still says the same thing the
 * old shape said: this is a reference, and **writing something absent from it is encouraged**.
 */
const REFERENCE_VOCABULARY_LABELS = Object.freeze({
  paletteRoles: "调色角色",
  lightingSetup: "布光",
  lightQuality: "光质",
  contrast: "反差",
  shadow: "阴影",
  surface: "材质表面",
  typography: "字体",
  graphicLanguage: "图形语言",
  density: "密度",
  backgroundFamily: "背景"
});

/**
 * `REFERENCE_VOCABULARY` as one line of Chinese per axis, entries separated by `、`.
 *
 * Pure and total: it reads the frozen lists and returns a string, so the width assertions in
 * `verifySuiteStyleContract.js` keep seeing the arrays they pin while the model sees this.
 */
function styleReferenceVocabularyText(vocabulary = REFERENCE_VOCABULARY) {
  return Object.entries(vocabulary)
    .map(([field, items]) => `${REFERENCE_VOCABULARY_LABELS[field] || field}：${[...items].join("、")}`)
    .join("\n");
}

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
 * The style fields describe how the suite looks. This companion carries why it looks that way: a
 * named theme, occasion, place or cultural reference from the user's brief must survive the style
 * extraction instead of being reduced to a palette and a mood. The values stay free text; this is not
 * a theme catalogue or a list of required props.
 */
function defaultCreativeIntent(userStyleBrief = "") {
  return {
    thesis: "Translate the user's named creative intent into a premium, recognisable visual direction.",
    recognitionGoal: "Any named theme, occasion, place or cultural reference must be recognisable from visible art direction, not only from colour or mood."
  };
}

/**
 * Three times now a field has been moved from an enum to free text and its length bound was left at the
 * value that suited a token: `brightness` at 60 characters, then 160, both of which a real description
 * overran. The rule to apply when freeing a field is to give it `MAX_LONG_TEXT` unless it is genuinely
 * a label.
 */

const CONTRACT_KEYS = Object.freeze([
  "contractVersion", "targetMarket", "copyLanguage", "userStyleBrief", "creativeIntent", "palette", "lighting",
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
  const userStyleBrief = requireText(contract.userStyleBrief, "userStyleBrief", 4096);
  const creativeIntentDraft = requireFreeObject(contract.creativeIntent, ["thesis", "recognitionGoal"], "creativeIntent");
  const creativeIntent = Object.freeze({
    thesis: requireText(creativeIntentDraft.thesis, "creativeIntent.thesis", MAX_LONG_TEXT),
    recognitionGoal: requireText(creativeIntentDraft.recognitionGoal, "creativeIntent.recognitionGoal", MAX_LONG_TEXT)
  });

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
    creativeIntent,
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
    creativeIntent: contract.creativeIntent,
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
  const creativeIntent = input && input.creativeIntent
    ? input.creativeIntent
    : defaultCreativeIntent(input?.userStyleBrief);
  const draft = {
    targetMarket: DEFAULT_TARGET_MARKET,
    copyLanguage: DEFAULT_COPY_LANGUAGE,
    ...input,
    creativeIntent,
    contractVersion: SUITE_STYLE_CONTRACT_VERSION
  };
  draft.fingerprint = suiteStyleFingerprint(draft);
  return validateSuiteStyleContract(draft);
}

function lockExplicitWhiteBackground(contract, brief = "") {
  const source = String(brief || "").trim();
  const positiveWhite = /(?:白底|白色?(?:背景|底色|棚拍背景)|纯白(?:背景|底色|底)|white\s+(?:background|backdrop|seamless\s+background)|(?:background|backdrop)\s+(?:is\s+)?(?:pure\s+)?white)/i;
  const negativeWhite = /(?:不要|不想要|避免|排除|no\s+|not\s+(?:a\s+)?|avoid\s+)(?:纯白|白色|白底|白背景|白色背景|white\s+(?:background|backdrop))/i;
  if (!positiveWhite.test(source) || negativeWhite.test(source)) return contract;
  const uniformWhite = [
    "A uniform solid #FFFFFF seamless background fills the frame behind the foreground subjects and graphics, with no gradient, horizon, reflective tabletop or surface texture.",
    "The exposed background stays flat pure #FFFFFF from edge to edge with no gradient; omit colored background panels, cream tint, set surfaces and environmental scenery.",
    "One continuous pure #FFFFFF white sweep fills both backdrop and ground with no gradient, visible boundary, gray cast or material surface; keep natural contact shadows distinct from the white field."
  ];
  return createSuiteStyleContract({
    ...contract,
    backgroundFamily: {
      description: "Locked user request: the background in every slot is uniform pure #FFFFFF, with no gradients, off-white cast, horizon, reflective surface or colored backdrop. Foreground product evidence, requested models, approved copy and thematic graphics are permitted; keep theme icons separate from the backdrop rather than using a tinted field, texture or wallpaper pattern.",
      members: uniformWhite
    }
  });
}

/**
 * The contract to use when L1 cannot produce one.
 *
 * A suite that gets no style contract has two possible outcomes: nothing is generated, or six images
 * are generated in a neutral but valid commercial style and the caller is told so. The second one is
 * the one that matches this project's rule that a constraint must never harden into a wall — the old
 * pipeline died on exactly this class of failure.
 *
 * So this is a **complete, valid** contract rather than an empty shell: it satisfies every structural
 * rule (four palette roles, 3–5 background members, and so on), which means downstream layers compile
 * it exactly like a model-produced contract with no special case anywhere.
 *
 * What it deliberately is not is *this suite's* style. The caller must mark the result degraded: a
 * generic style silently presented as a chosen one would be worse than a failure.
 *
 * Values are English and aimed at the North-American marketplace, because they go straight into the
 * image prompt.
 */
function buildDefaultSuiteStyleContract(input = {}) {
  const brief = String(input.userStyleBrief || "").trim();
  return createSuiteStyleContract({
    userStyleBrief: brief || "no style brief was available; using the neutral default commercial style",
    creativeIntent: defaultCreativeIntent(brief),
    targetMarket: input.targetMarket || DEFAULT_TARGET_MARKET,
    copyLanguage: input.copyLanguage || DEFAULT_COPY_LANGUAGE,
    palette: {
      roles: {
        primary: "the product's own dominant colour, taken from the reference image, used at full strength on the product itself",
        secondary: "a desaturated companion tone about one step lighter than the primary, reserved for supporting panels and rules",
        neutral: "a clean near-white, slightly warm rather than blue, filling the field behind the product",
        accent: "one deeper tone from the same family as the primary, used only on small emphasis marks such as a rule or a badge"
      },
      brightness: "high-key overall: the product and the copy sit in the upper midtones against a light, open field, so the product reads as the darkest solid mass in the frame"
    },
    lighting: {
      keyLight: "one large softbox high and slightly to the left of the product, feathered so the highlight runs as a long gradient instead of a blown specular spot",
      fillLight: "a white reflector low and to the right, just enough to keep the shadow side of the product readable without flattening its form",
      shadowStyle: "a soft directional shadow falling to the right and slightly behind the product, with a feathered edge that grounds it without weight",
      contrast: "medium-low contrast with open shadow detail; no crushed blacks and no clipping in the highlight"
    },
    materialRendering: [
      "the product's own surface finish is reproduced exactly as it appears in the reference image, including any matte, satin or gloss behaviour",
      "matte packaging reads as a soft diffuse reflection with no mirror highlight",
      "any transparent or translucent part shows its real density rather than a generic glass look"
    ],
    typography: {
      voice: "one clean modern sans-serif throughout, medium-to-bold for the headline and regular for the supporting line",
      scaleRatio: "the product name is the largest text; the supporting line is about half its size and any small mark about a third",
      alignment: "left-aligned copy in a single column, sitting in the open area of the frame opposite the product's visual weight"
    },
    graphicLanguage: "a restrained vocabulary of fine accent-colour lines, cropped fields and quiet edge marks that each frame may reinterpret at a different scale and position",
    backgroundFamily: {
      description: "every backdrop is a light, close-toned studio field, differing only in how the light falls across it, so the six images read as one set",
      members: [
        "a seamless near-white studio sweep with only a soft grounding shadow",
        "a very gentle warm-grey radial falloff, lightest directly behind the product",
        "a pale surface with a faint natural grain, evenly lit with no visible edge"
      ]
    },
    density: "medium: the product, a headline and one short supporting line, with real breathing room left around them",
    mood: ["clean", "confident"],
    negatives: [
      "no busy pattern or heavy texture in the backdrop",
      "no props that compete with the product for attention",
      "no text overlapping the product",
      "no second copy or duplicate of the product in frame"
    ]
  });
}

/** Top-level field groups that can be kept or replaced one at a time. */
const SALVAGE_BRANCHES = Object.freeze([
  "creativeIntent", "palette", "lighting", "materialRendering", "typography",
  "graphicLanguage", "backgroundFamily", "density", "mood", "negatives"
]);

/**
 * Keep whatever the model did produce, one field group at a time.
 *
 * A failed contract is rarely wrong everywhere. The live runs on 2026-09-12 failed on
 * `typography.alignment` while the palette, the lighting and the background members were usable;
 * discarding all of that for one bad field would throw away the suite's actual style to satisfy a
 * validation rule about a different field.
 *
 * So each top-level group is re-validated on its own against the default: the groups that pass are
 * kept from the model, the ones that fail are replaced. `kept` and `replaced` are returned so the
 * caller can report exactly which parts are the suite's style and which are the neutral fallback.
 *
 * **The example-reuse guard is re-run per group, and this is not optional.** The first version of this
 * function only re-ran the structural validation, which left a hole big enough to defeat the guard
 * entirely: on the 2026-09-14 re-run the contract failed *because* two fields were copied from the
 * example (`typography.alignment` at 91%, `lighting.shadowStyle` at 85%), every group then passed the
 * structural check on its own, and the salvage kept all nine — putting the copied text straight into the
 * prompt through the back door. A guard that only runs on the happy path is not a guard.
 *
 * `input.example` and `input.reusePaths` describe the guard. When no example is supplied the reuse check
 * is skipped, which is only correct for callers that have no example to compare against.
 *
 * No model call, no throws — an unusable payload simply yields the default contract.
 */
function salvageSuiteStyleContract(input = {}) {
  const fallback = buildDefaultSuiteStyleContract(input);
  const raw = isPlainObject(input.raw) ? input.raw : null;
  if (!raw) return { contract: fallback, kept: [], replaced: [...SALVAGE_BRANCHES] };

  const base = {
    userStyleBrief: fallback.userStyleBrief,
    targetMarket: fallback.targetMarket,
    copyLanguage: fallback.copyLanguage
  };
  const reusePaths = Array.isArray(input.reusePaths) ? input.reusePaths : [];
  const kept = [];
  const replaced = [];
  const copied = [];
  let current = fallback;

  /** Any dotted path that lives under this group — `typography` owns `typography.alignment`. */
  const pathsUnder = (branch) => reusePaths.filter((path) => path === branch
    || path.startsWith(`${branch}.`)
    || path.startsWith(`${branch}[`));

  SALVAGE_BRANCHES.forEach((branch) => {
    if (!Object.prototype.hasOwnProperty.call(raw, branch)) {
      replaced.push(branch);
      return;
    }
    const candidate = { ...base };
    SALVAGE_BRANCHES.forEach((key) => {
      candidate[key] = key === branch ? raw[key] : current[key];
    });
    try {
      const validated = createSuiteStyleContract(candidate);
      // Structure passed; the group may still be a copy of the example, which is the failure this whole
      // path exists to survive — so it must be caught here, not waved through.
      if (input.example && pathsUnder(branch).length) {
        const hits = findExampleReuse(
          { ...candidate, fingerprint: validated.fingerprint },
          input.example,
          pathsUnder(branch)
        );
        if (hits.length) {
          replaced.push(branch);
          copied.push({ branch, paths: hits.map((hit) => `${hit.path} ${hit.ratio}%`) });
          return;
        }
      }
      current = validated;
      kept.push(branch);
    } catch {
      replaced.push(branch);
    }
  });

  return { contract: current, kept, replaced, copiedFromExample: copied };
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
  SALVAGE_BRANCHES,
  SUPPORTED_COPY_LANGUAGES,
  MAX_BACKGROUND_MEMBERS,
  MIN_BACKGROUND_MEMBERS,
  PALETTE_ROLE_KEYS,
  PLATFORM_REQUIRED_NEGATIVES,
  REFERENCE_VOCABULARY,
  REFERENCE_VOCABULARY_LABELS,
  SUITE_STYLE_CONTRACT_VERSION,
  assertFingerprintMatches,
  assignBackgroundMembers,
  buildDefaultSuiteStyleContract,
  createSuiteStyleContract,
  lockExplicitWhiteBackground,
  normalizeText,
  salvageSuiteStyleContract,
  styleReferenceVocabularyText,
  suiteStyleFingerprint,
  validateSuiteStyleContract
};
