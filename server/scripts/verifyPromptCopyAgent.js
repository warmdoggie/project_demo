const { suggestCopies, suggestCopiesWithConfig, validateCopySuggestions } = require("../agents/openaiCompatiblePromptCopyAgent");
const mockCopyAgent = require("../agents/mockPromptCopyAgent");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

async function expectReject(action, code, message) {
  try {
    await action();
  } catch (error) {
    expect(error?.code === code, `${message}: expected ${code}, received ${error?.code}`);
    return error;
  }
  throw new Error(`${message}: expected rejection`);
}

const claims = [
  { claimId: "claim_001", value: "水润光泽", status: "pending", source: "user_submitted" },
  { claimId: "claim_002", value: "透明瓶身", status: "pending", source: "user_submitted" }
];
const slots = [{ id: "core_selling_point", maxWords: 8 }];

async function main() {
  const mock = await mockCopyAgent.suggestCopies({ claims, slots });
  expect(mock.items.length === claims.length, "Mock returns one suggestion per claim");
  expect(mock.items.every((item) => item.text === "DISCOVER THE DETAILS"), "Mock uses neutral non-factual copy");

  let captured;
  const result = await suggestCopiesWithConfig({ claims, slots }, {
    provider: "apimart", baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.6-flash",
    fetchImpl: async (url, options) => {
      captured = JSON.parse(options.body);
      return {
        ok: true, status: 200,
        json: async () => ({
          model: "qwen-copy-resolved",
          choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ items: [
            { claimId: "claim_001", copyId: "copy_claim_001_01", text: "GLASS-LIKE SHINE" },
            { claimId: "claim_002", copyId: "copy_claim_002_01", text: "CLEAR BOTTLE DESIGN" }
          ] }) } }]
        })
      };
    }
  });
  expect(result.items.length === claims.length, "APIMart returns one suggestion per claim");
  expect(result.items.every((item, index) => item.claimId === claims[index].claimId), "Claim ids remain stable and ordered");
  expect(result.items.every((item) => /^[\x00-\x7F]+$/.test(item.text)), "Suggested copy is ASCII-only English text");
  expect(result.items.every((item) => item.text.split(/\s+/).length <= 8), "Suggested copy respects the word limit");
  expect(captured.response_format.type === "json_object" && captured.stream === false, "Copy request requires strict non-streaming JSON");
  expect(captured.messages[0].content.includes("Suggestions remain unapproved"), "Copy policy preserves manual approval");
  expect(captured.messages[0].content.includes("copy_suggestions.v1"), "Copy request sends the versioned output contract");
  expect(result.meta.resolvedModel === "qwen-copy-resolved", "Copy model provenance is retained");
  expect(result.meta.provider === "apimart", "Copy metadata retains the configured provider");
  expect(result.meta.contractVersion === "copy_suggestions.v1" && result.meta.attempts.length === 1, "Copy result retains contract provenance");

  const originalFetch = global.fetch;
  const originalEnv = Object.fromEntries([
    "COPY_AGENT_PROVIDER", "COPY_AGENT_MODEL", "PROMPT_AGENT_MAX_TOKENS",
    "PROMPT_PROVIDER_APIMART_BASE_URL", "PROMPT_PROVIDER_APIMART_API_KEY", "PROMPT_PROVIDER_APIMART_PROXY_URL"
  ].map((key) => [key, process.env[key]]));
  let runtimeRequest;
  try {
    process.env.COPY_AGENT_PROVIDER = "apimart";
    process.env.COPY_AGENT_MODEL = "qwen3.7-plus";
    process.env.PROMPT_AGENT_MAX_TOKENS = "4000";
    process.env.PROMPT_PROVIDER_APIMART_BASE_URL = "https://example.com/v1";
    process.env.PROMPT_PROVIDER_APIMART_API_KEY = "secret";
    process.env.PROMPT_PROVIDER_APIMART_PROXY_URL = "";
    global.fetch = async (url, options) => {
      runtimeRequest = JSON.parse(options.body);
      return {
        ok: true, status: 200, headers: { get: () => null },
        json: async () => ({ model: "qwen-copy-resolved", choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ items: result.items }) } }] })
      };
    };
    await suggestCopies({ claims, slots });
  } finally {
    global.fetch = originalFetch;
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  expect(runtimeRequest.max_tokens === 4000, "Copy runtime forwards the configured prompt token limit");

  const validItems = result.items;
  const repairBodies = [];
  const repairPayloads = [{ items: validItems, extra: true }, { items: validItems }];
  const repaired = await suggestCopiesWithConfig({ claims, slots }, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async (url, options) => {
      repairBodies.push(JSON.parse(options.body));
      return { ok: true, status: 200, json: async () => ({
        model: "qwen-copy-resolved",
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify(repairPayloads.shift()) } }]
      }) };
    }
  });
  expect(repairBodies.length === 2 && repaired.meta.attempts.length === 2, "Schema-invalid copy response repairs exactly once");
  expect(repairBodies[1].messages.at(-1).content.includes("unknown"), "Copy repair request contains schema differences");

  const languageRepairBodies = [];
  const languageRepairPayloads = [{ items: [
    { claimId: "claim_001", copyId: "copy_claim_001_01", text: "\u6c34\u6da6\u5149\u6cfd" },
    { claimId: "claim_002", copyId: "copy_claim_002_01", text: "\u900f\u660e\u74f6\u8eab" }
  ] }, { items: validItems }];
  const languageRepaired = await suggestCopiesWithConfig({ claims, slots }, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async (url, options) => {
      languageRepairBodies.push(JSON.parse(options.body));
      return { ok: true, status: 200, json: async () => ({
        model: "qwen-copy-resolved",
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify(languageRepairPayloads.shift()) } }]
      }) };
    }
  });
  const languageRepairInput = JSON.parse(languageRepairBodies[1].messages.at(-1).content);
  expect(languageRepairBodies.length === 2 && languageRepaired.meta.attempts.length === 2, "Non-ASCII copy response repairs exactly once");
  expect(languageRepairInput.issues.every((issue) => issue.issueType === "language"), "Copy repair receives language issues for non-ASCII suggestions");
  expect(languageRepaired.items.every((item) => /^[\x00-\x7F]+$/.test(item.text)), "Language repair returns ASCII-only English copy");

  const cardinalityRepairBodies = [];
  const singleClaim = [claims[0]];
  const duplicatedBySlot = {
    items: slots.concat([{ id: "detail" }]).map((slot) => ({
      claimId: claims[0].claimId,
      copyId: `copy_${slot.id}`,
      text: "GLASS LIKE SHINE"
    }))
  };
  const cardinalityPayloads = [duplicatedBySlot, { items: [validItems[0]] }];
  await suggestCopiesWithConfig({ claims: singleClaim, slots }, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async (url, options) => {
      cardinalityRepairBodies.push(JSON.parse(options.body));
      return { ok: true, status: 200, json: async () => ({
        model: "qwen-copy-resolved",
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify(cardinalityPayloads.shift()) } }]
      }) };
    }
  });
  const cardinalityRepairInput = JSON.parse(cardinalityRepairBodies[1].messages.at(-1).content);
  expect(cardinalityRepairInput.expectedClaims.length === singleClaim.length, "Cardinality repair receives the expected claim count");
  expect(cardinalityRepairInput.expectedClaims.every((claim, index) => claim.claimId === singleClaim[index].claimId), "Cardinality repair receives ordered claim identities");

  let forbiddenCalls = 0;
  const forbidden = await expectReject(() => suggestCopiesWithConfig({ claims, slots }, {
    provider: "apimart", baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async () => { forbiddenCalls += 1; return { ok: false, status: 403, json: async () => ({ error: { message: "model access denied" } }) }; }
  }), "MODEL_NOT_AUTHORIZED", "Copy model authorization failure is classified");
  expect(forbiddenCalls === 1 && forbidden.failureCategory === "authentication", "Copy authorization failure bypasses repair");
  expect(forbidden.provider === "apimart", "Copy errors retain the configured provider");

  let transientCopyAttempts = 0;
  const recoveredCopy = await suggestCopiesWithConfig({ claims, slots }, {
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.7-plus",
    fetchImpl: async () => {
      transientCopyAttempts += 1;
      if (transientCopyAttempts <= 2) {
        throw new Error("fetch failed", { cause: new Error("Client network socket disconnected before secure TLS connection was established") });
      }
      return { ok: true, status: 200, json: async () => ({ model: "qwen-copy-resolved", choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ items: validItems }) } }] }) };
    },
    sleep: async () => {}
  });
  expect(transientCopyAttempts === 3 && recoveredCopy.items.length === claims.length,
    "Copy agent retries two pre-TLS network failures and recovers");

  const reviewableRegulatedCopy = validateCopySuggestions({ items: [
    { claimId: "claim_001", copyId: "copy_bad", text: "CLINICALLY PROVEN SHINE" },
    { claimId: "claim_002", copyId: "copy_claim_002_01", text: "CLEAR BOTTLE DESIGN" }
  ] }, claims);
  expect(reviewableRegulatedCopy.items[0].text === "CLINICALLY PROVEN SHINE", "Regulated language remains an unapproved user-review candidate");
  const localizedNumericClaims = [
    { claimId: "claim_three_in_one", value: "三合一多用途腮红棒", status: "pending", source: "user_submitted" },
    { claimId: "claim_two_in_one", value: "二合一产品", status: "pending", source: "user_submitted" }
  ];
  const localizedNumericCopy = validateCopySuggestions({ items: [
    { claimId: "claim_three_in_one", copyId: "copy_three_in_one", text: "3-in-1 Multi-Use Blush Stick" },
    { claimId: "claim_two_in_one", copyId: "copy_two_in_one", text: "2-in-1 Multi-Use Product" }
  ] }, localizedNumericClaims);
  expect(localizedNumericCopy.items.map((item) => item.text).join("|") === "3-in-1 Multi-Use Blush Stick|2-in-1 Multi-Use Product", "Localized numeric copy remains available for user review");
  const reviewableNumericCopy = validateCopySuggestions({ items: [
    { claimId: "claim_001", copyId: "copy_bad", text: "10X MORE SHINE" },
    { claimId: "claim_002", copyId: "copy_claim_002_01", text: "CLEAR BOTTLE DESIGN" }
  ] }, claims);
  expect(reviewableNumericCopy.items[0].text === "10X MORE SHINE", "Numeric and comparative language remains an unapproved user-review candidate");
  const numericClaim = [{ claimId: "claim_numeric", value: "11", status: "pending", source: "user_submitted" }];
  const preservedNumericCopy = validateCopySuggestions({ items: [
    { claimId: "claim_numeric", copyId: "copy_numeric", text: "11" }
  ] }, numericClaim);
  expect(preservedNumericCopy.items[0].text === "11", "Exact ASCII numeric source copy remains unchanged");
  await expectReject(() => Promise.resolve(validateCopySuggestions({ items: [
    { claimId: "claim_numeric", copyId: "copy_numeric_bad", text: "12" }
  ] }, numericClaim)), "VALIDATION_ERROR", "A letterless copy cannot replace the registered numeric source");

  console.log(JSON.stringify({ ok: true, cases: 26 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
