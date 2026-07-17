# APIMart Resilient Generation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make APIMart generation survive transient proxy/network failures and server restarts without resubmitting an accepted upstream task, while safely retrying definitive failures until the requested slot count is satisfied or a bounded attempt limit is reached.

**Architecture:** Keep one image per persisted slot and default concurrency at two. Extend the APIMart fetch path with transport classification and bounded retries, persist the upstream task ID before polling, represent recoverable polling interruptions as durable slot states, and let the runner resume the same upstream task after delay or restart. Only a definitive upstream failed status may start a new billed attempt.

**Tech Stack:** Node.js CommonJS, native `fetch`, `undici` proxy dispatcher, Express, PostgreSQL/SQLite/JSON storage repository contract, existing script-based verification suite.

## Global Constraints

- Each generation slot requests exactly one image; do not batch multiple slots into one APIMart request.
- `GENERATION_CONCURRENCY` defaults to `2` and remains configurable.
- Never automatically resubmit a task after an `upstreamTaskId` has been accepted unless APIMart explicitly reports a failed terminal status.
- Never retry authentication, validation, proxy-not-listening, or ambiguous terminal-state errors.
- Submission attempts and recovery windows are bounded; no infinite retry loops.
- Never persist API keys, authorization headers, full request bodies, base64 reference images, or private upstream payloads.
- No real or billable Provider request may run without explicit user approval in the current turn.

---

## File Structure

- Create `server/providers/providerTransport.js`: transport error classification, local proxy preflight, bounded retry and backoff policy.
- Modify `server/providers/openaiCompatibleProvider.js`: APIMart fetch submission/poll hooks, retry integration, accepted-task resume path.
- Modify `server/providers/apimartProvider.js`: APIMart policy values and resume-capable input wiring.
- Modify `server/providers/generationProvider.js`: pass resume inputs through the selected Provider and reject unsupported resume attempts.
- Modify `server/services/generationState.js`: durable slot states and transitions.
- Modify `server/services/generationService.js`: persistence methods for submitting, polling, waiting recovery and retry attempts.
- Modify `server/services/generationRunner.js`: accepted-task persistence, delayed recovery, restart recovery and definitive-failure replenishment.
- Modify `server/services/generationFailureDiagnostics.js`: stable actionable categories and sanitized user messages.
- Modify `generationLifecycle.js` and `app.js`: stage-aware progress and actionable failure copy.
- Modify `.env.example`, `README.md`, `server/config/validateRuntimeConfig.js`: document and validate bounded numeric settings.
- Modify `server/scripts/verifyProviderContracts.js`, `server/scripts/verifyGenerationState.js`, `server/scripts/verifyAsyncGeneration.js`, `server/scripts/verifyGenerationUi.js`, and `server/scripts/verifyRuntimeConfig.js`: regression coverage.

---

### Task 1: Transport classification, proxy preflight, and bounded fetch retry

**Files:**
- Create: `server/providers/providerTransport.js`
- Modify: `server/scripts/verifyProviderContracts.js`

**Interfaces:**
- Produces: `classifyTransportError(error, context) -> { failureCategory, retryable, userMessage }`
- Produces: `assertLocalProxyAvailable(proxyUrl, options) -> Promise<void>`
- Produces: `withTransientRetry(operation, options) -> Promise<any>`
- Consumes: `options.maxAttempts`, `options.delaysMs`, optional `options.sleep`, and optional `options.retryAfterMs`.

- [ ] **Step 1: Write failing transport-policy assertions**

Add contract cases before loading `apimartProvider`:

