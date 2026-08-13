const assert = require("assert/strict");
const { createGenerationScheduler } = require("../services/generationScheduler");

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function verifyGlobalFairness() {
  const workIds = ["A", "B", "C"].flatMap((taskId) => (
    Array.from({ length: 6 }, (_, index) => `${taskId}:slot_${index + 1}`)
  ));
  const taskByWork = new Map(workIds.map((workId) => [workId, workId.split(":")[0]]));
  const starts = new Map(workIds.map((workId) => [workId, deferred()]));
  const releases = new Map(workIds.map((workId) => [workId, deferred()]));
  const startOrder = [];
  const activeByTask = new Map();
  let activeGlobal = 0;
  let maxObservedGlobal = 0;
  const maxObservedByTask = new Map();

  const scheduler = createGenerationScheduler({
    globalConcurrency: 12,
    taskConcurrency: 6,
    resolveTaskId: async (workId) => taskByWork.get(workId),
    runWork: async (workId) => {
      const taskId = taskByWork.get(workId);
      startOrder.push(workId);
      activeGlobal += 1;
      activeByTask.set(taskId, (activeByTask.get(taskId) || 0) + 1);
      maxObservedGlobal = Math.max(maxObservedGlobal, activeGlobal);
      maxObservedByTask.set(taskId, Math.max(maxObservedByTask.get(taskId) || 0, activeByTask.get(taskId)));
      starts.get(workId).resolve();
      await releases.get(workId).promise;
      activeGlobal -= 1;
      activeByTask.set(taskId, activeByTask.get(taskId) - 1);
    }
  });

  workIds.forEach((workId) => scheduler.enqueue(workId));
  scheduler.enqueue("A:slot_1");
  await Promise.all(workIds.slice(0, 12).map((workId) => starts.get(workId).promise));

  assert.equal(maxObservedGlobal, 12);
  assert.equal(maxObservedByTask.get("A"), 6);
  assert.equal(maxObservedByTask.get("B"), 6);
  assert.equal(startOrder.filter((workId) => taskByWork.get(workId) === "C").length, 0);
  assert.deepEqual(scheduler.snapshot(), {
    activeCount: 12,
    queuedCount: 6,
    activeTaskCounts: { A: 6, B: 6 }
  });

  releases.get("A:slot_1").resolve();
  releases.get("B:slot_1").resolve();
  await Promise.all([starts.get("C:slot_1").promise, starts.get("C:slot_2").promise]);
  assert.equal(maxObservedByTask.get("C"), 2, "waiting work receives released capacity");

  workIds.forEach((workId) => releases.get(workId).resolve());
  await scheduler.whenIdle();
  assert.equal(startOrder.filter((workId) => workId === "A:slot_1").length, 1, "duplicate enqueue is suppressed");
  assert.deepEqual(scheduler.recover([]), scheduler.snapshot());
}

async function verifyResolutionRetry() {
  let resolutionAttempts = 0;
  let runCount = 0;
  const errors = [];
  const scheduler = createGenerationScheduler({
    globalConcurrency: 1,
    taskConcurrency: 1,
    resolveTaskId: async () => {
      resolutionAttempts += 1;
      if (resolutionAttempts === 1) throw new Error("temporary lookup failure");
      return "R";
    },
    runWork: async () => {
      runCount += 1;
    },
    onError: (error, workId) => errors.push({ message: error.message, workId })
  });

  scheduler.enqueue("retryable");
  for (let turn = 0; turn < 100 && runCount === 0; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  assert.deepEqual(errors, [{ message: "temporary lookup failure", workId: "retryable" }]);
  assert.equal(runCount, 1, "a transient task lookup failure should retry without another external enqueue");
}

async function verifyCompletedWorkReleasesTaskCache() {
  let taskId = "A";
  let resolutionAttempts = 0;
  const scheduler = createGenerationScheduler({
    globalConcurrency: 1,
    taskConcurrency: 1,
    resolveTaskId: async () => {
      resolutionAttempts += 1;
      return taskId;
    },
    runWork: async () => {}
  });

  scheduler.enqueue("reusable");
  await scheduler.whenIdle();
  taskId = "B";
  scheduler.enqueue("reusable");
  await scheduler.whenIdle();

  assert.equal(resolutionAttempts, 2, "completed work must release its cached task assignment");
}

async function verifyPreExecutionLookupRetry() {
  let runAttempts = 0;
  let providerSubmissions = 0;
  const errors = [];
  const scheduler = createGenerationScheduler({
    globalConcurrency: 1,
    taskConcurrency: 1,
    resolveTaskId: async () => "A",
    runWork: async () => {
      runAttempts += 1;
      if (runAttempts === 1) {
        const error = new Error("temporary pre-execution lookup failure");
        error.retryBeforeExecution = true;
        throw error;
      }
      providerSubmissions += 1;
    },
    onError: (error, workId) => errors.push({ message: error.message, workId })
  });

  scheduler.enqueue("pre-execution-retry");
  for (let turn = 0; turn < 100 && providerSubmissions === 0; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  assert.equal(runAttempts, 2, "a tagged pre-execution lookup failure should retry automatically");
  assert.equal(providerSubmissions, 1, "pre-execution recovery must not duplicate a provider submission");
  assert.deepEqual(errors, [{ message: "temporary pre-execution lookup failure", workId: "pre-execution-retry" }]);
}

async function verifyImmediateStepsReachIdle() {
  let runCount = 0;
  let idleResolved = false;
  const scheduler = createGenerationScheduler({
    globalConcurrency: 4,
    taskConcurrency: 2,
    resolveTaskId: async (workId) => workId,
    runWork: async () => {
      runCount += 1;
    }
  });
  for (let index = 0; index < 20; index += 1) scheduler.enqueue(`immediate_${index}`);
  scheduler.whenIdle().then(() => { idleResolved = true; });
  for (let turn = 0; turn < 200; turn += 1) await Promise.resolve();

  assert.equal(runCount, 20);
  assert.equal(idleResolved, true, "immediately completed steps must clear pending dispatch state");
}

async function verifyQueuedWorkCanBeCancelled() {
  let releaseActive;
  const started = [];
  const scheduler = createGenerationScheduler({
    globalConcurrency: 1,
    taskConcurrency: 1,
    resolveTaskId: async (workId) => workId.split(":")[0],
    runWork: async (workId) => {
      started.push(workId);
      if (workId === "task_a:active") await new Promise((resolve) => { releaseActive = resolve; });
    }
  });
  scheduler.enqueue("task_a:active");
  scheduler.enqueue("task_a:queued");
  scheduler.enqueue("task_b:queued");
  for (let turn = 0; turn < 50 && !releaseActive; turn += 1) await Promise.resolve();

  assert.deepEqual(scheduler.cancel((workId) => workId.startsWith("task_a:")), ["task_a:queued"]);
  assert.equal(scheduler.snapshot().queuedCount, 1);
  releaseActive();
  await scheduler.whenIdle();
  assert.deepEqual(started, ["task_a:active", "task_b:queued"]);
}

async function main() {
  await verifyGlobalFairness();
  await verifyResolutionRetry();
  await verifyCompletedWorkReleasesTaskCache();
  await verifyPreExecutionLookupRetry();
  await verifyImmediateStepsReachIdle();
  await verifyQueuedWorkCanBeCancelled();
  process.stdout.write(`${JSON.stringify({ ok: true, cases: 21 })}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
