const { runPromptContract } = require("../agents/promptContractRunner");
const { validateProductVisualIr } = require("../agents/visualIrValidator");
const { validateCopySuggestions } = require("../agents/openaiCompatiblePromptCopyAgent");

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

const assets = [{ id: "asset_product" }];
const product = {
  productCount: 1,
  geometry: { containerShape: "round bottle", capShape: "flat cap", proportions: "tall" },
  materials: ["glass"],
  colors: [],
  identityAnchors: [],
  uncertainties: []
};

async function main() {
  const valid = await runPromptContract({
    contractName: "product_visual_ir",
    rawContent: JSON.stringify(product),
    validate: (value) => validateProductVisualIr(value, assets)
  });
  expect(valid.attempts.length === 1 && valid.data.productCount === 1, "Valid output uses one attempt");
  expect(valid.attempts[0].status === "succeeded" && valid.attempts[0].responseHash.length === 64, "Successful attempt is auditable");
  expect(valid.attempts[0].attemptId.startsWith("prompt_attempt_") && valid.attempts[0].recordedAt, "Each contract attempt has a durable identity and timestamp");

  let repairCalls = 0;
  const repaired = await runPromptContract({
    contractName: "product_visual_ir",
    rawContent: JSON.stringify({ ...product, shape: "round" }),
    validate: (value) => validateProductVisualIr(value, assets),
    repair: async ({ issues, contractInstruction }) => {
      repairCalls += 1;
      expect(issues.some((issue) => issue.issueType === "unknown"), "Repair receives exact issues");
      expect(contractInstruction.includes("product_visual_ir.v1"), "Repair receives the same contract");
      return JSON.stringify(product);
    }
  });
  expect(repairCalls === 1 && repaired.attempts.length === 2, "Schema failure repairs once");
  expect(repaired.attempts[0].repairAttempt === false && repaired.attempts[1].repairAttempt === true, "Repair attempts are labeled");
  expect(repaired.attempts[0].attemptId !== repaired.attempts[1].attemptId, "Repair attempts have distinct identities");

  const siblingEnvelope = await expectReject(() => runPromptContract({
    contractName: "copy_suggestions",
    rawContent: JSON.stringify({ copySuggestions: { items: [] }, unexpected: true }),
    validate: validateCopySuggestions
  }), "VALIDATION_ERROR", "Envelope siblings remain visible to strict validation");
  expect(siblingEnvelope.promptAttempts[0].responseKeys.includes("unexpected"), "Unknown envelope siblings remain auditable");

  const doubleFailure = await expectReject(() => runPromptContract({
    contractName: "product_visual_ir",
    rawContent: "{}",
    validate: (value) => validateProductVisualIr(value, assets),
    repair: async () => "{}"
  }), "VALIDATION_ERROR", "Second invalid response stops");
  expect(doubleFailure.promptAttempts.length === 2, "Double schema failure retains both attempts");

  const repairProviderError = Object.assign(new Error("repair provider failed"), {
    code: "PROMPT_PROVIDER_ERROR",
    providerRequestId: "repair-request-2",
    providerLatencyMs: 37
  });
  const failedRepairCall = await expectReject(() => runPromptContract({
    contractName: "product_visual_ir",
    rawContent: "{}",
    validate: (value) => validateProductVisualIr(value, assets),
    repair: async () => { throw repairProviderError; }
  }), "PROMPT_PROVIDER_ERROR", "Failed repair provider invocation is auditable");
  expect(failedRepairCall.promptAttempts.length === 2 && failedRepairCall.promptAttempts[1].providerRequestId === "repair-request-2", "Failed paid repair is recorded as its own attempt");

  let invalidJsonRepairs = 0;
  const repairedJson = await runPromptContract({
    contractName: "product_visual_ir",
    rawContent: "```json\nnot-json\n```",
    validate: (value) => validateProductVisualIr(value, assets),
    repair: async () => { invalidJsonRepairs += 1; return JSON.stringify(product); }
  });
  expect(invalidJsonRepairs === 1 && repairedJson.data.productCount === 1, "Invalid JSON repairs once");

  let forbiddenRepairCalls = 0;
  const authError = Object.assign(new Error("model forbidden"), { code: "MODEL_NOT_AUTHORIZED", failureCategory: "authentication" });
  const rejectedAuth = await expectReject(() => runPromptContract({
    contractName: "product_visual_ir",
    rawContent: JSON.stringify(product),
    validate: () => { throw authError; },
    repair: async () => { forbiddenRepairCalls += 1; return JSON.stringify(product); }
  }), "MODEL_NOT_AUTHORIZED", "Authentication failure bypasses repair");
  expect(forbiddenRepairCalls === 0 && rejectedAuth.promptAttempts.length === 1, "Non-schema failure makes no repair request");

  let semanticRepairCalls = 0;
  const semanticError = Object.assign(new Error("Unknown asset id"), {
    status: 400,
    code: "VALIDATION_ERROR",
    details: { field: "productVisualIr.identityAnchors[0].assetId", assetId: "invented_asset" }
  });
  await expectReject(() => runPromptContract({
    contractName: "product_visual_ir",
    rawContent: JSON.stringify(product),
    validate: () => { throw semanticError; },
    repair: async () => { semanticRepairCalls += 1; return JSON.stringify(product); }
  }), "VALIDATION_ERROR", "Semantic validation failure bypasses repair");
  expect(semanticRepairCalls === 0, "Only missing and unknown schema keys are repairable");

  console.log(JSON.stringify({ ok: true, cases: 12 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