```js
const {
  classifyTransportError,
  assertLocalProxyAvailable,
  withTransientRetry
} = require("../providers/providerTransport");

const tlsDiagnostic = classifyTransportError(
  new Error("Client network socket disconnected before secure TLS connection was established"),
  { proxyUrl: "http://127.0.0.1:7897" }
);
expect(tlsDiagnostic.failureCategory === "network", "TLS disconnect should be a network failure");
expect(tlsDiagnostic.retryable === true, "TLS disconnect should be retryable before task acceptance");
expect(tlsDiagnostic.userMessage.includes("代理链路"), "TLS diagnostics should mention the configured proxy path without blaming it conclusively");

let retryCalls = 0;
const retryResult = await withTransientRetry(async () => {
  retryCalls += 1;
  if (retryCalls < 3) {
    const error = new Error("temporary reset");
    error.failureCategory = "network";
    throw error;
  }
  return "ok";
}, { maxAttempts: 3, delaysMs: [0, 0], sleep: async () => {} });
expect(retryResult === "ok" && retryCalls === 3, "Transient fetch failures should use the configured attempt limit");

let authCalls = 0;
await withTransientRetry(async () => {
  authCalls += 1;
  const error = new Error("unauthorized");
  error.failureCategory = "authentication";
  throw error;
}, { maxAttempts: 3, delaysMs: [0, 0], sleep: async () => {} }).catch(() => undefined);
expect(authCalls === 1, "Authentication failures must not retry");

await assertLocalProxyAvailable("http://127.0.0.1:1", { timeoutMs: 50 }).then(
  () => { throw new Error("A closed local proxy port should fail preflight"); },
  (error) => expect(error.failureCategory === "proxy_unavailable", "Closed local proxy should have an actionable category")
);
```

- [ ] **Step 2: Run the Provider contract and verify RED**

Run: `npm run verify:providers`

Expected: FAIL with `Cannot find module '../providers/providerTransport'`.

- [ ] **Step 3: Implement the transport module**

Create `providerTransport.js` with these exact rules:

```js
const net = require("net");

const RETRYABLE = new Set(["network", "timeout", "rate_limit", "upstream"]);

function transportError(message, details) {
  const error = new Error(message);
  Object.assign(error, details);
  return error;
}

function classifyTransportError(error, context = {}) {
  const message = String(error?.cause?.message || error?.message || error || "Network request failed");
  const proxyConfigured = Boolean(String(context.proxyUrl || "").trim());
  let failureCategory = error?.failureCategory;
  if (!failureCategory && /timed? out|abort/i.test(message)) failureCategory = "timeout";
  if (!failureCategory && /ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(message)) failureCategory = "network";
  if (!failureCategory && /ECONNREFUSED/i.test(message) && proxyConfigured) failureCategory = "proxy_unavailable";
  if (!failureCategory && /ECONNRESET|socket disconnected|TLS|network|fetch failed/i.test(message)) failureCategory = "network";
  failureCategory ||= "unknown";
  const userMessage = failureCategory === "proxy_unavailable"
    ? "本地网络代理未启动，请启动代理后重试。本次未向 APIMart 提交任务。"
    : proxyConfigured && failureCategory === "network"
      ? "代理链路或 APIMart 上游网络连接异常。"
      : message;
  return { failureCategory, retryable: RETRYABLE.has(failureCategory), userMessage };
}

async function assertLocalProxyAvailable(proxyUrl, options = {}) {
  const url = new URL(proxyUrl);
  if (!["127.0.0.1", "localhost", "::1"].includes(url.hostname)) return;
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  await new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: url.hostname, port });
    const fail = () => reject(transportError(
      "本地网络代理未启动，请启动代理后重试。本次未向 APIMart 提交任务。",
      { failureCategory: "proxy_unavailable", provider: "apimart" }
    ));
    socket.setTimeout(Number(options.timeoutMs) || 500);
    socket.once("connect", () => { socket.destroy(); resolve(); });
    socket.once("timeout", () => { socket.destroy(); fail(); });
    socket.once("error", fail);
  });
}

async function withTransientRetry(operation, options = {}) {
  const maxAttempts = Math.max(1, Number(options.maxAttempts) || 1);
  const delaysMs = options.delaysMs || [1000, 2000];
  const sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try { return await operation(attempt); }
    catch (error) {
      const diagnostic = classifyTransportError(error, options);
      if (!diagnostic.retryable || attempt === maxAttempts) throw error;
      await sleep(Math.min(30000, Number(error.retryAfterMs) || Number(delaysMs[attempt - 1]) || 0));
    }
  }
  throw new Error("Retry loop exhausted");
}

module.exports = { assertLocalProxyAvailable, classifyTransportError, withTransientRetry };
```

- [ ] **Step 4: Run the Provider contract and verify GREEN**

Run: `npm run verify:providers`

Expected: PASS with the case count increased for transport classification, retry, no-retry and proxy preflight.

- [ ] **Step 5: Commit Task 1**

```powershell
git add server/providers/providerTransport.js server/scripts/verifyProviderContracts.js
git commit -m "feat: classify and retry provider transport failures"
```

---

