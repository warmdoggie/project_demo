const {
  createPromptFailureDiagnostic,
  hashRawResponse,
  sanitizeResponsePreview,
  validationIssues
} = require("../services/promptModelDiagnostics");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

const secretPayload = JSON.stringify({
  authorization: "Bearer secret-token",
  apiKey: "sk-secret",
  image_url: { url: "data:image/png;base64,AAAA" },
  productVisualIr: { productCount: 1 }
});
const preview = sanitizeResponsePreview(secretPayload, 4000);
expect(!preview.includes("secret-token") && !preview.includes("sk-secret"), "Credentials are redacted");
expect(!preview.includes("base64,AAAA"), "Image data is removed");
expect(preview.includes("productVisualIr"), "Useful response structure remains visible");
expect(hashRawResponse("same") === hashRawResponse("same"), "Response hashes are stable");
expect(hashRawResponse("same") !== hashRawResponse("different"), "Response hashes identify changed output");

const issueError = Object.assign(new Error("invalid schema"), {
  code: "VALIDATION_ERROR",
  details: { field: "productVisualIr", missing: ["geometry"], unknown: ["shape"] }
});
const issues = validationIssues(issueError);
expect(issues.some((issue) => issue.issueType === "missing" && issue.field === "productVisualIr.geometry"), "Missing fields become structured issues");
expect(issues.some((issue) => issue.issueType === "unknown" && issue.field === "productVisualIr.shape"), "Unknown fields become structured issues");

const diagnostic = createPromptFailureDiagnostic(issueError, {
  provider: "apimart",
  model: "qwen3.7-plus",
  stage: "product_visual_analysis",
  rawResponse: secretPayload
});
expect(diagnostic.failureCategory === "validation", "Schema errors are categorized");
expect(diagnostic.responsePreview === preview, "Safe preview is persisted");
expect(diagnostic.responseHash.length === 64, "SHA-256 hash is persisted");
expect(diagnostic.responseKeys.includes("productVisualIr"), "Parsed top-level keys are retained");

const huge = `prefix ${"A".repeat(5000)}`;
expect(sanitizeResponsePreview(huge, 100).length <= 100, "Preview is bounded");
const echoedImage = JSON.stringify({ image: "A".repeat(512) });
expect(!sanitizeResponsePreview(echoedImage).includes("A".repeat(256)), "Long Base64-like image data is removed");
expect(sanitizeResponsePreview("x-".repeat(3000), 9000).length === 4000, "Preview cannot exceed the hard safety cap");
const chunkedImage = `data:image/png;base64,${("A".repeat(120) + "\n").repeat(6)}`;
expect(!sanitizeResponsePreview(chunkedImage).includes("A".repeat(120)), "Whitespace-chunked image data is removed");
expect(!sanitizeResponsePreview(JSON.stringify({ image: chunkedImage })).includes("A".repeat(120)), "JSON-escaped whitespace image data is removed");

console.log(JSON.stringify({ ok: true, cases: 14 }, null, 2));
