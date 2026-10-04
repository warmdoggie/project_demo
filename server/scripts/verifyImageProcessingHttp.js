const crypto = require("crypto");
const fs = require("fs/promises");
const http = require("http");
const os = require("os");
const path = require("path");
const AdmZip = require("adm-zip");
const sharp = require("sharp");
require("../config/env");
const { createTemporaryPostgresDatabase, endPostgresPoolFully } = require("./postgresTestDatabase");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function pngFixture() {
  return Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lWkV5QAAAABJRU5ErkJggg==",
    "base64"
  );
}

async function verifyPngFixture() {
  const png = pngFixture();
  const { fileTypeFromBuffer } = await import("file-type");
  const detectedType = await fileTypeFromBuffer(png);
  expect(detectedType?.mime === "image/png", "Fixture signature must be detected as image/png");
  const metadata = await sharp(png).metadata();
  expect(metadata.format === "png", "Fixture metadata must identify PNG format");
  expect(metadata.width === 1 && metadata.height === 1, "Fixture metadata must identify a 1-by-1 image");
  console.log(JSON.stringify({ ok: true, fixture: "png", width: metadata.width, height: metadata.height }, null, 2));
}

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function resultBundle() {
  const png = pngFixture();
  const zip = new AdmZip();
  zip.addFile("cutout.png", png);
  zip.addFile("mask.png", png);
  zip.addFile("white.png", png);
  zip.addFile("metadata.json", Buffer.from(JSON.stringify({
    schemaVersion: 1,
    width: 1,
    height: 1,
    modelName: "fake-model",
    modelVersion: "1.2.3",
    durationMs: 5,
    foregroundBoundingBox: [0, 0, 1, 1],
    foregroundAreaRatio: 1,
    semiTransparentRatio: 0,
    riskFlags: ["TOUCHES_IMAGE_EDGE"],
    sha256: {
      "cutout.png": sha256(png),
      "mask.png": sha256(png),
      "white.png": sha256(png)
    }
  })));
  return zip.toBuffer();
}