### Task 2: Persistable APIMart submission and resume protocol

**Files:**
- Modify: `server/providers/openaiCompatibleProvider.js`
- Modify: `server/providers/apimartProvider.js`
- Modify: `server/providers/generationProvider.js`
- Modify: `server/scripts/verifyProviderContracts.js`

**Interfaces:**
- Consumes: optional `input.upstreamTaskId` and `input.onTaskAccepted(task)` callback.
- Produces: APIMart `generate(input)` that either submits once or resumes `input.upstreamTaskId`.
- Produces: recovery errors carrying `upstreamTaskId`, `failureCategory: "network"`, and `recoveryPending: true`.

- [ ] **Step 1: Add failing APIMart protocol cases**

Add deterministic fetch responses and assertions:

```js
let submitted = 0;
let polled = 0;
let acceptedTask;
global.fetch = async (url) => {
  if (String(url).includes("/images/generations")) {
    submitted += 1;
    return jsonResponse({ data: [{ status: "submitted", task_id: "task_resume_contract" }] });
  }
  polled += 1;
  return jsonResponse({ data: { id: "task_resume_contract", status: "completed", output: [{ url: "https://cdn.example.test/resumed.png" }] } });
};
await apimartProvider.generate({
  prompt: { userPrompt: "persist task id" }, modelConfig: {}, requestedCount: 1,
  onTaskAccepted: async (task) => { acceptedTask = task; }
});
expect(acceptedTask.upstreamTaskId === "task_resume_contract", "APIMart should expose an accepted task before polling");
expect(submitted === 1 && polled === 1, "Normal generation should submit once and poll once");

submitted = 0;
polled = 0;
await apimartProvider.generate({
  prompt: { userPrompt: "resume task" }, modelConfig: {}, requestedCount: 1,
  upstreamTaskId: "task_resume_contract"
});
expect(submitted === 0 && polled === 1, "Resume must poll the existing task without a new submission");
```

Add this polling network failure case:

```js
process.env.APIMART_POLL_ERROR_RETRIES = "2";
let networkSubmitCalls = 0;
let networkPollCalls = 0;
global.fetch = async (url) => {
  if (String(url).includes("/images/generations")) {
    networkSubmitCalls += 1;
    return jsonResponse({ data: [{ status: "submitted", task_id: "task_network_recovery" }] });
  }
  networkPollCalls += 1;
  const error = new Error("fetch failed");
  error.cause = new Error("Client network socket disconnected before secure TLS connection was established");
  throw error;
};
const recoveryFailure = await apimartProvider.generate({
  prompt: { userPrompt: "recover polling" }, modelConfig: {}, requestedCount: 1
}).then(
  () => { throw new Error("Polling retry exhaustion should request durable recovery"); },
  (error) => error
);
expect(networkSubmitCalls === 1, "Polling errors must not resubmit an accepted task");
expect(networkPollCalls === 2, "Polling should use the configured transient retry limit");
expect(recoveryFailure.upstreamTaskId === "task_network_recovery", "Recovery error should retain the accepted task ID");
expect(recoveryFailure.recoveryPending === true, "Polling retry exhaustion should request durable recovery");
```

- [ ] **Step 2: Run the Provider contract and verify RED**

Run: `npm run verify:providers`

Expected: FAIL because `onTaskAccepted` is not invoked and resume performs a new image submission.

- [ ] **Step 3: Wire retry and accepted-task hooks into the fetch path**

Modify `fetchImageGeneration` and `fetchTaskStatus` to use `withTransientRetry`. Before the first submission call:

```js
await assertLocalProxyAvailable(config.proxyUrl);
```

Submission uses `config.submitMaxAttempts` with `[1000, 2000]`; polling uses `config.pollErrorRetries` with `[1000, 2000, 4000, 8000, 15000]`. Convert a polling retry exhaustion into:

```js
throw providerError(error.message, {
  provider: config.providerLabel,
  upstreamTaskId: taskId,
  failureCategory: error.failureCategory || "network",
  recoveryPending: true
});
```

Extend `providerError` to copy `recoveryPending` and `retryAfterMs` in addition to the current diagnostic properties.

- [ ] **Step 4: Add resume behavior without duplicating submission**

At the start of `generateWithConfig`, branch as follows:

