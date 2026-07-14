const fs = require("fs/promises");
const os = require("os");
const path = require("path");

process.env.STORAGE_DRIVER = "json";
process.env.AI_PROVIDER = "mock";
process.env.MOCK_GENERATION_DELAY_MS = "80";
process.env.GENERATION_CONCURRENCY = "2";

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

async function waitFor(predicate, timeoutMs = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for asynchronous generation state");
}

async function main() {
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-async-generation-"));
  const taskService = require("../services/taskService");
  const generationService = require("../services/generationService");
  const generationRunner = require("../services/generationRunner");

  const task = await taskService.createTask({
    title: "Async suite",
    workflowType: "suite",
    imageTypes: ["main"]
  });
  let rejectedTooManyCandidates = false;
  try {
    await generationService.createGenerationJob(task.id, {
      requestedCount: 7,
      imageType: "main",
      prompt: { userPrompt: "Reject more than six candidates" },
      modelConfig: { provider: "mock" }
    });
  } catch (error) {
    rejectedTooManyCandidates = error.code === "VALIDATION_ERROR";
  }
  expect(rejectedTooManyCandidates, "Suite generation should reject requests above six candidates");

  const started = Date.now();
  const created = await generationService.createGenerationJob(task.id, {
    requestedCount: 6,
    imageType: "main",
    prompt: { userPrompt: "Generate six independent candidates" },
    modelConfig: { provider: "mock" },
    idempotencyKey: "async-suite-contract"
  });
  expect(Date.now() - started < 60, "Creation should return before provider completion");
  expect(created.job.slots.length === 6, "Suite job should expose six slots");
  expect(created.job.slots.every((slot) => slot.status === "queued"), "Every slot should initially be queued");

  const duplicate = await generationService.createGenerationJob(task.id, {
    requestedCount: 6,
    imageType: "main",
    prompt: { userPrompt: "Generate six independent candidates" },
    modelConfig: { provider: "mock" },
    idempotencyKey: "async-suite-contract"
  });
  expect(duplicate.job.id === created.job.id, "Idempotent submission should reuse the existing job");

  generationRunner.enqueueGenerationJob(created.job.id);
  await waitFor(async () => {
    const detail = await generationService.getGenerationJob(created.job.id);
    const succeeded = detail.job.slots.filter((slot) => slot.status === "succeeded").length;
    return succeeded > 0 && succeeded < 6 ? detail : null;
  });
  const complete = await waitFor(async () => {
    const detail = await generationService.getGenerationJob(created.job.id);
    return detail.job.status === "succeeded" ? detail : null;
  });
  expect(complete.versions.length === 6, "Every successful slot should persist one version");
  expect(new Set(complete.versions.map((version) => version.versionNumber)).size === 1, "Suite candidates should share a version number");
  const reopened = await taskService.getTaskDetail(task.id);
  expect(
    reopened.versions.map((version) => version.candidateIndex).join(",") === "1,2,3,4,5,6",
    "Reopened task versions should use deterministic candidate order"
  );

  process.env.MOCK_FAIL_SLOT_INDEX = "2";
  const retryTask = await taskService.createTask({
    title: "Retry suite",
    workflowType: "suite",
    imageTypes: ["main"]
  });
  const retryJob = await generationService.createGenerationJob(retryTask.id, {
    requestedCount: 3,
    imageType: "main",
    prompt: { userPrompt: "Exercise partial failure" },
    modelConfig: { provider: "mock" }
  });
  generationRunner.enqueueGenerationJob(retryJob.job.id);
  const partial = await waitFor(async () => {
    const detail = await generationService.getGenerationJob(retryJob.job.id);
    return detail.job.status === "partial_failed" ? detail : null;
  });
  const preservedIds = partial.versions.map((version) => version.id);
  delete process.env.MOCK_FAIL_SLOT_INDEX;
  const failedSlot = partial.job.slots.find((slot) => slot.status === "failed");
  await generationRunner.retryGenerationSlot(partial.job.id, failedSlot.id);
  const retried = await waitFor(async () => {
    const detail = await generationService.getGenerationJob(partial.job.id);
    return detail.job.status === "succeeded" ? detail : null;
  });
  expect(preservedIds.every((id) => retried.versions.some((version) => version.id === id)), "Retry must preserve successful sibling versions");
  expect(retried.versions.length === 3, "Retry should add only the missing version");

  const interruptedTask = await taskService.createTask({
    title: "Interrupted single",
    workflowType: "single",
    imageTypes: ["main"]
  });
  const interrupted = await generationService.createGenerationJob(interruptedTask.id, {
    requestedCount: 1,
    imageType: "main",
    prompt: { userPrompt: "Exercise startup recovery" },
    modelConfig: { provider: "mock" }
  });
  await generationService.markSlotRunning(interrupted.job.id, interrupted.job.slots[0].id);
  const recoveredIds = await generationRunner.recoverInterruptedJobs();
  const recovered = await generationService.getGenerationJob(interrupted.job.id);
  expect(recoveredIds.includes(interrupted.job.id), "Recovery should report interrupted jobs");
  expect(recovered.job.status === "failed", "An interrupted one-slot job should become retryable failed state");
  expect(recovered.job.slots[0].errorCode === "RUNNER_INTERRUPTED", "Recovered slot should explain the interruption");

  console.log(JSON.stringify({ ok: true, cases: 12 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
