const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

async function main() {
  process.env.NODE_ENV = "development";
  process.env.STORAGE_DRIVER = "postgres";
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-precision-region-http-"));
  process.env.AUTH_REQUIRED = "false";
  process.env.AI_PROVIDER = "apimart";
  process.env.PROMPT_PIPELINE_DEFAULT = "legacy_v5";
  process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED = "false";
  process.env.SESSION_SECRET = "precision-region-http-verification-secret";

  const { app, ready } = require("../index");
  ready.catch(() => undefined);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });

  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const response = await fetch(`${baseUrl}/precisionRegionSelection.js`);
    const source = await response.text();
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") || "", /javascript/);
    assert.match(source, /selectionFromPointers/);
    console.log(JSON.stringify({ ok: true, cases: 3 }, null, 2));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
