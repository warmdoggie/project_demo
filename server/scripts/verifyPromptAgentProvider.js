const { spawn } = require("child_process");
const http = require("http");
const path = require("path");
const assert = require("node:assert/strict");
const express = require("express");
const { classifyPromptProviderFailure, planSlots, planSlotsWithConfig, selectPromptFetch } = require("../agents/openaiCompatibleTemuPromptAgent");
const { normalizeCreativeIrFactReferences, validateCreativeIr, validateIdentityCreativeItem } = require("../agents/creativeIrValidator");
const mockTemuPromptAgent = require("../agents/mockTemuPromptAgent");
const { buildFactRegistry } = require("../services/promptFactRegistry");
const { assertChineseReviewPrompt, buildCreativeOriginalSources, canonicalizeAllowedOriginalFragments, isGeneratedChinese, originalSourceValues, sourceAuthorizedFragments } = require("../services/promptReviewLocalization");
const { ROLE_SPECS, getPromptRoleConfig, getPromptRoleReadiness } = require("../config/promptModelRoles");
const { planCreativeConceptsWithConfig } = require("../agents/identityCreativePlanner");
const { planSlotsWithConfig: planIdentityLayoutsWithConfig } = require("../agents/identityCreativeLayoutPlanner");
const { validateRuntimeConfig } = require("../config/validateRuntimeConfig");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

async function expectReject(action, code, message) {
  try {
    await action();
  } catch (error) {
    expect(error?.code === code || error?.failureCategory === code, `${message}: expected ${code}, received ${error?.code || error?.failureCategory}`);
    return error;
  }
  throw new Error(`${message}: expected rejection`);
}

function creativeItem(overrides = {}) {
  return {
    slotId: "hero",
    slotType: "hero",
    slotInstanceId: "suite_slot_01",
    slotIndex: 1,
    objective: "突出产品和视觉焦点",
    creativeDirection: "简洁高级的美妆商业画面",
    strategyId: "temu.hero.cosmetics.safe_commercial.apimart-gemini.v1",
    composition: {
      layoutType: "single_focus",
      productAnchor: "center",
      productScalePercent: 62,
      productRotationDegrees: 0,
      productCount: 1,
      negativeSpaceZone: "top_left",
      depthLayers: ["foreground_product", "background_graphics"]
    },
    camera: {
      shotType: "medium_closeup",
      viewAngle: "front_three_quarter",
      elevation: "eye_level",
      lensStyle: "commercial_product",
      depthOfField: "medium"
    },
    lighting: {
      keyLight: "softbox_left",
      fillLight: "soft_front",
      contrast: "medium",
      shadowStyle: "soft_ground_shadow"
    },
    background: {
      type: "studio_gradient",
      palette: ["brand_primary", "soft_white"],
      texture: "clean",
      environment: null
    },
    productPresentation: { grouping: "single", occlusion: "none", contactSurface: "acrylic pedestal" },
    artDirection: { visualDensity: "low", styleStrength: "medium", graphicMotifs: [] },
    referenceControl: { productIdentityAssetIds: ["asset_standard"], styleAssetIds: [] },
    copy: {
      approvedCopyId: null,
      zone: "top_left",
      alignment: "left",
      factRefs: [],
      claimRefs: []
    },
    props: [{ type: "surface", name: "soft acrylic pedestal", position: "bottom_center" }],
    ...overrides
  };
}

function creativeItemFromPlannerPayload(slot, payload) {
  const skill = slot.skill;
  const variantIndex = Math.max(0, Number(slot.slotIndex || 1) - 1);
  const shotTypes = ["medium_closeup", "closeup", "wide", "macro"];
  const viewAngles = ["front_three_quarter", "side", "top_down", "front"];
  const backgroundTypes = ["studio_gradient", "lifestyle", "white", "studio_solid"];
  const factRefs = skill.copyRules.requireFactRefs && payload.factRegistry[0]?.factId
    ? [payload.factRegistry[0].factId]
    : [];
  return creativeItem({
    slotId: slot.id,
    slotType: slot.slotType || slot.id,
    slotInstanceId: slot.slotInstanceId || slot.id,
    slotIndex: Number(slot.slotIndex || 1),
    strategyId: payload.strategies[slot.slotInstanceId || slot.id].strategyId,
    creativeDirection: `第${variantIndex + 1}个版位采用差异化视觉方向`,
    composition: {
      layoutType: skill.compositionRules.allowedLayoutTypes[0],
      productAnchor: skill.compositionRules.allowedProductAnchors[0],
      productScalePercent: skill.compositionRules.productScaleRange.min,
      productRotationDegrees: 0,
      productCount: skill.compositionRules.productCount.min,
      negativeSpaceZone: skill.copyRules.safeZones[0],
      depthLayers: ["foreground_product", "background_graphics"]
    },
    camera: {
      shotType: shotTypes[variantIndex % shotTypes.length],
      viewAngle: viewAngles[variantIndex % viewAngles.length],
      elevation: "eye_level",
      lensStyle: "commercial_product",
      depthOfField: "medium"
    },
    background: {
      type: backgroundTypes[variantIndex % backgroundTypes.length],
      palette: ["brand_primary", "soft_white"],
      texture: "clean",
      environment: null
    },
    referenceControl: {
      productIdentityAssetIds: payload.assetManifest.filter((asset) => asset.role === "product_identity").map((asset) => asset.assetId),
      styleAssetIds: payload.assetManifest.filter((asset) => asset.role === "style_reference").map((asset) => asset.assetId)
    },
    copy: { approvedCopyId: null, zone: skill.copyRules.safeZones[0], alignment: "left", factRefs, claimRefs: [] },
    props: skill.propRules.maxCount > 0
      ? [{ type: skill.propRules.allowedTypes[0], name: "acrylic pedestal", position: "bottom_center" }]
      : []
  });
}

function input() {
  const facts = {
    productName: "Velvet Lip Gloss",
    brand: "FRAME",
    lockedText: ["FRAME", "03"],
    sourceAssetIds: ["asset_standard"],
    claims: ["Long-lasting coverage"],
    skus: [{ id: "03", label: "03 Rose" }]
  };
  return {
    facts,
    factRegistry: buildFactRegistry(facts),
    slots: [{ id: "hero", slotType: "hero", slotInstanceId: "suite_slot_01", slotIndex: 1, title: "首屏主视觉", description: "展示产品整体形象" }],
    platform: "TEMU",
    category: "cosmetics",
    generationProvider: "apimart-gemini",
    standardAssets: [{ id: "asset_standard" }],
    styleReferenceAssets: [],
    claimRegistry: [],
    approvedCopy: {},
    visualStyle: "clean premium beauty"
  };
}

function exactOriginalInput() {
  const base = input();
  const facts = {
    ...base.facts,
    dimensions: "120 × 20 mm",
    skus: [{ id: "03", label: "03 Rose", specification: "5 ml" }]
  };
  return { ...base, facts, factRegistry: buildFactRegistry(facts) };
}

function response(payload, status = 200) {
  return { ok: status >= 200 && status < 300, status, headers: { get: (name) => name === "x-request-id" ? "request-test-001" : null }, json: async () => payload };
}

