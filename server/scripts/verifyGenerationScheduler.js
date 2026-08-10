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
  const taskByJob = new Map([
    ["a1", "A"], ["a2", "A"], ["b1", "B"],
    ["c1", "C"], ["d1", "D"], ["e1", "E"]
  ]);
  const starts = new Map([...taskByJob.keys()].map((jobId) => [jobId, deferred()]));
  const releases = new Map([...taskByJob.keys()].map((jobId) => [jobId, deferred()]));
  const startOrder = [];
  const activeByTask = new Map();
  let activeGlobal = 0;
  let maxObservedGlobal = 0;
  const maxObservedByTask = new Map();

  const scheduler = createGenerationScheduler({
    globalConcurrency: 4,
    resolveTaskId: async (jobId) => taskByJob.get(jobId),
    runStep: async (jobId) => {
      const taskId = taskByJob.get(jobId);
      startOrder.push(jobId);
      activeGlobal += 1;
      activeByTask.set(taskId, (activeByTask.get(taskId) || 0) + 1);
      maxObservedGlobal = Math.max(maxObservedGlobal, activeGlobal);
      maxObservedByTask.set(taskId, Math.max(maxObservedByTask.get(taskId) || 0, activeByTask.get(taskId)));
      starts.get(jobId).resolve();
      await releases.get(jobId).promise;
      activeGlobal -= 1;
      activeByTask.set(taskId, activeByTask.get(taskId) - 1);
      return { hasMore: false };
    }
  });

  ["a1", "a2", "b1", "c1", "d1", "e1"].forEach((jobId) => scheduler.enqueue(jobId));
  scheduler.enqueue("a1");
  await Promise.all(["a1", "b1", "c1", "d1"].map((jobId) => starts.get(jobId).promise));

  assert.equal(maxObservedGlobal, 4);
  assert.equal(maxObservedByTask.get("A"), 1);
  assert.deepEqual(startOrder.slice(0, 4).map((jobId) => taskByJob.get(jobId)).sort(), ["A", "B", "C", "D"]);
  assert.deepEqual(scheduler.snapshot(), {
    activeCount: 4,
    queuedCount: 2,
    activeTaskIds: ["A", "B", "C", "D"]
  });

  releases.get("a1").resolve();
  await starts.get("e1").promise;
  assert.equal(startOrder.includes("a2"), false, "a blocked same-task job rotates behind waiting tasks");

  ["b1", "c1", "d1", "e1"].forEach((jobId) => releases.get(jobId).resolve());
  await starts.get("a2").promise;
  assert.equal(startOrder.indexOf("e1") < startOrder.indexOf("a2"), true);
  releases.get("a2").resolve();
  await scheduler.whenIdle();
  assert.equal(startOrder.filter((jobId) => jobId === "a1").length, 1, "duplicate enqueue is suppressed");
}

async function verifyTailRequeue() {
  const taskByJob = new Map([["h1", "H"], ["x1", "X"]]);
  const starts = { h1: [deferred(), deferred()], x1: [deferred()] };
  const releases = { h1: [deferred(), deferred()], x1: [deferred()] };
  const attempts = new Map();
  const order = [];
  const scheduler = createGenerationScheduler({
    globalConcurrency: 1,
    resolveTaskId: async (jobId) => taskByJob.get(jobId),
    runStep: async (jobId) => {
      const attempt = attempts.get(jobId) || 0;
      attempts.set(jobId, attempt + 1);
      order.push(`${jobId}:${attempt + 1}`);
      starts[jobId][attempt].resolve();
      await releases[jobId][attempt].promise;
      return { hasMore: jobId === "h1" && attempt === 0 };
    }
  });

  scheduler.enqueue("h1");
  scheduler.enqueue("h1");
  scheduler.enqueue("x1");
  await starts.h1[0].promise;
  releases.h1[0].resolve();
  await starts.x1[0].promise;
  releases.x1[0].resolve();
  await starts.h1[1].promise;
  releases.h1[1].resolve();
  await scheduler.whenIdle();

  assert.deepEqual(order, ["h1:1", "x1:1", "h1:2"]);
  assert.deepEqual(scheduler.recover([]), scheduler.snapshot());
}

async function verifyResolutionRetry() {
  let resolutionAttempts = 0;
  let runCount = 0;
  const errors = [];
  const scheduler = createGenerationScheduler({
    globalConcurrency: 1,
    resolveTaskId: async () => {
      resolutionAttempts += 1;
      if (resolutionAttempts === 1) throw new Error("temporary lookup failure");
      return "R";
    },
    runStep: async () => {
      runCount += 1;
      return { hasMore: false };
    },
    onError: (error, jobId) => errors.push({ message: error.message, jobId })
  });

  scheduler.enqueue("retryable");
  await scheduler.whenIdle();
  scheduler.enqueue("retryable");
  await scheduler.whenIdle();

  assert.deepEqual(errors, [{ message: "temporary lookup failure", jobId: "retryable" }]);
  assert.equal(runCount, 1, "a task lookup failure must not permanently suppress the job ID");
}

async function verifyImmediateStepsReachIdle() {
  let runCount = 0;
  let idleResolved = false;
  const scheduler = createGenerationScheduler({
    globalConcurrency: 4,
    resolveTaskId: async (jobId) => jobId,
    runStep: async () => {
      runCount += 1;
      return { hasMore: false };
    }
  });
  for (let index = 0; index < 20; index += 1) scheduler.enqueue(`immediate_${index}`);
  scheduler.whenIdle().then(() => { idleResolved = true; });
  for (let turn = 0; turn < 200; turn += 1) await Promise.resolve();

  assert.equal(runCount, 20);
  assert.equal(idleResolved, true, "immediately completed steps must clear pending dispatch state");
}

async function main() {
  await verifyGlobalFairness();
  await verifyTailRequeue();
  await verifyResolutionRetry();
  await verifyImmediateStepsReachIdle();
  process.stdout.write(`${JSON.stringify({ ok: true, cases: 14 })}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