```js
const resumeTaskId = String(input.upstreamTaskId || "").trim();
if (resumeTaskId) {
  response = { task_id: resumeTaskId, status: "submitted" };
  images.push(...(await resolveAsyncImageTask(response, config, input)));
} else {
  // keep the existing request-body and submission loop
}
```

Change `resolveAsyncImageTask(response, config, input = {})`. Immediately after extracting a non-empty task ID and before the first status request:

```js
await input.onTaskAccepted?.({
  upstreamTaskId: taskId,
  providerStatus: taskStatusFromResponse(response) || "submitted"
});
```

Do not invoke `onTaskAccepted` again when `input.upstreamTaskId` already equals the extracted task ID.

- [ ] **Step 5: Configure APIMart policy values**

In `apimartProvider.js` pass:

```js
submitMaxAttempts: numberFromEnv("APIMART_SUBMIT_MAX_ATTEMPTS", 3),
pollErrorRetries: numberFromEnv("APIMART_POLL_ERROR_RETRIES", 5),
recoveryWindowMs: numberFromEnv("APIMART_TASK_RECOVERY_WINDOW_MS", 30 * 60 * 1000)
```

Keep `requestedCount: 1` at the runner boundary. Do not use `APIMART_MAX_IMAGES_PER_REQUEST` to combine slots.

- [ ] **Step 6: Run contracts and commit Task 2**

Run: `npm run verify:providers`

Expected: PASS; the case count covers one submission, accepted-task callback, resume without resubmit, transient submit retry, and polling recovery error.

```powershell
git add server/providers/openaiCompatibleProvider.js server/providers/apimartProvider.js server/providers/generationProvider.js server/scripts/verifyProviderContracts.js
git commit -m "feat: resume accepted APIMart image tasks"
```

---

### Task 3: Durable slot states and PostgreSQL-backed recovery

**Files:**
- Modify: `server/services/generationState.js`
- Modify: `server/services/generationService.js`
- Modify: `server/services/generationRunner.js`
- Modify: `server/scripts/verifyGenerationState.js`
- Modify: `server/scripts/verifyAsyncGeneration.js`

**Interfaces:**
- Produces: `markSlotSubmitting(jobId, slotId)`.
- Produces: `markSlotPolling(jobId, slotId, task)`.
- Produces: `markSlotWaitingRecovery(jobId, slotId, error, nextRetryAt)`.
- Produces: `queueSlotAttempt(jobId, slotId, options)` for definitive upstream replenishment.
- Runner consumes persisted `upstreamTaskId` and passes it to the Provider.

- [ ] **Step 1: Write failing state-transition assertions**

In `verifyGenerationState.js`, assert these legal transitions:

```js
let slots = createSlots("job-recovery", 1);
slots = patchSlot(slots, slots[0].id, { status: "submitting", attemptCount: 1 });
slots = patchSlot(slots, slots[0].id, { status: "polling", upstreamTaskId: "task_accepted" });
slots = patchSlot(slots, slots[0].id, { status: "waiting_recovery", nextRetryAt: new Date().toISOString() });
slots = patchSlot(slots, slots[0].id, { status: "polling" });
slots = patchSlot(slots, slots[0].id, { status: "saving" });
slots = patchSlot(slots, slots[0].id, { status: "succeeded" });
expect(summarizeSlots(slots).status === "succeeded", "Recovered polling slot should complete normally");
```

Also assert `waiting_recovery` is non-terminal and does not increase `failedCount` or progress to 100%.

- [ ] **Step 2: Run state verification and verify RED**

Run: `npm run verify:generation-state`

Expected: FAIL with `Invalid slot transition queued -> submitting`.

- [ ] **Step 3: Implement durable states and service methods**

Update transitions to:

```js
const STATUS_TRANSITIONS = {
  queued: new Set(["submitting", "failed"]),
  submitting: new Set(["polling", "saving", "queued", "failed"]),
  polling: new Set(["waiting_recovery", "saving", "queued", "failed"]),
  waiting_recovery: new Set(["polling", "failed"]),
  saving: new Set(["succeeded", "failed"]),
  succeeded: new Set(),
  failed: new Set(["queued", "polling"])
};
```

Keep only `succeeded` and `failed` terminal. Add service methods that call `updateSlot` and persist the design fields. `markSlotPolling` must write `upstreamTaskId` before returning to the Provider callback.

- [ ] **Step 4: Write failing runner recovery cases**

