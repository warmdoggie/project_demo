const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const express = require("express");

process.env.AUTH_REQUIRED = "true";
process.env.STORAGE_DRIVER = "json";
process.env.STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "frame-error-event-auth-"));

const errorEventRoutes = require("../routes/errorEvents");
const { ensureDatabase } = require("../repositories/storageRepository");
const { sendError } = require("../utils/response");

function createApp() {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const role = req.headers["x-test-role"];
    req.currentUser = role ? { id: `${role}-user`, role } : null;
    next();
  });
  app.use("/api/error-events", errorEventRoutes);
  app.use((error, req, res, next) => {
    if (error.status && error.code) return sendError(res, error.status, error.code, error.message);
    next(error);
  });
  return app;
}

async function request(baseUrl, route, role, options = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    ...options,
    headers: { ...(options.headers || {}), ...(role ? { "x-test-role": role } : {}) }
  });
  return { response, payload: await response.json().catch(() => null) };
}

async function main() {
  await ensureDatabase();
  const server = await new Promise((resolve) => {
    const listening = createApp().listen(0, "127.0.0.1", () => resolve(listening));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const submitted = await request(baseUrl, "/api/error-events/client", "designer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "designer browser failure" })
    });
    assert.equal(submitted.response.status, 201, "authenticated application roles may report browser errors");
    assert.equal((await request(baseUrl, "/api/error-events", null)).response.status, 401);
    assert.equal((await request(baseUrl, "/api/error-events", "designer")).response.status, 403);
    const admin = await request(baseUrl, "/api/error-events", "admin");
    assert.equal(admin.response.status, 200, "only administrators may read detailed error events");
    assert.equal(admin.payload.data.errorEvents.length, 1);
    process.env.AUTH_REQUIRED = "false";
    assert.equal((await request(baseUrl, "/api/error-events", null)).response.status, 401,
      "admin error-event queries remain protected when optional development auth is disabled");
    assert.equal((await request(baseUrl, "/api/error-events/client", null, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "anonymous browser failure" })
    })).response.status, 401, "browser error ingestion always requires an authenticated application role");
    console.log(JSON.stringify({ ok: true, cases: 7 }, null, 2));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(process.env.STORAGE_DIR, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
