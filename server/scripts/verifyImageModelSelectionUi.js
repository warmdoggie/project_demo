const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..", "..");
const GEMINI = "gemini-3-pro-image-preview-official";
const GPT = "gpt-image-2";
const GPT_25 = "gpt-image-2.5-flare";
const catalog = [
  { id: GEMINI, label: "Nano Banana Pro", provider: "apimart" },
  { id: GPT, label: "GPT Image 2", provider: "apimart" },
  { id: "gpt-image-2.5-flare", label: "GPT Image 2.5 Flare", provider: "apimart" },
  { id: "midjourney", label: "MidJourney", provider: "apimart" },
];

function createSelect() {
  return {
    options: [],
    value: "",
    disabled: false,
    title: "",
    dataset: {},
    replaceChildren(...options) { this.options = options; },
    addEventListener() {}
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function loadController({ request, getCurrentUser, storage }) {
  const source = fs.readFileSync(path.join(root, "imageModelSelection.js"), "utf8");
  const window = {};
  vm.runInNewContext(source, {
    window,
    document: { createElement: (tagName) => ({ tagName, value: "", textContent: "", disabled: false }) }
  }, { filename: "imageModelSelection.js" });
  return window.FrameImageModelSelection.create({ request, getCurrentUser, storage });
}

async function main() {
  const serverSource = fs.readFileSync(path.join(root, "server", "index.js"), "utf8");
  assert.equal(serverSource.includes('"/imageModelSelection.js"'), true,
    "the server must expose the global image model controller loaded by every generation entry");
  const initial = loadController({ request: async () => ({ models: catalog, defaultModelId: GPT_25 }) });
  assert.equal(initial.getDefaultModelId(), GPT_25, "the client starts with GPT Image 2.5 Flare as the default");
  assert.equal(typeof initial.supportsTransparentBackground, "function", "the client exposes transparent background capability metadata");
  assert.equal(initial.supportsTransparentBackground(GPT), true, "GPT Image exposes transparent background support");
  await initial.load();
  const midjourneySelector = createSelect();
  midjourneySelector.value = "midjourney";
  initial.mountSelector(midjourneySelector, {});
  assert.ok(midjourneySelector.options.some((option) => option.value === "midjourney"),
    "APIMart selectors offer MidJourney");
  assert.equal(JSON.stringify(initial.resolveModelConfig(midjourneySelector)),
    JSON.stringify({ provider: "apimart", model: "midjourney" }));
  assert.equal(initial.supportsTransparentBackground("midjourney"), false);
  await initial.setDefaultModelId("midjourney");
  assert.equal(initial.resolveModelId(""), "midjourney", "MidJourney can be the local default");
  const midjourneyOnPixai = loadController({ request: async () => ({
    models: catalog, activeProvider: "pixai", defaultModelId: "midjourney"
  }) });
  await midjourneyOnPixai.load();
  midjourneyOnPixai.mountSelector(midjourneySelector, {});
  assert.equal(midjourneySelector.options.some((option) => option.value === "midjourney"), false,
    "PixAI hides the APIMart-only MidJourney route");
  assert.equal(midjourneyOnPixai.resolveModelConfig("midjourney").model, GPT,
    "switching channels falls back to an available model");
  const pixai = loadController({ request: async () => ({
    models: catalog.map((model) => ({ ...model, provider: "pixai" })),
    providers: [{ id: "apimart", label: "APIMart" }, { id: "pixai", label: "PixAI" }],
    activeProvider: "pixai",
    defaultModelId: GPT
  }) });
  await pixai.load();
  assert.equal(JSON.stringify(pixai.resolveModelConfig(GPT)), JSON.stringify({ provider: "pixai", model: GPT }),
    "the client preserves the active PixAI provider from the server catalog");
  const channelSelector = createSelect();
  pixai.mountProviderSelector(channelSelector);
  assert.equal(Array.from(channelSelector.options, (option) => option.value).join(","), "apimart,pixai",
    "the client exposes both image-generation channels");
  channelSelector.value = "apimart";
  channelSelector.dispatchEvent?.({ type: "change" });
  const pixaiModelSelector = createSelect();
  pixai.mountSelector(pixaiModelSelector, {});
  assert.equal(Array.from(pixaiModelSelector.options, (option) => option.value).join(","), `,${GPT},${GPT_25}`,
    "PixAI must hide the APIMart-only Nano Banana model");
  assert.equal(initial.supportsTransparentBackground(GEMINI), false, "Nano Banana does not expose transparent background support");
  const authenticatedRequests = [];
  const authenticated = loadController({
    request: async (url, options = {}) => {
      authenticatedRequests.push({ url, options });
      if (url === "/api/image-models") return { models: catalog, defaultModelId: GPT };
      if (url === "/api/image-model-preferences") return { defaultModelId: options.body.defaultModelId };
      throw new Error(`Unexpected request: ${url}`);
    },
    getCurrentUser: () => ({ id: "designer-7", isLocalDemo: false }),
    storage: new Map()
  });
  await authenticated.load();
  assert.equal(authenticated.getDefaultModelId(), GPT, "catalog loading adopts the authenticated server default");
  const headerSelector = createSelect();
  authenticated.mountSelector(headerSelector, { includeFollowDefault: false, useDefaultModel: true });
  assert.equal(headerSelector.value, GPT, "the header selector renders the authenticated GPT default");
  const flareSelector = createSelect();
  flareSelector.value = "gpt-image-2.5-flare";
  authenticated.mountSelector(flareSelector, { includeFollowDefault: false });
  const flareConfig = authenticated.resolveModelConfig(flareSelector);
  assert.equal(flareConfig.provider, "apimart");
  assert.equal(flareConfig.model, "gpt-image-2.5-flare");
  assert.equal(flareConfig.version, undefined,
    "GPT Image 2.5 Flare is addressed by its upstream model id, without a separate version field");
  await authenticated.setDefaultModelId(GEMINI);
  assert.equal(authenticatedRequests.at(-1).url, "/api/image-model-preferences");
  assert.equal(authenticatedRequests.at(-1).options.method, "PUT");
  assert.equal(authenticatedRequests.at(-1).options.body.defaultModelId, GEMINI,
    "authenticated default changes persist through the preference endpoint");
  await authenticated.setDefaultModelId(GPT);
  assert.equal(headerSelector.value, GPT, "the header selector updates to GPT after a successful default switch");
  await authenticated.load();
  assert.equal(headerSelector.value, GPT, "the header selector remains GPT after its catalog notification");

  const stored = new Map();
  const demo = loadController({
    request: async (url) => {
      assert.equal(url, "/api/image-models");
      return { models: catalog, defaultModelId: GEMINI };
    },
    getCurrentUser: () => ({ id: "demo-user-4", isLocalDemo: true }),
    storage: { getItem: (key) => stored.get(key) || null, setItem: (key, value) => stored.set(key, value) }
  });
  await demo.load();
  await demo.setDefaultModelId(GPT);
  assert.equal([...stored.entries()].some(([key, value]) => key.includes("demo-user-4") && value === GPT), true,
    "demo defaults use a user-keyed local storage entry");

  const selector = createSelect();
  authenticated.mountSelector(selector);
  selector.value = GPT;
  assert.equal(authenticated.resolveModelId(selector), GPT, "per-generation override resolves without changing the default");
  assert.equal(authenticated.getDefaultModelId(), GPT, "per-generation override does not mutate the default");

  const pipelineMapping = loadController({
    request: async () => ({ models: catalog, defaultModelId: GEMINI }),
    getCurrentUser: () => ({ id: "designer-pipeline-mapping", isLocalDemo: false })
  });
  await pipelineMapping.load();
  const legacySelector = createSelect();
  pipelineMapping.mountSelector(legacySelector, { pipelineVersion: "legacy_v5" });
  assert.equal(legacySelector.disabled, false, "the legacy suite pipeline allows choosing a reviewed GPT Image 2 provider");
  assert.equal(Array.from(legacySelector.options, (option) => option.value).join(","), `,${GPT},${GPT_25}`,
    "the legacy suite selector offers the reviewed GPT Image 2 family without incompatible Nano models");
  assert.equal(pipelineMapping.resolveModelId(legacySelector, "legacy_v5"), GPT,
    "the legacy suite pipeline falls back to APIMart GPT Image 2 when the account default is incompatible");
  legacySelector.value = GPT;
  assert.equal(JSON.stringify(pipelineMapping.resolveModelConfig(legacySelector, "legacy_v5")),
    JSON.stringify({ provider: "apimart", model: GPT }), "the legacy suite keeps APIMart as a selectable backup");
  legacySelector.value = GPT_25;
  assert.equal(JSON.stringify(pipelineMapping.resolveModelConfig(legacySelector, "legacy_v5")),
    JSON.stringify({ provider: "apimart", model: GPT_25 }), "the legacy suite accepts APIMart GPT Image 2.5 Flare");
  const identitySelector = createSelect();
  pipelineMapping.mountSelector(identitySelector, { pipelineVersion: "identity_creative_v1" });
  assert.equal(identitySelector.disabled, true, "identity prompt selector is locked");
  assert.equal(pipelineMapping.resolveModelId(identitySelector, "identity_creative_v1"), GEMINI,
    "identity prompt resolution returns only locked Gemini");

  const rogueCatalog = loadController({
    request: async () => ({
      models: [catalog[0], { ...catalog[1], provider: "third-party" }, { id: "rogue-image-model", label: "Rogue", provider: "third-party" }],
      defaultModelId: "rogue-image-model"
    }),
    getCurrentUser: () => ({ id: "designer-rogue", isLocalDemo: false })
  });
  await rogueCatalog.load();
  assert.equal(Array.from(rogueCatalog.listModels(), (model) => model.id).join(","), `${GEMINI},${GPT}`,
    "a catalog response cannot introduce a third selectable model");
  assert.equal(Array.from(rogueCatalog.listModels(), (model) => model.provider).join(","), "apimart,apimart",
    "catalog metadata cannot change the fixed APIMart provider");
  assert.equal(rogueCatalog.resolveModelId("rogue-image-model"), GEMINI,
    "a rogue catalog default is never emitted in a generation request");

  const degraded = loadController({
    request: async () => { throw new Error("catalog unavailable"); },
    getCurrentUser: () => ({ id: "designer-degraded", isLocalDemo: false })
  });
  await assert.rejects(() => degraded.load(), /catalog unavailable/);
  assert.equal(Array.from(degraded.listModels(), (model) => model.id).join(","), `${GEMINI},${GPT},${GPT_25},midjourney`,
    "catalog failure preserves the reviewed APIMart choices including the default");
  assert.equal(degraded.resolveModelId(""), GPT_25,
    "catalog failure keeps GPT Image 2.5 Flare as the default submission");

  const failedSave = loadController({
    request: async (url) => {
      if (url === "/api/image-models") return { models: catalog, defaultModelId: GEMINI };
      throw new Error("preference save rejected");
    },
    getCurrentUser: () => ({ id: "designer-save-failure", isLocalDemo: false })
  });
  await failedSave.load();
  await assert.rejects(() => failedSave.setDefaultModelId(GPT), /preference save rejected/);
  assert.equal(failedSave.getDefaultModelId(), GEMINI, "a failed preference save keeps the previous default for UI rollback");

  const firstLoad = deferred();
  const secondLoad = deferred();
  let user = { id: "guest", isLocalDemo: true };
  let loadCount = 0;
  const concurrent = loadController({
    request: async () => (++loadCount === 1 ? firstLoad.promise : secondLoad.promise),
    getCurrentUser: () => user
  });
  const stale = concurrent.load();
  user = { id: "designer-latest", isLocalDemo: false };
  const latest = concurrent.load();
  secondLoad.resolve({ models: catalog, defaultModelId: GPT });
  await latest;
  firstLoad.resolve({ models: catalog, defaultModelId: GEMINI });
  await stale;
  assert.equal(concurrent.getDefaultModelId(), GPT, "a stale anonymous catalog response cannot overwrite the latest identity default");

  let refreshCount = 0;
  const identityRefresh = loadController({
    request: async () => ({
      models: refreshCount++ === 0 ? catalog : [catalog[0]],
      defaultModelId: GEMINI
    }),
    getCurrentUser: () => ({ id: "designer-identity-refresh", isLocalDemo: false })
  });
  await identityRefresh.load();
  const refreshedIdentitySelector = createSelect();
  identityRefresh.mountSelector(refreshedIdentitySelector, { pipelineVersion: "identity_creative_v1" });
  await identityRefresh.load();
  assert.equal(refreshedIdentitySelector.disabled, true, "catalog notifications preserve the identity selector lock");
  assert.equal(refreshedIdentitySelector.title.includes("Nano Banana Pro"), true,
    "catalog notifications preserve the identity compatibility explanation");
  assert.equal(refreshedIdentitySelector.options.some((option) => option.value === GPT), false,
    "catalog notifications rerender the locked selector with the current allowed models");

  console.log(JSON.stringify({ ok: true, cases: 22, providerCalls: 0 }));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
