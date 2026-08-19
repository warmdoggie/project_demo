const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { withTemporaryDirectorySync } = require("./verifyIdentityCreativeRollout");

const PREFIXES = ["frame-network-guard-probe-", "frame-rollout-network-audit-"];

function matchingTempDirectories(prefix) {
  return fs.readdirSync(os.tmpdir(), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(prefix))
    .map((entry) => entry.name)
    .sort();
}

function verifySuccessCleanup(prefix) {
  const before = matchingTempDirectories(prefix);
  const result = withTemporaryDirectorySync(prefix, (directory) => {
    const auditPath = path.join(directory, "audit.jsonl");
    fs.writeFileSync(auditPath, '{"classification":"local"}\n', "utf8");
    return fs.readFileSync(auditPath, "utf8");
  });
  assert.match(result, /"local"/, "Audit results remain available before successful cleanup");
  assert.deepEqual(matchingTempDirectories(prefix), before,
    `${prefix} success leaves the matching TEMP directory count unchanged`);
}

function verifyFailureCleanup(prefix) {
  const before = matchingTempDirectories(prefix);
  assert.throws(() => withTemporaryDirectorySync(prefix, (directory) => {
    fs.writeFileSync(path.join(directory, "malformed.jsonl"), "not-json", "utf8");
    JSON.parse(fs.readFileSync(path.join(directory, "malformed.jsonl"), "utf8"));
  }), SyntaxError, "A deliberate audit parse failure propagates to the verifier");
  assert.deepEqual(matchingTempDirectories(prefix), before,
    `${prefix} failure leaves the matching TEMP directory count unchanged`);
}

function main() {
  const unrelatedDirectory = path.join(os.tmpdir(), `frame-network-guard-probe-unrelated-${crypto.randomUUID()}`);
  const unrelatedFile = path.join(unrelatedDirectory, "keep.txt");
  fs.mkdirSync(unrelatedDirectory);
  fs.writeFileSync(unrelatedFile, "keep", "utf8");
  try {
    for (const prefix of PREFIXES) {
      verifySuccessCleanup(prefix);
      verifyFailureCleanup(prefix);
    }
    assert.equal(fs.readFileSync(unrelatedFile, "utf8"), "keep",
      "Cleanup never removes or rewrites a different TEMP directory and file");
    console.log(JSON.stringify({ ok: true, cases: 9, tempDirectoryDelta: 0 }, null, 2));
  } finally {
    fs.rmSync(unrelatedDirectory, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exit(1);
}