In `verifyAsyncGeneration.js`, replace the Provider function temporarily with a deterministic accepted-task simulation:

```js
let submitCalls = 0;
let resumeCalls = 0;
generationProvider.generate = async (input) => {
  if (!input.upstreamTaskId) {
    submitCalls += 1;
    await input.onTaskAccepted({ upstreamTaskId: "task_durable_resume", providerStatus: "submitted" });
    const error = new Error("temporary poll disconnect");
    Object.assign(error, { provider: "apimart", upstreamTaskId: "task_durable_resume", failureCategory: "network", recoveryPending: true });
    throw error;
  }
  resumeCalls += 1;
  return { outputs: [{ storageType: "external", fileName: "resumed.png", mimeType: "image/png", url: "https://cdn.example.test/resumed.png" }] };
};
```

Assert the slot first becomes `waiting_recovery`, retains `task_durable_resume`, and then succeeds after `recoverInterruptedJobs()` without incrementing `submitCalls` beyond 1. Add a restart-shaped test by persisting a `polling` slot with `upstreamTaskId` and invoking recovery in a fresh runner cycle.

- [ ] **Step 5: Run async verification and verify RED**

Run: `npm run verify:async-generation`

Expected: FAIL because the runner currently marks the recovery error as terminal failed and does not persist the accepted task before polling.

- [ ] **Step 6: Implement runner recovery scheduling**

Change `runSlot` to:

```js
const existingTaskId = String(slot.upstreamTaskId || "").trim();
if (existingTaskId) await generationService.markSlotPolling(jobId, slotId, { upstreamTaskId: existingTaskId });
else await generationService.markSlotSubmitting(jobId, slotId);

const providerResult = await generationProvider.generate({
  task, assets, prompt: job.prompt, modelConfig: job.modelConfig,
  requestedCount: 1, imageType: job.imageType, slotIndex: slot.index,
  upstreamTaskId: existingTaskId || undefined,
  onTaskAccepted: (taskState) => generationService.markSlotPolling(jobId, slotId, taskState)
});
```

In the catch path:

```js
if (error.recoveryPending && error.upstreamTaskId) {
  const nextRetryAt = new Date(Date.now() + recoveryDelayMs()).toISOString();
  await generationService.markSlotWaitingRecovery(jobId, slotId, error, nextRetryAt);
  scheduleJob(jobId, nextRetryAt);
  return;
}
```

`recoverInterruptedJobs()` must:

- resume `polling` and `waiting_recovery` slots with an `upstreamTaskId`;
- continue `queued` slots;
- fail `submitting` slots without an upstream ID using `SUBMISSION_OUTCOME_UNKNOWN` and never resubmit them automatically;
- retain the existing `saving` interruption behavior.

Use an in-memory timer map keyed by job ID for `nextRetryAt`; clear each timer when it fires or the job becomes terminal. Do not keep duplicate timers.

- [ ] **Step 7: Run state and async verification, then commit Task 3**

Run:

```powershell
npm run verify:generation-state
npm run verify:async-generation
```

Expected: both PASS; async cases prove accepted-task persistence, recovery without resubmission and startup recovery.

```powershell
git add server/services/generationState.js server/services/generationService.js server/services/generationRunner.js server/scripts/verifyGenerationState.js server/scripts/verifyAsyncGeneration.js
git commit -m "feat: persist and recover APIMart generation slots"
```

---

### Task 4: Safe automatic replenishment after definitive upstream failure

**Files:**
- Modify: `server/services/generationService.js`
- Modify: `server/services/generationRunner.js`
- Modify: `server/scripts/verifyAsyncGeneration.js`

**Interfaces:**
- Consumes: `slot.attemptCount`, `error.providerStatus`, `error.failureCategory`.
- Produces: a queued retry of the same slot only when the upstream task has a definitive failed status and `attemptCount < APIMART_SLOT_MAX_ATTEMPTS`.

- [ ] **Step 1: Write failing replenishment tests**

Add this helper and three concrete scenarios to `verifyAsyncGeneration.js`:

