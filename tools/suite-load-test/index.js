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
    this.cookie = "";
    if (!this.baseUrl || typeof this.fetch !== "function") {
      throw new Error("FrameApiClient requires a base URL and fetch implementation");
    }
  }

  async performFetch(url, options, timeoutMs = this.requestTimeoutMs) {
    try {
      return await this.fetch(url, {
        ...options,
        signal: AbortSignal.timeout(Math.max(1, Math.min(this.requestTimeoutMs, timeoutMs)))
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
      Number(options.timeoutMs) || this.requestTimeoutMs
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

  startSuite(planId, input) {
    return this.request(`/api/prompt-optimizations/${encodeURIComponent(planId)}/generate-suite`, {
      method: "POST",
      body: input
    });
  }

  getJob(jobId, options = {}) {
    return this.request(`/api/generation-jobs/${encodeURIComponent(jobId)}`, options);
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

function suiteRecord({ planId, sequence, submittedAt, completedAt, jobs, unfinishedJobIds, pollErrors = {} }) {
  const allSucceeded = jobs.length === 6 && jobs.every((job) => (
    job.status === "succeeded"
    && job.slots.length === 1
    && job.slots[0].status === "succeeded"
  ));
  const terminal = unfinishedJobIds.length === 0 && jobs.length === 6;
  return {
    sequence,
    planId,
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
  const terminal = records.filter((record) => record.status !== "unfinished");
  const succeeded = terminal.filter((record) => record.status === "succeeded");
  const slots = records.flatMap((record) => (record.jobs || []).flatMap((job) => {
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
  return {
    suitesStarted: records.length,
    suitesTerminal: terminal.length,
    suitesSucceeded: succeeded.length,
    suitesFailed: terminal.length - succeeded.length,
    suitesUnfinished: records.length - terminal.length,
    suiteSuccessRate: records.length ? succeeded.length / records.length : 0,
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
    plans.set(planId, slotIdsForPlan(await api.getPlan(planId), planId));
  }

  const onEvent = dependencies.onEvent || (() => undefined);
  const state = {
    nextSequence: 1,
    activeSuites: 0,
    consecutiveLaunchFailures: 0,
    launchesInFlight: 0,
    launchWaiters: [],
    maxActiveSuitesObserved: 0,
    stopReason: ""
  };
  const records = [];
  const availablePlanIds = [...config.planIds];
  function reserveLaunch() {
    if (state.stopReason || state.nextSequence > config.maxSuiteStarts || now() >= submitDeadlineMs) return null;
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
    if (state.launchesInFlight === 0) return Promise.resolve();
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
      const { sequence, planId } = reservation;
      const submittedAt = now();
      onEvent({ type: "suite_started", sequence, planId, submittedAt: new Date(submittedAt).toISOString() });
      let entries;
      try {
        let started;
        state.launchesInFlight += 1;
        try {
          started = await api.startSuite(planId, {
            modelConfig: config.modelConfig,
            regenerateSlotIds: plans.get(planId)
          });
        } finally {
          state.launchesInFlight -= 1;
          notifyLaunchSettled();
        }
        entries = Array.isArray(started?.jobs) ? started.jobs : [];
        validateLaunchEntries(entries, plans.get(planId), sequence);
        state.consecutiveLaunchFailures = 0;
      } catch (error) {
        const statusCode = Number(error?.status || error?.statusCode);
        const definitelyRejected = statusCode >= 400 && statusCode < 500;
        const record = {
          sequence,
          planId,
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
        availablePlanIds.push(planId);
        continue;
      }

      const polled = await pollSuiteJobs(api, entries, {
        deadlineMs: drainDeadlineMs,
        now,
        pollIntervalMs: config.pollIntervalMs,
        sleep
      });
      const record = suiteRecord({
        planId,
        sequence,
        submittedAt,
        completedAt: now(),
        ...polled
      });
      records.push(record);
      onEvent({ type: "suite_completed", sequence, planId, status: record.status });
      state.activeSuites -= 1;
      availablePlanIds.push(planId);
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
  const categories = Object.entries(summary.failureCategories || {})
    .map(([category, count]) => `- ${category}: ${count}`)
    .join("\n") || "- 无";
  return `# FRAME 套图压力测试报告

- 开始时间：${report.run.startedAt}
- 结束时间：${report.run.finishedAt}
- 并发套图数：${report.run.concurrency}
- 已启动套图：${summary.suitesStarted}
- 完整套图成功：${summary.suitesSucceeded}
- 完整套图失败：${summary.suitesFailed}
- 未在排空窗口结束：${summary.suitesUnfinished}
- 完整套图确认成功率：${percent(summary.suiteSuccessRate)}
- 已结束套图成功率：${percent(summary.suiteTerminalSuccessRate)}
- 单图成功率：${percent(summary.slotSuccessRate)}

## 失败分类

${categories}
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
