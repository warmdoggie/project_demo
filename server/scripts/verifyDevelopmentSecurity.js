const assert = require("assert/strict");
const http = require("http");

process.env.NODE_ENV = "development";
process.env.STORAGE_DRIVER = "postgres";
process.env.DATABASE_URL = "postgresql://frame:unused@127.0.0.1:5432/frame";
process.env.SESSION_SECRET = "development-security-test-secret";
process.env.VISUAL_PILOT_APPROVAL_KEY_ID = "development-security-test-key";
process.env.VISUAL_PILOT_APPROVAL_SECRET = "development-security-test-secret";
process.env.AUTH_REQUIRED = "false";

const storageRepository = require("../repositories/storageRepository");
const authService = require("../services/authService");
const generationRunner = require("../services/generationRunner");
const imageProcessingRunner = require("../services/imageProcessingRunner");
const { developmentVisualPrefillRunner } = require("../services/developmentVisualPrefillRunner");
const visualResearchRunner = require("../services/visualResearchRunner");

let visualResearchRecoveryCalls = 0;

storageRepository.ensureDatabase = async () => ({});
authService.ensureDefaultUser = async () => ({});
generationRunner.recoverInterruptedJobs = async () => ({});
imageProcessingRunner.recoverInterruptedJobs = async () => ({});
developmentVisualPrefillRunner.recoverInterruptedBatches = async () => [];
visualResearchRunner.recoverInterruptedRuns = async () => {
  visualResearchRecoveryCalls += 1;
  return [];
};

function request(server, pathname) {
  const address = server.address();
  return new Promise((resolve, reject) => {
    const outgoing = http.request({
      host: "127.0.0.1",
      port: address.port,
      path: pathname,
      method: "GET"
    }, (response) => {
      response.resume();
      response.on("end", () => resolve(response));
    });
    outgoing.on("error", reject);
    outgoing.end();
  });
}

async function main() {
  const { app, ready } = require("../index");
  await ready;
  assert.equal(visualResearchRecoveryCalls, 1, "visual research recovery must be isolated during the security check");
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });

  try {
    const response = await request(server, "/api/health");
    const imageDirective = response.headers["content-security-policy"]
      .split(";")
      .map((directive) => directive.trim().split(/\s+/))
      .find(([name]) => name === "img-src");
    assert.deepEqual(imageDirective, [
      "img-src",
      "'self'",
      "data:",
      "blob:",
      "https://heci-002.oss-cn-heyuan.aliyuncs.com"
    ]);
    console.log(JSON.stringify({ ok: true, cases: 1 }, null, 2));
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await require("../repositories/postgresRepository").getPool().end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
