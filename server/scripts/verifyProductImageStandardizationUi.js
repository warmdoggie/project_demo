const assert = require("assert/strict");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const appSource = fs.readFileSync(path.join(root, "app.js"), "utf8");
const styles = fs.readFileSync(path.join(root, "styles.css"), "utf8");
const serverSource = fs.readFileSync(path.join(root, "server", "index.js"), "utf8");
const { createStandardizationController } = require(path.join(root, "productImageStandardization.js"));

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

async function main() {
  const responses = [
    { job: { id: "image_job_1", status: "queued" } },
    { job: { id: "image_job_1", status: "processing" } },
    {
      job: { id: "image_job_1", status: "awaiting_confirmation", riskFlags: ["SEMITRANSPARENT_BOUNDARY"] },
      outputAssets: [
        { id: "cutout", type: "product_cutout_rgba", url: "/uploads/cutout.png" },
        { id: "mask", type: "product_mask", url: "/uploads/mask.png" },
        { id: "white", type: "product_standard_white", url: "/uploads/white.png" }
      ]
    },
    {
      job: { id: "image_job_1", status: "confirmed", confirmedAt: "2026-07-27T01:00:00.000Z" },
      outputAssets: []
    }
  ];
  const requests = [];
  const scheduled = [];
  const cancelled = [];
  const states = [];
  const controller = createStandardizationController({
    request: async (url, options) => {
      requests.push([url, options?.method || "GET"]);
      return responses.shift();
    },
    schedule: (callback) => {
      scheduled.push(callback);
      return scheduled.length;
    },
    cancelSchedule: (id) => cancelled.push(id),
    pollIntervalMs: 1,
    idempotencyKey: () => "test-idempotency"
  });
  controller.subscribe((state) => states.push(state));

  await controller.start("reference_1");
  assert.equal(controller.getState().phase, "polling");
  assert.equal(scheduled.length, 1, "Queued state schedules one poll");
  await scheduled.shift()();
  await flush();
  assert.equal(controller.getState().job.status, "processing");
  assert.equal(scheduled.length, 1, "Processing replaces rather than duplicates the poll timer");
  await scheduled.shift()();
  await flush();
  assert.equal(controller.getState().phase, "review");
  assert.equal(controller.getState().job.outputAssets.length, 3);
  assert.equal(scheduled.length, 0, "Review state stops polling");
  assert.deepEqual(requests.slice(0, 3), [
    ["/api/assets/reference_1/standardize", "POST"],
    ["/api/image-processing-jobs/image_job_1", "GET"],
    ["/api/image-processing-jobs/image_job_1", "GET"]
  ]);

  await controller.confirm();
  assert.equal(controller.getState().phase, "confirmed");
  assert.equal(requests[3][0], "/api/image-processing-jobs/image_job_1/confirm");
  controller.dispose();
  assert.ok(states.some((state) => state.phase === "review"));

  let retryStarts = 0;
  const retryController = createStandardizationController({
    request: async (url) => {
      if (url.includes("/standardize")) {
        retryStarts += 1;
        return retryStarts === 1
          ? { job: { id: "failed_1", status: "failed", errorMessage: "Service unavailable" } }
          : { job: { id: "retry_2", status: "queued" } };
      }
      throw new Error("Unexpected poll");
    },
    schedule: () => 9,
    cancelSchedule: (id) => cancelled.push(id),
    idempotencyKey: () => `retry-${retryStarts + 1}`
  });
  await retryController.start("reference_2");
  assert.equal(retryController.getState().phase, "failed");
  await retryController.retry();
  assert.equal(retryController.getState().phase, "polling");
  retryController.dispose();
  assert.ok(cancelled.includes(9), "Disposal cancels an active retry poll");

  for (const required of [
    'src="productImageStandardization.js"',
    'id="productStandardizationModal"',
    'id="productStandardizationCheckerboard"',
    'id="productStandardizationWhite"',
    'id="productStandardizationBlack"',
    'id="productStandardizationRisks"',
    'id="productStandardizationRetry"',
    'id="productStandardizationConfirm"',
    'aria-live="polite"'
  ]) assert.ok(html.includes(required), `Missing standardization UI contract: ${required}`);
  assert.ok(
    !appSource.includes('data-standardize-asset="${escapeHtml(asset.id)}"'),
    "Reference cards do not expose the paused product standardization action"
  );
  assert.ok(appSource.includes("openProductStandardization"), "App connects reference assets to the standardization controller");
  assert.ok(styles.includes(".product-standardization-modal"), "Standardization modal has scoped styling");
  assert.ok(styles.includes(".standardization-preview.checkerboard"), "Checkerboard preview is visibly distinct");
  assert.ok(serverSource.includes('"/productImageStandardization.js"'), "Express serves the frontend controller");

  let createProductStandardizationAvailability;
  try {
    ({ createProductStandardizationAvailability } = require(path.join(root, "app.js")));
  } catch {
    createProductStandardizationAvailability = undefined;
  }
  assert.equal(
    typeof createProductStandardizationAvailability,
    "function",
    "App exposes testable standardization availability behavior"
  );
  const availabilityRequests = [];
  const trigger = { hidden: false };
  const status = { hidden: true, textContent: "" };
  let modalOpened = false;
  const availability = createProductStandardizationAvailability({
    request: async (url, options) => {
      availabilityRequests.push([url, options?.method || "GET"]);
      return { enabled: false, reason: "BACKGROUND_REMOVAL_DISABLED" };
    },
    statusElement: status,
    open: async () => {
      modalOpened = true;
      availabilityRequests.push(["/api/assets/reference_1/standardize", "POST"]);
    }
  });
  availability.registerTrigger(trigger);
  await availability.initialize();
  const didOpen = await availability.tryOpen({ id: "reference_1" }, trigger);
  assert.equal(trigger.hidden, true, "Disabled availability hides the actionable trigger");
  assert.equal(status.textContent, "商品图标准化暂未开放");
  assert.equal(status.hidden, false);
  assert.equal(didOpen, false);
  assert.equal(modalOpened, false, "Disabled availability never opens the modal");
  assert.deepEqual(availabilityRequests, [["/api/image-processing/availability", "GET"]]);

  const enabledTrigger = { hidden: true };
  let enabledOpenCount = 0;
  const enabledAvailability = createProductStandardizationAvailability({
    request: async () => ({ enabled: true }),
    statusElement: { hidden: false, textContent: "" },
    open: async () => { enabledOpenCount += 1; }
  });
  enabledAvailability.registerTrigger(enabledTrigger);
  await enabledAvailability.initialize();
  assert.equal(enabledTrigger.hidden, false, "Only an explicit enabled response reveals the trigger");
  assert.equal(await enabledAvailability.tryOpen({ id: "reference_2" }, enabledTrigger), true);
  assert.equal(enabledOpenCount, 1);

  const detachedTrigger = { hidden: false };
  const rerenderedTrigger = { hidden: false };
  const rerenderAvailability = createProductStandardizationAvailability({
    request: async () => ({ enabled: true }),
    statusElement: { hidden: false, textContent: "" },
    open: async () => {}
  });
  rerenderAvailability.registerTrigger(detachedTrigger);
  assert.equal(detachedTrigger.hidden, true);
  rerenderAvailability.clearTriggers();
  rerenderAvailability.registerTrigger(rerenderedTrigger);
  await rerenderAvailability.initialize();
  assert.equal(rerenderedTrigger.hidden, false, "The current render receives availability state");
  assert.equal(detachedTrigger.hidden, true, "A detached trigger must be released before the next render");

  console.log(JSON.stringify({ ok: true, cases: 42 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
