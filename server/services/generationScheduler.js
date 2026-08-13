function createGenerationScheduler({
  globalConcurrency,
  taskConcurrency,
  runWork,
  resolveTaskId,
  onError = (error, workId) => console.error(`[generation-scheduler] ${workId}`, error)
}) {
  const concurrency = Number(globalConcurrency);
  const perTaskConcurrency = Number(taskConcurrency);
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new TypeError("globalConcurrency must be a positive integer");
  }
  if (!Number.isInteger(perTaskConcurrency) || perTaskConcurrency < 1 || perTaskConcurrency > concurrency) {
    throw new TypeError("taskConcurrency must be a positive integer no greater than globalConcurrency");
  }
  if (typeof runWork !== "function" || typeof resolveTaskId !== "function") {
    throw new TypeError("runWork and resolveTaskId must be functions");
  }

  const queue = [];
  const queuedIds = new Set();
  const activeWorkIds = new Set();
  const activeTaskCounts = new Map();
  const taskIds = new Map();
  const idleWaiters = [];
  const resolutionRetryDelayMs = 100;
  let activeCount = 0;
  let dispatching = false;
  let dispatchPending = false;

  function snapshot() {
    return {
      activeCount,
      queuedCount: queue.length,
      activeTaskCounts: Object.fromEntries(activeTaskCounts)
    };
  }

  function resolveIdleWaiters() {
    if (activeCount || queue.length || dispatching || dispatchPending) return;
    idleWaiters.splice(0).forEach((resolve) => resolve());
  }

  async function taskIdFor(workId) {
    if (!taskIds.has(workId)) taskIds.set(workId, await resolveTaskId(workId));
    return taskIds.get(workId);
  }

  function queueAtTail(workId) {
    queue.push(workId);
    queuedIds.add(workId);
  }

  function taskHasCapacity(taskId) {
    return (activeTaskCounts.get(taskId) || 0) < perTaskConcurrency;
  }

  function start(workId, taskId) {
    activeCount += 1;
    activeWorkIds.add(workId);
    activeTaskCounts.set(taskId, (activeTaskCounts.get(taskId) || 0) + 1);
    Promise.resolve()
      .then(() => runWork(workId))
      .catch((error) => {
        onError(error, workId);
        if (error.retryBeforeExecution) {
          const timer = setTimeout(() => enqueue(workId), resolutionRetryDelayMs);
          timer.unref?.();
        }
      })
      .finally(() => {
        activeCount -= 1;
        activeWorkIds.delete(workId);
        taskIds.delete(workId);
        const remaining = (activeTaskCounts.get(taskId) || 1) - 1;
        if (remaining) activeTaskCounts.set(taskId, remaining);
        else activeTaskCounts.delete(taskId);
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
          const workId = queue.shift();
          let taskId;
          try {
            taskId = await taskIdFor(workId);
          } catch (error) {
            taskIds.delete(workId);
            onError(error, workId);
            const terminalLookupFailure = error.code === "GENERATION_JOB_NOT_FOUND"
              || (Number(error.status) >= 400 && Number(error.status) < 500);
            if (terminalLookupFailure) {
              queuedIds.delete(workId);
              continue;
            }
            queue.push(workId);
            const timer = setTimeout(requestDispatch, resolutionRetryDelayMs);
            timer.unref?.();
            return;
          }
          if (!taskHasCapacity(taskId)) {
            queue.push(workId);
            continue;
          }
          queuedIds.delete(workId);
          start(workId, taskId);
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

  function enqueue(workId) {
    if (!workId || queuedIds.has(workId) || activeWorkIds.has(workId)) return snapshot();
    queueAtTail(workId);
    requestDispatch();
    return snapshot();
  }

  function recover(workIds) {
    workIds.forEach(enqueue);
    return snapshot();
  }

  function cancel(predicate) {
    if (typeof predicate !== "function") throw new TypeError("cancel predicate must be a function");
    const removed = [];
    for (let index = queue.length - 1; index >= 0; index -= 1) {
      const workId = queue[index];
      if (!predicate(workId)) continue;
      queue.splice(index, 1);
      queuedIds.delete(workId);
      taskIds.delete(workId);
      removed.unshift(workId);
    }
    resolveIdleWaiters();
    return removed;
  }

  function whenIdle() {
    if (!activeCount && !queue.length && !dispatching && !dispatchPending) return Promise.resolve();
    return new Promise((resolve) => idleWaiters.push(resolve));
  }

  return { cancel, enqueue, recover, snapshot, whenIdle };
}

module.exports = { createGenerationScheduler };