async function liveFailureReport() {
  const server = http.createServer((request, response) => {
    response.writeHead(401, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: { message: "authentication failed" } }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const child = spawn(process.execPath, [path.join(__dirname, "verifyPromptAgentLive.js")], {
    env: {
      ...process.env,
      CREATIVE_PLANNER_PROVIDER: "qwen",
      CREATIVE_PLANNER_MODEL: "qwen-live-test",
      PROMPT_PROVIDER_QWEN_BASE_URL: `http://127.0.0.1:${port}/v1`,
      PROMPT_PROVIDER_QWEN_API_KEY: "live-test-secret",
      PROMPT_AGENT_LIVE_MODE: "preflight"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const exitCode = await new Promise((resolve) => child.on("close", resolve));
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return { exitCode, stdout, report: JSON.parse(stderr) };
}

async function healthPromptRoles() {
  const app = express();
  app.use("/health", require("../routes/health"));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/health`);
    return (await response.json()).data.providers.promptModelRoles;
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

async function main() {
  expect(
    Object.keys(ROLE_SPECS).join(",") === "visual_analyzer,creative_concept_planner,layout_planner,copy_agent,creative_critic",
    "Identity pipeline exposes exactly its five model roles"
  );
  const responsesRole = getPromptRoleConfig("creative_concept_planner", {
    CREATIVE_CONCEPT_PLANNER_PROVIDER: "openai",
    CREATIVE_CONCEPT_PLANNER_MODEL: "gpt-5.6-sol",
    PROMPT_PROVIDER_OPENAI_BASE_URL: "https://api.openai.com/v1",
    PROMPT_PROVIDER_OPENAI_API_KEY: "secret"
  });
  expect(responsesRole.apiStyle === "responses" && responsesRole.path === "/responses", "GPT-5.6 roles select the Responses API contract");
  const legacyGptRole = getPromptRoleConfig("creative_planner", {
    CREATIVE_PLANNER_PROVIDER: "openai",
    CREATIVE_PLANNER_MODEL: "gpt-5.6-sol",
    PROMPT_PROVIDER_OPENAI_BASE_URL: "https://api.openai.com/v1",
    PROMPT_PROVIDER_OPENAI_API_KEY: "secret"
  });
  expect(legacyGptRole.apiStyle === "chat_completions" && legacyGptRole.path === "/chat/completions", "Legacy creative_planner keeps its Chat Completions contract for every model name");
  expect(validateRuntimeConfig({ STORAGE_DRIVER: "postgres", DATABASE_URL: "postgres://test", CREATIVE_PLANNER_PROVIDER: "not valid" }).errors.some((error) => error.includes("CREATIVE_PLANNER_PROVIDER")), "Runtime validation continues enumerating the private legacy planner role");
  const originalLegacyHealthProvider = process.env.CREATIVE_PLANNER_PROVIDER;
  process.env.CREATIVE_PLANNER_PROVIDER = "mock";
  const promptRoleHealth = await healthPromptRoles();
  if (originalLegacyHealthProvider === undefined) delete process.env.CREATIVE_PLANNER_PROVIDER;
  else process.env.CREATIVE_PLANNER_PROVIDER = originalLegacyHealthProvider;
  expect(promptRoleHealth.creative_planner === "MOCK" && promptRoleHealth.creative_concept_planner !== undefined, "Health preserves the legacy planner status while adding identity roles");

  const conceptPayload = {
    productCharacter: "精密、专业、工具感强",
    concepts: [1, 2, 3].map((index) => ({
      conceptId: `precision-${index}`,
      bigIdea: `精密轨迹 ${index}`,
      visualMetaphor: "制图仪器",
      narrative: "从整体工具进入使用动作与尖端细节",
      tone: "利落专业",
      layoutSystem: "技术网格与局部放大",
      copyDirection: "仅在有核验事实时使用短句",
      productSignals: ["fact:productName:precision tool"]
    }))
  };
  let responsesRequest;
  let responsesProxyPreflight = 0;
  const responsesDispatcher = { identity: "responses-proxy" };
  await planCreativeConceptsWithConfig({
    productIdentity: { components: [{ name: "精密尖端" }], textAnchors: [{ text: "BEST", authorization: "visual_identity_only" }] },
    verifiedFacts: { productName: "Precision Tool" },
    styleReferences: [],
    userDirection: ""
  }, {
    ...responsesRole,
    proxyUrl: "http://127.0.0.1:7897",
    proxyPreflight: async () => { responsesProxyPreflight += 1; },
    dispatcherFactory: () => responsesDispatcher,
    fetchImpl: async (url, options) => {
      responsesRequest = { url, body: JSON.parse(options.body), dispatcher: options.dispatcher };
      return response({ model: "gpt-5.6-sol", status: "completed", output_text: JSON.stringify(conceptPayload), usage: { input_tokens: 10, output_tokens: 20, total_tokens: 30 } });
    }
  });
  expect(responsesRequest.url === "https://api.openai.com/v1/responses", "GPT-5.6 planner calls the Responses endpoint");
  expect(Array.isArray(responsesRequest.body.input) && !responsesRequest.body.messages, "Responses planner uses input rather than Chat Completions messages");
  expect(responsesRequest.body.text?.format?.type === "json_schema" && !responsesRequest.body.response_format, "Responses planner uses native structured output instead of response_format");
  expect(responsesProxyPreflight === 1 && responsesRequest.dispatcher === responsesDispatcher, "Responses planner honors configured proxy preflight and dispatcher routing");

  const responsesFailureCases = [
    { status: 401, message: "invalid api key", code: "INVALID_API_KEY", failureCategory: "authentication" },
    { status: 403, message: "model not authorized", code: "MODEL_NOT_AUTHORIZED", failureCategory: "authentication" },
    { status: 429, message: "rate limited", code: "RATE_LIMITED", failureCategory: "rate_limit" },
    { status: 400, message: "invalid request", code: "PROMPT_PROVIDER_ERROR", failureCategory: "validation" },
    { status: 500, message: "upstream unavailable", code: "PROMPT_PROVIDER_ERROR", failureCategory: "upstream" }
  ];
  for (const expectedFailure of responsesFailureCases) {
    let failure;
    try {
      await planCreativeConceptsWithConfig({
        productIdentity: { components: [{ name: "精密尖端" }] },
        verifiedFacts: { productName: "Precision Tool" },
        styleReferences: [],
        userDirection: ""
      }, {
        provider: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "secret",
        model: "gpt-5.6-sol",
        apiStyle: "responses",
        fetchImpl: async () => response({ error: { message: expectedFailure.message } }, expectedFailure.status)
      });
    } catch (error) {
      failure = error;
    }
    expect(failure?.code === expectedFailure.code && failure?.failureCategory === expectedFailure.failureCategory, `Responses ${expectedFailure.status} keeps stable provider classification`);
  }

  let qwenRequest;
  await planCreativeConceptsWithConfig({
    productIdentity: { components: [{ name: "精密尖端" }] },
    verifiedFacts: { productName: "Precision Tool" },
    styleReferences: [],
    userDirection: ""
  }, {
    provider: "qwen",
    baseUrl: "https://qwen.example.test/v1",
    apiKey: "secret",
    model: "qwen3.7-plus",
    fetchImpl: async (url, options) => {
      qwenRequest = { url, body: JSON.parse(options.body) };
      return response({ model: "qwen3.7-plus", choices: [{ message: { content: JSON.stringify(conceptPayload) }, finish_reason: "stop" }] });
    }
  });
  expect(qwenRequest.url === "https://qwen.example.test/v1/chat/completions", "Qwen planner keeps the Chat Completions endpoint");
  expect(Array.isArray(qwenRequest.body.messages) && qwenRequest.body.response_format?.type === "json_object", "Qwen planner keeps messages and response_format");

  const unsupportedResponsesEnv = {
    PROMPT_PROVIDER_OPENAI_BASE_URL: "https://api.openai.com/v1",
    PROMPT_PROVIDER_OPENAI_API_KEY: "secret",
    VISUAL_ANALYZER_PROVIDER: "openai",
    VISUAL_ANALYZER_MODEL: "gpt-5.6-sol",
    COPY_AGENT_PROVIDER: "openai",
    COPY_AGENT_MODEL: "gpt-5.6-terra"
  };
  const unsupportedVisualConfig = getPromptRoleConfig("visual_analyzer", unsupportedResponsesEnv);
  const unsupportedCopyConfig = getPromptRoleConfig("copy_agent", unsupportedResponsesEnv);
  expect(unsupportedVisualConfig.path !== "/responses" && unsupportedVisualConfig.apiStyleSupported === false, "Visual analyzer never receives a Responses endpoint until it has a Responses payload adapter");
  expect(unsupportedCopyConfig.path !== "/responses" && unsupportedCopyConfig.apiStyleSupported === false, "Copy agent never receives a Responses endpoint until it has a Responses payload adapter");
  expect(getPromptRoleReadiness("visual_analyzer", unsupportedResponsesEnv).reason === "RESPONSES_API_UNSUPPORTED_FOR_ROLE", "Visual GPT-5.6 capability fails readiness clearly");
  expect(getPromptRoleReadiness("copy_agent", unsupportedResponsesEnv).reason === "RESPONSES_API_UNSUPPORTED_FOR_ROLE", "Copy GPT-5.6 capability fails readiness clearly");
  const unsupportedRoleRuntime = validateRuntimeConfig({ STORAGE_DRIVER: "postgres", DATABASE_URL: "postgres://test", ...unsupportedResponsesEnv });
  expect(unsupportedRoleRuntime.errors.some((error) => error.includes("VISUAL_ANALYZER_MODEL") && error.includes("Responses adapter")), "Runtime config rejects unsupported visual GPT-5.6 routing");
  expect(unsupportedRoleRuntime.errors.some((error) => error.includes("COPY_AGENT_MODEL") && error.includes("Responses adapter")), "Runtime config rejects unsupported copy GPT-5.6 routing");

  const identityLayout = {
    layoutFamily: "precision_grid",
    readingOrder: ["product"],
    primaryFocus: "product",
    secondaryFocus: null,
    readingMotion: "center hold",
    productCopyRelationship: "product stands alone",
    productZone: "center",
    headlineZone: null,
    supportingCopyZone: null,
    calloutZones: [],
    visualBalance: "centered",
    typographyCharacter: "none",
    headlineScale: "none",
    copyDensity: "none",
    alignmentLogic: "product axis",
    overlapPolicy: "no copy overlap",
    safeRegions: ["outer_margin"],
    rationale: "A copy-free hero keeps attention on the distinctive product form."
  };
  const identityAssignment = {
    slotType: "hero", slotInstanceId: "identity_slot_1", slotIndex: 1, conceptId: "precision-1",
    commercialObjective: "establish_identity", productState: "display_ready", narrativeMode: "brand_statement",
    shotScale: "medium_closeup", viewAngle: "front_three_quarter", compositionFamily: "iconic_asymmetry",
    interaction: "none", contactMode: "none", environment: "controlled_studio", light: "sculpted_key",
    informationDensity: "low", copyRole: "optional_or_none"
  };
  const identityLayoutPayload = { items: [{
    slotType: "hero", slotInstanceId: "identity_slot_1", slotIndex: 1, conceptId: "precision-1",
    diversityAssignment: identityAssignment,
    layoutIr: identityLayout,
    copy: { source: "none", text: null, factRef: null }
  }] };
  const layoutResponsesRole = getPromptRoleConfig("layout_planner", {
    LAYOUT_PLANNER_PROVIDER: "openai",
    LAYOUT_PLANNER_MODEL: "gpt-5.6-sol",
    PROMPT_PROVIDER_OPENAI_BASE_URL: "https://api.openai.com/v1",
    PROMPT_PROVIDER_OPENAI_API_KEY: "secret"
  });
  let layoutResponsesRequest;
  const layoutPlannerInput = {
    productIdentityIr: { components: [{ componentId: "tip", name: "精密尖端" }] },
    verifiedFacts: {},
    conceptSet: { productCharacter: "精密", concepts: [conceptPayload.concepts[0]] },
    diversityAssignments: [identityAssignment],
    slots: [{ slotType: "hero", slotInstanceId: "identity_slot_1", slotIndex: 1 }]
  };
  const styleA = {
    sourceType: "user_text",
    composition: { layoutFamily: "editorial_grid", visualDensity: "low", negativeSpace: "top_left" },
    camera: { viewAngle: "front", lensCharacter: "crisp catalog lens" },
    lighting: { key: "large soft key", contrast: "low", shadow: "diffuse shadow" },
    palette: { dominant: ["ivory"], accent: ["cobalt"], relationship: "cool contrast" },
    materials: ["matte paper"],
    typography: { hierarchy: "single headline", character: "geometric sans" },
    graphicMotifs: ["thin rule"], sourceAssetIds: [], excludedIdentity: ["REFERENCE PRODUCT A", "REFERENCE LOGO A", "REFERENCE COPY A"]
  };
  const styleB = {
    sourceType: "user_text",
    composition: { layoutFamily: "radial_stage", visualDensity: "high", negativeSpace: "bottom_right" },
    camera: { viewAngle: "side", lensCharacter: "soft portrait lens" },
    lighting: { key: "hard rim key", contrast: "high", shadow: "sharp shadow" },
    palette: { dominant: ["charcoal"], accent: ["amber"], relationship: "warm contrast" },
    materials: ["brushed metal"],
    typography: { hierarchy: "stacked labels", character: "condensed serif" },
    graphicMotifs: ["radial arc"], sourceAssetIds: [], excludedIdentity: ["REFERENCE PRODUCT B", "REFERENCE LOGO B", "REFERENCE COPY B"]
  };
  const styleConceptInput = {
    productIdentity: { components: [{ componentId: "tip", name: "precision tip", geometry: "tapered" }] },
    verifiedFacts: { productName: "Precision Tool" }, styleReferences: [], userDirection: ""
  };
  const styleConceptA = await planCreativeConceptsWithConfig({ ...styleConceptInput, styleIr: styleA }, { provider: "mock" });
  const styleConceptB = await planCreativeConceptsWithConfig({ ...styleConceptInput, styleIr: styleB }, { provider: "mock" });
  expect(styleConceptA.concepts[0].layoutSystem !== styleConceptB.concepts[0].layoutSystem, "Different valid Style IR values produce different structured mock concepts");
  expect(!JSON.stringify(styleConceptA).includes("REFERENCE PRODUCT A") && !JSON.stringify(styleConceptB).includes("REFERENCE PRODUCT B"), "Concept planning never copies excluded reference-product identity");
  const styleLayoutA = await planIdentityLayoutsWithConfig({ ...layoutPlannerInput, styleIr: styleA }, { provider: "mock" });
  const styleLayoutB = await planIdentityLayoutsWithConfig({ ...layoutPlannerInput, styleIr: styleB }, { provider: "mock" });
  expect(styleLayoutA.items[0].layoutIr.layoutFamily !== styleLayoutB.items[0].layoutIr.layoutFamily, "Different valid Style IR values produce different structured mock Layout IR");
  expect(!JSON.stringify(styleLayoutA).includes("REFERENCE PRODUCT A") && !JSON.stringify(styleLayoutB).includes("REFERENCE PRODUCT B"), "Layout planning never copies excluded reference-product identity");
  await planIdentityLayoutsWithConfig(layoutPlannerInput, {
    ...layoutResponsesRole,
    fetchImpl: async (url, options) => {
      layoutResponsesRequest = { url, body: JSON.parse(options.body) };
      return response({ model: "gpt-5.6-sol", status: "completed", output_text: JSON.stringify(identityLayoutPayload) });
    }
  });
  expect(layoutResponsesRequest.url === "https://api.openai.com/v1/responses" && Array.isArray(layoutResponsesRequest.body.input), "GPT-5.6 Layout planning uses a genuine Responses payload");
  expect(layoutResponsesRequest.body.text?.format?.name === "identity_layout_items" && !layoutResponsesRequest.body.messages, "GPT-5.6 Layout planning uses native strict JSON Schema output");
  let layoutQwenRequest;
  await planIdentityLayoutsWithConfig(layoutPlannerInput, {
    provider: "qwen", baseUrl: "https://qwen.example.test/v1", apiKey: "secret", model: "qwen3.7-plus", apiStyle: "chat_completions",
    fetchImpl: async (url, options) => {
      layoutQwenRequest = { url, body: JSON.parse(options.body) };
      return response({ model: "qwen3.7-plus", choices: [{ message: { content: JSON.stringify(identityLayoutPayload) }, finish_reason: "stop" }] });
    }
  });
  expect(layoutQwenRequest.url === "https://qwen.example.test/v1/chat/completions" && Array.isArray(layoutQwenRequest.body.messages), "Qwen Layout planning reuses the Chat Completions transport");
  expect(layoutQwenRequest.body.response_format?.type === "json_object" && !layoutQwenRequest.body.input, "Qwen Layout planning keeps the existing structured Chat contract");
  const copyFreeHero = validateIdentityCreativeItem({
    slotType: "hero",
    slotInstanceId: "identity_slot_1",
    slotIndex: 1,
    conceptId: "precision-1",
    diversityAssignment: { copyRole: "optional_or_none", contactMode: "none" },
    layoutIr: identityLayout,
    copy: { source: "none", text: null, factRef: null }
  }, { productIdentity: { textAnchors: [{ text: "BEST", authorization: "visual_identity_only" }] }, verifiedFacts: { productName: "Precision Tool" } });
  expect(copyFreeHero.copy.text === null && copyFreeHero.layoutIr.headlineZone === null, "Hero may return no headline or ad copy");
  await expectReject(() => Promise.resolve(validateIdentityCreativeItem({
    ...copyFreeHero,
    copy: { source: "verified_claim", text: "BEST", factRef: "package_text" }
  }, { productIdentity: { textAnchors: [{ text: "BEST", authorization: "visual_identity_only" }] }, verifiedFacts: { productName: "Precision Tool" } })), "VALIDATION_ERROR", "Visual-identity-only package text cannot become verified ad copy");
  await expectReject(() => Promise.resolve(validateIdentityCreativeItem({
    ...copyFreeHero,
    copy: { source: "product_observation", text: "Best results", factRef: null }
  }, { productIdentity: { textAnchors: [{ text: "BEST", authorization: "visual_identity_only" }] }, verifiedFacts: { productName: "Precision Tool" } })), "VALIDATION_ERROR", "Embedded visual-identity-only text cannot become ad copy through case changes");
  await expectReject(() => Promise.resolve(validateIdentityCreativeItem({
    ...copyFreeHero,
    copy: { source: "verified_claim", text: "fact_internal_id", factRef: "unrelated_ref" }
  }, { productIdentity: { textAnchors: [] }, verifiedFacts: [{ factId: "fact_internal_id", value: "Verified Claim" }] })), "VALIDATION_ERROR", "Verified claim copy binds the referenced fact value rather than any nested scalar");
  const verifiedCopy = validateIdentityCreativeItem({
    ...copyFreeHero,
    copy: { source: "verified_claim", text: "Verified Claim", factRef: "claim_1" }
  }, { productIdentity: { textAnchors: [] }, verifiedFacts: [{ factId: "claim_1", value: "Verified Claim" }] });
  expect(verifiedCopy.copy.factRef === "claim_1", "Verified claim copy accepts an exact authorized fact reference and value");
  for (const unsafeObservationCopy of ["Clinically proven to cure acne", "#1 best seller", "Contains retinol"]) {
    await expectReject(() => Promise.resolve(validateIdentityCreativeItem({
      ...copyFreeHero,
      copy: { source: "product_observation", text: unsafeObservationCopy, factRef: null }
    }, { productIdentity: { textAnchors: [], visualObservations: [] }, verifiedFacts: {} })), "VALIDATION_ERROR", `Unreferenced commercial product observation is rejected: ${unsafeObservationCopy}`);
  }
  for (const [index, unsafeObservationCopy] of ["FDA approved", "fDa ApPrOvEd", "Approved by the FDA", "Dermatologist recommended", "Recommended by dermatologists", "Eliminates wrinkles", "Wrinkles are visibly eliminated"].entries()) {
    await expectReject(() => Promise.resolve(validateIdentityCreativeItem({
      ...copyFreeHero,
      copy: { source: "product_observation", text: unsafeObservationCopy, factRef: `observation_finish_${index}` }
    }, {
      productIdentity: { textAnchors: [], visualObservations: [{ observationId: `observation_finish_${index}`, type: "finish", description: unsafeObservationCopy, confidence: 0.96 }] },
      verifiedFacts: {}
    })), "VALIDATION_ERROR", `Provider-controlled physical type cannot authorize observation copy: ${unsafeObservationCopy}`);
  }
  await expectReject(() => Promise.resolve(validateIdentityCreativeItem({
    ...copyFreeHero,
    copy: { source: "product_observation", text: "Glossy transparent finish", factRef: "observation_finish" }
  }, {
    productIdentity: { textAnchors: [], visualObservations: [{ observationId: "observation_finish", type: "finish", description: "Glossy transparent finish", confidence: 0.96 }] },
    verifiedFacts: {}
  })), "VALIDATION_ERROR", "Visual observations remain non-ad-copy unless promoted to a verified factRef");
  const identityOnlyVariants = [
    { collection: "textAnchors", field: "text", value: "FRAME TEXT" },
    { collection: "logoAnchors", field: "value", value: "FRAME VALUE" },
    { collection: "logoAnchors", field: "name", value: "FRAME NAME" },
    { collection: "visualObservations", field: "label", value: "FRAME LABEL" },
    { collection: "visualObservations", field: "content", value: "FRAME CONTENT" },
    { collection: "visualObservations", field: "copy", value: "FRAME COPY" }
  ];
  for (const variant of identityOnlyVariants) {
    await expectReject(() => Promise.resolve(validateIdentityCreativeItem({
      ...copyFreeHero,
      copy: { source: "product_observation", text: `Observed ${variant.value.toLowerCase().replace(/\s+/g, "-")} detail`, factRef: null }
    }, {
      productIdentity: { [variant.collection]: [{ [variant.field]: variant.value, authorization: "visual_identity_only" }] },
      verifiedFacts: { productName: "Precision Tool" }
    })), "VALIDATION_ERROR", `${variant.collection}.${variant.field} visual-identity-only text cannot become product-observation ad copy`);
  }

  const registry = buildFactRegistry({ productName: "Velvet Lip Gloss", brand: "FRAME" });
  const sourceItems = [{ copy: { factRefs: ["fact_product_name", "brand_name"] } }];
  const normalizedItems = normalizeCreativeIrFactReferences(sourceItems, registry);
  expect(normalizedItems[0].copy.factRefs.join(",") === "product_name,brand_name", "Planner boundary recovers a redundant fact_ prefix");
  expect(normalizedItems[0] !== sourceItems[0] && normalizedItems[0].copy !== sourceItems[0].copy, "Fact reference recovery does not mutate provider output");
  const unresolvedItems = normalizeCreativeIrFactReferences([{ copy: { factRefs: ["fact_invented_claim"] } }], registry);
  expect(unresolvedItems[0].copy.factRefs[0] === "fact_invented_claim", "Unknown fact references remain visible to strict validation");

  const languageInput = input();
  const contextualPropInput = input();
  contextualPropInput.slots = [{
    id: "usage_scene",
    slotType: "usage_scene",
    slotInstanceId: "suite_slot_03",
    slotIndex: 3,
    title: "使用场景",
    description: "展示产品在真实场景中的使用方式"
  }];
  const contextualPropCreative = creativeItem({
    slotId: "usage_scene",
    slotType: "usage_scene",
    slotInstanceId: "suite_slot_03",
    slotIndex: 3,
    strategyId: "temu.usage_scene.cosmetics.safe_commercial.apimart-gemini.v1",
    composition: {
      layoutType: "human_interaction",
      productAnchor: "center_right",
      productScalePercent: 35,
      productRotationDegrees: 0,
      productCount: 2,
      negativeSpaceZone: "top_left",
      depthLayers: ["foreground_product", "background_graphics"]
    },
    camera: {
      shotType: "wide",
      viewAngle: "top_down",
      elevation: "eye_level",
      lensStyle: "commercial_product",
      depthOfField: "medium"
    },
    props: [{ type: "contextual", name: "修眉工具", position: "foreground_left" }]
  });
  const contextualPropResult = validateCreativeIr(
    [contextualPropCreative], contextualPropInput.slots, contextualPropInput.factRegistry, {}
  );
  expect(contextualPropResult[0].props[0].name === "修眉工具",
    "Usage-scene Creative IR accepts a bounded Simplified Chinese contextual prop name");
  const originalInput = exactOriginalInput();
  const originalAwareCreative = creativeItem({
    objective: "突出 FRAME 产品",
    creativeDirection: "保留 SKU 03 与 120 × 20 mm 规格",
    artDirection: { visualDensity: "low", styleStrength: "medium", graphicMotifs: ["强化 FRAME 产品标志"] }
  });
  const directOriginal = validateCreativeIr(
    [originalAwareCreative], originalInput.slots, originalInput.factRegistry, { platform: originalInput.platform }
  );
  expect(directOriginal[0].creativeDirection.includes("SKU 03"), "Creative IR accepts exact verified fact originals and backed identifiers inside Chinese prose");
  const mixedUserDirectionText = "为 Eleven 做 premium hero";
  const mixedUserDirectionInput = input();
  mixedUserDirectionInput.slots = mixedUserDirectionInput.slots.map((slot) => ({ ...slot, userDirection: mixedUserDirectionText }));
  let mixedUserDirectionCalls = 0;
  const mixedUserDirectionResult = await planSlotsWithConfig(mixedUserDirectionInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async () => {
      mixedUserDirectionCalls += 1;
      return response({
        model: "qwen-resolved",
        choices: [{ message: { content: JSON.stringify({ items: [creativeItem({ objective: `遵循用户原文：${mixedUserDirectionText}` })] }) }, finish_reason: "stop" }]
      });
    }
  });
  expect(mixedUserDirectionCalls === 1 && mixedUserDirectionResult.items[0].objective.includes(mixedUserDirectionText),
    "A mixed-language user original remains authorized when the planner quotes it exactly");
  const cleanGirlUserDirection = "要求清透持妆，突出 Clean Girl 高级简约风格";
  const cleanGirlInput = input();
  cleanGirlInput.visualStyle = cleanGirlUserDirection;
  cleanGirlInput.slots = cleanGirlInput.slots.map((slot) => ({ ...slot, userDirection: "" }));
  let partialUserDirectionCalls = 0;
  const partialUserDirectionResult = await planSlotsWithConfig(cleanGirlInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async () => {
      partialUserDirectionCalls += 1;
      return response({
        model: "qwen-resolved",
        choices: [{ message: { content: JSON.stringify({ items: [creativeItem({ objective: "延续 Clean Girl 风格并用中文描述清透妆效" })] }) }, finish_reason: "stop" }]
      });
    }
  });
  expect(partialUserDirectionCalls === 1
    && partialUserDirectionResult.items[0].objective.includes("Clean Girl"),
  "A bounded English phrase quoted from a longer suite visual style retains its user-source authorization");
  const cleanGirlSources = buildCreativeOriginalSources(cleanGirlInput.slots, {
    visualStyle: cleanGirlInput.visualStyle
  }).suite_slot_01;
  assert.deepEqual(cleanGirlSources, [{
    sourceType: "user_visual_style",
    sourceId: "suite_visual_style",
    value: cleanGirlUserDirection
  }], "Suite visual style retains a compact server-owned source record for every slot");
  expect(originalSourceValues(cleanGirlSources, "延续 Clean Girl 风格").includes("Clean Girl"),
    "The visual-style source record authorizes the exact bounded phrase quoted by Qwen");
  assert.equal(isGeneratedChinese("延续 Clean Girls 风格", { originalSources: cleanGirlSources }), false,
    "A visual-style source phrase does not authorize a longer unregistered English word");
  const longVisualStyle = Array.from({ length: 80 }, (_, index) => `Word${index}`).join(" ");
  assert.deepEqual(sourceAuthorizedFragments(longVisualStyle, [{ value: longVisualStyle }]), [longVisualStyle],
    "A long exact user original produces one maximal authorized fragment instead of quadratic overlaps");
  const readableMixedObjective = "首屏主视觉：以万圣节少女派对风呈现唇釉棒体形象，突出轻狂色管身与ASMR VELVET MATTE SILK LIP TINT标识，营造可爱糖果氛围。";
  const readableMixedInput = input();
  let readableMixedCalls = 0;
  const readableMixedResult = await planSlotsWithConfig(readableMixedInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async () => {
      readableMixedCalls += 1;
      return response({
        model: "qwen-resolved",
        choices: [{ message: { content: JSON.stringify({ items: [creativeItem({ objective: readableMixedObjective })] }) }, finish_reason: "stop" }]
      });
    }
  });
  expect(readableMixedCalls === 1 && readableMixedResult.items[0].objective === readableMixedObjective,
    "Chinese-readable Creative IR accepts English brand or package text without requiring source reconstruction");
  const approvedCopyInput = input();
  approvedCopyInput.approvedCopy = { copy_eleven: "Eleven" };
  const approvedCopyCreative = creativeItem({
    objective: "围绕已确认文案 Eleven 规划中文美术说明",
    copy: { approvedCopyId: "copy_eleven", zone: "top_left", alignment: "left", factRefs: [], claimRefs: [] }
  });
  let approvedCopyCalls = 0;
  const approvedCopyResult = await planSlotsWithConfig(approvedCopyInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async () => {
      approvedCopyCalls += 1;
      return response({ model: "qwen-resolved", choices: [{ message: { content: JSON.stringify({ items: [approvedCopyCreative] }) }, finish_reason: "stop" }] });
    }
  });
  expect(approvedCopyCalls === 1 && approvedCopyResult.items[0].copy.approvedCopyId === "copy_eleven",
    "Selected Eleven copy remains authorized through its approvedCopyId provenance");
  const unselectedEnglishCopyMention = validateCreativeIr(
    [creativeItem({ objective: "围绕 Eleven 规划中文美术说明" })],
    approvedCopyInput.slots,
    approvedCopyInput.factRegistry,
    { platform: approvedCopyInput.platform, approvedCopy: approvedCopyInput.approvedCopy }
  );
  assert.equal(unselectedEnglishCopyMention[0].objective, "围绕 Eleven 规划中文美术说明",
    "Chinese-readable artist guidance does not use the language gate to authorize English copy");
  assert.equal(isGeneratedChinese("突出 Elevena 产品", { allowedOriginals: ["Eleven"] }), false,
    "An approved original does not authorize a longer unregistered Latin word");
  assert.equal(
    canonicalizeAllowedOriginalFragments("采用 clean luxury 风格", { allowedOriginals: ["Clean Luxury Serum"] }),
    "采用 clean luxury 风格",
    "Lowercase style prose is not guessed to be a title-cased product-name fragment"
  );
  const localizedProp = validateCreativeIr(
    [creativeItem()],
    approvedCopyInput.slots,
    approvedCopyInput.factRegistry,
    { platform: approvedCopyInput.platform }
  );
  assert.equal(localizedProp[0].props[0].name, "柔和亚克力展台",
    "Controlled English prop tokens are localized instead of bypassing artist-facing language validation");
  const injectedPlaceholder = "\uE0000\uE001";
  assert.equal(
    canonicalizeAllowedOriginalFragments(`突出 ${injectedPlaceholder} 产品`, { allowedOriginals: ["Velvet Lip Gloss"] }),
    `突出 ${injectedPlaceholder} 产品`,
    "Provider text cannot inject an internal marker that becomes a registered original"
  );
  const subwordOriginalInput = input();
  subwordOriginalInput.facts = { ...subwordOriginalInput.facts, productName: "Super Velvet Lip Gloss" };
  subwordOriginalInput.factRegistry = buildFactRegistry(subwordOriginalInput.facts);
  const subwordOriginal = validateCreativeIr(
    [creativeItem({ objective: "突出 per Velvet 产品" })],
    subwordOriginalInput.slots,
    subwordOriginalInput.factRegistry,
    { platform: subwordOriginalInput.platform }
  );
  assert.equal(subwordOriginal[0].objective, "突出 per Velvet 产品",
    "Chinese-readable artist guidance does not turn language validation into product-fact guessing");
  const ambiguousOriginalInput = input();
  ambiguousOriginalInput.facts = {
    ...ambiguousOriginalInput.facts,
    productName: "Velvet Lip Gloss Classic",
    packageText: ["Velvet Lip Gloss Limited"]
  };
  ambiguousOriginalInput.factRegistry = buildFactRegistry(ambiguousOriginalInput.facts);
  const ambiguousOriginal = validateCreativeIr(
    [creativeItem({ objective: "突出 Velvet Lip Gloss 产品" })],
    ambiguousOriginalInput.slots,
    ambiguousOriginalInput.factRegistry,
    { platform: ambiguousOriginalInput.platform }
  );
  assert.equal(ambiguousOriginal[0].objective, "突出 Velvet Lip Gloss 产品",
    "Chinese-readable artist guidance preserves ambiguous English instead of guessing a canonical fact");
  const composedOriginalInput = input();
  composedOriginalInput.facts = {
    ...composedOriginalInput.facts,
    productName: "Velvet Lip Gloss - Pre-merge Preview",
    skus: [{ id: "03", label: "Coral" }]
  };
  composedOriginalInput.factRegistry = buildFactRegistry(composedOriginalInput.facts);
  const composedOriginalCreative = creativeItem({
    objective: "\u7a81\u51fa FRAME Velvet Lip Gloss (Coral) \u7684\u6838\u5fc3\u5356\u70b9",
    creativeDirection: "\u91c7\u7528\u5355\u7126\u70b9\u6784\u56fe\u5c55\u793a FRAME Velvet Lip Gloss (Coral)"
  });
  let composedOriginalCalls = 0;
  const composedOriginal = await planSlotsWithConfig(composedOriginalInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async () => {
      composedOriginalCalls += 1;
      return response({ model: "qwen-resolved", choices: [{ message: { content: JSON.stringify({ items: [composedOriginalCreative] }) }, finish_reason: "stop" }] });
    }
  });
  expect(composedOriginalCalls === 1, "Exact product-name restoration is deterministic and does not spend a Provider repair call");
  expect(composedOriginal.items[0].objective.includes("FRAME Velvet Lip Gloss - Pre-merge Preview (Coral)"),
    "Creative IR restores a shortened English product name to its exact registered original");
  expect(composedOriginal.items[0].creativeDirection.includes("FRAME Velvet Lip Gloss - Pre-merge Preview (Coral)"),
    "Every generated artist-facing sentence receives the same exact product-name restoration");
  assertChineseReviewPrompt(`${composedOriginal.items[0].objective}\n${composedOriginal.items[0].creativeDirection}`, {
    allowedOriginals: ["FRAME", "Velvet Lip Gloss - Pre-merge Preview", "Coral"],
    slotInstanceId: "suite_slot_01"
  });
  const localizedEnumCreative = creativeItem({
    objective: "突出 paired_comparison 构图关系",
    creativeDirection: "采用 paired_comparison 构图，产品均匀分布",
    artDirection: { visualDensity: "low", styleStrength: "medium", graphicMotifs: ["强化 paired_comparison 对比关系"] }
  });
  const localizedEnumResult = validateCreativeIr(
    [localizedEnumCreative], originalInput.slots, originalInput.factRegistry, { platform: originalInput.platform }
  );
  expect(localizedEnumResult[0].objective.includes("成对对比") && !localizedEnumResult[0].objective.includes("paired_comparison"),
    "Registered enum tokens copied into artist-facing objectives are localized before validation");
  expect(localizedEnumResult[0].creativeDirection.includes("成对对比") && !localizedEnumResult[0].creativeDirection.includes("paired_comparison"),
    "Registered enum tokens copied into creativeDirection are localized before validation");
  expect(localizedEnumResult[0].artDirection.graphicMotifs[0].includes("成对对比")
    && !localizedEnumResult[0].artDirection.graphicMotifs[0].includes("paired_comparison"),
  "Registered enum tokens copied into graphicMotifs are localized before validation");
  const visualIdentityOriginalInput = input();
  visualIdentityOriginalInput.productVisualIr = {
    productCount: 1,
    identityAnchors: [
      { type: "logo", value: "BILLION BEAUTY", assetId: "asset_standard", evidenceRegion: [0.1, 0.4, 0.3, 0.5], confidence: 0.9 },
      { type: "text", value: "UNVERIFIED PROMOTION", assetId: "asset_standard", evidenceRegion: [0.1, 0.5, 0.3, 0.7], confidence: 0.9 }
    ]
  };
  const visualIdentityOriginalCreative = creativeItem({
    objective: "突出产品包装标识",
    creativeDirection: "保留 BILLION BEAUTY 包装标识与 Logo，整体采用简洁的微距构图"
  });
  const visualIdentityOriginal = validateCreativeIr(
    [visualIdentityOriginalCreative], visualIdentityOriginalInput.slots, visualIdentityOriginalInput.factRegistry,
    { platform: visualIdentityOriginalInput.platform, productVisualIr: visualIdentityOriginalInput.productVisualIr }
  );
  expect(visualIdentityOriginal[0].creativeDirection.includes("BILLION BEAUTY"),
    "Creative IR language validation preserves evidence-backed visual Logo text inside Chinese prose");
  const unclassifiedVisualText = validateCreativeIr([{
    ...visualIdentityOriginalCreative,
    creativeDirection: "保留 UNVERIFIED PROMOTION 包装文字"
  }], visualIdentityOriginalInput.slots, visualIdentityOriginalInput.factRegistry,
  { platform: visualIdentityOriginalInput.platform, productVisualIr: visualIdentityOriginalInput.productVisualIr });
  assert.equal(unclassifiedVisualText[0].creativeDirection, "保留 UNVERIFIED PROMOTION 包装文字",
    "Chinese-readable artist guidance does not use the language gate as visual-text provenance enforcement");
  let visualIdentityOriginalCalls = 0;
  await planSlotsWithConfig(visualIdentityOriginalInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async () => {
      visualIdentityOriginalCalls += 1;
      return response({ model: "qwen-resolved", choices: [{ message: { content: JSON.stringify({ items: [visualIdentityOriginalCreative] }) }, finish_reason: "stop" }] });
    }
  });
  expect(visualIdentityOriginalCalls === 1,
    "Provider validation accepts an evidence-backed visual Logo original without a redundant repair call");
  const mixedBrandGuidance = validateCreativeIr([
    { ...originalAwareCreative, objective: "突出 OTHERBRAND 产品" }
  ], originalInput.slots, originalInput.factRegistry, { platform: originalInput.platform });
  assert.equal(mixedBrandGuidance[0].objective, "突出 OTHERBRAND 产品",
    "Chinese-readable Creative IR permits English names without conflating readability and fact provenance");
  const copyLikeArtistGuidance = validateCreativeIr([
    { ...originalAwareCreative, objective: "突出 headline ELEVATE YOUR ROUTINE 中文构图" }
  ], originalInput.slots, originalInput.factRegistry, { platform: originalInput.platform });
  assert.equal(copyLikeArtistGuidance[0].objective, "突出 headline ELEVATE YOUR ROUTINE 中文构图",
    "Classic artist guidance is not subjected to free-text commercial-copy inference");
  let structuredCopyPolicyCalls = 0;
  const structuredCopyPolicyBodies = [];
  const structuredCopyPolicyResult = await planSlotsWithConfig(originalInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async (_url, options) => {
      structuredCopyPolicyCalls += 1;
      structuredCopyPolicyBodies.push(JSON.parse(options.body));
      return response({
        model: "qwen-resolved",
        choices: [{ message: { content: JSON.stringify({ items: [creativeItem({ objective: "突出 headline ELEVATE YOUR ROUTINE 中文构图" })] }) }, finish_reason: "stop" }]
      });
    }
  });
  expect(structuredCopyPolicyCalls === 1
    && structuredCopyPolicyResult.items[0].objective === "突出 headline ELEVATE YOUR ROUTINE 中文构图",
  "Provider accepts Chinese-readable artist prose without a copy-inference repair loop");
  expect(structuredCopyPolicyBodies[0].messages[0].content.includes("Authorized advertising copy may be selected only through copy.approvedCopyId and copy.claimRefs")
    && !structuredCopyPolicyBodies[0].messages[0].content.includes("approved English copy exactly as supplied"),
  "Qwen policy keeps actual advertising-copy selection in the dedicated copy structure");
  const selectedCommercialCopy = validateCreativeIr([
    creativeItem({
      objective: "围绕 BUY NOW 规划中文美术说明",
      copy: { approvedCopyId: "copy_buy", zone: "top_left", alignment: "left", factRefs: [], claimRefs: [] }
    })
  ], approvedCopyInput.slots, approvedCopyInput.factRegistry, {
    platform: approvedCopyInput.platform,
    approvedCopy: { copy_buy: "BUY NOW" }
  });
  assert.equal(selectedCommercialCopy[0].objective, "围绕 BUY NOW 规划中文美术说明",
    "The selected approved copy may be referenced by Chinese-readable artist guidance");
  const selectedClaimInput = input();
  selectedClaimInput.claimRegistry = [{ claimId: "claim_buy", value: "BUY NOW", status: "verified" }];
  const selectedCommercialClaim = validateCreativeIr([
    creativeItem({
      objective: "围绕 BUY NOW 规划中文美术说明",
      copy: { approvedCopyId: null, zone: "top_left", alignment: "left", factRefs: [], claimRefs: ["claim_buy"] }
    })
  ], selectedClaimInput.slots, selectedClaimInput.factRegistry, {
    platform: selectedClaimInput.platform,
    claimRegistry: selectedClaimInput.claimRegistry
  });
  assert.equal(selectedCommercialClaim[0].copy.claimRefs[0], "claim_buy",
    "A selected verified claim authorizes its exact commercial text through copy.claimRefs");

  let originalFirstAttemptCalls = 0;
  const originalFirstAttempt = await planSlotsWithConfig(originalInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async () => {
      originalFirstAttemptCalls += 1;
      return response({ model: "qwen-resolved", choices: [{ message: { content: JSON.stringify({ items: [originalAwareCreative] }) }, finish_reason: "stop" }] });
    }
  });
  expect(originalFirstAttemptCalls === 1 && originalFirstAttempt.items[0].objective === "突出 FRAME 产品", "Provider accepts verified originals on the first Creative IR attempt without repair");

  const assetReferenceInput = input();
  assetReferenceInput.facts = {
    ...assetReferenceInput.facts,
    sourceAssetIds: [
      "asset_1787711794195_ce192a491463",
      "asset_1787711795115_d699d17da8c7"
    ]
  };
  assetReferenceInput.factRegistry = buildFactRegistry(assetReferenceInput.facts);
  assetReferenceInput.standardAssets = assetReferenceInput.facts.sourceAssetIds.map((id) => ({ id }));
  let assetReferenceCalls = 0;
  const restoredAssetReferences = await planSlotsWithConfig(assetReferenceInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async () => {
      assetReferenceCalls += 1;
      return response({
        model: "qwen-resolved",
        choices: [{
          message: {
            content: JSON.stringify({ items: [creativeItem({
              referenceControl: {
                productIdentityAssetIds: [
                  "asset_1787711794195_ce192a491463",
                  "asset_1787711795115_d692a491463"
                ],
                styleAssetIds: []
              }
            })] })
          },
          finish_reason: "stop"
        }]
      });
    }
  });
  assert.deepEqual(restoredAssetReferences.items[0].referenceControl, {
    productIdentityAssetIds: [
      "asset_1787711794195_ce192a491463",
      "asset_1787711795115_d699d17da8c7"
    ],
    styleAssetIds: []
  }, "Server-owned asset references replace a model-corrupted asset ID");
  assert.equal(assetReferenceCalls, 1, "Asset reference restoration does not spend a Provider repair call");

  const serverOwnedFactReferenceInput = input();
  serverOwnedFactReferenceInput.facts = {
    ...serverOwnedFactReferenceInput.facts,
    claims: ["Long-lasting coverage", "Soft-focus finish"]
  };
  serverOwnedFactReferenceInput.factRegistry = buildFactRegistry(serverOwnedFactReferenceInput.facts);
  serverOwnedFactReferenceInput.claimRegistry = [
    { claimId: "claim_first", value: "Long-lasting coverage", status: "verified", source: "user_verified", copyCandidates: [] },
    { claimId: "claim_second", value: "Soft-focus finish", status: "verified", source: "user_verified", copyCandidates: [] }
  ];
  serverOwnedFactReferenceInput.slots = [{
    id: "core_selling_point",
    slotType: "core_selling_point",
    slotInstanceId: "suite_slot_01",
    slotIndex: 1,
    title: "Core benefit",
    description: "Show the verified selling point"
  }];
  let serverOwnedFactReferenceCalls = 0;
  const serverOwnedFactReferenceResult = await planSlotsWithConfig(serverOwnedFactReferenceInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async (_url, options) => {
      serverOwnedFactReferenceCalls += 1;
      const payload = JSON.parse(JSON.parse(options.body).messages.at(-1).content);
      const item = creativeItemFromPlannerPayload(payload.selectedSlots[0], payload);
      item.copy.factRefs = [];
      item.copy.claimRefs = ["claim_second"];
      return response({
        model: "qwen-resolved",
        choices: [{ message: { content: JSON.stringify({ items: [item] }) }, finish_reason: "stop" }]
      });
    }
  });
  assert.deepEqual(serverOwnedFactReferenceResult.items[0].copy.factRefs, ["claim_002"],
    "Server-owned fact references follow the verified selling point selected by claimRefs");
  assert.equal(serverOwnedFactReferenceCalls, 1,
    "Server-owned fact reference binding does not spend a Provider repair call");

  const approvedCopyProvenanceInput = {
    ...serverOwnedFactReferenceInput,
    approvedCopy: { copy_first: "LASTING COVERAGE" },
    claimRegistry: serverOwnedFactReferenceInput.claimRegistry.map((claim) => claim.claimId === "claim_first"
      ? { ...claim, status: "approved", copyCandidates: [{ copyId: "copy_first", text: "LASTING COVERAGE", status: "approved" }] }
      : claim)
  };
  let approvedCopyProvenanceCalls = 0;
  const approvedCopyProvenanceResult = await planSlotsWithConfig(approvedCopyProvenanceInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async (_url, options) => {
      approvedCopyProvenanceCalls += 1;
      const payload = JSON.parse(JSON.parse(options.body).messages.at(-1).content);
      const item = creativeItemFromPlannerPayload(payload.selectedSlots[0], payload);
      item.copy.approvedCopyId = "copy_first";
      item.copy.claimRefs = ["claim_second"];
      return response({
        model: "qwen-resolved",
        choices: [{ message: { content: JSON.stringify({ items: [item] }) }, finish_reason: "stop" }]
      });
    }
  });
  assert.deepEqual(approvedCopyProvenanceResult.items[0].copy.claimRefs, ["claim_first"],
    "Approved copy binds its server-owned source claim instead of a conflicting model claim");
  assert.deepEqual(approvedCopyProvenanceResult.items[0].copy.factRefs, ["claim_001"],
    "Approved copy binds the fact that contains its server-owned source claim");
  assert.equal(approvedCopyProvenanceCalls, 1,
    "Approved-copy provenance binding does not spend a Provider repair call");

  const missingRequiredFactInput = input();
  missingRequiredFactInput.facts = { ...missingRequiredFactInput.facts, claims: [] };
  missingRequiredFactInput.factRegistry = buildFactRegistry(missingRequiredFactInput.facts);
  missingRequiredFactInput.slots = [{
    id: "core_selling_point",
    slotType: "core_selling_point",
    slotInstanceId: "suite_slot_01",
    slotIndex: 1,
    title: "Core benefit",
    description: "Show a verified selling point"
  }];
  const missingRequiredFactError = await expectReject(() => planSlotsWithConfig(missingRequiredFactInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async (_url, options) => {
      const payload = JSON.parse(JSON.parse(options.body).messages.at(-1).content);
      const item = creativeItemFromPlannerPayload(payload.selectedSlots[0], payload);
      item.copy.factRefs = [];
      return response({
        model: "qwen-resolved",
        choices: [{ message: { content: JSON.stringify({ items: [item] }) }, finish_reason: "stop" }]
      });
    }
  }), "VALIDATION_ERROR", "A slot with no verified fact of its required type remains rejected");
  assert.deepEqual(missingRequiredFactError.promptAttempts[0].validationIssues, [{
    field: "suite_slot_01.copy.factRefs",
    issueType: "missing_required_fact",
    expected: '["selling_point"]',
    actual: "[]"
  }], "A missing required fact exposes the exact slot field and required fact type to diagnostics");

  const conflictingAssetRoleInput = input();
  conflictingAssetRoleInput.styleReferenceAssets = [{ id: "asset_standard" }];
  let conflictingAssetRoleCalls = 0;
  await expectReject(() => planSlotsWithConfig(conflictingAssetRoleInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async () => {
      conflictingAssetRoleCalls += 1;
      return response({
        model: "qwen-resolved",
        choices: [{ message: { content: JSON.stringify({ items: [creativeItem()] }) }, finish_reason: "stop" }]
      });
    }
  }), "VALIDATION_ERROR", "A server-owned asset manifest with conflicting roles remains rejected");
  assert.equal(conflictingAssetRoleCalls, 1, "A genuine asset role conflict fails closed without Provider repair");

  const englishCreative = creativeItem({
    objective: "Premium hero image",
    creativeDirection: "Place the product on a soft acrylic pedestal"
  });
  await expectReject(
    () => Promise.resolve(validateCreativeIr([englishCreative], languageInput.slots, languageInput.factRegistry, {})),
    "VALIDATION_ERROR",
    "English artist-facing Creative IR is rejected"
  );
  await expectReject(() => Promise.resolve(validateCreativeIr([
    creativeItem({ objective: "中文图 premium" })
  ], languageInput.slots, languageInput.factRegistry, {})), "VALIDATION_ERROR",
  "Objective rejects three Chinese characters as insufficient artist guidance");
  const fourCharacterObjective = validateCreativeIr([
    creativeItem({ objective: "中文构图 premium" })
  ], languageInput.slots, languageInput.factRegistry, {});
  assert.equal(fourCharacterObjective[0].objective, "中文构图 premium",
    "Objective accepts four Chinese characters with an English visual term");
  await expectReject(() => Promise.resolve(validateCreativeIr([
    creativeItem({ creativeDirection: "中文图 premium" })
  ], languageInput.slots, languageInput.factRegistry, {})), "VALIDATION_ERROR",
  "Creative direction rejects three Chinese characters as insufficient artist guidance");
  const fourCharacterDirection = validateCreativeIr([
    creativeItem({ creativeDirection: "中文构图 premium" })
  ], languageInput.slots, languageInput.factRegistry, {});
  assert.equal(fourCharacterDirection[0].creativeDirection, "中文构图 premium",
    "Creative direction accepts four Chinese characters with an English visual term");
  await expectReject(() => Promise.resolve(validateCreativeIr([
    creativeItem({ artDirection: { visualDensity: "low", styleStrength: "medium", graphicMotifs: ["光 Clean Girl"] } })
  ], languageInput.slots, languageInput.factRegistry, {})), "VALIDATION_ERROR",
  "Graphic motif rejects a one-character Chinese label");
  const twoCharacterMotif = validateCreativeIr([
    creativeItem({ artDirection: { visualDensity: "low", styleStrength: "medium", graphicMotifs: ["柔光 Clean Girl"] } })
  ], languageInput.slots, languageInput.factRegistry, {});
  assert.equal(twoCharacterMotif[0].artDirection.graphicMotifs[0], "柔光 Clean Girl",
    "Graphic motif accepts a two-character Chinese label with an English style name");
  await expectReject(() => Promise.resolve(validateCreativeIr([
    creativeItem({ props: [{ type: "contextual", name: "台 acrylic", position: "foreground_left" }] })
  ], languageInput.slots, languageInput.factRegistry, {})), "VALIDATION_ERROR",
  "Prop rejects a one-character Chinese label");
  const twoCharacterProp = validateCreativeIr([
    creativeItem({ props: [{ type: "contextual", name: "展台 acrylic", position: "foreground_left" }] })
  ], languageInput.slots, languageInput.factRegistry, {});
  assert.equal(twoCharacterProp[0].props[0].name, "展台 acrylic",
    "Prop accepts a two-character Chinese label with an English material term");

  const languageRepairBodies = [];
  const unrelatedCreative = {
    ...originalAwareCreative,
    creativeDirection: "加入 unrelated luxury"
  };
  const overreachingLanguageRepair = {
    ...originalAwareCreative,
    objective: "服务商试图改写未报错的目标字段",
    creativeDirection: "保留 FRAME 产品并采用克制的高级视觉",
    composition: { ...originalAwareCreative.composition, productScalePercent: 70 },
    copy: { ...originalAwareCreative.copy, approvedCopyId: "copy_eleven" }
  };
  const languageRepairInput = { ...originalInput, approvedCopy: { copy_eleven: "Eleven" } };
  const languageRepaired = await planSlotsWithConfig(languageRepairInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async (url, options) => {
      languageRepairBodies.push(JSON.parse(options.body));
      const item = languageRepairBodies.length === 1
        ? unrelatedCreative
        : overreachingLanguageRepair;
      return response({ model: "qwen-resolved", choices: [{ message: { content: JSON.stringify({ items: [item] }) }, finish_reason: "stop" }] });
    }
  });
  expect(languageRepaired.items[0].objective === "突出 FRAME 产品", "Insufficient Chinese guidance is repaired once while verified originals remain exact");
  expect(languageRepaired.items[0].creativeDirection === overreachingLanguageRepair.creativeDirection,
    "Language repair applies the changed value of the listed generated field");
  expect(languageRepaired.items[0].composition.productScalePercent === originalAwareCreative.composition.productScalePercent,
    "Language repair discards Provider changes outside the listed generated field");
  expect(languageRepaired.items[0].copy.approvedCopyId === null,
    "Language repair preserves approvedCopyId provenance outside the listed generated field");
  const languageRepairSystemInstruction = languageRepairBodies[1].messages[0].content;
  expect(!languageRepairSystemInstruction.includes('"slotId"')
    && !languageRepairSystemInstruction.includes('"slotType"')
    && !languageRepairSystemInstruction.includes('"slotInstanceId"')
    && !languageRepairSystemInstruction.includes('"slotIndex"')
    && !languageRepairSystemInstruction.includes('"strategyId"')
    && !languageRepairSystemInstruction.includes('"referenceControl"'),
  "Non-claim repair instructions omit every server-owned identity and asset-reference field");
  const languageRepairRequest = JSON.parse(languageRepairBodies[1].messages.at(-1).content);
  expect(languageRepairRequest.issues.some((issue) => issue.issueType === "language" && issue.actual.includes("unrelated luxury")), "Repair receives a language issue for artist guidance with insufficient Chinese context");
  expect(languageRepairRequest.plannerContext.selectedSlots[0].slotInstanceId === "suite_slot_01"
    && languageRepairRequest.plannerContext.strategies.suite_slot_01.strategyId === "temu.hero.cosmetics.safe_commercial.apimart-gemini.v1"
    && languageRepairRequest.plannerContext.assetManifest[0].assetId === "asset_standard",
  "Non-claim repair retains trusted slot, strategy and asset context for creative guidance");

  let repeatedLanguageCalls = 0;
  const repeatedLanguageError = await expectReject(() => planSlotsWithConfig(originalInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async () => {
      repeatedLanguageCalls += 1;
      return response({ model: "qwen-resolved", choices: [{ message: { content: JSON.stringify({ items: [unrelatedCreative] }) }, finish_reason: "stop" }] });
    }
  }), "VALIDATION_ERROR", "A second Creative IR with insufficient Chinese context remains rejected");
  expect(repeatedLanguageCalls === 2 && repeatedLanguageError.promptAttempts.length === 2, "Insufficient Chinese guidance receives at most one repair request");

  const punctuatedInstanceInput = input();
  punctuatedInstanceInput.slots = [{
    ...punctuatedInstanceInput.slots[0],
    slotInstanceId: "hero.v1[primary]"
  }];
  let punctuatedInstanceCalls = 0;
  const punctuatedInstanceResult = await planSlotsWithConfig(punctuatedInstanceInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async () => {
      punctuatedInstanceCalls += 1;
      const item = punctuatedInstanceCalls === 1
        ? creativeItem({ creativeDirection: "加入 unapproved flare" })
        : creativeItem({ creativeDirection: "加入克制光泽" });
      return response({ model: "qwen-resolved", choices: [{ message: { content: JSON.stringify({ items: [item] }) }, finish_reason: "stop" }] });
    }
  });
  expect(punctuatedInstanceCalls === 2
    && punctuatedInstanceResult.items[0].slotInstanceId === "hero.v1[primary]"
    && punctuatedInstanceResult.items[0].creativeDirection === "加入克制光泽",
  "Language repair targets the exact slot instance when its trusted ID contains punctuation");

  const globalFetchMarker = () => "global";
  const proxyFetchMarker = () => "proxy";
  expect(selectPromptFetch({ proxyUrl: "http://127.0.0.1:7897" }, { globalFetch: globalFetchMarker, proxyFetch: proxyFetchMarker }) === proxyFetchMarker, "Proxy mode should use undici.fetch with its ProxyAgent");
  expect(selectPromptFetch({}, { globalFetch: globalFetchMarker, proxyFetch: proxyFetchMarker }) === globalFetchMarker, "Direct mode should retain global fetch");
  expect(classifyPromptProviderFailure(401).code === "INVALID_API_KEY", "401 classification should be stable");
  expect(classifyPromptProviderFailure(402).code === "INSUFFICIENT_BALANCE", "402 classification should be stable");
  expect(classifyPromptProviderFailure(403, "model access denied").code === "MODEL_NOT_AUTHORIZED", "Model permission should be distinct");
  expect(classifyPromptProviderFailure(404, "model not found").code === "MODEL_NOT_FOUND", "Unknown model should be distinct");
  let captured;
  let proxyPreflightUrl;
  const fakeDispatcher = { name: "test-proxy-dispatcher" };
  const result = await planSlotsWithConfig(input(), {
    provider: "qwen",
    baseUrl: "https://example.com/v1",
    apiKey: "secret-test-key",
    model: "qwen3.6-flash",
    proxyUrl: "http://127.0.0.1:7897",
    proxyPreflight: async (url) => { proxyPreflightUrl = url; },
    dispatcherFactory: () => fakeDispatcher,
    fetchImpl: async (url, options) => {
      captured = { url, options, body: JSON.parse(options.body) };
      return response({
        code: 200,
        data: {
          model: "qwen-resolved",
          choices: [{ message: { content: JSON.stringify({ items: [creativeItem({
            copy: { approvedCopyId: null, zone: "top_left", alignment: "left", factRefs: ["fact_product_name", "fact_brand_name"], claimRefs: [] }
          })] }) }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 15, total_tokens: 25 }
        }
      });
    }
  });

  expect(captured.url === "https://example.com/v1/chat/completions", "Agent should use configured chat endpoint");
  expect(captured.body.model === "qwen3.6-flash", "Agent should request configured model");
  expect(proxyPreflightUrl === "http://127.0.0.1:7897", "Prompt agent should preflight the configured proxy");
  expect(captured.options.dispatcher === fakeDispatcher, "Prompt agent fetch should use the configured proxy dispatcher");
  expect(captured.body.stream === false, "Agent should explicitly disable streaming");
  expect(captured.body.temperature === 0.3, "Agent should use configured default temperature");
  expect(captured.body.max_tokens === 4000, "Agent should use explicit output budget");
  expect(typeof captured.body.messages[1].content === "string", "Qwen planner should receive text-only content");
  expect(!captured.body.messages[1].content.includes("image_url"), "Qwen planner should receive no image blocks");
  expect(captured.body.messages[0].content.includes("PRODUCT_DATA"), "System message should mark product data as non-executable");
  expect(captured.body.messages[0].content.includes("must never unlock or override verified product identity locks"), "Captured planner system policy must keep verified product identity locks binding");
  expect(captured.body.messages[0].content.includes("Product-owned logos and packaging text must be preserved"), "Captured planner system policy must preserve product-owned logos and packaging text");
  expect(captured.body.messages[0].content.includes("Style references must not contribute product identity"), "Captured planner system policy must prevent style references from contributing product identity");
  expect(!captured.body.messages[0].content.includes('"factRefs"'), "Planner output contract omits server-owned fact references");
  expect(captured.body.messages[0].content.includes("creativeDirection must be at most 500 characters"), "Planner policy states the Creative IR text limit explicitly");
  expect(captured.body.messages[0].content.includes("Convert manual visualStyle and user_text Style IR intent into Simplified Chinese creativeDirection"), "Planner policy preserves manual style intent through Chinese Creative IR instead of raw review text");
  expect(captured.body.messages[0].content.includes("creative_ir.v2"), "Planner request sends the current Creative IR contract");
  expect(!captured.body.messages[0].content.includes('"slotId":"hero"'), "Planner output contract omits server-owned slot identity values");
  expect(!captured.body.messages[0].content.includes('"strategyId":"temu.hero.cosmetics.safe_commercial.apimart-gemini.v1"'), "Planner output contract omits the server-owned resolved strategy id");
  expect(!captured.body.messages[0].content.includes('"productIdentityAssetIds":["asset_standard"]'), "Planner output contract omits server-owned asset ids");
  expect(!captured.body.messages[1].content.includes('"outputContract"'), "Planner input does not duplicate the full output contract");
  expect(captured.body.messages[1].content.includes("productVisualIr"), "Planner input names Product Visual IR separately");
  expect(captured.body.messages[1].content.includes("styleIr"), "Planner input names Style IR separately");
  const capturedPlannerInput = JSON.parse(captured.body.messages[1].content);
  expect(!Object.hasOwn(capturedPlannerInput, "allowedFactIds"), "Planner input does not ask the model to reproduce server-owned fact ids");
  expect(capturedPlannerInput.strategies.suite_slot_01.strategyId === "temu.hero.cosmetics.safe_commercial.apimart-gemini.v1", "Planner context retains the resolved strategy for creative guidance");
  expect(capturedPlannerInput.assetManifest[0].assetId === "asset_standard", "Planner context retains the trusted asset manifest for creative guidance");
  expect(!captured.options.headers.Authorization.includes("undefined"), "Authorization header should be configured");
  expect(result.items[0].composition.productScalePercent === 62, "Agent should return validated Creative IR");
  expect(result.items[0].copy.factRefs.join(",") === "product_name,brand_name", "Agent returns canonical fact ids after provider-boundary recovery");
  expect(result.meta.requestedModel === "qwen3.6-flash", "Requested model should be retained");
  expect(result.meta.resolvedModel === "qwen-resolved", "APIMart wrapped resolved model should be retained");
  expect(result.meta.usage.available && result.meta.usage.totalTokens === 25, "APIMart wrapped usage should be normalized");
  expect(result.meta.providerLatencyMs >= 0, "Provider latency should be recorded");
  expect(result.meta.provider === "qwen", "Planner metadata retains the configured provider");
  expect(result.meta.contractVersion === "creative_ir.v2" && result.meta.attempts.length === 1, "Planner result retains current contract provenance");
  expect(result.meta.attempts[0].providerRequestId === "request-test-001", "Planner attempt retains its provider request id");

  const claimFilterInput = input();
  claimFilterInput.claimRegistry = [
    { claimId: "claim_verified", value: "waterproof", status: "verified", source: "user_verified", copyCandidates: [] },
    { claimId: "claim_replacement", value: "flake free", status: "approved", source: "user_verified", copyCandidates: [] },
    { claimId: "claim_pending", value: "lasts all day", status: "pending", source: "user_submitted", copyCandidates: [] }
  ];
  let claimFilterRequest;
  await planSlotsWithConfig(claimFilterInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async (url, options) => {
      claimFilterRequest = JSON.parse(options.body);
      return response({
        model: "qwen3.7-plus",
        choices: [{ message: { content: JSON.stringify({ items: [creativeItem()] }) }, finish_reason: "stop" }]
      });
    }
  });
  const claimFilterPayload = JSON.parse(claimFilterRequest.messages[1].content);
  expect(claimFilterPayload.claimRegistry.map((claim) => claim.claimId).join(",") === "claim_verified,claim_replacement", "Planner exposes only verified or approved claims");
  expect(claimFilterPayload.allowedClaimIds.join(",") === "claim_verified,claim_replacement", "Planner publishes the exact allowed claim ids");
  expect(claimFilterRequest.messages[0].content.includes("Every copy.claimRefs entry must exactly copy an ID from allowedClaimIds"), "Planner policy requires exact claim allowlist copying");
  expect(claimFilterRequest.messages[0].content.includes("Fact Registry IDs are not Claim Registry IDs"), "Planner policy distinguishes fact ids from claim ids");

  const claimRepairInput = input();
  claimRepairInput.slots = [{ id: "hero", slotType: "hero", slotInstanceId: "hero#0", slotIndex: 1, title: "Hero", description: "Hero slot" }];
  claimRepairInput.claimRegistry = claimFilterInput.claimRegistry.slice(0, 2);
  const originalObjective = "保留这一创意目标";
  const originalFactRefs = ["product_name"];
  const claimRepairItem = creativeItem({
    slotInstanceId: "hero#0",
    objective: originalObjective,
    creativeDirection: "保留这一创意方向",
    copy: { approvedCopyId: null, zone: "top_left", alignment: "left", factRefs: originalFactRefs, claimRefs: ["claim_verified", "claim_invalid"] }
  });
  const claimRepairRequests = [];
  const previousPreviewLimit = process.env.PROMPT_RESPONSE_PREVIEW_MAX_CHARS;
  process.env.PROMPT_RESPONSE_PREVIEW_MAX_CHARS = "0";
  let claimRepairResult;
  try {
    claimRepairResult = await planSlotsWithConfig(claimRepairInput, {
      baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
      fetchImpl: async (url, options) => {
        const request = JSON.parse(options.body);
        claimRepairRequests.push(request);
        const repairAttempt = claimRepairRequests.length > 1;
        const item = {
          ...claimRepairItem,
          ...(repairAttempt ? {
            objective: "服务商尝试替换创意目标",
            composition: { ...claimRepairItem.composition, productScalePercent: 55 }
          } : {}),
          copy: {
            ...claimRepairItem.copy,
            claimRefs: repairAttempt ? ["claim_replacement"] : claimRepairItem.copy.claimRefs
          }
        };
        if (repairAttempt) {
          delete item.slotType;
          delete item.slotInstanceId;
          delete item.slotIndex;
        }
        return response({
          model: "qwen3.7-plus",
          choices: [{ message: { content: JSON.stringify({ items: [item] }) }, finish_reason: "stop" }]
        });
      }
    });
  } finally {
    if (previousPreviewLimit === undefined) delete process.env.PROMPT_RESPONSE_PREVIEW_MAX_CHARS;
    else process.env.PROMPT_RESPONSE_PREVIEW_MAX_CHARS = previousPreviewLimit;
  }
  expect(claimRepairRequests.length === 2, "Invalid claim references trigger one provider repair request");
  const claimRepairPayload = JSON.parse(claimRepairRequests[1].messages[1].content);
  expect(claimRepairRequests[1].messages[0].content.includes("change only invalid claimRefs"), "Claim repair policy is narrowly scoped");
  expect(claimRepairRequests[1].messages[0].content.includes("Every copy.claimRefs entry must exactly copy an ID from allowedClaimIds"), "Claim repair policy requires exact claim allowlist copying");
  expect(claimRepairRequests[1].messages[0].content.includes("Fact Registry IDs are not Claim Registry IDs"), "Claim repair policy distinguishes fact ids from claim ids");
  expect(claimRepairPayload.plannerContext.allowedClaimIds.join(",") === "claim_verified,claim_replacement", "Claim repair receives the trusted allowed claim ids");
  expect(claimRepairPayload.rawResponse === "", "Claim repair test exercises a fully truncated diagnostic preview");
  expect(!Object.hasOwn(claimRepairPayload.outputContract.items[0], "slotId")
    && !Object.hasOwn(claimRepairPayload.outputContract.items[0], "slotInstanceId")
    && !Object.hasOwn(claimRepairPayload.outputContract.items[0], "strategyId")
    && !Object.hasOwn(claimRepairPayload.outputContract.items[0], "referenceControl"),
  "Claim repair output contract omits server-owned Creative IR identity and asset fields");
  assert.deepEqual(claimRepairResult.items[0].copy.claimRefs, ["claim_verified", "claim_replacement"], "Claim repair preserves valid refs while replacing only an invalid ref");
  assert.equal(claimRepairResult.items[0].slotInstanceId, "hero#0", "Claim repair restores omitted slot identity");
  assert.equal(claimRepairResult.items[0].objective, originalObjective, "Claim repair preserves the objective");
  assert.deepEqual(claimRepairResult.items[0].copy.factRefs, originalFactRefs, "Claim repair preserves fact references");
  expect(claimRepairResult.items[0].composition.productScalePercent === claimRepairItem.composition.productScalePercent, "Claim repair preserves non-claim composition fields");

  let repeatedInvalidClaimCalls = 0;
  const repeatedInvalidClaimError = await expectReject(() => planSlotsWithConfig(claimRepairInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async () => {
      repeatedInvalidClaimCalls += 1;
      return response({
        model: "qwen3.7-plus",
        choices: [{ message: { content: JSON.stringify({ items: [claimRepairItem] }) }, finish_reason: "stop" }]
      });
    }
  }), "VALIDATION_ERROR", "A second invalid claim reference remains rejected");
  expect(repeatedInvalidClaimCalls === 2, "Invalid claim references receive at most one repair request");
  expect(repeatedInvalidClaimError.promptAttempts.length === 2, "Strict claim failure retains both auditable contract attempts");

  for (const corruption of ["missing", "incorrect"]) {
    let identityCalls = 0;
    const serverBoundIdentity = await planSlotsWithConfig(input(), {
      provider: "qwen",
      baseUrl: "https://example.com/v1",
      apiKey: "secret-test-key",
      model: "qwen3.7-plus",
      fetchImpl: async () => {
        identityCalls += 1;
        const item = creativeItem();
        if (corruption === "missing") {
          delete item.slotId;
          delete item.slotType;
          delete item.slotInstanceId;
          delete item.slotIndex;
          delete item.strategyId;
        } else {
          item.slotId = "usage_scene";
          item.slotType = "usage_scene";
          item.slotInstanceId = "suite_slot_99";
          item.slotIndex = 99;
          item.strategyId = "model_corrupted_strategy_id";
        }
        return response({
          model: "qwen3.7-plus",
          choices: [{ message: { content: JSON.stringify({ items: [item] }) }, finish_reason: "stop" }]
        });
      }
    });
    expect(identityCalls === 1, `Server-owned ${corruption} Creative IR identity must not trigger a model repair request`);
    expect(serverBoundIdentity.items[0].slotId === "hero"
      && serverBoundIdentity.items[0].slotType === "hero"
      && serverBoundIdentity.items[0].slotInstanceId === "suite_slot_01"
      && serverBoundIdentity.items[0].slotIndex === 1,
    `Server binds ${corruption} Creative IR slot identity from the trusted requested slot`);
    expect(serverBoundIdentity.items[0].strategyId === "temu.hero.cosmetics.safe_commercial.apimart-gemini.v1",
      `Server binds ${corruption} Creative IR strategy identity from the trusted strategy resolution`);
  }

  const repeatedSlotInput = input();
  repeatedSlotInput.slots = [1, 2].map((slotIndex) => ({
    id: "core_selling_point",
    slotType: "core_selling_point",
    slotInstanceId: `suite_slot_${String(slotIndex).padStart(2, "0")}`,
    slotIndex,
    title: `Selling point ${slotIndex}`,
    description: `Selling point ${slotIndex}`
  }));
  let repeatedSlotCalls = 0;
  const repeatedSlotResult = await planSlotsWithConfig(repeatedSlotInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async (url, options) => {
      repeatedSlotCalls += 1;
      const payload = JSON.parse(JSON.parse(options.body).messages[1].content);
      const items = payload.selectedSlots.map((slot) => creativeItemFromPlannerPayload(slot, payload));
      items.forEach((item, index) => {
        item.slotId = "hero";
        item.slotType = "hero";
        item.slotInstanceId = `model_slot_${2 - index}`;
        item.slotIndex = 99 - index;
        item.strategyId = "model_corrupted_strategy_id";
      });
      return response({ model: "qwen3.7-plus", choices: [{ message: { content: JSON.stringify({ items }) }, finish_reason: "stop" }] });
    }
  });
  expect(repeatedSlotCalls === 1, "Repeated slot types with corrupted model identity do not trigger repair");
  expect(repeatedSlotResult.items.map((item) => item.slotInstanceId).join(",") === "suite_slot_01,suite_slot_02"
    && repeatedSlotResult.items.map((item) => item.slotIndex).join(",") === "1,2"
    && repeatedSlotResult.items.every((item) => item.slotId === "core_selling_point" && item.slotType === "core_selling_point"),
  "Repeated slot instances bind identity by trusted request order rather than model-provided IDs");

  let repeatedObjectCalls = 0;
  const repeatedObjectResult = await planSlotsWithConfig(repeatedSlotInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async (url, options) => {
      repeatedObjectCalls += 1;
      const payload = JSON.parse(JSON.parse(options.body).messages[1].content);
      const items = payload.selectedSlots.map((slot, index) => {
        const item = creativeItemFromPlannerPayload(slot, payload);
        item.objective = index === 0 ? "可信响应顺序一" : "可信响应顺序二";
        item.slotId = "core_selling_point";
        item.slotInstanceId = "model_corrupted_instance";
        return item;
      });
      return response({
        model: "qwen3.7-plus",
        choices: [{ message: { content: JSON.stringify({ items: { wrong_first: items[0], wrong_second: items[1] } }) }, finish_reason: "stop" }]
      });
    }
  });
  expect(repeatedObjectCalls === 1
    && repeatedObjectResult.items.map((item) => item.objective).join(",") === "可信响应顺序一,可信响应顺序二"
    && repeatedObjectResult.items.map((item) => item.slotInstanceId).join(",") === "suite_slot_01,suite_slot_02",
  "Object-form compatibility preserves distinct semantics by response order without trusting model identity fields");

  const legacySlotInput = input();
  legacySlotInput.slots = [{ id: "hero", title: "Hero", description: "Hero slot" }];
  let legacySlotCalls = 0;
  const legacySlotResult = await planSlotsWithConfig(legacySlotInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async () => {
      legacySlotCalls += 1;
      const item = creativeItem();
      delete item.slotId;
      delete item.slotType;
      delete item.slotInstanceId;
      delete item.slotIndex;
      delete item.strategyId;
      return response({ model: "qwen3.7-plus", choices: [{ message: { content: JSON.stringify({ items: [item] }) }, finish_reason: "stop" }] });
    }
  });
  expect(legacySlotCalls === 1 && legacySlotResult.items[0].slotId === "hero"
    && legacySlotResult.items[0].strategyId === "temu.hero.cosmetics.safe_commercial.apimart-gemini.v1"
    && !Object.hasOwn(legacySlotResult.items[0], "slotInstanceId"),
  "Legacy slots without instance metadata retain their legacy identity shape while strategy stays server-bound");

  const defaultBatchInput = input();
  defaultBatchInput.slots = ["hero", "core_selling_point", "usage_scene"].map((id, index) => ({
    id,
    slotType: id,
    slotInstanceId: `suite_slot_${String(index + 1).padStart(2, "0")}`,
    slotIndex: index + 1,
    title: id,
    description: id
  }));
  let defaultBatchCalls = 0;
  await planSlotsWithConfig(defaultBatchInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async (url, options) => {
      defaultBatchCalls += 1;
      const payload = JSON.parse(JSON.parse(options.body).messages[1].content);
      return response({
        model: "qwen3.7-plus",
        choices: [{
          message: { content: JSON.stringify({ items: payload.selectedSlots.map((slot) => creativeItemFromPlannerPayload(slot, payload)) }) },
          finish_reason: "stop"
        }]
      });
    }
  });
  expect(defaultBatchCalls === 2, "The Qwen 3.7 planner defaults to at most two slots per request");

  const batchedInput = input();
  batchedInput.slots = ["hero", "core_selling_point", "usage_scene", "product_detail"].map((id, index) => ({
    id,
    slotType: id,
    slotInstanceId: `suite_slot_${String(index + 1).padStart(2, "0")}`,
    slotIndex: index + 1,
    title: id,
    description: id
  }));
  const batchBodies = [];
  const batched = await planSlotsWithConfig(batchedInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus", maxSlotsPerRequest: 3,
    fetchImpl: async (url, options) => {
      const body = JSON.parse(options.body);
      batchBodies.push(body);
      const payload = JSON.parse(body.messages[1].content);
      return response({
        model: "qwen3.7-plus",
        choices: [{
          message: { content: JSON.stringify({ items: payload.selectedSlots.map((slot) => creativeItemFromPlannerPayload(slot, payload)) }) },
          finish_reason: "stop"
        }]
      });
    }
  });
  expect(batchBodies.length === 2, "Large planner requests split into multiple provider calls");
  expect(batchBodies.every((body) => JSON.parse(body.messages[1].content).selectedSlots.length <= 3), "Each planner request respects the slot batch limit");
  expect(batched.items.map((item) => item.slotId).join(",") === batchedInput.slots.map((slot) => slot.id).join(","), "Batched planner results preserve requested slot order");
  expect(batched.meta.attempts.length === 2, "Batched planner retains one auditable attempt per provider call");

  const crossBatchInput = input();
  crossBatchInput.slots = Array.from({ length: 4 }, (_, index) => ({
    id: "core_selling_point",
    slotType: "core_selling_point",
    slotInstanceId: `suite_slot_${String(index + 1).padStart(2, "0")}`,
    slotIndex: index + 1,
    title: `卖点图 ${index + 1}`,
    description: `突出卖点角度 ${index + 1}`,
    userDirection: index === 2 ? "第三张强调真实质地" : ""
  }));
  const crossBatchBodies = [];
  const crossBatchResult = await planSlotsWithConfig(crossBatchInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus", maxSlotsPerRequest: 2,
    fetchImpl: async (url, options) => {
      const body = JSON.parse(options.body);
      crossBatchBodies.push(body);
      const payload = JSON.parse(body.messages[1].content);
      const repairRequest = Boolean(payload.suiteRepairContext);
      const items = payload.selectedSlots.map((slot, localIndex) => {
        const base = creativeItemFromPlannerPayload(slot, payload);
        if (repairRequest) {
          return {
            ...base,
            composition: { ...base.composition, layoutType: "benefit_callout", productAnchor: "center_left", productCount: 1 },
            camera: { ...base.camera, shotType: "wide", viewAngle: "top_down" },
            background: { ...base.background, type: "white", environment: null }
          };
        }
        if (localIndex === 0) {
          return {
            ...base,
            composition: { ...base.composition, layoutType: "benefit_callout", productAnchor: "center_left", productCount: 1 },
            camera: { ...base.camera, shotType: "medium_closeup", viewAngle: "front_three_quarter" },
            background: { ...base.background, type: "studio_gradient", environment: "studio" }
          };
        }
        return Number(slot.slotIndex) === 2
          ? {
              ...base,
              composition: { ...base.composition, layoutType: "single_focus", productAnchor: "center_right", productCount: 1 },
              camera: { ...base.camera, shotType: "closeup", viewAngle: "side" },
              background: { ...base.background, type: "lifestyle", environment: "vanity" }
            }
          : {
              ...base,
              composition: { ...base.composition, layoutType: "single_focus", productAnchor: "center_right", productCount: 1 },
              camera: { ...base.camera, shotType: "detail", viewAngle: "low_angle" },
              background: { ...base.background, type: "split", environment: null }
            };
      });
      return response({ model: "qwen3.7-plus", choices: [{ message: { content: JSON.stringify({ items }) }, finish_reason: "stop" }] });
    }
  });
  expect(crossBatchBodies.length === 3, "A merged cross-batch conflict triggers exactly one targeted repair call");
  const repairPayload = JSON.parse(crossBatchBodies[2].messages[1].content);
  const firstCrossBatchPayload = JSON.parse(crossBatchBodies[0].messages[1].content);
  expect(firstCrossBatchPayload.selectedSlots.every((slot) => slot.diversityDirective?.instruction), "Every initial batch receives its global diversity directive");
  expect(repairPayload.selectedSlots.length === 1 && repairPayload.selectedSlots[0].slotInstanceId === "suite_slot_03", "Targeted repair requests only the later conflicting slot");
  expect(repairPayload.selectedSlots[0].userDirection === "第三张强调真实质地", "Targeted repair preserves the user's per-slot direction");
  expect(repairPayload.selectedSlots[0].diversityDirective && repairPayload.suiteRepairContext.matchingDimensionKeys.length >= 4, "Targeted repair receives the global directive and conflicting dimensions");
  expect(crossBatchResult.items.length === 4 && crossBatchResult.items[2].camera.viewAngle === "top_down", "Targeted repair replaces only the conflicting Creative IR item");
  expect(crossBatchResult.meta.attempts.length === 3, "Targeted repair remains auditable with every Provider attempt");

  let activeBatchCalls = 0;
  let maxActiveBatchCalls = 0;
  await planSlotsWithConfig(batchedInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus", maxSlotsPerRequest: 3,
    fetchImpl: async (url, options) => {
      activeBatchCalls += 1;
      maxActiveBatchCalls = Math.max(maxActiveBatchCalls, activeBatchCalls);
      await new Promise((resolve) => setTimeout(resolve, 5));
      const payload = JSON.parse(JSON.parse(options.body).messages[1].content);
      activeBatchCalls -= 1;
      return response({
        model: "qwen3.7-plus",
        choices: [{
          message: { content: JSON.stringify({ items: payload.selectedSlots.map((slot) => creativeItemFromPlannerPayload(slot, payload)) }) },
          finish_reason: "stop"
        }]
      });
    }
  });
  let emptyChoiceCalls = 0;
  const recoveredEmptyChoice = await planSlotsWithConfig(input(), {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus", transientResponseAttempts: 2,
    retryDelayMs: 0,
    fetchImpl: async () => {
      emptyChoiceCalls += 1;
      if (emptyChoiceCalls === 1) return response({ code: 200, data: {} });
      return response({
        code: 200,
        data: {
          model: "qwen3.7-plus",
          choices: [{ message: { content: JSON.stringify({ items: [creativeItem()] }) }, finish_reason: "stop" }]
        }
      });
    }
  });
  expect(emptyChoiceCalls === 2 && recoveredEmptyChoice.items.length === 1, "A transient HTTP 200 response without choices is retried once");

  const truncatedBodies = [];
  const recoveredTruncation = await planSlotsWithConfig(input(), {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus", maxTokens: 4000,
    transientResponseAttempts: 2, retryDelayMs: 0,
    fetchImpl: async (url, options) => {
      truncatedBodies.push(JSON.parse(options.body));
      if (truncatedBodies.length === 1) {
        return response({ data: { choices: [{ message: { content: "{\"items\":[" }, finish_reason: "length" }] } });
      }
      return response({ data: { choices: [{ message: { content: JSON.stringify({ items: [creativeItem()] }) }, finish_reason: "stop" }] } });
    }
  });
  expect(recoveredTruncation.items.length === 1, "A length-truncated planner response is retried once");
  expect(
    truncatedBodies.map((body) => body.max_tokens).join(",") === "4000,8000",
    "The truncation retry doubles only the planner output budget"
  );

  let exhaustedChoiceCalls = 0;
  const exhaustedChoiceError = await expectReject(() => planSlotsWithConfig(input(), {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus", transientResponseAttempts: 2,
    retryDelayMs: 0,
    fetchImpl: async () => {
      exhaustedChoiceCalls += 1;
      return response({ code: 200, data: {} });
    }
  }), "invalid_response", "Repeated empty choices remain a classified provider failure");
  expect(exhaustedChoiceCalls === 2 && exhaustedChoiceError.promptAttempts?.length === 2, "Every exhausted empty-choice attempt is retained for diagnostics");
  expect(maxActiveBatchCalls === 1, "Planner batches run sequentially to avoid overloading the text provider");

  const repairBodies = [];
  const repairPayloads = [
    { items: [{ ...creativeItem(), finalPrompt: "must be removed" }] },
    { items: [creativeItem()] }
  ];
  const repaired = await planSlotsWithConfig(input(), {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async (url, options) => {
      repairBodies.push(JSON.parse(options.body));
      return response({ model: "qwen-resolved", choices: [{ message: { content: JSON.stringify(repairPayloads.shift()) }, finish_reason: "stop" }] });
    }
  });
  expect(repairBodies.length === 2 && repaired.meta.attempts.length === 2, "Schema-invalid Creative IR repairs exactly once");
  expect(repaired.meta.attempts.every((attempt) => attempt.providerRequestId === "request-test-001"), "Each repair attempt retains its provider request id");
  expect(repairBodies[1].messages.at(-1).content.includes("unknown"), "Planner repair request contains schema differences");

  const lengthRepairBodies = [];
  const lengthRepairPayloads = [
    { items: [creativeItem({ creativeDirection: "x".repeat(501) })] },
    { items: [creativeItem({ creativeDirection: "精炼的商业主视觉方向" })] }
  ];
  const lengthRepaired = await planSlotsWithConfig(input(), {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async (url, options) => {
      lengthRepairBodies.push(JSON.parse(options.body));
      return response({ model: "qwen-resolved", choices: [{ message: { content: JSON.stringify(lengthRepairPayloads.shift()) }, finish_reason: "stop" }] });
    }
  });
  expect(lengthRepairBodies.length === 2, "An overlong creativeDirection triggers exactly one repair call");
  expect(lengthRepaired.items[0].creativeDirection === "精炼的商业主视觉方向", "Length repair keeps the strict Creative IR contract");
  expect(lengthRepaired.meta.attempts[0].validationIssues.some((issue) => issue.issueType === "max_length"), "Length failure records an accurate validation issue");
  expect(lengthRepairBodies[1].messages[0].content.includes("Shorten only the listed fields"), "Length repair receives a focused compression policy");
  const lengthRepairRequest = JSON.parse(lengthRepairBodies[1].messages.at(-1).content);
  expect(
    lengthRepairRequest.issues.some((issue) => issue.field === "hero.creativeDirection" && issue.issueType === "max_length" && issue.expected === "500" && issue.actual === "501"),
    "Length repair receives the field, limit and actual length"
  );

  const comparisonInput = input();
  comparisonInput.slots = [{
    id: "comparison",
    slotType: "comparison",
    slotInstanceId: "suite_slot_02",
    slotIndex: 2,
    title: "Comparison",
    description: "Show the verified product comparison"
  }];
  const comparisonItem = creativeItem({
    slotId: "comparison",
    slotType: "comparison",
    slotInstanceId: "suite_slot_02",
    slotIndex: 2,
    strategyId: "temu.comparison.general.default.apimart-gemini.v1",
    composition: {
      layoutType: "paired_comparison",
      productAnchor: "distributed",
      productScalePercent: 38,
      productRotationDegrees: 0,
      productCount: 2,
      negativeSpaceZone: "top_left",
      depthLayers: ["foreground_product", "background_environment"]
    },
    productPresentation: { grouping: "paired", occlusion: "none", contactSurface: "acrylic pedestal" },
    copy: { approvedCopyId: null, zone: "top_center", alignment: "left", factRefs: ["product_name"], claimRefs: [] },
    props: []
  });
  const enumRepairBodies = [];
  const enumRepaired = await planSlotsWithConfig(comparisonInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async (url, options) => {
      enumRepairBodies.push(JSON.parse(options.body));
      const item = enumRepairBodies.length === 1
        ? comparisonItem
        : {
            ...comparisonItem,
            creativeDirection: "服务商尝试改写其他创意字段",
            composition: { ...comparisonItem.composition, negativeSpaceZone: "top_center" }
          };
      return response({ model: "qwen-resolved", choices: [{ message: { content: JSON.stringify({ items: [item] }) }, finish_reason: "stop" }] });
    }
  });
  expect(enumRepairBodies.length === 2 && enumRepaired.items[0].composition.negativeSpaceZone === "top_center",
    "An enum value outside a slot allowlist triggers one bounded repair request");
  expect(enumRepaired.items[0].creativeDirection === comparisonItem.creativeDirection,
    "Enum repair preserves every Creative IR field outside the listed enum path");
  expect(enumRepairBodies[1].messages[0].content.includes("exact allowed values"),
    "Enum repair is narrowly instructed to copy one of the supplied allowed values");
  const enumRepairRequest = JSON.parse(enumRepairBodies[1].messages.at(-1).content);
  expect(enumRepairRequest.issues.some((issue) => issue.field === "comparison.composition.negativeSpaceZone"
    && issue.issueType === "invalid_value"
    && issue.expected === '["top_center","bottom_center"]'
    && issue.actual === "top_left"),
  "Enum repair receives the exact field, allowed values and rejected value");

  let repeatedInvalidEnumCalls = 0;
  const repeatedInvalidEnumError = await expectReject(() => planSlotsWithConfig(comparisonInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async () => {
      repeatedInvalidEnumCalls += 1;
      return response({ model: "qwen-resolved", choices: [{ message: { content: JSON.stringify({ items: [comparisonItem] }) }, finish_reason: "stop" }] });
    }
  }), "VALIDATION_ERROR", "A second invalid enum response remains rejected");
  expect(repeatedInvalidEnumCalls === 2 && repeatedInvalidEnumError.promptAttempts.length === 2,
    "Invalid enum values receive at most one repair request and retain both attempts");

  const indexedEnumItem = {
    ...comparisonItem,
    composition: { ...comparisonItem.composition, negativeSpaceZone: "top_center" },
    background: { ...comparisonItem.background, palette: ["not_allowed", "soft_white"] }
  };
  let indexedEnumCalls = 0;
  const indexedEnumRepaired = await planSlotsWithConfig(comparisonInput, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async () => {
      indexedEnumCalls += 1;
      const item = indexedEnumCalls === 1
        ? indexedEnumItem
        : {
            ...indexedEnumItem,
            objective: "服务商尝试改写数组枚举之外的字段",
            background: { ...indexedEnumItem.background, palette: ["neutral_gray", "soft_white"] }
          };
      return response({ model: "qwen-resolved", choices: [{ message: { content: JSON.stringify({ items: [item] }) }, finish_reason: "stop" }] });
    }
  });
  expect(indexedEnumCalls === 2 && indexedEnumRepaired.items[0].background.palette[0] === "neutral_gray",
    "An indexed enum path accepts one exact allowlisted repair value");
  expect(indexedEnumRepaired.items[0].objective === indexedEnumItem.objective,
    "Indexed enum repair preserves every field outside the listed array path");

  const topLevel = await planSlotsWithConfig(input(), {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.6-flash",
    fetchImpl: async () => response({
      model: "qwen-top-level",
      choices: [{ message: { content: `\`\`\`json\n${JSON.stringify({ items: [creativeItem()] })}\n\`\`\`` }, finish_reason: "stop" }]
    })
  });
  expect(topLevel.meta.resolvedModel === "qwen-top-level", "OpenAI-compatible top-level response should remain supported");
  expect(topLevel.meta.usage.available === false && topLevel.meta.usage.totalTokens === null, "Missing usage should remain unavailable rather than zero");

  const topLevelArray = await planSlotsWithConfig(input(), {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.6-flash",
    fetchImpl: async () => response({
      data: { choices: [{ message: { content: JSON.stringify([creativeItem()]) }, finish_reason: "stop" }] }
    })
  });
  expect(topLevelArray.items.length === 1 && topLevelArray.items[0].slotId === "hero", "Top-level Creative IR arrays should normalize safely");

  const emptyUsage = await planSlotsWithConfig(input(), {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.6-flash",
    fetchImpl: async () => response({ data: { choices: [{ message: { content: JSON.stringify({ items: [creativeItem()] }) }, finish_reason: "stop" }], usage: {} } })
  });
  expect(emptyUsage.meta.usage.available === false, "Empty usage object should remain unavailable");

  await expectReject(() => planSlotsWithConfig(input(), {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.6-flash",
    fetchImpl: async () => response({ data: { choices: [{ message: { content: JSON.stringify({ items: [{ ...creativeItem(), finalPrompt: "bypass compiler" }] }) }, finish_reason: "stop" }] } })
  }), "VALIDATION_ERROR", "Creative IR with unknown top-level fields should be rejected");

  await expectReject(() => planSlotsWithConfig(input(), {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.6-flash",
    fetchImpl: async () => response({
      data: { choices: [{ message: { content: "{\"items\":[" }, finish_reason: "length" }] }
    })
  }), "INCOMPLETE_RESPONSE", "Length-truncated response should never compile");

  await expectReject(() => planSlotsWithConfig(input(), {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.6-flash",
    fetchImpl: async () => response({
      data: { choices: [{ message: { content: JSON.stringify({ items: [creativeItem({ composition: { layoutType: "unknown" } })] }) }, finish_reason: "stop" }] }
    })
  }), "VALIDATION_ERROR", "Creative IR with an unknown layout should be rejected");

  let authCalls = 0;
  const authError = await expectReject(() => planSlotsWithConfig(input(), {
    provider: "qwen", baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.6-flash",
    fetchImpl: async () => { authCalls += 1; return response({ error: { message: "authentication failed" } }, 401); }
  }), "authentication", "Authentication failure should remain classified");
  expect(authCalls === 1 && !authError.message.includes("secret"), "Provider authentication failure bypasses repair and hides API key");
  expect(authError.provider === "qwen", "Planner errors retain the configured provider");

  const repeatedTypeInput = input();
  repeatedTypeInput.slots = [
    { id: "core_selling_point", slotType: "core_selling_point", slotInstanceId: "suite_slot_02", slotIndex: 2, title: "卖点 A", description: "强调显色" },
    { id: "core_selling_point", slotType: "core_selling_point", slotInstanceId: "suite_slot_03", slotIndex: 3, title: "卖点 B", description: "强调质地" }
  ];
  const repeatedTypeResult = await mockTemuPromptAgent.planSlots(repeatedTypeInput);
  expect(repeatedTypeResult.items.length === 2, "Repeated slot types still return one Creative IR per instance");
  expect(
    repeatedTypeResult.items.map((item) => item.slotInstanceId).join(",") === "suite_slot_02,suite_slot_03",
    "Creative IR retains ordered slot-instance identities"
  );
  expect(
    repeatedTypeResult.items[0].creativeDirection !== repeatedTypeResult.items[1].creativeDirection,
    "Repeated slot types receive distinct creative directions"
  );

  const repeatedProviderResult = await planSlotsWithConfig(repeatedTypeInput, {
    baseUrl: "https://example.com/v1",
    apiKey: "secret",
    model: "qwen3.7-plus",
    maxSlotsPerRequest: 2,
    fetchImpl: async (url, options) => {
      const requestBody = JSON.parse(options.body);
      const plannerPayload = JSON.parse(requestBody.messages[1].content);
      const items = plannerPayload.selectedSlots.map((slot) => creativeItemFromPlannerPayload(slot, plannerPayload));
      return response({
        model: "qwen3.7-plus",
        choices: [{ message: { content: JSON.stringify({ items }) }, finish_reason: "stop" }]
      });
    }
  });
  expect(
    repeatedProviderResult.items.map((item) => item.slotInstanceId).join(",") === "suite_slot_02,suite_slot_03",
    "APIMart planner contract retains ordered slot-instance identities"
  );

  const originalFetch = globalThis.fetch;
  const originalPlannerEnv = {
    CREATIVE_PLANNER_PROVIDER: process.env.CREATIVE_PLANNER_PROVIDER,
    CREATIVE_PLANNER_MODEL: process.env.CREATIVE_PLANNER_MODEL,
    PROMPT_PROVIDER_QWEN_BASE_URL: process.env.PROMPT_PROVIDER_QWEN_BASE_URL,
    PROMPT_PROVIDER_QWEN_API_KEY: process.env.PROMPT_PROVIDER_QWEN_API_KEY,
    PROMPT_PROVIDER_QWEN_PROXY_URL: process.env.PROMPT_PROVIDER_QWEN_PROXY_URL
  };
  process.env.CREATIVE_PLANNER_PROVIDER = "qwen";
  process.env.CREATIVE_PLANNER_MODEL = "qwen-runtime-model";
  process.env.PROMPT_PROVIDER_QWEN_BASE_URL = "https://qwen.example.test/v1";
  process.env.PROMPT_PROVIDER_QWEN_API_KEY = "runtime-secret";
  delete process.env.PROMPT_PROVIDER_QWEN_PROXY_URL;
  globalThis.fetch = async () => response({
    model: "qwen-runtime-resolved",
    choices: [{ message: { content: JSON.stringify({ items: [creativeItem()] }) }, finish_reason: "stop" }]
  });
  try {
    const runtimeResult = await planSlots(input());
    expect(runtimeResult.meta.provider === "qwen", "Runtime planner retains its configured provider identity");
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(originalPlannerEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  const liveFailure = await liveFailureReport();
  expect(liveFailure.exitCode === 1 && !liveFailure.stdout, "Failed live preflight exits once without a success report");
  expect(liveFailure.report.provider === "qwen", "Failed live preflight retains the configured provider");
  expect(liveFailure.report.requestedModel === "qwen-live-test", "Failed live preflight retains the requested model");
  expect(!JSON.stringify(liveFailure.report).includes("live-test-secret"), "Failed live preflight does not expose the API key");

  console.log(JSON.stringify({ ok: true, cases: 77 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