```js
async function createProviderScenarioJob(title) {
  const task = await taskService.createTask({ title, workflowType: "single", imageTypes: ["main"] });
  return generationService.createGenerationJob(task.id, {
    requestedCount: 1,
    imageType: "main",
    prompt: { userPrompt: title },
    modelConfig: { provider: "apimart", model: "gemini-contract-image-model" }
  });
}

const originalScenarioGenerate = generationProvider.generate;
try {
  let definitiveSubmissions = 0;
  generationProvider.generate = async (input) => {
    definitiveSubmissions += 1;
    const upstreamTaskId = `task_definitive_${definitiveSubmissions}`;
    await input.onTaskAccepted({ upstreamTaskId, providerStatus: "submitted" });
    if (definitiveSubmissions === 1) {
      const error = new Error("APIMart task failed");
      Object.assign(error, { provider: "apimart", upstreamTaskId, providerStatus: "failed", failureCategory: "upstream" });
      throw error;
    }
    return { outputs: [{ storageType: "external", fileName: "replenished.png", mimeType: "image/png", url: "https://cdn.example.test/replenished.png" }] };
  };
  const definitiveJob = await createProviderScenarioJob("Definitive upstream replenishment");
  generationRunner.enqueueGenerationJob(definitiveJob.job.id);
  const replenished = await waitFor(async () => {
    const detail = await generationService.getGenerationJob(definitiveJob.job.id);
    return detail.job.status === "succeeded" ? detail : null;
  });
  expect(definitiveSubmissions === 2, "A definitive upstream failure should start one bounded replacement attempt");
  expect(replenished.job.slots.length === 1 && replenished.versions.length === 1, "Replenishment must not exceed requestedCount");

  let ambiguousSubmissions = 0;
  let ambiguousPolls = 0;
  generationProvider.generate = async (input) => {
    if (!input.upstreamTaskId) {
      ambiguousSubmissions += 1;
      await input.onTaskAccepted({ upstreamTaskId: "task_ambiguous", providerStatus: "submitted" });
      const error = new Error("temporary poll disconnect");
      Object.assign(error, { provider: "apimart", upstreamTaskId: "task_ambiguous", failureCategory: "network", recoveryPending: true });
      throw error;
    }
    ambiguousPolls += 1;
    return { outputs: [{ storageType: "external", fileName: "recovered.png", mimeType: "image/png", url: "https://cdn.example.test/recovered.png" }] };
  };
  const ambiguousJob = await createProviderScenarioJob("Ambiguous accepted task recovery");
  generationRunner.enqueueGenerationJob(ambiguousJob.job.id);
  await waitFor(async () => {
    const detail = await generationService.getGenerationJob(ambiguousJob.job.id);
    return detail.job.slots[0].status === "waiting_recovery" ? detail : null;
  });
  await generationRunner.recoverInterruptedJobs();
  await waitFor(async () => {
    const detail = await generationService.getGenerationJob(ambiguousJob.job.id);
    return detail.job.status === "succeeded" ? detail : null;
  });
  expect(ambiguousSubmissions === 1 && ambiguousPolls >= 1, "Accepted ambiguous tasks must resume polling without resubmission");

  let authenticationCalls = 0;
  generationProvider.generate = async () => {
    authenticationCalls += 1;
    const error = new Error("invalid API key");
    Object.assign(error, { provider: "apimart", statusCode: 401, failureCategory: "authentication" });
    throw error;
  };
  const authenticationJob = await createProviderScenarioJob("Terminal authentication failure");
  generationRunner.enqueueGenerationJob(authenticationJob.job.id);
  await waitFor(async () => {
    const detail = await generationService.getGenerationJob(authenticationJob.job.id);
    return detail.job.status === "failed" ? detail : null;
  });
  expect(authenticationCalls === 1, "Authentication failures must not be retried or replenished");
} finally {
  generationProvider.generate = originalScenarioGenerate;
}
```

Implement each case using a Provider replacement that records `input.upstreamTaskId` and calls `input.onTaskAccepted`. Assert the job never creates more slots or versions than `requestedCount`.

- [ ] **Step 2: Run async verification and verify RED**

Run: `npm run verify:async-generation`

Expected: FAIL because definitive APIMart task failure currently goes directly to terminal failed.

- [ ] **Step 3: Implement the bounded replenishment decision**

Add this predicate in the runner:

```js
function mayStartNewAttempt(slot, error) {
  const maxAttempts = Math.max(1, Number(process.env.APIMART_SLOT_MAX_ATTEMPTS || 3));
  return error.providerStatus === "failed"
    && ["upstream", "rate_limit"].includes(error.failureCategory)
    && Number(slot.attemptCount || 1) < maxAttempts;
}
```

