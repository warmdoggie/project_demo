const assert = require("node:assert/strict");
const fs = require("node:fs");
const { emptyDatabase } = require("../repositories/jsonRepository");

assert.ok(Array.isArray(emptyDatabase.errorEvents), "storage must declare persistent errorEvents");

const {
  appendErrorEvent,
  createErrorEvent,
  formatErrorReport,
  queryErrorEventsFromDatabase,
  recordErrorEventWithTimeout
} = require("../services/errorEventService");

const now = "2026-08-19T09:00:00.000Z";
const expired = {
  id: "error_expired",
  source: "api",
  message: "expired",
  createdAt: "2026-04-01T00:00:00.000Z"
};
const retained = {
  id: "error_retained",
  source: "browser",
  message: "retained",
  taskId: "task_other",
  createdAt: "2026-08-01T00:00:00.000Z"
};
const rawResponse = {
  code: 200,
  headers: { Authorization: "Basic dXNlcjpwYXNz", cookie: "session=provider-cookie" },
  data: {
    id: "task_01M0CHX3FQFM585R3H72SZW773",
    status: "failed",
    authorization: "Bearer provider-secret",
    apiKey: "nested-api-secret",
    password: "nested-password",
    prompt: "confidential product launch prompt",
    imageBytes: "QUJDREVGRw==",
    image_urls: ["data:image/png;base64," + "A".repeat(512)],
    error: {
      code: "task_failed",
      message: "Please try a new call. The image may be prohibited."
    }
  }
};
const providerError = Object.assign(new Error("APIMart rejected the generated image"), {
  code: "GENERATION_FAILED",
  provider: "apimart",
  model: "gemini-3-pro-image-preview-official",
  statusCode: 200,
  failureCategory: "content_policy",
  upstreamTaskId: "task_01M0CHX3FQFM585R3H72SZW773",
  providerStatus: "failed"
});
providerError.stack = [
  "Error: authorization=Digest username=frame,response=digest-secret",
  "Set-Cookie: session=cookie-secret; HttpOnly",
  "password=plain-password-secret",
  "imageBytes: QUJDREVGRw==",
  "Authorization: AWS4-HMAC-SHA256 Credential=aws-secret",
  "    at https://user:password@example.test/app.js:1:1"
].join("\n");

const updated = appendErrorEvent({
  ...emptyDatabase,
  errorEvents: [retained, expired]
}, {
  source: "generation",
  severity: "error",
  error: providerError,
  actorId: "user_1",
  taskId: "task_local",
  jobId: "job_1",
  slotId: "slot_2",
  rawResponse,
  request: { method: "GET", path: "/v1/tasks/task_01M0CHX3FQFM585R3H72SZW773" }
}, { now, retentionDays: 90 });

assert.equal(updated.errorEvents.length, 2, "retention removes expired events while keeping recent history");
const saved = updated.errorEvents[0];
assert.equal(saved.taskId, "task_local");
assert.equal(saved.jobId, "job_1");
assert.equal(saved.slotId, "slot_2");
assert.equal(saved.upstreamTaskId, "task_01M0CHX3FQFM585R3H72SZW773");
assert.equal(saved.failureCategory, "content_policy");
assert.equal(saved.provider, "apimart");
assert.equal(saved.request.method, "GET");
assert.match(saved.responsePreview, /Please try a new call/);
assert.ok(!saved.responsePreview.includes("provider-secret"), "provider credentials are redacted");
for (const secret of [
  "dXNlcjpwYXNz", "provider-cookie", "nested-api-secret", "nested-password", "QUJDREVGRw=="
]) {
  assert.ok(!saved.responsePreview.includes(secret), `structured diagnostic secret is redacted: ${secret}`);
}
assert.ok(!saved.responsePreview.includes("confidential product launch prompt"), "provider-echoed prompts are redacted");
for (const secret of ["digest-secret", "cookie-secret", "plain-password-secret", "QUJDREVGRw==", "aws-secret", "user:password"]) {
  assert.ok(!saved.stackPreview.includes(secret), `unstructured diagnostic secret is redacted: ${secret}`);
}
assert.ok(!saved.responsePreview.includes("A".repeat(64)), "image bytes are redacted");
assert.match(saved.responseHash, /^[a-f0-9]{64}$/);
assert.deepEqual(saved.responseKeys, ["code", "headers", "data"]);
assert.match(saved.fingerprint, /^[a-f0-9]{64}$/);

const adversarial = createErrorEvent({
  source: "provider",
  message: "prompt=confidential product launch plan; credential=supersecret; provider returned https://cdn.test/private-product.png",
  stack: "download https://oss.example/private.bin?OSSAccessKeyId=AKIA_SECRET&Signature=oss-secret",
  rawResponse: '{"prompt":"confidential \\"launch\\" plan after quote","status":"failed"}',
  metadata: {
    signedUrl: "https://private.example/output.png?X-Amz-Credential=credential-secret&X-Amz-Signature=signature-secret",
    output: { url: "https://private.example/private-image.png" }
  }
});
const adversarialText = JSON.stringify(adversarial);
for (const secret of [
  "confidential product launch plan", "supersecret", "private-product.png", "AKIA_SECRET", "oss-secret",
  "confidential", "launch", "plan after quote", "credential-secret", "signature-secret", "private-image.png"
]) {
  assert.ok(!adversarialText.includes(secret), `adversarial diagnostic value is redacted: ${secret}`);
}
const malformedPromptText = JSON.stringify(createErrorEvent({
  source: "provider",
  message: 'provider body: {"prompt":"prefixed confidential \\"launch\\" plan after quote"}',
  stack: [
    'truncated body: {"prompt":"truncated confidential \\"launch',
    'provider body: {"userPrompt":"user confidential \\"launch\\" plan"}',
    'provider body: {"negative_prompt":"negative confidential \\"launch\\" plan"}',
    'provider body: {"systemPrompt":"system confidential \\"launch\\" plan"}'
  ].join("\n")
}));
for (const secret of [
  "prefixed confidential", "plan after quote", "truncated confidential", "user confidential",
  "negative confidential", "system confidential", "launch"
]) {
  assert.ok(!malformedPromptText.includes(secret), `prefixed or malformed prompt is redacted: ${secret}`);
}

