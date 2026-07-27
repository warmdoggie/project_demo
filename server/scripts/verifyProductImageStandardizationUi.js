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
  assert.ok(appSource.includes('data-standardize-asset="${escapeHtml(asset.id)}"'), "Reference cards expose product standardization action");
  assert.ok(appSource.includes("openProductStandardization"), "App connects reference assets to the standardization controller");
  assert.ok(styles.includes(".product-standardization-modal"), "Standardization modal has scoped styling");
  assert.ok(styles.includes(".standardization-preview.checkerboard"), "Checkerboard preview is visibly distinct");
  assert.ok(serverSource.includes('"/productImageStandardization.js"'), "Express serves the frontend controller");

  console.log(JSON.stringify({ ok: true, cases: 31 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