When true, reset only that slot to `queued`, clear `upstreamTaskId`, increment `attemptCount`, persist `lastErrorMessage`, and enqueue the same job. Otherwise call `failSlot`. Never replenish `network`, `timeout`, `proxy_unavailable`, `authentication`, `validation`, `invalid_response`, `unknown`, or an ambiguous task state after task acceptance.

- [ ] **Step 4: Run async verification and commit Task 4**

Run: `npm run verify:async-generation`

Expected: PASS; definitive failed task is replenished within the limit, accepted ambiguous task is never resubmitted, and authentication is terminal.

```powershell
git add server/services/generationService.js server/services/generationRunner.js server/scripts/verifyAsyncGeneration.js
git commit -m "feat: safely replenish failed APIMart slots"
```

---

### Task 5: Actionable diagnostics and generation UI states

**Files:**
- Modify: `server/services/generationFailureDiagnostics.js`
- Modify: `generationLifecycle.js`
- Modify: `app.js`
- Modify: `server/scripts/verifyAsyncGeneration.js`
- Modify: `server/scripts/verifyGenerationUi.js`

**Interfaces:**
- Produces: `slotStatusCopy(slot) -> string` in `generationLifecycle.js`.
- Produces: `jobProgressCopy(job)` that reports waiting recovery and final missing count truthfully.
- API continues returning sanitized persisted slot fields through `getGenerationJob`.

- [ ] **Step 1: Write failing diagnostic and UI assertions**

Add diagnostics cases for 400/422 validation, 401/402/403 authentication, 429 rate limit, 5xx upstream, timeout, TLS network, and proxy unavailable. Add UI assertions:

```js
expect(
  lifecycle.slotStatusCopy({ status: "waiting_recovery", upstreamTaskId: "task_1" }).includes("不会重复提交"),
  "Recovery copy should reassure the user about duplicate billing"
);
expect(
  lifecycle.slotStatusCopy({ status: "failed", failureCategory: "proxy_unavailable" }).includes("代理未启动"),
  "Proxy failures should be actionable"
);
expect(
  lifecycle.jobProgressCopy({ requestedCount: 6, completedCount: 2, failedCount: 4, terminalCount: 6 }).includes("仍缺少 4 张"),
  "Terminal partial failure should state the missing count"
);
```

- [ ] **Step 2: Run UI and async verification and verify RED**

Run:

```powershell
npm run verify:generation-ui
npm run verify:async-generation
```

Expected: FAIL because `slotStatusCopy` and the new failure categories/copy do not exist.

- [ ] **Step 3: Implement sanitized categories and copy**

Extend `failureCategory()` to map 402 and 422 and transport message patterns. Keep `redactMessage` as the only persisted error-message boundary. Implement `slotStatusCopy` with exact public messages:

```js
const COPY = {
  queued: "等待生成",
  submitting: "正在向 APIMart 提交图片",
  polling: "任务已提交，正在等待 APIMart 生成结果",
  waiting_recovery: "APIMart 任务已提交，网络暂时中断，正在恢复查询；不会重复提交",
  saving: "正在保存图片",
  succeeded: "已完成"
};
```

For `failed/proxy_unavailable`, return `本地网络代理未启动，请启动代理后重试；本次未向 APIMart 提交任务`. For other failed slots, return the sanitized `lastErrorMessage || errorMessage || "生成失败"`.

Use `GenerationLifecycle.slotStatusCopy(slot)` in `renderSuiteJob`. Keep generated previews clickable as soon as their individual slots succeed.

- [ ] **Step 4: Run UI and async verification and commit Task 5**

Run:

```powershell
npm run verify:generation-ui
npm run verify:async-generation
```

Expected: PASS with truthful recovery, proxy and missing-count copy.

```powershell
git add server/services/generationFailureDiagnostics.js generationLifecycle.js app.js server/scripts/verifyAsyncGeneration.js server/scripts/verifyGenerationUi.js
git commit -m "feat: explain APIMart recovery states in generation UI"
```

---

### Task 6: Configuration, documentation, and complete offline verification

**Files:**
- Modify: `.env.example`
- Modify: `README.md`
- Modify: `server/config/validateRuntimeConfig.js`
- Modify: `server/scripts/verifyRuntimeConfig.js`
- Modify: `server/scripts/verifyProviderContracts.js`
- Modify: `server/scripts/verifyPostgresStorage.js`

