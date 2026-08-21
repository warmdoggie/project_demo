const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..", "..");
const GEMINI = "gemini-3-pro-image-preview-official";
const GPT = "gpt-image-2";
const catalog = [
  { id: GEMINI, label: "Nano Banana Pro", provider: "apimart" },
  { id: GPT, label: "GPT Image 2", provider: "apimart" }
];

function createSelect() {
  return {
    options: [],
    value: "",
    disabled: false,
    title: "",
    replaceChildren(...options) { this.options = options; },
    addEventListener() {}
  };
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
  await authenticated.setDefaultModelId(GEMINI);
  assert.equal(authenticatedRequests.at(-1).url, "/api/image-model-preferences");
  assert.equal(authenticatedRequests.at(-1).options.method, "PUT");
  assert.equal(authenticatedRequests.at(-1).options.body.defaultModelId, GEMINI,
    "authenticated default changes persist through the preference endpoint");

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
  assert.equal(authenticated.getDefaultModelId(), GEMINI, "per-generation override does not mutate the default");

  const identitySelector = createSelect();
  authenticated.mountSelector(identitySelector, { pipelineVersion: "identity_creative_v1" });
  assert.equal(identitySelector.disabled, true, "identity prompt selector is locked");
  assert.equal(authenticated.resolveModelId(identitySelector, "identity_creative_v1"), GEMINI,
    "identity prompt resolution returns only locked Gemini");

  console.log(JSON.stringify({ ok: true, cases: 6, providerCalls: 0 }));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
