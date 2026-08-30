const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const {
  assertExecutionAuthorized,
  FrameApiClient,
  prepareOutputDirectory,
  renderMarkdownReport,
  runSuiteLoadTest,
  validateConfig
} = require("../../tools/suite-load-test");

function confirmedPlan(planId) {
  return {
    plan: { id: planId, status: "confirmed" },
    items: Array.from({ length: 6 }, (_, index) => ({
      id: `${planId}-item-${index + 1}`,
      slotInstanceId: `${planId}-slot-${index + 1}`,
      slotIndex: index + 1
    }))
  };
}

function suiteJobs(planId, prefix = planId) {
  return Array.from({ length: 6 }, (_, index) => ({
    slotInstanceId: `${planId}-slot-${index + 1}`,
    job: { id: `${prefix}-job-${index + 1}` }
  }));
}

function legacySourcePlan(planId) {
  const detail = confirmedPlan(planId);
  return {
    ...detail,
    plan: {
      ...detail.plan,
      taskId: `task-${planId}`,
      pipelineVersion: "legacy_v5",
      creativeInputMode: "freeform",
      factsSnapshot: {
        productName: "Heart Highlighter",
        dimensions: "6*6cm",
        claims: ["Waterproof and long-lasting"],
        modelProfile: "adult model",
        sourceAssetIds: [`asset-${planId}`]
      },
      suiteSlots: detail.items.map((item, index) => ({
        slotInstanceId: item.slotInstanceId,
        slotIndex: index + 1,
        slotType: index === 0 ? "hero" : "core_selling_point"
      })),
      styleReferenceAssetIds: [],
      visualStyle: "crystal highlighter",
      claimRegistry: [{
        claimId: "claim-source",
        value: "Waterproof and long-lasting",
        status: "approved",
        copyCandidates: [{ copyId: "copy-source", text: "WATERPROOF GLOW", status: "approved" }]
      }],
      reviewedObservations: { product: ["square lid with a heart-shaped center"], style: [] }
    }
  };
}

