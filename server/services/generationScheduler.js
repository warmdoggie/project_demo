function createGenerationScheduler({
  globalConcurrency,
  runStep,
  resolveTaskId,
  onError = (error, jobId) => console.error(`[generation-scheduler] ${jobId}`, error)
}) {
  const concurrency = Number(globalConcurrency);
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new TypeError("globalConcurrency must be a positive integer");
  }
  if (typeof runStep !== "function" || typeof resolveTaskId !== "function") {
    throw new TypeError("runStep and resolveTaskId must be functions");
  }

  const queue = [];
  const queuedIds = new Set();
  const activeJobIds = new Set();
  const activeTaskIds = new Set();
  const taskIds = new Map();
  const idleWaiters = [];
  let activeCount = 0;
  let dispatching = false;
  let dispatchPending = false;

  function snapshot() {
    return {
      activeCount,
      queuedCount: queue.length,
      activeTaskIds: [...activeTaskIds]
    };
  }

  function resolveIdleWaiters() {
    if (activeCount || queue.length || dispatching || dispatchPending) return;
    idleWaiters.splice(0).forEach((resolve) => resolve());
  }

  async function taskIdFor(jobId) {
    if (!taskIds.has(jobId)) taskIds.set(jobId, await resolveTaskId(jobId));
    return taskIds.get(jobId);
  }

  function queueAtTail(jobId) {
    queue.push(jobId);
    queuedIds.add(jobId);
  }

  function start(jobId, taskId) {
    activeCount += 1;
    activeJobIds.add(jobId);
    activeTaskIds.add(taskId);
    Promise.resolve()
      .then(() => runStep(jobId))
      .then((result) => {
        if (result?.hasMore) queueAtTail(jobId);
      })
      .catch((error) => onError(error, jobId))
      .finally(() => {
        activeCount -= 1;
        activeJobIds.delete(jobId);
        activeTaskIds.delete(taskId);
        requestDispatch();
      });
  }

  async function dispatch() {
    if (dispatching) return;
    dispatching = true;
    dispatchPending = false;
    try {
      while (activeCount < concurrency && queue.length) {
        const scanLength = queue.length;
        let started = false;
        for (let index = 0; index < scanLength; index += 1) {
          const jobId = queue.shift();
          let taskId;
          try {
            taskId = await taskIdFor(jobId);
          } catch (error) {
            queuedIds.delete(jobId);
            taskIds.delete(jobId);
            onError(error, jobId);
            continue;
          }
          if (activeTaskIds.has(taskId)) {
            queue.push(jobId);
            continue;
          }
          queuedIds.delete(jobId);
          start(jobId, taskId);
          started = true;
          break;
        }
        if (!started) break;
      }
    } catch (error) {
      onError(error);
    } finally {
      dispatching = false;
      if (dispatchPending) {
        dispatchPending = false;
        requestDispatch();
      } else {
        resolveIdleWaiters();
      }
    }
  }

  function requestDispatch() {
    if (dispatching) {
      dispatchPending = true;
      return;
    }
    if (dispatchPending) return;
    dispatchPending = true;
    queueMicrotask(dispatch);
  }

  function enqueue(jobId) {
    if (!jobId || queuedIds.has(jobId) || activeJobIds.has(jobId)) return snapshot();
    queueAtTail(jobId);
    requestDispatch();
    return snapshot();
  }

  function recover(jobIds) {
    jobIds.forEach(enqueue);
    return snapshot();
  }

  function whenIdle() {
    if (!activeCount && !queue.length && !dispatching && !dispatchPending) return Promise.resolve();
    return new Promise((resolve) => idleWaiters.push(resolve));
  }

  return { enqueue, recover, snapshot, whenIdle };
}

module.exports = { createGenerationScheduler };