async function startFakeBackgroundService() {
  const state = { mode: "ready" };
  const server = http.createServer((req, res) => {
    if (req.url === "/health/ready") {
      if (state.mode === "not_ready") {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "not_ready", model: "fake-model" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ready", model: "fake-model" }));
      return;
    }
    if (req.url === "/v1/remove-background" && req.method === "POST") {
      req.resume();
      req.on("end", () => {
        if (state.mode === "fail") {
          res.writeHead(503, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { code: "INFERENCE_FAILED", message: "hidden" } }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/zip" });
        res.end(resultBundle());
      });
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    state,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

async function request(baseUrl, route, options = {}) {
  const response = await fetch(`${baseUrl}${route}`, options);
  const payload = await response.json().catch(() => null);
  return { response, payload };
}

async function pollJob(baseUrl, jobId, cookie, terminalStatuses) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const detail = await request(baseUrl, `/api/image-processing-jobs/${jobId}`, { headers: { Cookie: cookie } });
    const job = detail.payload?.data?.job;
    if (terminalStatuses.includes(job?.status)) return detail.payload.data;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Image processing job ${jobId} did not reach ${terminalStatuses.join("/")}`);
}

async function main() {
  const fakeService = await startFakeBackgroundService();
  const testDatabase = await createTemporaryPostgresDatabase(process.env.DATABASE_URL, "frame_image_http");
  process.env.NODE_ENV = "development";
  process.env.STORAGE_DRIVER = "postgres";
  process.env.DATABASE_URL = testDatabase.connectionString;
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-image-http-"));
  process.env.OBJECT_STORAGE_DRIVER = "local";
  process.env.AUTH_REQUIRED = "true";
  process.env.SESSION_SECRET = "image-http-session-secret";
  process.env.DEFAULT_ADMIN_EMAIL = "image-admin@example.com";
  process.env.DEFAULT_ADMIN_PASSWORD = "ImageAdminPassword-2026!";
  process.env.DEFAULT_ADMIN_NAME = "Image Admin";
  process.env.AI_PROVIDER = "apimart";
  process.env.PROMPT_PIPELINE_DEFAULT = "legacy_v5";
  process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED = "false";
  process.env.VISUAL_ANALYZER_PROVIDER = "mock";
  process.env.CREATIVE_PLANNER_PROVIDER = "mock";
  process.env.COPY_AGENT_PROVIDER = "mock";
  process.env.FIDELITY_PROVIDER = "mock";
  process.env.BACKGROUND_REMOVAL_ENABLED = "true";
  process.env.BACKGROUND_REMOVAL_URL = fakeService.url;
  process.env.BACKGROUND_REMOVAL_SERVICE_TOKEN = "node-test-token";
  process.env.BACKGROUND_REMOVAL_TIMEOUT_MS = "2000";
  process.env.BACKGROUND_REMOVAL_CONCURRENCY = "1";

  const { app, ready } = require("../index");
  const postgresRepository = require("../repositories/postgresRepository");
  await ready;
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const login = await request(baseUrl, "/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: process.env.DEFAULT_ADMIN_EMAIL, password: process.env.DEFAULT_ADMIN_PASSWORD })
    });
    expect(login.response.ok, "Admin login succeeds");
    const adminCookie = login.response.headers.get("set-cookie").split(";")[0];

    async function createUser(email, password, role) {
      const created = await request(baseUrl, "/api/auth/users", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({ email, password, name: role, role })
      });
      expect(created.response.status === 201, `Admin creates ${role}`);
      const signedIn = await request(baseUrl, "/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password })
      });
      return signedIn.response.headers.get("set-cookie").split(";")[0];
    }

    const designerCookie = await createUser("image-designer@example.com", "ImageDesigner-2026!", "designer");
    const reviewerCookie = await createUser("image-reviewer@example.com", "ImageReviewer-2026!", "reviewer");

    const uploadForm = new FormData();
    uploadForm.append("files", new Blob([pngFixture()], { type: "image/png" }), "product.png");
    const uploaded = await request(baseUrl, "/api/reference-assets/upload", {
      method: "POST",
      headers: { Cookie: designerCookie },
      body: uploadForm
    });
    expect(uploaded.response.status === 201, "Designer uploads a reusable product source");
    const source = uploaded.payload.data.assets[0];

    const anonymous = await request(baseUrl, `/api/assets/${source.id}/standardize`, { method: "POST" });
    expect(anonymous.response.status === 401, "Anonymous standardization is rejected");
    const reviewer = await request(baseUrl, `/api/assets/${source.id}/standardize`, {
      method: "POST",
      headers: { Cookie: reviewerCookie }
    });
    expect(reviewer.response.status === 403, "Reviewer cannot start standardization");
    const missing = await request(baseUrl, "/api/assets/missing/standardize", {
      method: "POST",
      headers: { Cookie: designerCookie }
    });
    expect(missing.response.status === 404, "Missing source is rejected");

    const started = await request(baseUrl, `/api/assets/${source.id}/standardize`, {
      method: "POST",
      headers: { Cookie: designerCookie, "Idempotency-Key": "image-ui-click-1" }
    });
    expect(started.response.status === 202, "Standardization starts asynchronously");
    expect(started.payload.data.job.status === "queued", "Start response reports queued state");
    const completed = await pollJob(
      baseUrl,
      started.payload.data.job.id,
      designerCookie,
      ["awaiting_confirmation", "failed"]
    );
    expect(completed.job.status === "awaiting_confirmation", `Successful inference awaits confirmation: ${JSON.stringify(completed.job)}`);
    expect(completed.outputAssets.length === 3, "Polling returns all three derivatives");
    expect(completed.outputAssets.every((asset) => asset.url.startsWith("/uploads/")), "Derivatives use public upload URLs");

    const confirmed = await request(baseUrl, `/api/image-processing-jobs/${completed.job.id}/confirm`, {
      method: "POST",
      headers: { Cookie: designerCookie }
    });
    expect(confirmed.response.ok && confirmed.payload.data.job.status === "confirmed", "Designer confirms result");
    const confirmedAgain = await request(baseUrl, `/api/image-processing-jobs/${completed.job.id}/confirm`, {
      method: "POST",
      headers: { Cookie: designerCookie }
    });
    expect(confirmedAgain.response.ok && confirmedAgain.payload.data.job.confirmedAt === confirmed.payload.data.job.confirmedAt, "Confirmation is idempotent");

    const gifForm = new FormData();
    const gifFixture = Buffer.from("R0lGODlhAgACAIAAAExpcf8AACH5BAUAAAAALAAAAAACAAIAAAICjFMAIfkEBQAAAAAsAAAAAAIAAgCATGlxAAD/AgKMUwA7", "base64");
    gifForm.append("files", new Blob([gifFixture], { type: "image/gif" }), "animated.gif");
    const gifUpload = await request(baseUrl, "/api/reference-assets/upload", {
      method: "POST",
      headers: { Cookie: designerCookie },
      body: gifForm
    });
    const gifStart = await request(baseUrl, `/api/assets/${gifUpload.payload.data.assets[0].id}/standardize`, {
      method: "POST",
      headers: { Cookie: designerCookie }
    });
    expect(gifStart.response.status === 400, "GIF standardization is rejected before queueing");

    fakeService.state.mode = "fail";
    const failedStart = await request(baseUrl, `/api/assets/${source.id}/standardize`, {
      method: "POST",
      headers: { Cookie: designerCookie, "Idempotency-Key": "image-ui-click-failure" }
    });
    const failed = await pollJob(baseUrl, failedStart.payload.data.job.id, designerCookie, ["failed"]);
    expect(failed.job.errorCode === "BACKGROUND_REMOVAL_UNAVAILABLE", "Upstream failure is persisted safely");
    expect(!JSON.stringify(failed).includes("hidden"), "Upstream detail is not exposed");

    fakeService.state.mode = "ready";
    const imageProcessingService = require("../services/imageProcessingService");
    const imageProcessingRunner = require("../services/imageProcessingRunner");
    const repository = require("../repositories/storageRepository");
    const designerActor = { id: source.ownerUserId, role: "designer" };
    const stale = await imageProcessingService.createJob(source.id, {
      actorId: "user_designer",
      idempotencyKey: "image-stale-recovery"
    }, designerActor);
    await imageProcessingService.claimJob(stale.id, "dead-worker", 30_000);
    await repository.updateDatabase((db) => ({
      ...db,
      imageProcessingJobs: db.imageProcessingJobs.map((job) => job.id === stale.id ? {
        ...job,
        leaseExpiresAt: "2026-07-26T00:00:00.000Z"
      } : job)
    }));
    const recoveredIds = await imageProcessingRunner.recoverInterruptedJobs();
    expect(recoveredIds.includes(stale.id), "Startup recovery enqueues a stale processing job");
    const recovered = await pollJob(baseUrl, stale.id, designerCookie, ["awaiting_confirmation", "failed"]);
    expect(recovered.job.status === "awaiting_confirmation", "Recovered job completes once Python is ready");

    fakeService.state.mode = "not_ready";
    const unavailable = await request(baseUrl, "/api/image-processing/availability", {
      headers: { Cookie: designerCookie }
    });
    expect(unavailable.response.ok, "Availability endpoint remains readable while Python is not ready");
    expect(unavailable.payload.data.ready === false, "Availability reports Python not ready");

    console.log(JSON.stringify({ ok: true, cases: 24, storageDir: process.env.STORAGE_DIR }, null, 2));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fakeService.close();
    await endPostgresPoolFully(postgresRepository.getPool());
    await testDatabase.cleanup();
  }
}

const run = process.argv.includes("--verify-png-fixture") ? verifyPngFixture : main;
run().catch((error) => {
  console.error(error);
  process.exit(1);
});
