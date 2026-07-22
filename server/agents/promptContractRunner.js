const { createHttpError } = require("../utils/errors");
const {
  createPromptFailureDiagnostic,
  hashRawResponse,
  responseKeys,
  sanitizeResponsePreview
} = require("../services/promptModelDiagnostics");
const { contractInstruction, getPromptContract, unwrapContractEnvelope } = require("./promptResponseContracts");
const { createId } = require("../utils/ids");

function parseJsonContent(content) {
  const normalized = String(content || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "").trim();
  try {
    return JSON.parse(normalized);
  } catch (error) {
    throw createHttpError(400, "INVALID_JSON", "Prompt model returned invalid JSON", {
      field: "response",
      issues: [{ field: "response", issueType: "invalid_json" }]
    });
  }
}

function successfulAttempt(attemptNumber, content, contractVersion) {
  return {
    attemptId: createId("prompt_attempt"),
    recordedAt: new Date().toISOString(),
    attemptNumber,
    repairAttempt: attemptNumber > 1,
    status: "succeeded",
    contractVersion,
    responsePreview: sanitizeResponsePreview(content),
    responseHash: hashRawResponse(content),
    responseKeys: responseKeys(content),
    validationIssues: []
  };
}

function failedAttempt(attemptNumber, content, contractVersion, error) {
  return {
    attemptId: createId("prompt_attempt"),
    recordedAt: new Date().toISOString(),
    attemptNumber,
    repairAttempt: attemptNumber > 1,
    status: "failed",
    contractVersion,
    ...createPromptFailureDiagnostic(error, { rawResponse: content })
  };
}

function attachAttempts(error, attempts, content) {
  error.promptAttempts = attempts;
  error.rawResponse = content;
  return error;
}

async function runPromptContract({ contractName, rawContent, validate, repair }) {
  const contract = getPromptContract(contractName);
  const attempts = [];
  let content = String(rawContent || "");
  const repairAttempts = Number(process.env.PROMPT_SCHEMA_REPAIR_ATTEMPTS ?? 1);
  const maxAttempts = 1 + (Number.isInteger(repairAttempts) ? Math.min(Math.max(repairAttempts, 0), 1) : 1);
  for (let attemptNumber = 1; attemptNumber <= maxAttempts; attemptNumber += 1) {
    try {
      const parsed = parseJsonContent(content);
      const data = validate(unwrapContractEnvelope(contractName, parsed));
      attempts.push(successfulAttempt(attemptNumber, content, contract.version));
      return { data, attempts, contractVersion: contract.version };
    } catch (error) {
      attempts.push(failedAttempt(attemptNumber, content, contract.version, error));
      const issueTypes = attempts.at(-1).validationIssues.map((issue) => issue.issueType);
      const schemaKeyMismatch = issueTypes.length > 0 && issueTypes.every((type) => ["missing", "unknown"].includes(type));
      const cardinalityMismatch = issueTypes.length > 0 && issueTypes.every((type) => type === "cardinality");
      const repairable = error?.code === "INVALID_JSON" || (error?.code === "VALIDATION_ERROR" && (schemaKeyMismatch || cardinalityMismatch || error?.details?.repairable === true));
      if (!repairable || attemptNumber === maxAttempts || typeof repair !== "function") {
        throw attachAttempts(error, attempts, content);
      }
      try {
        content = String(await repair({
          rawResponse: sanitizeResponsePreview(content),
          issues: attempts.at(-1).validationIssues,
          contractInstruction: contractInstruction(contractName)
        }) || "");
      } catch (repairError) {
        const repairAttempt = failedAttempt(attemptNumber + 1, "", contract.version, repairError);
        repairAttempt.providerRequestId = repairError?.providerRequestId || null;
        repairAttempt.providerLatencyMs = Number.isFinite(repairError?.providerLatencyMs) ? repairError.providerLatencyMs : null;
        attempts.push(repairAttempt);
        throw attachAttempts(repairError, attempts, content);
      }
    }
  }
  throw new Error("Prompt contract runner reached an invalid state");
}

module.exports = { parseJsonContent, runPromptContract };
