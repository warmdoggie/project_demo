const fs = require("fs/promises");
const os = require("os");
const path = require("path");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-fidelity-provider-"));
  process.env.OBJECT_STORAGE_DRIVER = "local";
  const objectStorage = require("../storage/objectStorage").createObjectStorage();
  const stored = ["standard", "generated", ...Array.from({ length: 6 }, (_, index) => `standard-${index + 1}`)];
  for (const id of stored) {
    await objectStorage.putObject({
      key: `frame/tasks/fidelity/sources/${id}.png`,
      body: Buffer.from(id),
      contentType: "image/png"
    });
  }
  const storedAsset = (id) => ({
    id,
    storageType: "local",
    objectKey: `frame/tasks/fidelity/sources/${id}.png`,
    mimeType: "image/png"
  });
  const { REQUIRED_CHECK_KEYS, verifyWithConfig } = require("../providers/fidelityProvider");
  const { isFidelityVerificationEnabled } = require("../config/fidelityVerificationPolicy");
  const previousFidelityPolicy = process.env.FIDELITY_VERIFICATION_ENABLED;
  process.env.FIDELITY_VERIFICATION_ENABLED = "true";
  expect(isFidelityVerificationEnabled() === true,
    "Zero-argument fidelity policy callers continue to read the process environment");
  expect(isFidelityVerificationEnabled({}) === false,
    "An empty one-argument environment remains disabled instead of falling back to process.env");
  expect(isFidelityVerificationEnabled({ UNRELATED_SETTING: "true" }) === false,
    "A custom one-argument environment remains isolated from process.env");
  expect(isFidelityVerificationEnabled({ FIDELITY_VERIFICATION_ENABLED: "true" }) === true,
    "A one-argument enabled environment remains backward compatible");
  expect(isFidelityVerificationEnabled({ FIDELITY_VERIFICATION_ENABLED: "false" }) === false,
    "A one-argument disabled environment remains backward compatible");
  expect(isFidelityVerificationEnabled({ pipelineVersion: "identity_creative_v1" }) === true,
    "A one-argument identity pipeline context keeps mandatory verification");
  expect(isFidelityVerificationEnabled({ pipelineVersion: "legacy_v5" }) === true,
    "A one-argument legacy pipeline context reads the enabled process environment");
  process.env.FIDELITY_VERIFICATION_ENABLED = "false";
  expect(isFidelityVerificationEnabled({ pipelineVersion: "legacy_v5" }) === false,
    "A one-argument legacy pipeline context reads the disabled process environment");
  process.env.FIDELITY_VERIFICATION_ENABLED = "true";
  expect(isFidelityVerificationEnabled({ pipelineVersion: "identity_creative_v1" }, { FIDELITY_VERIFICATION_ENABLED: "false" }) === true,
    "Identity creative fidelity verification cannot be disabled by environment configuration");
  expect(isFidelityVerificationEnabled({ pipelineVersion: "legacy_v5" }, { FIDELITY_VERIFICATION_ENABLED: "false" }) === false,
    "Legacy fidelity verification retains the disabled environment behavior");
  expect(isFidelityVerificationEnabled({ pipelineVersion: "legacy_v5" }, { FIDELITY_VERIFICATION_ENABLED: "true" }) === true,
    "Legacy fidelity verification retains the enabled environment behavior");
  if (previousFidelityPolicy === undefined) delete process.env.FIDELITY_VERIFICATION_ENABLED;
  else process.env.FIDELITY_VERIFICATION_ENABLED = previousFidelityPolicy;
  let captured;
  const result = await verifyWithConfig({
    standardAssets: [storedAsset("standard")],
    generatedAsset: storedAsset("generated"),
    lockedFacts: ["FRAME", "03"],
    englishAdCopy: "Beauty That Speaks for Itself"
  }, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "vision-model",
    fetchImpl: async (url, options) => {
      captured = { url, body: JSON.parse(options.body) };
      return {
        ok: true, status: 200,
        json: async () => ({ choices: [{ message: { content: JSON.stringify({ checks: [
          { key: "logo", required: true, state: "match", score: 0.98, reason: "visible" }
        ] }) } }] })
      };
    }
  });
  expect(captured.url === "https://example.com/v1/chat/completions", "Fidelity provider uses configured endpoint");
  expect(captured.body.response_format.type === "json_object", "Fidelity provider requests JSON output");
  const userContent = captured.body.messages[1].content;
  expect(userContent.filter((part) => part.type === "image_url").length === 2, "Standard and generated images are both submitted");
  expect(userContent.some((part) => part.type === "text" && part.text.includes("FRAME")), "Locked facts are included");
  const requestText = userContent.find((part) => part.type === "text").text;
  expect(REQUIRED_CHECK_KEYS.includes("unapproved_text"), "Fidelity requires an unapproved-text check");
  expect(requestText.includes("No Chinese advertising text"), "Inspector is told to reject Chinese added copy");
  expect(requestText.includes("original package text"), "Inspector distinguishes preserved package text from added copy");
  expect(result.checks[0].key === "logo", "Fidelity checks are parsed");

  const identity = {
    components: [{
      componentId: "neck_band", type: "band", name: "Neck band", geometry: "narrow ring",
      proportions: "thin", material: "metal", color: "gold",
      evidence: [{ assetId: "standard", region: [0.2, 0.2, 0.8, 0.4], confidence: 0.96 }]
    }],
    relations: [], textAnchors: [], logoAnchors: [], colorRegions: [], materialRegions: []
  };
  let identityRequest;
  const identityResult = await verifyWithConfig({
    pipelineVersion: "identity_creative_v1",
    productIdentityIr: identity,
    standardAssets: [storedAsset("standard")],
    generatedAsset: storedAsset("generated"),
    lockedFacts: [], englishAdCopy: ""
  }, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "vision-model",
    fetchImpl: async (url, options) => {
      identityRequest = JSON.parse(options.body);
      return {
        ok: true, status: 200,
        json: async () => ({ choices: [{ message: { content: JSON.stringify({ checks: [{
          anchorId: "neck_band", required: true, expected: {}, actual: "missing", status: "failed",
          confidence: 0.98,
          evidence: [{ assetId: "generated", region: [0.2, 0.2, 0.8, 0.4], confidence: 0.98 }]
        }] }) } }] })
      };
    }
  });
  const identityRequestText = identityRequest.messages[1].content.find((part) => part.type === "text").text;
  expect(identityRequestText.includes("anchorId") && identityRequestText.includes("neck_band"),
    "Identity fidelity sends a server-owned anchor catalog instead of the legacy fixed key list");
  expect(identityRequestText.includes("Do not invent, rename, omit, or add anchor IDs"),
    "Identity inspector is explicitly forbidden from controlling identity IDs");
  expect(identityResult.checks[0].anchorId === "neck_band" && identityResult.checks[0].status === "failed",
    "Identity fidelity parses the anchor-level report contract");

  let boundedRequest;
  await verifyWithConfig({
    standardAssets: Array.from({ length: 6 }, (_, index) => storedAsset(`standard-${index + 1}`)),
    generatedAsset: storedAsset("generated"),
    lockedFacts: [],
    englishAdCopy: ""
  }, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "vision-model",
    maxStandardImages: 4,
    fetchImpl: async (url, options) => {
      boundedRequest = JSON.parse(options.body);
      return {
        ok: true, status: 200,
        json: async () => ({ choices: [{ message: { content: JSON.stringify({ checks: [] }) } }] })
      };
    }
  });
  expect(
    boundedRequest.messages[1].content.filter((part) => part.type === "image_url").length === 5,
    "Fidelity requests reserve one image block for the generated result"
  );
  const { normalizeChecks } = require("../services/productFidelityService");
  const { resolveStatus } = require("../services/productFidelityService");
  const normalized = normalizeChecks([{ key: "logo", required: false, state: "mismatch", score: 0.1 }]);
  expect(normalized.find((check) => check.key === "logo").required === true, "Server keeps every fidelity check mandatory");
  const matching = normalizeChecks(normalized.map((check) => ({ ...check, state: "match", score: 0.99 })));
  expect(resolveStatus(matching) === "passed", "All required visual matches pass fidelity");
  expect(resolveStatus(matching.map((check, index) => index === 0 ? { ...check, state: "mismatch" } : check)) === "failed", "Any required mismatch fails fidelity");
  expect(resolveStatus(matching.map((check, index) => index === 0 ? { ...check, state: "unknown" } : check)) === "manual_review_required", "Unclear required evidence needs manual review");
  const failedText = normalizeChecks([{ key: "unapproved_text", required: true, state: "mismatch", score: 0.1, reason: "出现中文文案" }]);
  expect(resolveStatus(failedText) === "failed", "Unapproved added text fails fidelity");
  const unknownText = normalizeChecks([]);
  expect(unknownText.find((check) => check.key === "unapproved_text").state === "unknown", "Omitted unapproved-text evidence requires manual review");
  expect(resolveStatus(unknownText) === "manual_review_required", "Unknown unapproved-text evidence requires manual review");

  let structuredError;
  try {
    await verifyWithConfig({ standardAssets: [], generatedAsset: storedAsset("generated") }, {
      baseUrl: "https://example.com/v1", apiKey: "secret", model: "vision-model",
      fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({ error: { message: "rate limited" } }) })
    });
  } catch (error) {
    structuredError = error;
  }
  expect(structuredError?.statusCode === 429, "Fidelity provider retains HTTP status");
  expect(structuredError?.failureCategory === "rate_limit", "Fidelity rate limits are categorized");

  console.log(JSON.stringify({ ok: true, cases: 16 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