async function main() {
  const diagnosticRequests = [];
  const diagnosticClient = new FrameApiClient("https://frame.example.test", {
    fetch: async (url, options) => {
      diagnosticRequests.push({ url, options });
      return {
        ok: true,
        json: async () => ({ data: { errorEvents: [{ id: "error-validation-1" }] } })
      };
    }
  });
  const diagnosticEvents = await diagnosticClient.getErrorEvents({
    errorCode: "VALIDATION_ERROR",
    limit: 100
  });
  assert.deepEqual(diagnosticEvents, [{ id: "error-validation-1" }]);
  assert.equal(diagnosticRequests.length, 1);
  assert.equal(diagnosticRequests[0].options.method, "GET");
  assert.equal(
    diagnosticRequests[0].url,
    "https://frame.example.test/api/error-events?errorCode=VALIDATION_ERROR&limit=100"
  );

  const baseConfig = {
    baseUrl: "https://frame.example.test",
    durationMinutes: 300,
    drainMinutes: 30,
    concurrency: 2,
    pollIntervalMs: 1000,
    maxSuiteStarts: 2,
    planIds: ["plan-a", "plan-b"],
    modelConfig: { provider: "apimart", model: "gpt-image-2", size: "1:1", quality: "high" }
  };

  assert.throws(
    () => validateConfig({ ...baseConfig, concurrency: 3, planIds: ["plan-a", "plan-b", "plan-c"] }),
    /concurrency must not exceed the production safety cap of 2/,
    "The runner must not exceed FRAME's reviewed production suite concurrency"
  );
  assert.throws(
    () => validateConfig({ ...baseConfig, baseUrl: "https://user:secret@frame.example.test/?token=leak#fragment" }),
    /baseUrl must not contain credentials, query parameters, or fragments/,
    "A reportable base URL must never carry secret-bearing URL components"
  );
  assert.throws(
    () => assertExecutionAuthorized({ execute: true, allowPaidTraffic: false, executionConfirmed: true }),
    /FRAME_LOAD_TEST_ALLOW_PAID=true/,
    "The CLI must require the process-level paid traffic switch"
  );
  assert.throws(
    () => assertExecutionAuthorized({ execute: true, allowPaidTraffic: true, executionConfirmed: false }),
    /executionConfirmed/,
    "The CLI must also require confirmation in the reviewed config"
  );

  const launches = [];
  const jobStatuses = new Map();
  const api = {
    async getPlan(planId) {
      return confirmedPlan(planId);
    },
    async startSuite(planId, input) {
      launches.push({ planId, input });
      const launchIndex = launches.length;
      const jobs = Array.from({ length: 6 }, (_, index) => {
        const jobId = `job-${launchIndex}-${index + 1}`;
        jobStatuses.set(jobId, launchIndex === 2 && index === 5 ? "failed" : "succeeded");
        return { slotInstanceId: `${planId}-slot-${index + 1}`, job: { id: jobId } };
      });
      return { jobs };
    },
    async getJob(jobId) {
      const status = jobStatuses.get(jobId);
      return {
        job: {
          id: jobId,
          status,
          prompt: { internalSecret: "prompt-must-not-enter-report" },
          slots: [{
            id: `${jobId}-slot`,
            status,
            failureCategory: status === "failed" ? "rate_limit" : undefined,
            startedAt: "2026-08-29T00:00:01.000Z",
            completedAt: "2026-08-29T00:00:05.000Z"
          }]
        }
      };
    }
  };

  let clockMs = Date.parse("2026-08-29T00:00:00.000Z");
  const progressEvents = [];
  const report = await runSuiteLoadTest(baseConfig, {
    api,
    now: () => clockMs,
    sleep: async (delayMs) => { clockMs += delayMs; },
    onEvent: (event) => progressEvents.push(event)
  });

  assert.equal(launches.length, 2, "The deterministic suite cap must prevent a third paid launch");
  assert.deepEqual(
    launches.map((entry) => entry.planId).sort(),
    ["plan-a", "plan-b"],
    "Each concurrent lane must use a distinct plan"
  );
  assert.ok(
    launches.every((entry) => entry.input.regenerateSlotIds.length === 6),
    "Every repeated suite run must explicitly regenerate all six plan slots"
  );
  assert.equal(report.summary.suitesStarted, 2);
  assert.equal(report.summary.suitesTerminal, 2);
  assert.equal(report.summary.suitesSucceeded, 1);
  assert.equal(report.summary.suitesFailed, 1);
  assert.equal(report.summary.slotsSucceeded, 11);
  assert.equal(report.summary.slotsFailed, 1);
  assert.equal(report.summary.suiteSuccessRate, 0.5);
  assert.equal(report.summary.slotSuccessRate, 11 / 12);
  assert.equal(report.summary.failureCategories.rate_limit, 1);
  assert.equal(report.summary.maxActiveSuitesObserved, 2);
  assert.doesNotMatch(JSON.stringify(report), /prompt-must-not-enter-report/, "Reports must project jobs to non-sensitive fields");
  assert.deepEqual(
    [...new Set(progressEvents.map((event) => event.type))].sort(),
    ["run_stopped", "suite_completed", "suite_started"],
    "Unattended runs must expose launch, completion, and stop progress events"
  );

  const fullWorkflowCalls = [];
  const fullWorkflowReport = await runSuiteLoadTest({
    ...baseConfig,
    includePromptGeneration: true,
    concurrency: 1,
    planIds: ["plan-source"],
    maxSuiteStarts: 1
  }, {
    api: {
      async getPlan() { return legacySourcePlan("plan-source"); },
      async createPromptPlan(input) {
        fullWorkflowCalls.push(["create", input]);
        return { plan: { id: "plan-generated", status: "draft", pipelineVersion: "legacy_v5" } };
      },
      async analyzePromptPlan() {
        fullWorkflowCalls.push(["analyze"]);
        return { plan: { id: "plan-generated", status: "analyzed", pipelineVersion: "legacy_v5", claimRegistry: [{ claimId: "claim-new", value: "Waterproof and long-lasting" }] } };
      },
      async reviewPromptPlan(_planId, input) {
        fullWorkflowCalls.push(["review", input]);
        return { plan: { id: "plan-generated", status: "reviewed", pipelineVersion: "identity_creative_v1" } };
      },
      async generatePromptItems() {
        fullWorkflowCalls.push(["generate"]);
        return { plan: { id: "plan-generated", status: "planned" }, items: confirmedPlan("plan-generated").items };
      },
      async confirmPromptPlan() {
        fullWorkflowCalls.push(["confirm"]);
        return { plan: { id: "plan-generated", status: "confirmed" } };
      },
      async startSuite(planId) {
        fullWorkflowCalls.push(["suite", planId]);
        return { jobs: suiteJobs("plan-generated", "full-workflow") };
      },
      async getJob(jobId) {
        return { job: { id: jobId, status: "succeeded", slots: [{ id: `${jobId}-slot`, status: "succeeded" }] } };
      }
    },
    now: () => clockMs,
    sleep: async (delayMs) => { clockMs += delayMs; }
  });
  assert.deepEqual(
    fullWorkflowCalls.map(([stage]) => stage),
    ["create", "analyze", "review", "generate", "confirm", "suite"],
    "Full-workflow load must generate and confirm fresh prompts before starting each suite"
  );
  assert.equal(fullWorkflowCalls[0][1].preparationKey, undefined, "Every load iteration must create a fresh Prompt plan");
  assert.equal(fullWorkflowCalls[0][1].productFacts.productName, "Heart Highlighter", "The full workflow must carry the reviewed base-information table into each new plan");
  assert.deepEqual(
    fullWorkflowCalls[2][1],
    {
      verifiedClaimIds: ["claim-new"],
      approvedCopies: [{ claimId: "claim-new", copyId: "copy-source", text: "WATERPROOF GLOW" }],
      reviewedObservations: { product: ["square lid with a heart-shaped center"], style: [] }
    },
    "The full workflow must map reviewed claims and observations onto the new analysis"
  );
  assert.equal(fullWorkflowReport.summary.promptPlansSucceeded, 1);
  assert.equal(fullWorkflowReport.summary.promptPlanSuccessRate, 1);
  assert.match(
    renderMarkdownReport(fullWorkflowReport),
    /Prompt 方案成功率：100\.00%/,
    "Full-workflow reports must expose Prompt success separately from suite and image success"
  );

  let ambiguousPromptCalls = 0;
  let suitesAfterAmbiguousPrompt = 0;
  const ambiguousPromptReport = await runSuiteLoadTest({
    ...baseConfig,
    includePromptGeneration: true,
    concurrency: 1,
    planIds: ["plan-prompt-ambiguous"],
    maxSuiteStarts: 5
  }, {
    api: {
      async getPlan() { return legacySourcePlan("plan-prompt-ambiguous"); },
      async createPromptPlan() {
        return { plan: { id: "plan-prompt-new", status: "draft", pipelineVersion: "legacy_v5" } };
      },
      async analyzePromptPlan() {
        return { plan: { id: "plan-prompt-new", status: "analyzed", pipelineVersion: "legacy_v5", claimRegistry: [] } };
      },
      async reviewPromptPlan() {
        return { plan: { id: "plan-prompt-new", status: "reviewed", pipelineVersion: "legacy_v5" } };
      },
      async generatePromptItems() {
        ambiguousPromptCalls += 1;
        throw Object.assign(new Error("provider response unknown"), { code: "FRAME_REQUEST_TIMEOUT" });
      },
      async startSuite() { suitesAfterAmbiguousPrompt += 1; }
    },
    now: () => clockMs,
    sleep: async (delayMs) => { clockMs += delayMs; }
  });
  assert.equal(ambiguousPromptCalls, 1, "An ambiguous Prompt POST must never be repeated automatically");
  assert.equal(suitesAfterAmbiguousPrompt, 0, "Image generation must not start after an ambiguous Prompt result");
  assert.equal(ambiguousPromptReport.run.stopReason, "ambiguous_prompt_outcome");
  assert.equal(ambiguousPromptReport.summary.promptPlansUnfinished, 1);
  assert.equal(ambiguousPromptReport.summary.promptFailureStages.generate_prompts, 1);
  assert.equal(ambiguousPromptReport.summary.suitesStarted, 0, "A Prompt failure must not inflate started-suite metrics");
  assert.match(
    renderMarkdownReport(ambiguousPromptReport),
    /generate_prompts: 1/,
    "The Markdown report must identify which Prompt stage failed"
  );

  const markdown = renderMarkdownReport(report);
  assert.match(markdown, /完整套图确认成功率[^\n]*50\.00%/);
  assert.match(markdown, /已结束套图成功率[^\n]*50\.00%/);
  assert.match(markdown, /单图成功率[^\n]*91\.67%/);
  assert.doesNotMatch(markdown, /password|FRAME_LOAD_TEST_PASSWORD/i, "Reports must not expose credential fields");

  const received = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    received.push({ method: req.method, url: req.url, cookie: req.headers.cookie, body });
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/auth/login") {
      res.setHeader("Set-Cookie", "connect.sid=test-session; Path=/; HttpOnly");
      res.end(JSON.stringify({ data: { user: { id: "user-load" } } }));
      return;
    }
    if (req.url === "/api/prompt-optimizations" && req.method === "POST") {
      res.statusCode = 201;
      res.end(JSON.stringify({ data: { plan: { id: "plan-client", status: "draft" } } }));
      return;
    }
    if (req.url === "/api/prompt-optimizations/plan-client/analyze" && req.method === "POST") {
      res.end(JSON.stringify({ data: { plan: { id: "plan-client", status: "analyzed" } } }));
      return;
    }
    if (req.url === "/api/prompt-optimizations/plan-client/review" && req.method === "PATCH") {
      res.end(JSON.stringify({ data: { plan: { id: "plan-client", status: "reviewed" } } }));
      return;
    }
    if (req.url === "/api/prompt-optimizations/plan-client/generate" && req.method === "POST") {
      res.end(JSON.stringify({ data: { plan: { id: "plan-client", status: "planned" }, items: [] } }));
      return;
    }
    if (req.url === "/api/prompt-optimizations/plan-client/confirm" && req.method === "POST") {
      res.end(JSON.stringify({ data: { plan: { id: "plan-client", status: "confirmed" } } }));
      return;
    }
    if (req.url === "/api/prompt-optimizations/plan-http" && req.method === "GET") {
      res.end(JSON.stringify({ data: confirmedPlan("plan-http") }));
      return;
    }
    if (req.url === "/api/tasks/task-http" && req.method === "GET") {
      res.end(JSON.stringify({ data: { task: { id: "task-http" }, jobs: [] } }));
      return;
    }
    if (req.url === "/api/prompt-optimizations/plan-http/generate-suite") {
      res.statusCode = 202;
      res.end(JSON.stringify({ data: { jobs: [] } }));
      return;
    }
    if (req.url === "/api/prompt-optimizations/plan-http-slow/generate-suite") {
      await new Promise((resolve) => setTimeout(resolve, 40));
      res.statusCode = 202;
      res.end(JSON.stringify({ data: { jobs: [] } }));
      return;
    }
    if (req.url === "/api/generation-jobs/hanging") {
      req.on("aborted", () => res.destroy());
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: { code: "NOT_FOUND", message: "missing" } }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    const client = new FrameApiClient(`http://127.0.0.1:${address.port}`);
    await client.login("load@example.test", "top-secret-password");
    const plan = await client.getPlan("plan-http");
    assert.equal(plan.items.length, 6, "The real client must unwrap FRAME's data envelope");
    const taskDetail = await client.getTask("task-http");
    assert.equal(taskDetail.task.id, "task-http", "Read-only launch reconciliation must use the authenticated task-detail route");
    await client.startSuite("plan-http", {
      regenerateSlotIds: plan.items.map((item) => item.slotInstanceId),
      modelConfig: baseConfig.modelConfig
    });
    await client.createPromptPlan({ taskId: "task-client", suiteSlots: [] });
    await client.analyzePromptPlan("plan-client");
    await client.reviewPromptPlan("plan-client", { verifiedClaimIds: [], approvedCopies: [] });
    await client.generatePromptItems("plan-client");
    await client.confirmPromptPlan("plan-client");
    assert.deepEqual(
      received.slice(-5).map((entry) => [entry.method, entry.url]),
      [
        ["POST", "/api/prompt-optimizations"],
        ["POST", "/api/prompt-optimizations/plan-client/analyze"],
        ["PATCH", "/api/prompt-optimizations/plan-client/review"],
        ["POST", "/api/prompt-optimizations/plan-client/generate"],
        ["POST", "/api/prompt-optimizations/plan-client/confirm"]
      ],
      "The HTTP client must use the production Prompt workflow routes in order"
    );
    assert.ok(
      received.slice(1).every((entry) => entry.cookie === "connect.sid=test-session"),
      "Authenticated API calls must reuse the login session cookie"
    );
    assert.deepEqual(
      JSON.parse(received.find((entry) => entry.url.endsWith("/generate-suite")).body).regenerateSlotIds,
      plan.items.map((item) => item.slotInstanceId),
      "The HTTP client must send all requested regeneration slots"
    );
    assert.ok(
      received.every((entry) => !entry.body.includes("top-secret-password") || entry.url === "/api/auth/login"),
      "Credentials must only be sent to the login endpoint"
    );
    const timeoutClient = new FrameApiClient(`http://127.0.0.1:${address.port}`, { requestTimeoutMs: 20 });
    await timeoutClient.login("load@example.test", "another-secret-password");
    await assert.rejects(
      () => timeoutClient.getJob("hanging"),
      (error) => error?.code === "FRAME_REQUEST_TIMEOUT",
      "A stalled FRAME request must time out instead of hanging the unattended run"
    );
    const slowLaunchClient = new FrameApiClient(`http://127.0.0.1:${address.port}`, {
      requestTimeoutMs: 20,
      suiteLaunchTimeoutMs: 80
    });
    await slowLaunchClient.login("load@example.test", "launch-secret-password");
    await slowLaunchClient.startSuite("plan-http-slow", {
      regenerateSlotIds: [],
      modelConfig: baseConfig.modelConfig
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  let failedLaunches = 0;
  const breakerReport = await runSuiteLoadTest({
    ...baseConfig,
    concurrency: 1,
    planIds: ["plan-breaker"],
    maxSuiteStarts: 10,
    maxConsecutiveLaunchFailures: 2
  }, {
    api: {
      async getPlan() { return confirmedPlan("plan-breaker"); },
      async startSuite() {
        failedLaunches += 1;
        const error = new Error("upstream rejected secret=must-not-appear");
        error.code = "UPSTREAM_UNAVAILABLE";
        error.status = 429;
        throw error;
      }
    },
    now: () => clockMs,
    sleep: async (delayMs) => { clockMs += delayMs; }
  });
  assert.equal(failedLaunches, 2, "The circuit breaker must stop after the configured consecutive launch failures");
  assert.equal(breakerReport.run.stopReason, "consecutive_launch_failures");
  assert.equal(breakerReport.summary.suitesFailed, 2);
  assert.doesNotMatch(JSON.stringify(breakerReport), /must-not-appear/, "Raw upstream errors must not enter reports");

  let transientPollCalls = 0;
  const transientPollReport = await runSuiteLoadTest({
    ...baseConfig,
    concurrency: 1,
    planIds: ["plan-transient-poll"],
    maxSuiteStarts: 1
  }, {
    api: {
      async getPlan() { return confirmedPlan("plan-transient-poll"); },
      async startSuite() {
        return { jobs: suiteJobs("plan-transient-poll", "poll") };
      },
      async getJob(jobId) {
        transientPollCalls += 1;
        if (transientPollCalls === 1) throw Object.assign(new Error("temporary network error"), { code: "NETWORK_ERROR" });
        return { job: { id: jobId, status: "succeeded", slots: [{ id: `${jobId}-slot`, status: "succeeded" }] } };
      }
    },
    now: () => clockMs,
    sleep: async (delayMs) => { clockMs += delayMs; }
  });
  assert.equal(transientPollReport.summary.suitesSucceeded, 1, "A transient GET failure must not discard accepted paid jobs");

  let ambiguousLaunchCalls = 0;
  const ambiguousReport = await runSuiteLoadTest({
    ...baseConfig,
    concurrency: 1,
    planIds: ["plan-ambiguous"],
    maxSuiteStarts: 5
  }, {
    api: {
      async getPlan() { return confirmedPlan("plan-ambiguous"); },
      async startSuite() {
        ambiguousLaunchCalls += 1;
        throw Object.assign(new Error("request timed out"), { code: "FRAME_REQUEST_TIMEOUT" });
      }
    },
    now: () => clockMs,
    sleep: async (delayMs) => { clockMs += delayMs; }
  });
  assert.equal(ambiguousLaunchCalls, 1, "An ambiguous paid POST outcome must never be retried automatically");
  assert.equal(ambiguousReport.run.stopReason, "ambiguous_launch_outcome");
  assert.equal(ambiguousReport.summary.suitesUnfinished, 1);
  assert.equal(ambiguousReport.summary.suitesFailed, 0);

  let reconciledLaunchCalls = 0;
  let reconciliationReads = 0;
  const reconciledPlan = {
    ...confirmedPlan("plan-reconciled"),
    plan: { ...confirmedPlan("plan-reconciled").plan, taskId: "task-reconciled" }
  };
  const reconciledReport = await runSuiteLoadTest({
    ...baseConfig,
    concurrency: 1,
    planIds: ["plan-reconciled"],
    maxSuiteStarts: 1
  }, {
    api: {
      async getPlan() { return reconciledPlan; },
      async startSuite() {
        reconciledLaunchCalls += 1;
        throw Object.assign(new Error("request timed out after the server accepted it"), { code: "FRAME_REQUEST_TIMEOUT" });
      },
      async getTask() {
        reconciliationReads += 1;
        const count = reconciliationReads === 1 ? 0 : reconciliationReads === 2 ? 3 : 6;
        return {
          jobs: reconciledPlan.items.slice(0, count).map((item, index) => ({
            id: `reconciled-job-${index + 1}`,
            promptOptimizationItemId: item.id,
            canvasSlotId: item.slotInstanceId,
            createdAt: `2026-08-29T00:00:0${index + 1}.000Z`
          }))
        };
      },
      async getJob(jobId) {
        return { job: { id: jobId, status: "succeeded", slots: [{ id: `${jobId}-slot`, status: "succeeded" }] } };
      }
    },
    now: () => clockMs,
    sleep: async (delayMs) => { clockMs += delayMs; }
  });
  assert.equal(reconciledLaunchCalls, 1, "Read-only reconciliation must never repeat the paid launch POST");
  assert.ok(reconciliationReads >= 2, "Reconciliation must wait for all six accepted jobs to become visible");
  assert.equal(reconciledReport.run.stopReason, "max_suite_starts");
  assert.equal(reconciledReport.summary.suitesSucceeded, 1, "A timed-out POST with six persisted jobs must continue through normal polling");
  assert.equal(reconciledReport.summary.slotsSucceeded, 6);

  let staleJobClockMs = Date.parse("2026-08-30T01:00:00.000Z");
  let staleJobLaunchCalls = 0;
  const staleJobPlan = {
    ...confirmedPlan("plan-stale-jobs"),
    plan: { ...confirmedPlan("plan-stale-jobs").plan, taskId: "task-stale-jobs" }
  };
  const staleJobs = staleJobPlan.items.map((item, index) => ({
    id: `stale-job-${index + 1}`,
    promptOptimizationItemId: item.id,
    createdAt: `2026-08-29T00:00:0${index + 1}.000Z`
  }));
  const staleJobReport = await runSuiteLoadTest({
    ...baseConfig,
    durationMinutes: 1,
    drainMinutes: 0.001,
    concurrency: 1,
    planIds: ["plan-stale-jobs"],
    maxSuiteStarts: 2
  }, {
    api: {
      async getPlan() { return staleJobPlan; },
      async startSuite() {
        staleJobLaunchCalls += 1;
        throw Object.assign(new Error("ambiguous paid launch"), { code: "FRAME_REQUEST_TIMEOUT" });
      },
      async getTask() { return { jobs: staleJobs }; },
      async getJob(jobId) {
        return { job: { id: jobId, status: "succeeded", slots: [{ id: `${jobId}-slot`, status: "succeeded" }] } };
      }
    },
    now: () => staleJobClockMs,
    sleep: async (delayMs) => { staleJobClockMs += delayMs; }
  });
  assert.equal(staleJobLaunchCalls, 1,
    "Jobs that existed before an ambiguous paid POST must not reconcile that launch or permit another paid launch");
  assert.equal(staleJobReport.run.stopReason, "ambiguous_launch_outcome");
  assert.equal(staleJobReport.summary.suitesSucceeded, 0);
  assert.equal(staleJobReport.summary.suitesUnfinished, 1);

  const concurrentPlans = new Map(["plan-reconcile-a", "plan-reconcile-b"].map((planId) => {
    const detail = confirmedPlan(planId);
    return [planId, { ...detail, plan: { ...detail.plan, taskId: `task-${planId}` } }];
  }));
  let concurrentStartCalls = 0;
  let reconciliationComplete = false;
  let thirdStartedBeforeReconciliation = false;
  let releaseReconciliation;
  const reconciliationBarrier = new Promise((resolve) => { releaseReconciliation = resolve; });
  let finishSecondSuite;
  const secondSuiteFinishedPolling = new Promise((resolve) => { finishSecondSuite = resolve; });
  let secondSuitePolls = 0;
  let concurrentReconciliationReads = 0;
  const concurrentTaskReads = new Map();
  const concurrentRun = runSuiteLoadTest({
    ...baseConfig,
    concurrency: 2,
    planIds: ["plan-reconcile-a", "plan-reconcile-b"],
    maxSuiteStarts: 3
  }, {
    api: {
      async getPlan(planId) { return concurrentPlans.get(planId); },
      async startSuite(planId) {
        concurrentStartCalls += 1;
        if (concurrentStartCalls > 2 && !reconciliationComplete) thirdStartedBeforeReconciliation = true;
        if (planId === "plan-reconcile-a" && concurrentStartCalls === 1) {
          throw Object.assign(new Error("accepted request timed out"), { code: "FRAME_REQUEST_TIMEOUT" });
        }
        return { jobs: suiteJobs(planId, `concurrent-${concurrentStartCalls}`) };
      },
      async getTask(taskId) {
        concurrentReconciliationReads += 1;
        const readCount = (concurrentTaskReads.get(taskId) || 0) + 1;
        concurrentTaskReads.set(taskId, readCount);
        if (readCount === 1) return { jobs: [] };
        const detail = concurrentPlans.get("plan-reconcile-a");
        if (readCount === 2) {
          return { jobs: detail.items.slice(0, 3).map((item, index) => ({
            id: `concurrent-reconciled-job-${index + 1}`,
            promptOptimizationItemId: item.id,
            createdAt: `2026-08-29T00:00:0${index + 1}.000Z`
          })) };
        }
        reconciliationComplete = true;
        return { jobs: detail.items.map((item, index) => ({
          id: `concurrent-reconciled-job-${index + 1}`,
          promptOptimizationItemId: item.id,
          createdAt: `2026-08-29T00:00:0${index + 1}.000Z`
        })) };
      },
      async getJob(jobId) {
        if (jobId.startsWith("concurrent-2-job-")) {
          secondSuitePolls += 1;
          if (secondSuitePolls === 6) finishSecondSuite();
        }
        return { job: { id: jobId, status: "succeeded", slots: [{ id: `${jobId}-slot`, status: "succeeded" }] } };
      }
    },
    now: () => clockMs,
    sleep: async (delayMs) => {
      if (!reconciliationComplete) await reconciliationBarrier;
      clockMs += delayMs;
    }
  });
  await secondSuiteFinishedPolling;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(thirdStartedBeforeReconciliation, false, "No new paid suite may start while an ambiguous launch is reconciling");
  releaseReconciliation();
  const concurrentReconciledReport = await concurrentRun;
  assert.equal(concurrentReconciledReport.summary.suitesSucceeded, 3);

  const invalidCardinalityReport = await runSuiteLoadTest({
    ...baseConfig,
    concurrency: 1,
    planIds: ["plan-cardinality"],
    maxSuiteStarts: 1
  }, {
    api: {
      async getPlan() { return confirmedPlan("plan-cardinality"); },
      async startSuite() {
        return { jobs: suiteJobs("plan-cardinality", "cardinality") };
      },
      async getJob(jobId) {
        const missingSlot = jobId.endsWith("-5");
        return { job: { id: jobId, status: "succeeded", slots: missingSlot ? [] : [{ id: `${jobId}-slot`, status: "succeeded" }] } };
      }
    },
    now: () => clockMs,
    sleep: async (delayMs) => { clockMs += delayMs; }
  });
  assert.equal(invalidCardinalityReport.summary.suitesSucceeded, 0, "Six succeeded job labels without six images must fail the suite");
  assert.equal(invalidCardinalityReport.summary.suitesFailed, 1);

  let concurrentBreakerCalls = 0;
  const concurrentBreakerReport = await runSuiteLoadTest({
    ...baseConfig,
    concurrency: 2,
    maxSuiteStarts: 10,
    maxConsecutiveLaunchFailures: 2
  }, {
    api: {
      async getPlan(planId) { return confirmedPlan(planId); },
      async startSuite() {
        concurrentBreakerCalls += 1;
        throw Object.assign(new Error("rate limited"), { code: "RATE_LIMIT", status: 429 });
      }
    },
    now: () => clockMs,
    sleep: async (delayMs) => { clockMs += delayMs; }
  });
  assert.equal(concurrentBreakerCalls, 2, "Two concurrent rejections must not reserve a third paid launch before the breaker settles");
  assert.equal(concurrentBreakerReport.run.stopReason, "consecutive_launch_failures");

  let mixedLaunchCalls = 0;
  let recoveredLaunchesActive = 0;
  let recoveredLaunchesMax = 0;
  const mixedRecoveryReport = await runSuiteLoadTest({
    ...baseConfig,
    concurrency: 2,
    maxSuiteStarts: 4,
    maxConsecutiveLaunchFailures: 2
  }, {
    api: {
      async getPlan(planId) { return confirmedPlan(planId); },
      async startSuite(planId) {
        mixedLaunchCalls += 1;
        const call = mixedLaunchCalls;
        if (call === 1) throw Object.assign(new Error("rate limited"), { code: "RATE_LIMIT", status: 429 });
        if (call === 2) await new Promise((resolve) => setTimeout(resolve, 10));
        if (call >= 3) {
          recoveredLaunchesActive += 1;
          recoveredLaunchesMax = Math.max(recoveredLaunchesMax, recoveredLaunchesActive);
          await new Promise((resolve) => setTimeout(resolve, 20));
          recoveredLaunchesActive -= 1;
        }
        return { jobs: suiteJobs(planId, `mixed-${call}`) };
      },
      async getJob(jobId) {
        return { job: { id: jobId, status: "succeeded", slots: [{ id: `${jobId}-slot`, status: "succeeded" }] } };
      }
    },
    now: () => clockMs,
    sleep: async (delayMs) => { clockMs += delayMs; }
  });
  assert.equal(mixedRecoveryReport.summary.suitesStarted, 4);
  assert.equal(recoveredLaunchesMax, 2, "A temporarily gated lane must return after the in-flight success resets the breaker");

  const partialDrainReport = await runSuiteLoadTest({
    ...baseConfig,
    durationMinutes: 0.001,
    drainMinutes: 0.001,
    concurrency: 1,
    planIds: ["plan-partial-drain"],
    maxSuiteStarts: 1
  }, {
    api: {
      async getPlan() { return confirmedPlan("plan-partial-drain"); },
      async startSuite() { return { jobs: suiteJobs("plan-partial-drain", "partial") }; },
      async getJob(jobId) {
        const unfinished = jobId.endsWith("-6");
        return {
          job: {
            id: jobId,
            status: unfinished ? "polling" : "succeeded",
            slots: unfinished ? [{ id: `${jobId}-slot`, status: "polling" }] : [{ id: `${jobId}-slot`, status: "succeeded" }]
          }
        };
      }
    },
    now: () => clockMs,
    sleep: async (delayMs) => { clockMs += delayMs; }
  });
  assert.equal(partialDrainReport.summary.suitesUnfinished, 1);
  assert.equal(partialDrainReport.summary.slotsTerminal, 5, "Terminal images in an unfinished suite must remain in slot metrics");
  assert.equal(partialDrainReport.summary.slotsSucceeded, 5);

  let successRateClockMs = Date.parse("2026-08-30T00:00:00.000Z");
  let successRateLaunches = 0;
  const successRateReport = await runSuiteLoadTest({
    ...baseConfig,
    durationMinutes: 1,
    drainMinutes: 0.001,
    concurrency: 1,
    planIds: ["plan-success-rate"],
    maxSuiteStarts: 4
  }, {
    api: {
      async getPlan() { return confirmedPlan("plan-success-rate"); },
      async startSuite() {
        successRateLaunches += 1;
        return { jobs: suiteJobs("plan-success-rate", `success-rate-${successRateLaunches}`) };
      },
      async getJob(jobId) {
        const unfinished = jobId.startsWith("success-rate-4-") && jobId.endsWith("-6");
        return { job: {
          id: jobId,
          status: unfinished ? "polling" : "succeeded",
          slots: [{ id: `${jobId}-slot`, status: unfinished ? "polling" : "succeeded" }]
        } };
      }
    },
    now: () => successRateClockMs,
    sleep: async (delayMs) => { successRateClockMs += delayMs; }
  });
  assert.equal(successRateReport.summary.suitesStarted, 4);
  assert.equal(successRateReport.summary.suitesSucceeded, 3);
  assert.equal(successRateReport.summary.suitesUnfinished, 1);
  assert.equal(successRateReport.summary.suiteSuccessRate, 0.75,
    "The headline suite success rate must include every started suite in its denominator");
  assert.equal(successRateReport.summary.suiteTerminalSuccessRate, 1,
    "The report must retain a separate success rate for suites with known terminal outcomes");
  assert.match(renderMarkdownReport(successRateReport), /完整套图确认成功率：75\.00%/);
  assert.match(renderMarkdownReport(successRateReport), /已结束套图成功率：100\.00%/);

  let invalidMappingCalls = 0;
  const invalidMappingReport = await runSuiteLoadTest({
    ...baseConfig,
    concurrency: 1,
    planIds: ["plan-invalid-mapping"],
    maxSuiteStarts: 5
  }, {
    api: {
      async getPlan() { return confirmedPlan("plan-invalid-mapping"); },
      async startSuite() {
        invalidMappingCalls += 1;
        return {
          jobs: suiteJobs("plan-invalid-mapping", "duplicate").map((entry) => ({
            ...entry,
            slotInstanceId: "plan-invalid-mapping-slot-1",
            job: { id: "duplicate-job-id" }
          }))
        };
      }
    },
    now: () => clockMs,
    sleep: async (delayMs) => { clockMs += delayMs; }
  });
  assert.equal(invalidMappingCalls, 1, "Malformed 2xx launch metadata has an ambiguous paid outcome and must fail closed");
  assert.equal(invalidMappingReport.run.stopReason, "ambiguous_launch_outcome");
  assert.equal(invalidMappingReport.summary.suitesUnfinished, 1);

  const cliDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "frame-suite-load-cli-"));
  const writableOutput = path.join(cliDirectory, "writable-output");
  assert.equal(prepareOutputDirectory(writableOutput), path.resolve(writableOutput));
  assert.ok(fs.statSync(writableOutput).isDirectory());

  const rotatedPlans = [];
  await runSuiteLoadTest({
    ...baseConfig,
    concurrency: 2,
    planIds: ["plan-rotate-a", "plan-rotate-b", "plan-rotate-c"],
    maxSuiteStarts: 3
  }, {
    api: {
      async getPlan(planId) { return confirmedPlan(planId); },
      async startSuite(planId) {
        rotatedPlans.push(planId);
        return { jobs: suiteJobs(planId, planId) };
      },
      async getJob(jobId) {
        return { job: { id: jobId, status: "succeeded", slots: [{ id: `${jobId}-slot`, status: "succeeded" }] } };
      }
    },
    now: () => clockMs,
    sleep: async (delayMs) => { clockMs += delayMs; }
  });
  assert.deepEqual(
    [...new Set(rotatedPlans)].sort(),
    ["plan-rotate-a", "plan-rotate-b", "plan-rotate-c"],
    "A larger plan pool must rotate every confirmed plan into the load"
  );

  const cliConfigPath = path.join(cliDirectory, "config.json");
  fs.writeFileSync(cliConfigPath, JSON.stringify({ ...baseConfig, includePromptGeneration: true, executionConfirmed: false }));
  const cliPath = path.resolve(__dirname, "../../tools/suite-load-test/run.js");
  const dryRun = spawnSync(process.execPath, [cliPath, "--config", cliConfigPath], {
    cwd: path.resolve(__dirname, "../.."),
    encoding: "utf8"
  });
  assert.equal(dryRun.status, 0, dryRun.stderr);
  assert.match(dryRun.stdout, /"mode":\s*"dry-run"/);
  assert.match(dryRun.stdout, /"plannedSuiteStarts":\s*2/);
  assert.match(dryRun.stdout, /"includePromptGeneration":\s*true/);
  const blockedExecution = spawnSync(process.execPath, [cliPath, "--config", cliConfigPath, "--execute"], {
    cwd: path.resolve(__dirname, "../.."),
    encoding: "utf8",
    env: { ...process.env, FRAME_LOAD_TEST_ALLOW_PAID: "false" }
  });
  assert.notEqual(blockedExecution.status, 0);
  assert.match(blockedExecution.stderr, /FRAME_LOAD_TEST_ALLOW_PAID=true/);

  console.log(JSON.stringify({ ok: true, cases: 63 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