**Interfaces:**
- Documents: `GENERATION_CONCURRENCY=2`, `APIMART_SUBMIT_MAX_ATTEMPTS=3`, `APIMART_POLL_ERROR_RETRIES=5`, `APIMART_TASK_RECOVERY_WINDOW_MS=1800000`, `APIMART_SLOT_MAX_ATTEMPTS=3`.
- Validates: each configured value is a positive integer and recovery window is at least 60000 ms.

- [ ] **Step 1: Write failing runtime configuration assertions**

Add cases:

```js
expect(validateRuntimeConfig({ ...validApimartEnv, APIMART_SUBMIT_MAX_ATTEMPTS: "0" }).errors.some((item) => item.includes("APIMART_SUBMIT_MAX_ATTEMPTS")), "Submit attempts must be positive");
expect(validateRuntimeConfig({ ...validApimartEnv, APIMART_POLL_ERROR_RETRIES: "abc" }).errors.some((item) => item.includes("APIMART_POLL_ERROR_RETRIES")), "Poll retry count must be numeric");
expect(validateRuntimeConfig({ ...validApimartEnv, APIMART_TASK_RECOVERY_WINDOW_MS: "30000" }).errors.some((item) => item.includes("APIMART_TASK_RECOVERY_WINDOW_MS")), "Recovery window must be at least one minute");
```

- [ ] **Step 2: Run runtime verification and verify RED**

Run: `npm run verify:config`

Expected: FAIL because retry settings are not validated.

- [ ] **Step 3: Implement validation and documentation**

Add a helper:

```js
function positiveInteger(env, key, fallback, minimum = 1) {
  const raw = env[key] ?? String(fallback);
  const value = Number(raw);
  return Number.isInteger(value) && value >= minimum
    ? null
    : `${key} must be an integer greater than or equal to ${minimum}`;
}
```

Validate all five settings when `AI_PROVIDER=apimart`, using minimum `60000` for `APIMART_TASK_RECOVERY_WINDOW_MS`. Add the exact defaults to `.env.example`. Update README with:

- one image per slot and default concurrency two;
- local proxy preflight behavior;
- safe submission retry versus accepted-task recovery;
- explicit warning that accepted unknown-state tasks are never automatically resubmitted;
- explanation that native `fetch` has project-owned retry logic, not SDK retry behavior.

- [ ] **Step 4: Run all offline gates**

Run:

```powershell
npm run verify
npm run verify:postgres
```

Expected: all scripts PASS; PostgreSQL verification reports `{ "ok": true }`. No live APIMart request and no external billing occur.

- [ ] **Step 5: Inspect the final diff and commit Task 6**

Run:

```powershell
git diff --check
git status --short
```

Expected: only planned source, test and documentation files are modified; `1.json`, `.env`, runtime databases and generated uploads are not staged.

```powershell
git add .env.example README.md server/config/validateRuntimeConfig.js server/scripts/verifyRuntimeConfig.js server/scripts/verifyProviderContracts.js server/scripts/verifyPostgresStorage.js
git commit -m "docs: configure resilient APIMart generation"
```

---

### Task 7: Optional one-image live APIMart smoke test

**Files:**
- No committed source changes expected.
- Temporary artifacts: isolated directory under the operating-system temp folder.

**Interfaces:**
- Consumes: the configured APIMart credentials and proxy.
- Produces: one sanitized report containing provider, model, elapsed time, result count, storage type and failure category.

- [ ] **Step 1: Obtain explicit approval for a potentially billable request**

Ask the user to authorize exactly one image and one Provider request. Do not continue without approval.

- [ ] **Step 2: Verify proxy readiness without billing**

Run the local proxy preflight used by the application. Expected: port listening. If it fails, report `proxy_unavailable` and stop without calling APIMart.

- [ ] **Step 3: Run the isolated smoke test**

Run: `npm run smoke:provider-live`

Expected: one output, Provider `apimart`, configured model, and no raw key/header/base64 content in output. If a transient error occurs after task acceptance, verify the slot retains `upstreamTaskId` and enters recovery rather than creating a second task.

- [ ] **Step 4: Re-run offline verification and report**

Run:

```powershell
npm run verify
npm run verify:postgres
git status --short
```

Expected: all offline gates PASS and no smoke-test artifact is staged or committed.