const matches = queryErrorEventsFromDatabase(updated, {
  upstreamTaskId: "task_01M0CHX3FQFM585R3H72SZW773",
  limit: 10
});
assert.equal(matches.length, 1, "upstream task lookup returns the persisted failure");
assert.equal(queryErrorEventsFromDatabase(updated, { taskId: "task_other" })[0].id, "error_retained");
const expiredRead = queryErrorEventsFromDatabase({
  ...emptyDatabase,
  errorEvents: [{ ...expired, expiresAt: "2020-01-02T00:00:00.000Z" }]
}, {}, { now });
assert.equal(expiredRead.length, 0, "expired events never appear in queries or exports without a later append");

const report = formatErrorReport(matches, { upstreamTaskId: saved.upstreamTaskId, generatedAt: now });
assert.match(report, /task_01M0CHX3FQFM585R3H72SZW773/);
assert.match(report, /Please try a new call/);
assert.ok(!report.includes("provider-secret"), "exported reports retain redaction");

async function verifyBoundedPersistence() {
  const startedAt = Date.now();
  await assert.rejects(
    () => recordErrorEventWithTimeout({ source: "api", message: "blocked write" }, {
      timeoutMs: 20,
      record: () => new Promise(() => {})
    }),
    (error) => error.code === "ERROR_EVENT_WRITE_TIMEOUT"
  );
  assert.ok(Date.now() - startedAt < 250, "a blocked diagnostic write cannot indefinitely delay the original API response");
  let eventuallyPersisted = false;
  await assert.rejects(
    () => recordErrorEventWithTimeout({ source: "api", message: "configured slow write" }, {
      timeoutMs: 1000,
      record: () => new Promise((resolve) => setTimeout(() => {
        eventuallyPersisted = true;
        resolve();
      }, 350))
    }),
    (error) => error.code === "ERROR_EVENT_WRITE_TIMEOUT",
    "the configured write timeout cannot exceed the 250ms hard ceiling"
  );
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(eventuallyPersisted, true, "a valid slow write continues to completion after the caller timeout");

  const storage = require("../repositories/storageRepository");
  const postgres = require("../repositories/postgresRepository");
  const originalDriver = process.env.STORAGE_DRIVER;
  const originalUpdate = postgres.updateDatabase;
  const originalAppend = postgres.appendErrorEventRecord;
  let releaseMutation;
  let markMutationStarted;
  const mutationStarted = new Promise((resolve) => { markMutationStarted = resolve; });
  const mutationGate = new Promise((resolve) => { releaseMutation = resolve; });
  process.env.STORAGE_DRIVER = "postgres";
  postgres.updateDatabase = async () => {
    markMutationStarted();
    await mutationGate;
    return {};
  };
  postgres.appendErrorEventRecord = async (event) => event;
  const unrelatedMutation = storage.updateDatabase(() => ({}));
  await mutationStarted;
  try {
    const independent = await Promise.race([
      storage.appendErrorEventRecord({ id: "error_independent" }),
      new Promise((_, reject) => setTimeout(() => reject(new Error("diagnostic write remained globally queued")), 50))
    ]);
    assert.equal(independent.id, "error_independent",
      "PostgreSQL error events must bypass the unrelated in-process mutation queue");
    let activeDiagnosticWrites = 0;
    let maximumDiagnosticWrites = 0;
    postgres.appendErrorEventRecord = async (event) => {
      activeDiagnosticWrites += 1;
      maximumDiagnosticWrites = Math.max(maximumDiagnosticWrites, activeDiagnosticWrites);
      await new Promise((resolve) => setTimeout(resolve, 20));
      activeDiagnosticWrites -= 1;
      return event;
    };
    await Promise.all([
      storage.appendErrorEventRecord({ id: "error_storm_1" }),
      storage.appendErrorEventRecord({ id: "error_storm_2" }),
      storage.appendErrorEventRecord({ id: "error_storm_3" })
    ]);
    assert.equal(maximumDiagnosticWrites, 1,
      "PostgreSQL diagnostics must serialize before acquiring pool clients during an error storm");
  } finally {
    releaseMutation();
    await unrelatedMutation;
    postgres.updateDatabase = originalUpdate;
    postgres.appendErrorEventRecord = originalAppend;
    if (originalDriver === undefined) delete process.env.STORAGE_DRIVER;
    else process.env.STORAGE_DRIVER = originalDriver;
  }
  const httpVerifierSource = fs.readFileSync(require.resolve("./verifyErrorEventHttp"), "utf8");
  assert.match(httpVerifierSource, /AbortSignal\.timeout\(/,
    "HTTP verifier health probes must abort a stalled request");
  assert.match(httpVerifierSource, /startupDeadline/,
    "HTTP verifier startup must use one absolute bounded deadline");
  const packageScripts = JSON.parse(fs.readFileSync(require.resolve("../../package.json"), "utf8")).scripts;
  assert.match(packageScripts["verify:error-events"], /npm run verify:error-events:realtime/,
    "the default error-event verification gate must include realtime reporting and console coverage");
  console.log(JSON.stringify({ ok: true, cases: 40 }, null, 2));
}

verifyBoundedPersistence().catch((error) => {
  console.error(error);
  process.exit(1);
});
