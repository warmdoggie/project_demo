const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

async function main() {
  const storageDir = await fs.mkdtemp(path.join(os.tmpdir(), "frame-error-export-storage-"));
  const reportDir = await fs.mkdtemp(path.join(os.tmpdir(), "frame-error-export-report-"));
  const reportPath = path.join(reportDir, "task-report.md");
  process.env.STORAGE_DRIVER = "json";
  process.env.STORAGE_DIR = storageDir;
  const { recordErrorEvent } = require("../services/errorEventService");
  await recordErrorEvent({
    source: "generation",
    message: "Export this provider failure",
    taskId: "task_export_1",
    jobId: "job_export_1",
    upstreamTaskId: "task_provider_export_1",
    rawResponse: { error: { message: "Detailed provider response" }, token: "export-secret" }
  });
  await recordErrorEvent({
    source: "api",
    message: '<script>alert("report")</script> [open](javascript:alert("report"))',
    taskId: "task_export_1",
    errorCode: "BAD`CODE"
  });
  await recordErrorEvent({ source: "api", message: "Do not export", taskId: "task_other" });

  const result = spawnSync(process.execPath, [
    path.join(__dirname, "exportErrorEvents.js"),
    "--task-id", "task_export_1",
    "--output", reportPath
  ], {
    cwd: path.join(__dirname, "..", ".."),
    env: { ...process.env, STORAGE_DRIVER: "json", STORAGE_DIR: storageDir },
    encoding: "utf8"
  });
  assert.equal(result.status, 0, `export command succeeds: ${result.stderr}`);
  const report = await fs.readFile(reportPath, "utf8");
  assert.match(report, /task_export_1/);
  assert.match(report, /task_provider_export_1/);
  assert.match(report, /Detailed provider response/);
  assert.ok(!report.includes("task_other"), "filters exclude unrelated failures");
  assert.ok(!report.includes("export-secret"), "exports preserve response redaction");
  assert.ok(!report.includes("<script>"), "exports do not preserve active HTML from error messages");
  assert.ok(!report.includes('[open](javascript:'), "exports do not preserve active Markdown links from error messages");
  assert.ok(!report.includes('`BAD`CODE`'), "exported inline values cannot close their Markdown delimiter");
  assert.match(result.stdout, /task-report\.md/);

  await fs.rm(storageDir, { recursive: true, force: true });
  await fs.rm(reportDir, { recursive: true, force: true });
  console.log(JSON.stringify({ ok: true, cases: 10 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
