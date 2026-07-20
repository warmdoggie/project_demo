const { suggestCopiesWithConfig, validateCopySuggestions } = require("../agents/apimartPromptCopyAgent");
const mockCopyAgent = require("../agents/mockPromptCopyAgent");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

async function expectReject(action, code, message) {
  try {
    await action();
  } catch (error) {
    expect(error?.code === code, `${message}: expected ${code}, received ${error?.code}`);
    return;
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
    baseUrl: "https://example.com/v1", apiKey: "secret", model: "qwen3.6-flash",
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
  expect(result.meta.resolvedModel === "qwen-copy-resolved", "Copy model provenance is retained");

  await expectReject(() => Promise.resolve(validateCopySuggestions({ items: [
    { claimId: "claim_001", copyId: "copy_bad", text: "CLINICALLY PROVEN SHINE" },
    { claimId: "claim_002", copyId: "copy_claim_002_01", text: "CLEAR BOTTLE DESIGN" }
  ] }, claims)), "VALIDATION_ERROR", "Unfounded medical copy is rejected");
  await expectReject(() => Promise.resolve(validateCopySuggestions({ items: [
    { claimId: "claim_001", copyId: "copy_bad", text: "10X MORE SHINE" },
    { claimId: "claim_002", copyId: "copy_claim_002_01", text: "CLEAR BOTTLE DESIGN" }
  ] }, claims)), "VALIDATION_ERROR", "Unfounded digits and comparison are rejected");

  console.log(JSON.stringify({ ok: true, cases: 11 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
