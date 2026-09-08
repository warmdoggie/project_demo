const assert = require("assert/strict");
const express = require("express");
const { sendError } = require("../utils/response");

process.env.AUTH_REQUIRED = "true";

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function close(server) {
  return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

async function main() {
  const calls = [];
  const versionService = {
    async deleteVersions(versionIds, actor) {
      calls.push({ versionIds, actor });
      return { deletedVersionIds: versionIds, deletedCount: versionIds.length, deletedAssetCount: versionIds.length, storageDeletedCount: versionIds.length, storageRetainedCount: 0, storageCleanupFailedCount: 0 };
    }
  };
  const { createVersionRouter } = require("../routes/versions");
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.currentUser = { id: "user_a", role: req.headers["x-test-role"] || "designer" };
    next();
  });
  app.use("/api/versions", createVersionRouter({ versionService }));
  app.use((error, _req, res, _next) => sendError(res, error.status || 500, error.code || "INTERNAL_ERROR", error.message));
  const server = await listen(app);
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const response = await fetch(`${baseUrl}/api/versions`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ versionIds: ["version_a", "version_a2"] })
    });
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.success, true);
    assert.equal(payload.data.deletedCount, 2);
    assert.deepEqual(calls[0].versionIds, ["version_a", "version_a2"]);
    assert.equal(calls[0].actor.id, "user_a");

    const forbidden = await fetch(`${baseUrl}/api/versions`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json", "X-Test-Role": "reviewer" },
      body: JSON.stringify({ versionIds: ["version_a"] })
    });
    assert.equal(forbidden.status, 403);
    assert.equal(calls.length, 1);

    console.log(JSON.stringify({ ok: true, cases: 7 }, null, 2));
  } finally {
    await close(server);
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
