const assert = require("assert/strict");
const path = require("path");
const { spawnSync } = require("child_process");

const scripts = [
  ["task workspace summaries", "verifyTaskWorkspaceSummaries.js", 0],
  ["task submission idempotency", "verifyTaskSubmissionIdempotency.js", 21],
  ["local workspace drafts", "verifyWorkspaceDrafts.js", 8],
  ["workspace coordinator isolation", "verifyWorkspaceCoordinator.js", 7],
  ["multi-task workspace UI", "verifyMultiTaskWorkspaceUi.js", 15],
  ["authenticated workspace summaries and idempotency", "verifyWorkspaceIsolationHttp.js", 61],
  ["task-fair global scheduling", "verifyGenerationScheduler.js", 14],
  ["background generation and restart recovery", "verifyAsyncGeneration.js", 64]
];

let cases = 0;
for (const [name, fileName, expectedCases] of scripts) {
  const result = spawnSync(process.execPath, [path.join(__dirname, fileName)], {
    cwd: path.join(__dirname, "..", ".."),
    encoding: "utf8",
    env: { ...process.env }
  });
  assert.equal(result.status, 0, `${name} failed:\n${result.stderr || result.stdout}`);
  assert.match(result.stdout, /"ok"\s*:\s*true/, `${name} did not report success`);
  cases += expectedCases;
}

process.stdout.write(`${JSON.stringify({ ok: true, suites: scripts.length, cases })}\n`);
