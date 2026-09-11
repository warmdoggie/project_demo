const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..", "..");
const GEMINI = "gemini-3-pro-image-preview-official";
const GPT = "gpt-image-2";
const GPT_25 = "gpt-image-2.5-flare";
const TOS_GPT = "tos:gpt-image-2";
const catalog = [
  { id: GEMINI, label: "Nano Banana Pro", provider: "apimart" },
  { id: GPT, label: "GPT Image 2", provider: "apimart" },
  { id: "gpt-image-2.5-flare", label: "GPT Image 2.5 Flare", provider: "apimart" },
  { id: "tos:gpt-image-2", label: "GPT Image 2 · tos.run", provider: "tos" },
  { id: "tos:gemini-3.1-flash-image", label: "Nano Banana 2 · tos.run", provider: "tos" },
  { id: "tos:gemini-3-pro-image", label: "Nano Banana Pro · tos.run", provider: "tos" },
  { id: "tos:gemini-3.1-flash-lite-image", label: "Nano Banana 2 Lite · tos.run", provider: "tos" }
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
  const appSource = fs.readFileSync(path.join(root, "app.js"), "utf8");
  const serverSource = fs.readFileSync(path.join(root, "server", "index.js"), "utf8");
  const precisionSource = fs.readFileSync(path.join(root, "precisionWorkspace.js"), "utf8");
  const htmlSource = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.equal(serverSource.includes('"/imageModelSelection.js"'), true,
    "the server must expose the global image model controller loaded by every generation entry");
  assert.equal(appSource.includes('precisionModelControl.hidden = (window.FRAME_PRECISION_EDIT_MODE || "guided_edit") !== "guided_edit"'), true,
    "strict exact-edit mode hides selectable models that lack a verified region contract");
  assert.equal(precisionSource.includes('((window.FRAME_PRECISION_EDIT_MODE || "guided_edit") === "guided_edit" ? {'), true,
    "precision sends selectable overrides only through the guided-edit path");
  assert.equal(htmlSource.includes('id="precisionImageModelControl"'), true,
    "the precision model control has a stable capability-visibility target");
  const initial = loadController({ request: async () => ({ models: catalog, defaultModelId: GPT }) });
  assert.equal(initial.getDefaultModelId(), GPT, "the client starts with GPT Image 2 as the default");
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
  assert.equal(Array.from(legacySelector.options, (option) => option.value).join(","), `,${GPT},${GPT_25},${TOS_GPT}`,
    "the legacy suite selector offers the reviewed GPT Image 2 family without incompatible Nano models");
  assert.equal(pipelineMapping.resolveModelId(legacySelector, "legacy_v5"), TOS_GPT,
    "the legacy suite pipeline falls back to TOS GPT Image 2 when the account default is incompatible");
  legacySelector.value = GPT;
  assert.equal(JSON.stringify(pipelineMapping.resolveModelConfig(legacySelector, "legacy_v5")),
    JSON.stringify({ provider: "apimart", model: GPT }), "the legacy suite keeps APIMart as a selectable backup");
  legacySelector.value = GPT_25;
  assert.equal(JSON.stringify(pipelineMapping.resolveModelConfig(legacySelector, "legacy_v5")),
    JSON.stringify({ provider: "apimart", model: GPT_25 }), "the legacy suite accepts APIMart GPT Image 2.5 Flare");
  legacySelector.value = TOS_GPT;
  assert.equal(JSON.stringify(pipelineMapping.resolveModelConfig(legacySelector, "legacy_v5")),
    JSON.stringify({ provider: "tos", model: TOS_GPT }), "the legacy suite submits the selected TOS provider");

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
  assert.equal(rogueCatalog.resolveModelId("rogue-image-model"), GPT,
    "a rogue catalog default is never emitted in a generation request");

  const degraded = loadController({
    request: async () => { throw new Error("catalog unavailable"); },
    getCurrentUser: () => ({ id: "designer-degraded", isLocalDemo: false })
  });
  await assert.rejects(() => degraded.load(), /catalog unavailable/);
  assert.equal(Array.from(degraded.listModels(), (model) => model.id).join(","), `${GEMINI},${GPT}`,
    "catalog failure preserves only the previously guaranteed APIMart choices");
  assert.equal(degraded.resolveModelId(""), GPT,
    "catalog failure keeps GPT Image 2 as the default submission");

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

  console.log(JSON.stringify({ ok: true, cases: 25, providerCalls: 0 }));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
