const { rollingWindow } = require("./commerceSyncWindow");

function enabled(value) {
  return String(value || "").trim().toLowerCase() === "true";
}

function interval(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function createCommerceSyncScheduler({
  env = process.env,
  providerMode,
  syncService,
  now = () => new Date(),
  setIntervalImpl = setInterval,
  clearIntervalImpl = clearInterval,
  onError = () => undefined
}) {
  if (!enabled(env.COMMERCE_SYNC_SCHEDULE_ENABLED) || providerMode !== "live") {
    return { started: false, stop() {} };
  }
  const timers = [];
  const schedule = (operation, milliseconds) => {
    const timer = setIntervalImpl(() => {
      Promise.resolve().then(operation).catch(onError);
    }, milliseconds);
    if (typeof timer?.unref === "function") timer.unref();
    timers.push(timer);
  };
  schedule(
    () => syncService.syncCatalog({ actorId: "system", triggerType: "scheduled" }),
    interval(env.COMMERCE_CATALOG_SYNC_INTERVAL_MS, 21_600_000)
  );
  schedule(() => {
    const window = rollingWindow(now().toISOString().slice(0, 10));
    return syncService.syncSales({ ...window, actorId: "system", triggerType: "scheduled" });
  }, interval(env.COMMERCE_SALES_SYNC_INTERVAL_MS, 86_400_000));
  return {
    started: true,
    stop() {
      for (const timer of timers) clearIntervalImpl(timer);
    }
  };
}

module.exports = {
  createCommerceSyncScheduler
};
