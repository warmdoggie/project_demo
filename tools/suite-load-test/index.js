const fs = require("node:fs");
const path = require("node:path");

const TERMINAL_JOB_STATUSES = new Set([
  "succeeded",
  "manual_review_required",
  "failed",
  "cancelled",
  "partial_failed",
  "partial_cancelled"
]);
const LAUNCH_RECONCILIATION_TIMEOUT_MS = 300000;

function positiveNumber(value, field) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) throw new Error(`${field} must be a positive number`);
  return number;
}

function positiveInteger(value, field) {
  const number = positiveNumber(value, field);
  if (!Number.isInteger(number)) throw new Error(`${field} must be a positive integer`);
  return number;
}

function validateConfig(input = {}) {
  let baseUrl;
  try {
    baseUrl = new URL(String(input.baseUrl || ""));
  } catch {
    throw new Error("baseUrl must be a valid URL");
  }
  if (baseUrl.protocol !== "https:" && baseUrl.hostname !== "localhost" && baseUrl.hostname !== "127.0.0.1") {
    throw new Error("baseUrl must use HTTPS unless it targets localhost");
  }
  if (baseUrl.username || baseUrl.password || baseUrl.search || baseUrl.hash || !["", "/"].includes(baseUrl.pathname)) {
    throw new Error("baseUrl must not contain credentials, query parameters, or fragments and must target the origin root");
  }
  const planIds = [...new Set((input.planIds || []).map((value) => String(value).trim()).filter(Boolean))];
  if (!planIds.length) throw new Error("planIds must contain at least one confirmed suite plan ID");
  const concurrency = positiveInteger(input.concurrency ?? 1, "concurrency");
  if (concurrency > 2) throw new Error("concurrency must not exceed the production safety cap of 2");
  if (concurrency > planIds.length) {
    throw new Error("concurrency cannot exceed the number of planIds");
  }
  const durationMinutes = positiveNumber(input.durationMinutes ?? 300, "durationMinutes");
  const drainMinutes = positiveNumber(input.drainMinutes ?? 30, "drainMinutes");
  const pollIntervalMs = positiveInteger(input.pollIntervalMs ?? 5000, "pollIntervalMs");
  const maxSuiteStarts = positiveInteger(input.maxSuiteStarts, "maxSuiteStarts");
  const maxConsecutiveLaunchFailures = positiveInteger(
    input.maxConsecutiveLaunchFailures ?? 3,
    "maxConsecutiveLaunchFailures"
  );
  const modelConfig = input.modelConfig && typeof input.modelConfig === "object"
    ? { ...input.modelConfig }
    : null;
  if (!modelConfig?.provider || !modelConfig?.model) {
    throw new Error("modelConfig.provider and modelConfig.model are required");
  }
  return {
    baseUrl: baseUrl.toString().replace(/\/$/, ""),
    concurrency,
    drainMinutes,
    durationMinutes,
    executionConfirmed: input.executionConfirmed === true,
    includePromptGeneration: input.includePromptGeneration === true,
    maxSuiteStarts,
    maxConsecutiveLaunchFailures,
    modelConfig,
    planIds,
    pollIntervalMs
  };
}

function prepareOutputDirectory(directory) {
  const absolute = path.resolve(String(directory || ""));
  fs.mkdirSync(absolute, { recursive: true });
  const probe = path.join(absolute, `.frame-suite-load-write-check-${process.pid}-${Date.now()}`);
  try {
    fs.writeFileSync(probe, "write-check\n", { flag: "wx" });
  } finally {
    if (fs.existsSync(probe)) fs.rmSync(probe);
  }
  return absolute;
}

class FrameApiClient {
  constructor(baseUrl, options = {}) {
    this.baseUrl = String(baseUrl || "").replace(/\/$/, "");
    this.fetch = options.fetch || global.fetch;
    this.requestTimeoutMs = positiveInteger(options.requestTimeoutMs ?? 30000, "requestTimeoutMs");
    this.promptOperationTimeoutMs = positiveInteger(options.promptOperationTimeoutMs ?? 900000, "promptOperationTimeoutMs");
    this.suiteLaunchTimeoutMs = positiveInteger(options.suiteLaunchTimeoutMs ?? 120000, "suiteLaunchTimeoutMs");
    this.cookie = "";
    if (!this.baseUrl || typeof this.fetch !== "function") {
      throw new Error("FrameApiClient requires a base URL and fetch implementation");
    }
  }

