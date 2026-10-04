const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { spawn } = require("node:child_process");
require("../config/env");
const { createTemporaryPostgresDatabase } = require("./postgresTestDatabase");

async function availablePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitForHealth(baseUrl, child, diagnostics) {
  const startupDeadline = Date.now() + 30000;
  while (Date.now() < startupDeadline) {
    if (child.exitCode !== null) throw new Error(`FRAME child exited with ${child.exitCode}`);
    try {
      const response = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(500) });
      if (response.ok) return;
    } catch (error) {
      // Startup races are expected while the child initializes storage.
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`FRAME child did not become healthy: ${diagnostics() || "no stderr captured"}`);
}

async function request(baseUrl, route, options = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    ...options,
    headers: { ...(options.headers || {}), ...(request.authCookie ? { Cookie: request.authCookie } : {}) }
  });
  return { response, payload: await response.json().catch(() => null) };
}

async function main() {
  const storageDir = await fs.mkdtemp(path.join(os.tmpdir(), "frame-error-event-http-"));
  const testDatabase = await createTemporaryPostgresDatabase(process.env.DATABASE_URL, "frame_error_events");
  const port = await availablePort();
  const child = spawn(process.execPath, [path.join(__dirname, "..", "index.js")], {
    cwd: path.join(__dirname, "..", ".."),
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: "development",
      STORAGE_DRIVER: "postgres",
      DATABASE_URL: testDatabase.connectionString,
      STORAGE_DIR: storageDir,
      AUTH_REQUIRED: "true",
      SESSION_SECRET: "error-event-http-session-secret",
      DEFAULT_ADMIN_EMAIL: "error-event-admin@example.com",
      DEFAULT_ADMIN_PASSWORD: "ErrorEventAdminPassword-2026!",
      DEFAULT_ADMIN_NAME: "Error Event Admin",
      AI_PROVIDER: "apimart",
      PROMPT_PIPELINE_DEFAULT: "legacy_v5",
      PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED: "false",
      FIDELITY_VERIFICATION_ENABLED: "false",
      IDENTITY_CREATIVE_ENABLED: "false",
      VISUAL_PILOT_APPROVAL_KEY_ID: "error-event-http-test",
      VISUAL_PILOT_APPROVAL_SECRET: "error-event-http-test-secret"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    await waitForHealth(baseUrl, child, () => stderr.trim());
    const anonymousAdminPage = await fetch(`${baseUrl}/admin/errors`);
    assert.equal(anonymousAdminPage.status, 401, "the error center never serves production details without login");
    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "error-event-admin@example.com", password: "ErrorEventAdminPassword-2026!" })
    });
    assert.equal(login.status, 200, "the HTTP verifier authenticates before using protected error-event routes");
    request.authCookie = login.headers.get("set-cookie")?.split(";")[0];
    assert.ok(request.authCookie, "authenticated error-event requests carry a session cookie");
    const adminPage = await fetch(`${baseUrl}/admin/errors`, {
      headers: { Cookie: request.authCookie }
    });
    assert.equal(adminPage.status, 200, "an authenticated administrator can open the error center");
    assert.match(adminPage.headers.get("content-type") || "", /text\/html/);
    assert.match(await adminPage.text(), /id="errorCenterRoot"/, "the error center page exposes its application root");
    const reporterResponse = await fetch(`${baseUrl}/errorEventReporter.js`);
    assert.equal(reporterResponse.status, 200, "the browser error reporter is served by FRAME");
    const reporterSource = await reporterResponse.text();
    const browserListeners = {};
    const reportedRequests = [];
    const browserWindow = {
      addEventListener(type, listener) { browserListeners[type] = listener; },
      location: { pathname: "/workspace" },
      fetch: async (url, options) => {
        reportedRequests.push({ url, options });
        return { ok: true };
      }
    };
    vm.runInNewContext(reporterSource, {
      window: browserWindow,
      fetch: browserWindow.fetch,
      navigator: { userAgent: "FRAME contract browser" },
      setTimeout,
      clearTimeout
    });
    browserWindow.FrameErrorReporter.setContext({
      taskId: "task_active_browser",
      jobId: "job_active_browser",
      upstreamTaskId: "task_active_provider"
    });
    browserListeners.error({
      message: "render exploded",
      filename: "https://frame.test/app.js",
      lineno: 12,
      colno: 9,
      error: { stack: "render@https://frame.test/app.js:12:9" }
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(reportedRequests.length, 1, "uncaught browser errors are reported once");
    assert.equal(reportedRequests[0].url, "/api/error-events/client");
    const reportedBody = JSON.parse(reportedRequests[0].options.body);
    assert.equal(reportedBody.sourceUrl, "https://frame.test/app.js");
    assert.equal(reportedBody.taskId, "task_active_browser");
    assert.equal(reportedBody.jobId, "job_active_browser");
    assert.equal(reportedBody.upstreamTaskId, "task_active_provider");

    const browserFailure = await request(baseUrl, "/api/error-events/client", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "Browser render failed Bearer browser-secret",
        stack: "render@https://frame.test/app.js:42:7",
        sourceUrl: "https://frame.test/app.js",
        line: 42,
        column: 7,
        taskId: "task_browser_1",
        metadata: { screenshot: `data:image/png;base64,${"A".repeat(512)}` }
      })
    });
    assert.equal(browserFailure.response.status, 201, "authenticated browser errors are persisted");
    assert.ok(browserFailure.payload.data.errorEventId, "browser reporting returns a correlation ID");

    const browserEvents = await request(baseUrl, "/api/error-events?taskId=task_browser_1");
    assert.equal(browserEvents.response.status, 200, "administrators can query error events");
    assert.equal(browserEvents.payload.data.errorEvents.length, 1);
    const savedBrowserFailure = browserEvents.payload.data.errorEvents[0];
    assert.equal(savedBrowserFailure.source, "browser");
    assert.ok(!JSON.stringify(savedBrowserFailure).includes("browser-secret"));
    assert.ok(!JSON.stringify(savedBrowserFailure).includes("A".repeat(64)));

    const invalid = await request(baseUrl, "/api/error-events/client", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stack: "missing message" })
    });
    assert.equal(invalid.response.status, 400, "malformed browser reports use the normal API error boundary");
    const apiEvents = await request(baseUrl, "/api/error-events?source=api&errorCode=VALIDATION_ERROR");
    assert.equal(apiEvents.payload.data.errorEvents.length, 1, "API exceptions are persisted automatically");
    assert.equal(apiEvents.payload.data.errorEvents[0].request.path, "/api/error-events/client");

    const missingJob = await request(baseUrl, "/api/generation-jobs/job_missing_correlation");
    assert.equal(missingJob.response.status, 404);
    const correlatedApiEvents = await request(baseUrl, "/api/error-events?source=api&jobId=job_missing_correlation");
    assert.equal(correlatedApiEvents.payload.data.errorEvents.length, 1,
      "API route identifiers are persisted even when the thrown error has no details object");

    const invalidStaticTaskAction = await request(baseUrl, "/api/tasks/from-product-card", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    });
    assert.ok(invalidStaticTaskAction.response.status >= 400, "invalid static task actions reach the API error boundary");
    const falseTaskCorrelation = await request(baseUrl, "/api/error-events?source=api&taskId=from-product-card");
    assert.equal(falseTaskCorrelation.payload.data.errorEvents.length, 0,
      "static task action names are never persisted as task IDs");

    console.log(JSON.stringify({ ok: true, cases: 21, storageDir }, null, 2));
  } finally {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
      await new Promise((resolve) => child.once("exit", resolve));
    }
    if (stderr && child.exitCode && child.exitCode !== 0) process.stderr.write(stderr);
    await testDatabase.cleanup();
    await fs.rm(storageDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
