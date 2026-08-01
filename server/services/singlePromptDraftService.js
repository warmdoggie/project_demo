const { assertPromptRoleReady } = require("../config/promptModelRoles");
const { sanitizePromptInput } = require("./promptInputSafety");
const { createHttpError } = require("../utils/errors");
const { ProxyAgent } = require("undici");
const { selectPromptFetch } = require("../agents/openaiCompatibleTemuPromptAgent");
const { assertLocalProxyAvailable } = require("../providers/providerTransport");
const { runProductRetouchSkill } = require("../skills/product-image-retouching");
const { resolveProductRetouchAssets } = require("./productRetouchAssetResolver");

const SINGLE_PROMPT_SYSTEM_POLICY = Object.freeze([
  "你是电商单图提示词规划器。",
  "只返回可直接用于生图的一段中文提示词。",
  "只能使用用户提供的产品事实，必须锁定产品身份，不得虚构文字、功效、成分、配件、数字或认证；只规划一张图，不得输出套图。",
  "产品身份参考图优先于其他参考资产。",
  "风格参考图只能贡献构图、光线、配色和氛围，不得贡献商品身份、Logo、包装文字、SKU 或卖点。",
  "不得补齐模糊或不确定的包装文字。",
  "产品自身 Logo 与包装文字不得删除、遮盖或改写。"
]);

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function lines(value) {
  const values = Array.isArray(value) ? value : text(value).split(/\r?\n/);
  return values.map((item) => text(item)).filter(Boolean);
}

function buildFallbackPrompt(input) {
  const facts = input.productFacts;
  const skuFacts = Array.isArray(facts.skuFacts) ? facts.skuFacts : [];
  const skuFactFields = [
    ["dimensions", "dimensions"], ["packageText", "package"], ["claims", "claims"],
    ["ingredients", "ingredients"], ["accessories", "accessories"], ["craft", "craft"],
    ["usageAdvice", "usage"], ["afterSales", "after-sales"]
  ];
  const explicitEmptyFields = new Set(skuFactFields.map(([field]) => field).filter((field) => {
    const values = skuFacts.map((sku) => Array.isArray(sku?.facts?.[field])
      ? lines(sku.facts[field]).join("; ")
      : text(sku?.facts?.[field]));
    return values.some(Boolean) && values.some((value) => !value);
  }));
  const skuFactLines = skuFacts.map((sku) => {
    const identity = [text(sku?.skuCode), text(sku?.label)].filter(Boolean).join(" | ") || text(sku?.skuId);
    const values = skuFactFields.flatMap(([field, label]) => {
      const rawValue = sku?.facts?.[field];
      const rendered = Array.isArray(rawValue) ? lines(rawValue).join("; ") : text(rawValue);
      if (rendered) return [`${label}: ${rendered}`];
      return explicitEmptyFields.has(field) ? [`${label}: explicitly empty`] : [];
    });
    return values.length ? `SKU ${identity} — ${values.join("; ")}` : "";
  }).filter(Boolean);
  const factLines = [
    `产品：${facts.productName}`,
    facts.brand && `品牌：${facts.brand}`,
    facts.dimensions && `规格：${facts.dimensions}`,
    lines(facts.packageText).length && `包装原文：${lines(facts.packageText).join("；")}`,
    lines(facts.skus).length && `SKU：${lines(facts.skus).join("；")}`,
    lines(facts.claims).length && `已确认卖点：${lines(facts.claims).join("；")}`,
    ...skuFactLines
  ].filter(Boolean).join("\n");
  return [
    `只生成 1 张 TEMU ${input.imageType || "商品"}图。`,
    factLines,
    `创意要求：${input.creativeDirection || "干净、清晰、商业产品摄影。"}`,
    "产品标准图是唯一产品身份基准；严格保持产品外形、比例、结构、颜色、材质、Logo、包装文字和对应 SKU 一致。",
    "不得新增、改写或臆造包装文字、功效、成分、配件、认证或数字；不得生成第二个产品或套图拼版。",
    "输出单张 1:1 成图，产品主体清晰完整，包装文字区域可辨识。"
  ].join("\n\n");
}

async function generateSinglePromptDraft(rawInput = {}, actorId) {
  const safe = sanitizePromptInput(rawInput, { maxStringLength: 4000, maxTotalLength: 20000 });
  const productFacts = safe.productFacts && typeof safe.productFacts === "object" ? safe.productFacts : {};
  if (!text(productFacts.productName)) throw createHttpError(400, "VALIDATION_ERROR", "产品名是生成提示词的必填事实");
  const input = {
    imageType: text(safe.imageType),
    creativeDirection: text(safe.creativeDirection),
    productFacts: { ...productFacts, productName: text(productFacts.productName) }
  };
  if (safe.assistSkill !== undefined && safe.assistSkill !== null) {
    if (safe.assistSkill !== "product-image-retouching") {
      throw createHttpError(400, "VALIDATION_ERROR", "Unknown prompt draft assist skill", { assistSkill: safe.assistSkill });
    }
    const retouch = await resolveProductRetouchAssets({
      ...(safe.retouch && typeof safe.retouch === "object" ? safe.retouch : {}),
      userDirection: input.creativeDirection
    }, actorId);
    const result = runProductRetouchSkill({
      productFacts: input.productFacts,
      retouch,
      outputMode: safe.outputMode
    });
    if (result.outputMode === "prompt_and_generate") {
      return {
        ...result,
        requiresHumanReview: true,
        reviewReasons: [...new Set([...result.reviewReasons, "generation_requires_human_confirmation"])]
      };
    }
    return result;
  }
  const config = assertPromptRoleReady("creative_planner");
  if (config.provider === "mock") return { promptText: buildFallbackPrompt(input), source: "mock", requiresHumanReview: true };

  const endpoint = `${config.baseUrl.replace(/\/$/, "")}/${config.path.replace(/^\//, "")}`;
  await assertLocalProxyAvailable(config.proxyUrl);
  const fetchImpl = selectPromptFetch(config);
  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: config.model,
      stream: false,
      temperature: 0.2,
      max_tokens: 1800,
      messages: [
        { role: "system", content: SINGLE_PROMPT_SYSTEM_POLICY.join("") },
        { role: "user", content: JSON.stringify(input) }
      ]
    }),
    signal: AbortSignal.timeout(Number(process.env.PROMPT_AGENT_TIMEOUT_MS || 120000)),
    ...(config.proxyUrl ? { dispatcher: new ProxyAgent(config.proxyUrl) } : {})
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw createHttpError(502, "PROMPT_AGENT_ERROR", payload?.error?.message || `提示词模型返回 ${response.status}`);
  const promptText = text(payload?.data?.choices?.[0]?.message?.content || payload?.choices?.[0]?.message?.content);
  if (!promptText) throw createHttpError(502, "PROMPT_AGENT_INVALID_RESPONSE", "提示词模型未返回有效内容");
  return { promptText, source: "ai", requiresHumanReview: true };
}

module.exports = { SINGLE_PROMPT_SYSTEM_POLICY, buildFallbackPrompt, generateSinglePromptDraft };
