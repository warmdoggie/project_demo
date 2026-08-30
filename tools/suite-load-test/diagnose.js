#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const { FrameApiClient, validateConfig } = require("./index");

function executionSummary(execution) {
  return {
    id: execution.id,
    status: execution.status,
    errorCode: execution.errorCode,
    errorMessage: execution.errorMessage,
    failureCategory: execution.failureCategory,
    startedAt: execution.startedAt,
    completedAt: execution.completedAt,
    stages: (execution.stages || []).map((stage) => ({
      id: stage.id,
      stage: stage.stage,
      status: stage.status,
      errorCode: stage.errorCode,
      errorMessage: stage.errorMessage,
      failureCategory: stage.failureCategory,
      validationIssues: stage.validationIssues || [],
      startedAt: stage.startedAt,
      completedAt: stage.completedAt
    }))
  };
}

function jobSummary(job) {
  return {
    id: job.id,
    promptOptimizationItemId: job.promptOptimizationItemId,
    status: job.status,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    slots: (job.slots || []).map((slot) => ({
      id: slot.id,
      status: slot.status,
      failureCategory: slot.failureCategory,
      errorCode: slot.errorCode,
      errorMessage: slot.errorMessage,
      upstreamTaskIdPresent: Boolean(slot.upstreamTaskId),
      createdAt: slot.createdAt,
      updatedAt: slot.updatedAt
    }))
  };
}

async function main() {
  const configIndex = process.argv.indexOf("--config");
  const configPath = configIndex >= 0 ? process.argv[configIndex + 1] : "";
  const fromIndex = process.argv.indexOf("--from");
  const toIndex = process.argv.indexOf("--to");
  const from = fromIndex >= 0 ? Date.parse(process.argv[fromIndex + 1] || "") : Number.NEGATIVE_INFINITY;
  const to = toIndex >= 0 ? Date.parse(process.argv[toIndex + 1] || "") : Number.POSITIVE_INFINITY;
  if (!configPath) {
    throw new Error("Usage: node tools/suite-load-test/diagnose.js --config <file> [--from <ISO>] [--to <ISO>]");
  }

  const rawConfig = JSON.parse(fs.readFileSync(path.resolve(configPath), "utf8"));
  const config = validateConfig(rawConfig);
  const email = String(process.env.FRAME_LOAD_TEST_EMAIL || "").trim();
  const password = String(process.env.FRAME_LOAD_TEST_PASSWORD || "");
  if (!email || !password) {
    throw new Error("FRAME_LOAD_TEST_EMAIL and FRAME_LOAD_TEST_PASSWORD are required");
  }

  const client = new FrameApiClient(config.baseUrl);
  await client.login(email, password);
  const results = [];

  for (const sourcePlanId of config.planIds) {
    const sourceDetail = await client.getPlan(sourcePlanId);
    const taskDetail = await client.getTask(sourceDetail.plan.taskId);
    const latestPlan = taskDetail.promptOptimization?.plan || null;
    const latestItems = taskDetail.promptOptimization?.items || [];
    const latestItemIds = new Set(latestItems.map((item) => item.id));
    const latestJobs = (taskDetail.jobs || []).filter((job) => (
      latestItemIds.has(job.promptOptimizationItemId)
    ));

    results.push({
      sourcePlanId,
      task: {
        id: taskDetail.task.id,
        title: taskDetail.task.title,
        status: taskDetail.task.status,
        createdAt: taskDetail.task.createdAt,
        updatedAt: taskDetail.task.updatedAt
      },
      latestPlan: latestPlan ? {
        id: latestPlan.id,
        status: latestPlan.status,
        createdAt: latestPlan.createdAt,
        updatedAt: latestPlan.updatedAt,
        promptExecutions: (latestPlan.promptExecutions || []).map(executionSummary)
      } : null,
      latestItemCount: latestItems.length,
      latestJobs: latestJobs.map(jobSummary)
    });
  }

  const validationEvents = (await client.getErrorEvents({
    errorCode: "VALIDATION_ERROR",
    limit: 100
  })).filter((event) => {
    const createdAt = Date.parse(event.createdAt || "");
    return Number.isFinite(createdAt) && createdAt >= from && createdAt <= to;
  });
  const failedPlans = [];
  for (const event of validationEvents) {
    const match = String(event.request?.path || "").match(/\/prompt-optimizations\/(prompt_plan_[^/]+)\/generate$/);
    if (!match) continue;
    const detail = await client.getPlan(match[1]);
    failedPlans.push({
      event: {
        id: event.id,
        createdAt: event.createdAt,
        errorCode: event.errorCode,
        message: event.message,
        failureCategory: event.failureCategory,
        statusCode: event.statusCode,
        request: event.request
      },
      plan: {
        id: detail.plan.id,
        taskId: detail.plan.taskId,
        status: detail.plan.status,
        createdAt: detail.plan.createdAt,
        updatedAt: detail.plan.updatedAt,
        promptExecutions: (detail.plan.promptExecutions || []).map(executionSummary)
      }
    });
  }

  console.log(JSON.stringify({
    mode: "read-only-diagnostic",
    baseUrl: config.baseUrl,
    sourcePlanCount: config.planIds.length,
    results,
    validationEventsMatched: validationEvents.length,
    failedPlans
  }, null, 2));
}

main().catch((error) => {
  console.error(error?.message || String(error));
  process.exitCode = 1;
});