  async performFetch(url, options, timeoutMs = this.requestTimeoutMs, timeoutCapMs = this.requestTimeoutMs) {
    try {
      return await this.fetch(url, {
        ...options,
        signal: AbortSignal.timeout(Math.max(1, Math.min(timeoutCapMs, timeoutMs)))
      });
    } catch (error) {
      if (error?.name === "TimeoutError" || error?.name === "AbortError") {
        const timeoutError = new Error("FRAME API request timed out");
        timeoutError.code = "FRAME_REQUEST_TIMEOUT";
        throw timeoutError;
      }
      throw error;
    }
  }

  async request(path, options = {}) {
    const method = options.method || "GET";
    const headers = { Accept: "application/json", ...(options.headers || {}) };
    if (this.cookie) headers.Cookie = this.cookie;
    let body;
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(options.body);
    }
    const response = await this.performFetch(
      `${this.baseUrl}${path}`,
      { method, headers, body },
      Number(options.timeoutMs) || this.requestTimeoutMs,
      Number(options.timeoutCapMs) || this.requestTimeoutMs
    );
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(`${method} ${path} failed with HTTP ${response.status}`);
      error.code = String(payload?.error?.code || "HTTP_ERROR");
      error.status = response.status;
      throw error;
    }
    return payload?.data ?? payload;
  }

  async login(email, password) {
    const response = await this.performFetch(`${this.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ email, password })
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(`Login failed with HTTP ${response.status}`);
      error.code = String(payload?.error?.code || "LOGIN_FAILED");
      error.status = response.status;
      throw error;
    }
    const setCookies = typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [response.headers.get("set-cookie")].filter(Boolean);
    this.cookie = setCookies.map((value) => String(value).split(";", 1)[0]).join("; ");
    if (!this.cookie) throw new Error("Login response did not establish a session cookie");
    return payload?.data ?? payload;
  }

  getPlan(planId) {
    return this.request(`/api/prompt-optimizations/${encodeURIComponent(planId)}`);
  }

  promptRequest(path, options = {}) {
    return this.request(path, {
      ...options,
      timeoutMs: this.promptOperationTimeoutMs,
      timeoutCapMs: this.promptOperationTimeoutMs
    });
  }

  createPromptPlan(input) {
    return this.promptRequest("/api/prompt-optimizations", { method: "POST", body: input });
  }

  analyzePromptPlan(planId) {
    return this.promptRequest(`/api/prompt-optimizations/${encodeURIComponent(planId)}/analyze`, {
      method: "POST",
      body: {}
    });
  }

  reviewPromptPlan(planId, input) {
    return this.promptRequest(`/api/prompt-optimizations/${encodeURIComponent(planId)}/review`, {
      method: "PATCH",
      body: input
    });
  }

  generatePromptItems(planId) {
    return this.promptRequest(`/api/prompt-optimizations/${encodeURIComponent(planId)}/generate`, {
      method: "POST",
      body: {}
    });
  }

  confirmPromptPlan(planId) {
    return this.promptRequest(`/api/prompt-optimizations/${encodeURIComponent(planId)}/confirm`, {
      method: "POST",
      body: {}
    });
  }

  startSuite(planId, input) {
    return this.request(`/api/prompt-optimizations/${encodeURIComponent(planId)}/generate-suite`, {
      method: "POST",
      body: input,
      timeoutMs: this.suiteLaunchTimeoutMs,
      timeoutCapMs: this.suiteLaunchTimeoutMs
    });
  }

  getJob(jobId, options = {}) {
    return this.request(`/api/generation-jobs/${encodeURIComponent(jobId)}`, options);
  }

  getTask(taskId, options = {}) {
    return this.request(`/api/tasks/${encodeURIComponent(taskId)}`, options);
  }

  async getErrorEvents(filters = {}) {
    const query = new URLSearchParams();
    Object.entries(filters).forEach(([key, value]) => {
      if (value !== undefined && value !== null && String(value).trim()) {
        query.set(key, String(value));
      }
    });
    const result = await this.request(`/api/error-events?${query.toString()}`);
    return Array.isArray(result?.errorEvents) ? result.errorEvents : [];
  }
}

function assertExecutionAuthorized({ execute, allowPaidTraffic, executionConfirmed }) {
  if (!execute) return;
  if (!allowPaidTraffic) {
    throw new Error("Paid execution requires FRAME_LOAD_TEST_ALLOW_PAID=true");
  }
  if (!executionConfirmed) {
    throw new Error("Paid execution requires executionConfirmed=true in the reviewed config");
  }
}

function slotIdsForPlan(detail, planId) {
  if (detail?.plan?.status !== "confirmed") {
    throw new Error(`Plan ${planId} must be confirmed before load testing`);
  }
  const items = Array.isArray(detail.items) ? detail.items : [];
  const slotIds = items.map((item) => String(item.slotInstanceId || item.slotId || "").trim()).filter(Boolean);
  if (items.length !== 6 || slotIds.length !== 6 || new Set(slotIds).size !== 6) {
    throw new Error(`Plan ${planId} must expose exactly six distinct suite slots`);
  }
  return slotIds;
}

function sourcePlanInput(detail, planId) {
  const plan = detail?.plan;
  slotIdsForPlan(detail, planId);
  const identityAssetIds = (plan.productIdentityIr?.referenceAssets || [])
    .map((entry) => String(entry?.assetId || "").trim())
    .filter(Boolean);
  const sourceAssetIds = identityAssetIds.length
    ? identityAssetIds
    : (plan.factsSnapshot?.sourceAssetIds || []).map((value) => String(value).trim()).filter(Boolean);
  const identityPipeline = plan.pipelineVersion === "identity_creative_v1";
  return {
    taskId: plan.taskId,
    pipelineVersion: plan.pipelineVersion,
    creativeInputMode: plan.creativeInputMode,
    ...(identityPipeline ? {} : { productFacts: plan.factsSnapshot }),
    suiteSlots: plan.suiteSlots,
    selectedSlotIds: plan.selectedSlotIds,
    styleReferenceAssetIds: plan.styleReferenceAssetIds || [],
    visualStyle: identityPipeline ? "" : plan.visualStyle,
    productIdentityAssetIds: sourceAssetIds,
    creativeReferenceAssetIds: plan.styleReferenceAssetIds || [],
    userDirection: plan.userDirection || "",
    category: plan.brief?.category,
    appearanceText: plan.brief?.appearanceText,
    preserve: plan.brief?.preserve,
    forbid: plan.brief?.forbid
  };
}

function reviewInputFromSource(sourcePlan, analyzedPlan) {
  const sourceClaims = new Map((sourcePlan.claimRegistry || []).map((claim) => [claim.value, claim]));
  const verifiedClaimIds = [];
  const approvedCopies = [];
  for (const claim of analyzedPlan.claimRegistry || []) {
    const source = sourceClaims.get(claim.value);
    if (!source || !["verified", "approved"].includes(source.status)) continue;
    verifiedClaimIds.push(claim.claimId);
    for (const copy of source.copyCandidates || []) {
      if (copy.status === "approved") {
        approvedCopies.push({ claimId: claim.claimId, copyId: copy.copyId, text: copy.text });
      }
    }
  }
  return {
    verifiedClaimIds,
    approvedCopies,
    ...(sourcePlan.reviewedObservations ? { reviewedObservations: sourcePlan.reviewedObservations } : {})
  };
}

function promptStageError(error, stage) {
  error.promptStage = stage;
  return error;
}

async function prepareFreshPromptPlan(api, sourceDetail, sourcePlanId, now) {
  const startedAt = now();
  let stage = "create";
  try {
    const created = await api.createPromptPlan(sourcePlanInput(sourceDetail, sourcePlanId));
    let currentPlan = created?.plan;
    if (!currentPlan?.id) throw Object.assign(new Error("Prompt plan creation returned no plan id"), { code: "PROMPT_PLAN_RESPONSE_INVALID" });
    if (currentPlan.status === "draft") {
      stage = "analyze";
      currentPlan = (await api.analyzePromptPlan(currentPlan.id))?.plan;
    }
    if (currentPlan?.status !== "analyzed") {
      throw Object.assign(new Error("Prompt analysis did not reach analyzed status"), { code: "PROMPT_ANALYSIS_RESPONSE_INVALID" });
    }
    stage = "review";
    currentPlan = (await api.reviewPromptPlan(
      currentPlan.id,
      reviewInputFromSource(sourceDetail.plan, currentPlan)
    ))?.plan;
    if (currentPlan?.status !== "reviewed") {
      throw Object.assign(new Error("Prompt review did not reach reviewed status"), { code: "PROMPT_REVIEW_RESPONSE_INVALID" });
    }
    stage = "generate_prompts";
    const generated = await api.generatePromptItems(currentPlan.id);
    const slotIds = (generated?.items || [])
      .map((item) => String(item?.slotInstanceId || item?.slotId || "").trim())
      .filter(Boolean);
    if (generated?.plan?.status !== "planned" || slotIds.length !== 6 || new Set(slotIds).size !== 6) {
      throw Object.assign(new Error("Prompt generation did not return six planned items"), { code: "PROMPT_GENERATION_RESPONSE_INVALID" });
    }
    stage = "confirm";
    const confirmed = await api.confirmPromptPlan(generated.plan.id);
    if (confirmed?.plan?.status !== "confirmed") {
      throw Object.assign(new Error("Prompt confirmation did not reach confirmed status"), { code: "PROMPT_CONFIRM_RESPONSE_INVALID" });
    }
    return {
      planId: generated.plan.id,
      slotIds,
      prompt: {
        status: "succeeded",
        planId: generated.plan.id,
        durationMs: Math.max(0, now() - startedAt)
      }
    };
  } catch (error) {
    error.promptStartedAt = startedAt;
    throw promptStageError(error, stage);
  }
}

function jobFromEntry(entry) {
  return entry?.job || entry;
}

function validateLaunchEntries(entries, expectedSlotIds, sequence) {
  const jobIds = entries.map((entry) => String(jobFromEntry(entry)?.id || "").trim());
  const slotIds = entries.map((entry) => String(entry?.slotInstanceId || "").trim());
  const expected = [...expectedSlotIds].sort();
  const valid = entries.length === 6
    && jobIds.every(Boolean)
    && new Set(jobIds).size === 6
    && slotIds.every(Boolean)
    && new Set(slotIds).size === 6
    && JSON.stringify([...slotIds].sort()) === JSON.stringify(expected);
  if (valid) return;
  const error = new Error(`Suite launch ${sequence} returned invalid job or slot identities`);
  error.code = "SUITE_LAUNCH_RESPONSE_INVALID";
  throw error;
}

async function captureSuiteLaunchBaseline(api, planId, expectedSlotIds) {
  if (typeof api.getTask !== "function") return null;
  try {
    const detail = await api.getPlan(planId);
    const taskId = String(detail?.plan?.taskId || "").trim();
    const itemBySlotId = new Map((Array.isArray(detail?.items) ? detail.items : []).map((item) => [
      String(item?.slotInstanceId || item?.slotId || "").trim(),
      String(item?.id || "").trim()
    ]));
    const itemIds = expectedSlotIds.map((slotInstanceId) => itemBySlotId.get(slotInstanceId));
    if (!taskId || itemIds.some((itemId) => !itemId)) return null;
    const taskDetail = await api.getTask(taskId);
    return {
      taskId,
      itemIds,
      jobIds: new Set((Array.isArray(taskDetail?.jobs) ? taskDetail.jobs : [])
        .map((job) => String(job?.id || "").trim())
        .filter(Boolean))
    };
  } catch {
    return null;
  }
}

async function reconcileSuiteLaunch(api, planId, expectedSlotIds, baseline, { deadlineMs, now, pollIntervalMs, sleep }) {
  if (!baseline || typeof api.getTask !== "function") return null;
  const reconciliationDeadlineMs = Math.min(deadlineMs, now() + LAUNCH_RECONCILIATION_TIMEOUT_MS);
  while (now() < reconciliationDeadlineMs) {
    try {
      const detail = await api.getPlan(planId);
      const taskId = String(detail?.plan?.taskId || "").trim();
      const items = Array.isArray(detail?.items) ? detail.items : [];
      const itemBySlotId = new Map(items.map((item) => [
        String(item?.slotInstanceId || item?.slotId || "").trim(),
        String(item?.id || "").trim()
      ]));
      const expectedItems = expectedSlotIds.map((slotInstanceId) => ({
        slotInstanceId,
        itemId: itemBySlotId.get(slotInstanceId)
      }));
      const sameBaseline = taskId === baseline.taskId
        && expectedItems.every((item, index) => item.itemId === baseline.itemIds[index]);
      if (sameBaseline) {
        const taskDetail = await api.getTask(taskId, { timeoutMs: Math.max(1, reconciliationDeadlineMs - now()) });
        const jobs = Array.isArray(taskDetail?.jobs) ? taskDetail.jobs : [];
        const entries = expectedItems.map(({ itemId, slotInstanceId }) => {
          const matches = jobs
            .filter((job) => String(job?.promptOptimizationItemId || "") === itemId
              && job?.id
              && !baseline.jobIds.has(String(job.id)))
            .sort((left, right) => String(right.createdAt || "").localeCompare(String(left.createdAt || "")));
          return matches.length === 1 ? { slotInstanceId, job: matches[0] } : null;
        });
        if (entries.every(Boolean)) return entries;
      }
    } catch {
      // Read-only reconciliation tolerates transient GET failures until its deadline.
    }
    if (now() < reconciliationDeadlineMs) await sleep(pollIntervalMs);
  }
  return null;
}

function projectJob(job = {}) {
  return {
    id: job.id,
    status: job.status,
    slots: (Array.isArray(job.slots) ? job.slots : []).map((slot) => ({
      id: slot.id,
      index: slot.index,
      status: slot.status,
      attemptCount: slot.attemptCount,
      failureCategory: slot.failureCategory,
      errorCode: slot.errorCode,
      statusCode: slot.statusCode,
      providerStatus: slot.providerStatus,
      startedAt: slot.startedAt,
      completedAt: slot.completedAt
    }))
  };
}

async function pollSuiteJobs(api, entries, { deadlineMs, now, pollIntervalMs, sleep }) {
  const pending = new Set(entries.map((entry) => jobFromEntry(entry)?.id).filter(Boolean));
  const completed = new Map();
  const pollErrors = {};
  while (pending.size && now() < deadlineMs) {
    for (const jobId of [...pending]) {
      try {
        const detail = await api.getJob(jobId, { timeoutMs: Math.max(1, deadlineMs - now()) });
        const job = detail?.job || detail;
        if (TERMINAL_JOB_STATUSES.has(job?.status)) {
          completed.set(jobId, projectJob(job));
          pending.delete(jobId);
        }
      } catch (error) {
        const code = String(error?.code || "POLL_REQUEST_FAILED");
        pollErrors[code] = (pollErrors[code] || 0) + 1;
      }
    }
    if (pending.size) await sleep(pollIntervalMs);
  }
  return {
    jobs: entries.map((entry) => ({
      ...(completed.get(jobFromEntry(entry)?.id) || {
        id: jobFromEntry(entry)?.id,
        status: "unfinished",
        slots: []
      }),
      slotInstanceId: entry.slotInstanceId
    })),
    unfinishedJobIds: [...pending],
    pollErrors
  };
}

function suiteRecord({ planId, sourcePlanId, prompt, sequence, submittedAt, completedAt, jobs, unfinishedJobIds, pollErrors = {} }) {
  const allSucceeded = jobs.length === 6 && jobs.every((job) => (
    job.status === "succeeded"
    && job.slots.length === 1
    && job.slots[0].status === "succeeded"
  ));
  const terminal = unfinishedJobIds.length === 0 && jobs.length === 6;
  return {
    sequence,
    suiteAttempted: true,
    planId,
    ...(sourcePlanId ? { sourcePlanId } : {}),
    ...(prompt ? { prompt } : {}),
    submittedAt: new Date(submittedAt).toISOString(),
    completedAt: new Date(completedAt).toISOString(),
    durationMs: Math.max(0, completedAt - submittedAt),
    status: !terminal ? "unfinished" : allSucceeded ? "succeeded" : "failed",
    jobs,
    unfinishedJobIds,
    pollErrors
  };
}

function summarize(records, maxActiveSuitesObserved) {
  const suiteRecords = records.filter((record) => record.suiteAttempted !== false);
  const terminal = suiteRecords.filter((record) => record.status !== "unfinished");
  const succeeded = terminal.filter((record) => record.status === "succeeded");
  const slots = suiteRecords.flatMap((record) => (record.jobs || []).flatMap((job) => {
    if (!TERMINAL_JOB_STATUSES.has(job.status)) return [];
    return [Array.isArray(job.slots) && job.slots.length === 1
      ? job.slots[0]
      : { status: "invalid_cardinality", failureCategory: "invalid_slot_cardinality" }];
  }));
  const failureCategories = {};
  for (const slot of slots) {
    if (!slot.failureCategory) continue;
    failureCategories[slot.failureCategory] = (failureCategories[slot.failureCategory] || 0) + 1;
  }
  const slotsSucceeded = slots.filter((slot) => slot.status === "succeeded").length;
  const slotsFailed = slots.filter((slot) => slot.status !== "succeeded").length;
  const promptPlans = records.map((record) => record.prompt).filter(Boolean);
  const promptPlansTerminal = promptPlans.filter((prompt) => prompt.status !== "unfinished");
  const promptPlansSucceeded = promptPlansTerminal.filter((prompt) => prompt.status === "succeeded").length;
  const promptFailureStages = {};
  for (const prompt of promptPlans) {
    if (!prompt.failedStage) continue;
    promptFailureStages[prompt.failedStage] = (promptFailureStages[prompt.failedStage] || 0) + 1;
  }
  return {
    workflowAttempts: records.length,
    promptPlansAttempted: promptPlans.length,
    promptPlansTerminal: promptPlansTerminal.length,
    promptPlansSucceeded,
    promptPlansFailed: promptPlansTerminal.length - promptPlansSucceeded,
    promptPlansUnfinished: promptPlans.length - promptPlansTerminal.length,
    promptPlanSuccessRate: promptPlansTerminal.length ? promptPlansSucceeded / promptPlansTerminal.length : 0,
    promptFailureStages,
    suitesStarted: suiteRecords.length,
    suitesTerminal: terminal.length,
    suitesSucceeded: succeeded.length,
    suitesFailed: terminal.length - succeeded.length,
    suitesUnfinished: suiteRecords.length - terminal.length,
    suiteSuccessRate: suiteRecords.length ? succeeded.length / suiteRecords.length : 0,
    suiteTerminalSuccessRate: terminal.length ? succeeded.length / terminal.length : 0,
    slotsTerminal: slots.length,
    slotsSucceeded,
    slotsFailed,
    slotSuccessRate: slots.length ? slotsSucceeded / slots.length : 0,
    failureCategories,
    maxActiveSuitesObserved
  };
}

async function runSuiteLoadTest(inputConfig, dependencies = {}) {
  const config = validateConfig(inputConfig);
  const api = dependencies.api;
  if (!api) throw new Error("api dependency is required");
  const now = dependencies.now || Date.now;
  const sleep = dependencies.sleep || ((delayMs) => new Promise((resolve) => setTimeout(resolve, delayMs)));
  const startedAtMs = now();
  const submitDeadlineMs = startedAtMs + config.durationMinutes * 60 * 1000;
  const drainDeadlineMs = submitDeadlineMs + config.drainMinutes * 60 * 1000;
  const plans = new Map();
  for (const planId of config.planIds) {
    const detail = await api.getPlan(planId);
    slotIdsForPlan(detail, planId);
    plans.set(planId, detail);
  }

  const onEvent = dependencies.onEvent || (() => undefined);
  const state = {
    nextSequence: 1,
    activeSuites: 0,
    consecutiveLaunchFailures: 0,
    launchesInFlight: 0,
    launchReconciliationsInFlight: 0,
    launchWaiters: [],
    maxActiveSuitesObserved: 0,
    stopReason: ""
  };
  const records = [];
  const availablePlanIds = [...config.planIds];
  function reserveLaunch() {
    if (state.stopReason || state.nextSequence > config.maxSuiteStarts || now() >= submitDeadlineMs) return null;
    if (state.launchReconciliationsInFlight > 0) return { waitForLaunch: true };
    if (state.consecutiveLaunchFailures > 0
      && state.consecutiveLaunchFailures + state.launchesInFlight >= config.maxConsecutiveLaunchFailures) {
      return { waitForLaunch: true };
    }
    const sequence = state.nextSequence;
    const planId = availablePlanIds.shift();
    if (!planId) return null;
    state.nextSequence += 1;
    state.activeSuites += 1;
    state.maxActiveSuitesObserved = Math.max(state.maxActiveSuitesObserved, state.activeSuites);
    return { sequence, planId };
  }

  function waitForLaunchSettlement() {
    if (state.launchesInFlight === 0 && state.launchReconciliationsInFlight === 0) return Promise.resolve();
    return new Promise((resolve) => state.launchWaiters.push(resolve));
  }

  function notifyLaunchSettled() {
    state.launchWaiters.splice(0).forEach((resolve) => resolve());
  }

  async function lane() {
    while (true) {
      const reservation = reserveLaunch();
      if (!reservation) return;
      if (reservation.waitForLaunch) {
        await waitForLaunchSettlement();
        continue;
      }
      const { sequence, planId: sourcePlanId } = reservation;
      const submittedAt = now();
      onEvent({ type: "suite_started", sequence, planId: sourcePlanId, submittedAt: new Date(submittedAt).toISOString() });
      let planId = sourcePlanId;
      let expectedSlotIds = slotIdsForPlan(plans.get(sourcePlanId), sourcePlanId);
      let prompt;
      if (config.includePromptGeneration) {
        try {
          const prepared = await prepareFreshPromptPlan(api, plans.get(sourcePlanId), sourcePlanId, now);
          planId = prepared.planId;
          expectedSlotIds = prepared.slotIds;
          prompt = prepared.prompt;
        } catch (error) {
          const statusCode = Number(error?.status || error?.statusCode);
          const definitelyRejected = statusCode >= 400 && statusCode < 500;
          prompt = {
            status: definitelyRejected ? "failed" : "unfinished",
            failedStage: String(error?.promptStage || "unknown"),
            durationMs: Math.max(0, now() - Number(error?.promptStartedAt || submittedAt)),
            error: {
              code: String(error?.code || "PROMPT_WORKFLOW_FAILED"),
              status: statusCode || undefined,
              outcome: definitelyRejected ? "rejected" : "ambiguous"
            }
          };
          const record = {
            sequence,
            suiteAttempted: false,
            planId,
            sourcePlanId,
            prompt,
            submittedAt: new Date(submittedAt).toISOString(),
            completedAt: new Date(now()).toISOString(),
            durationMs: Math.max(0, now() - submittedAt),
            status: definitelyRejected ? "failed" : "unfinished",
            jobs: [],
            unfinishedJobIds: []
          };
          records.push(record);
          if (definitelyRejected) {
            state.consecutiveLaunchFailures += 1;
            if (state.consecutiveLaunchFailures >= config.maxConsecutiveLaunchFailures) {
              state.stopReason = "consecutive_prompt_failures";
            }
          } else {
            state.stopReason = "ambiguous_prompt_outcome";
          }
          onEvent({ type: "suite_completed", sequence, planId, status: record.status });
          state.activeSuites -= 1;
          availablePlanIds.push(sourcePlanId);
          continue;
        }
      }
      let entries;
      let launchBaseline;
      try {
        let started;
        launchBaseline = await captureSuiteLaunchBaseline(api, planId, expectedSlotIds);
        state.launchesInFlight += 1;
        try {
          started = await api.startSuite(planId, {
            modelConfig: config.modelConfig,
            regenerateSlotIds: config.includePromptGeneration ? [] : expectedSlotIds
          });
        } finally {
          state.launchesInFlight -= 1;
          notifyLaunchSettled();
        }
        entries = Array.isArray(started?.jobs) ? started.jobs : [];
        validateLaunchEntries(entries, expectedSlotIds, sequence);
        state.consecutiveLaunchFailures = 0;
      } catch (error) {
        const statusCode = Number(error?.status || error?.statusCode);
        const definitelyRejected = statusCode >= 400 && statusCode < 500;
        if (!definitelyRejected) {
          state.launchReconciliationsInFlight += 1;
          try {
            entries = await reconcileSuiteLaunch(api, planId, expectedSlotIds, launchBaseline, {
              deadlineMs: drainDeadlineMs,
              now,
              pollIntervalMs: config.pollIntervalMs,
              sleep
            });
          } finally {
            state.launchReconciliationsInFlight -= 1;
            notifyLaunchSettled();
          }
          if (entries) {
            validateLaunchEntries(entries, expectedSlotIds, sequence);
            state.consecutiveLaunchFailures = 0;
            onEvent({ type: "suite_launch_reconciled", sequence, planId });
          }
        }
        if (!entries) {
          const record = {
            sequence,
            suiteAttempted: true,
            planId,
            ...(sourcePlanId !== planId ? { sourcePlanId } : {}),
            ...(prompt ? { prompt } : {}),
            submittedAt: new Date(submittedAt).toISOString(),
            completedAt: new Date(now()).toISOString(),
            durationMs: Math.max(0, now() - submittedAt),
            status: definitelyRejected ? "failed" : "unfinished",
            jobs: [],
            unfinishedJobIds: [],
            launchError: {
              code: String(error?.code || "SUITE_LAUNCH_FAILED"),
              status: statusCode || undefined,
              outcome: definitelyRejected ? "rejected" : "ambiguous"
            }
          };
          records.push(record);
          if (definitelyRejected) {
            state.consecutiveLaunchFailures += 1;
            if (state.consecutiveLaunchFailures >= config.maxConsecutiveLaunchFailures) {
              state.stopReason = "consecutive_launch_failures";
            }
          } else {
            state.stopReason = "ambiguous_launch_outcome";
          }
          onEvent({ type: "suite_completed", sequence, planId, status: record.status });
          state.activeSuites -= 1;
          availablePlanIds.push(sourcePlanId);
          continue;
        }
      }

      const polled = await pollSuiteJobs(api, entries, {
        deadlineMs: drainDeadlineMs,
        now,
        pollIntervalMs: config.pollIntervalMs,
        sleep
      });
      const record = suiteRecord({
        planId,
        sourcePlanId: sourcePlanId !== planId ? sourcePlanId : undefined,
        prompt,
        sequence,
        submittedAt,
        completedAt: now(),
        ...polled
      });
      records.push(record);
      onEvent({ type: "suite_completed", sequence, planId, status: record.status });
      state.activeSuites -= 1;
      availablePlanIds.push(sourcePlanId);
    }
  }

  await Promise.all(Array.from({ length: config.concurrency }, lane));
  records.sort((left, right) => left.sequence - right.sequence);
  const finishedAtMs = now();
  const report = {
    run: {
      baseUrl: config.baseUrl,
      concurrency: config.concurrency,
      durationMinutes: config.durationMinutes,
      drainMinutes: config.drainMinutes,
      maxSuiteStarts: config.maxSuiteStarts,
      includePromptGeneration: config.includePromptGeneration,
      startedAt: new Date(startedAtMs).toISOString(),
      finishedAt: new Date(finishedAtMs).toISOString(),
      stopReason: state.stopReason || (state.nextSequence > config.maxSuiteStarts ? "max_suite_starts" : "duration_elapsed")
    },
    summary: summarize(records, state.maxActiveSuitesObserved),
    suites: records
  };
  onEvent({ type: "run_stopped", stopReason: report.run.stopReason, summary: report.summary });
  return report;
}

function percent(value) {
  return `${(Number(value || 0) * 100).toFixed(2)}%`;
}

function renderMarkdownReport(report) {
  const summary = report.summary;
  const promptSummary = summary.promptPlansAttempted
    ? `- Prompt 方案尝试：${summary.promptPlansAttempted}\n- Prompt 方案成功：${summary.promptPlansSucceeded}\n- Prompt 方案失败：${summary.promptPlansFailed}\n- Prompt 方案结果不明确：${summary.promptPlansUnfinished}\n- Prompt 方案成功率：${percent(summary.promptPlanSuccessRate)}\n`
    : "";
  const promptFailureStages = Object.entries(summary.promptFailureStages || {})
    .map(([stage, count]) => `- ${stage}: ${count}`)
    .join("\n") || "- 无";
  const promptFailureSection = summary.promptPlansAttempted
    ? `\n## Prompt 失败阶段\n\n${promptFailureStages}\n`
    : "";
  const categories = Object.entries(summary.failureCategories || {})
    .map(([category, count]) => `- ${category}: ${count}`)
    .join("\n") || "- 无";
  return `# FRAME 套图压力测试报告

- 开始时间：${report.run.startedAt}
- 结束时间：${report.run.finishedAt}
- 并发套图数：${report.run.concurrency}
${promptSummary}- 已启动套图：${summary.suitesStarted}
- 完整套图成功：${summary.suitesSucceeded}
- 完整套图失败：${summary.suitesFailed}
- 未在排空窗口结束：${summary.suitesUnfinished}
- 完整套图确认成功率：${percent(summary.suiteSuccessRate)}
- 已结束套图成功率：${percent(summary.suiteTerminalSuccessRate)}
- 单图成功率：${percent(summary.slotSuccessRate)}

## 失败分类

${categories}
${promptFailureSection}
`;
}

module.exports = {
  assertExecutionAuthorized,
  FrameApiClient,
  prepareOutputDirectory,
  renderMarkdownReport,
  runSuiteLoadTest,
  validateConfig
};
