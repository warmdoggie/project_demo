const assert = require("assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const fsPromises = require("fs/promises");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { Readable } = require("stream");

const projectRoot = path.join(__dirname, "..", "..");
const backupKey = "frame/backups/postgres/2026/08/2026-08-01-023000.sql.gz";

function readRequired(relativePath) {
  const absolutePath = path.join(projectRoot, relativePath);
  assert(fs.existsSync(absolutePath), `${relativePath} must exist`);
  return fs.readFileSync(absolutePath, "utf8");
}

function extractShellFunction(source, name) {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = source.match(new RegExp(`^${escapedName}\\(\\) \\{\\r?\\n[\\s\\S]*?^\\}`, "m"));
  assert(match, `Shell script must define ${name}()`);
  return match[0];
}

function bashCommand() {
  const gitBash = "C:\\Program Files\\Git\\bin\\bash.exe";
  return process.platform === "win32" && fs.existsSync(gitBash) ? gitBash : "bash";
}

function runBashHarness(source, args = []) {
  return spawnSync(bashCommand(), ["-s", "--", ...args], {
    cwd: projectRoot,
    encoding: "utf8",
    env: process.env,
    input: source
  });
}

function shellTokens(line) {
  const tokens = [];
  let token = "";
  let quote = "";
  let escaped = false;

  function flush() {
    if (token) tokens.push(token);
    token = "";
  }

  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (escaped) {
      token += character;
      escaped = false;
    } else if (character === "\\" && quote !== "'") {
      escaped = true;
    } else if (quote) {
      if (character === quote) quote = "";
      else token += character;
    } else if (character === "'" || character === '"') {
      quote = character;
    } else if (/\s/.test(character)) {
      flush();
    } else if ("|;&<>()".includes(character)) {
      flush();
      const pair = `${character}${line[index + 1] || ""}`;
      if (["||", "&&", ">>", "<<"].includes(pair)) {
        tokens.push(pair);
        index += 1;
      } else {
        tokens.push(character);
      }
    } else if (character === "#" && !token) {
      break;
    } else {
      token += character;
    }
  }
  assert.equal(quote, "", `Unclosed shell quote in: ${line}`);
  assert.equal(escaped, false, `Trailing shell escape in: ${line}`);
  flush();
  return tokens;
}

function parseShell(source) {
  const logicalLines = source.replace(/\\\r?\n\s*/g, " ").split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  return logicalLines.map((line) => ({ line, tokens: shellTokens(line) }));
}

function hasSequence(tokens, sequence) {
  let cursor = 0;
  for (const token of tokens) {
    if (token === sequence[cursor]) cursor += 1;
    if (cursor === sequence.length) return true;
  }
  return false;
}

function requireStatement(statements, sequence, message) {
  const index = statements.findIndex(({ tokens }) => {
    let structuralTokens = tokens;
    for (let depth = 0; depth < 3; depth += 1) {
      structuralTokens = structuralTokens.flatMap((token) => {
        if (!token.includes("$(") && !token.includes(" ")) return [token];
        try {
          return shellTokens(token);
        } catch (_error) {
          return [token];
        }
      });
    }
    return hasSequence(tokens, sequence) || hasSequence(structuralTokens, sequence);
  });
  assert.notEqual(index, -1, message);
  return index;
}

function assignmentValue(statements, name) {
  const prefix = `${name}=`;
  const statement = statements.find(({ tokens }) => tokens.some((token) => token.startsWith(prefix)));
  return statement?.tokens.find((token) => token.startsWith(prefix))?.slice(prefix.length);
}

function parseIni(source) {
  const result = {};
  let section;
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const sectionMatch = line.match(/^\[([^\]]+)\]$/);
    if (sectionMatch) {
      section = sectionMatch[1];
      result[section] ||= {};
      continue;
    }
    assert(section, `INI assignment outside a section: ${line}`);
    const separator = line.indexOf("=");
    assert(separator > 0, `Invalid INI assignment: ${line}`);
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    result[section][key] ||= [];
    result[section][key].push(value);
  }
  return result;
}

function iniValue(parsed, section, key) {
  const values = parsed[section]?.[key];
  assert(values, `[${section}] ${key} must be set`);
  assert.equal(values.length, 1, `[${section}] ${key} must be set once`);
  return values[0];
}

function parseLogrotate(source) {
  const lines = source.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  assert(lines[0].endsWith("{"), "Logrotate must start with a path block");
  assert.equal(lines.at(-1), "}", "Logrotate path block must close");
  const block = { path: lines[0].slice(0, -1).trim(), directives: new Map(), postrotate: [] };
  let inPostrotate = false;
  for (const line of lines.slice(1, -1)) {
    if (line === "postrotate") {
      assert.equal(inPostrotate, false, "Nested postrotate blocks are invalid");
      inPostrotate = true;
    } else if (line === "endscript") {
      assert.equal(inPostrotate, true, "endscript requires postrotate");
      inPostrotate = false;
    } else if (inPostrotate) {
      block.postrotate.push(shellTokens(line));
    } else {
      const [name, ...values] = shellTokens(line);
      assert(name, `Invalid logrotate directive: ${line}`);
      block.directives.set(name, values);
    }
  }
  assert.equal(inPostrotate, false, "postrotate must end with endscript");
  return block;
}

function bashPath(absolutePath) {
  return absolutePath.replace(/\\/g, "/").replace(/^([A-Za-z]):\//, (_match, drive) => `/${drive.toLowerCase()}/`);
}

async function verifyUploadBehavior(uploadModule, temporaryRoot) {
  const sourcePath = path.join(temporaryRoot, "source.sql.gz");
  const source = Buffer.from("compressed-postgres-backup");
  await fsPromises.writeFile(sourcePath, source);
  const events = [];
  let stored;
  const objectStorage = {
    async putFile(input) {
      events.push("putFile");
      const chunks = [];
      for await (const chunk of fs.createReadStream(input.filePath, { highWaterMark: 5 })) chunks.push(Buffer.from(chunk));
      stored = Buffer.concat(chunks);
      return { key: input.key, size: stored.length };
    },
    async exists() {
      events.push("exists");
      return true;
    },
    async getObjectStream() {
      events.push("getObjectStream");
      return { body: Readable.from([stored.subarray(0, 7), stored.subarray(7)]) };
    }
  };
  const result = await uploadModule.uploadPostgresBackup(
    { sourcePath, objectKey: backupKey },
    { objectStorage, fs: fsPromises }
  );
  assert.deepEqual(events, ["putFile", "exists", "getObjectStream"], "Upload must stream from file, check existence, then stream-verify downloaded bytes");
  assert.deepEqual(stored, source, "Upload must store the complete backup bytes");
  assert.match(result.sha256, /^[a-f0-9]{64}$/, "Upload must report a SHA-256 digest");

  const failedSource = path.join(temporaryRoot, "failed.sql.gz");
  await fsPromises.writeFile(failedSource, source);
  const falseVerificationStorage = {
    async putFile() {},
    async exists() { return false; },
    async getObjectStream() { throw new Error("must not read an object that does not exist"); }
  };
  await assert.rejects(
    uploadModule.uploadPostgresBackup(
      { sourcePath: failedSource, objectKey: backupKey },
      { objectStorage: falseVerificationStorage, fs: fsPromises }
    ),
    /verification/i
  );
  assert.equal(await fsPromises.readFile(failedSource, "utf8"), source.toString(), "A failed upload must preserve the local backup");

  const tamperedStorage = {
    async putFile() {},
    async exists() { return true; },
    async getObjectStream() { return { body: Readable.from([Buffer.from("tam"), Buffer.from("pered")]) }; }
  };
  await assert.rejects(
    uploadModule.uploadPostgresBackup(
      { sourcePath, objectKey: backupKey },
      { objectStorage: tamperedStorage, fs: fsPromises }
    ),
    /digest|bytes|verification/i
  );
  await assert.rejects(
    uploadModule.uploadPostgresBackup(
      { sourcePath, objectKey: "frame/backups/postgres/../../secret.sql.gz" },
      { objectStorage, fs: fsPromises }
    ),
    /backup key/i
  );
  await assert.rejects(
    uploadModule.uploadPostgresBackup(
      { sourcePath: "relative.sql.gz", objectKey: backupKey },
      { objectStorage, fs: fsPromises }
    ),
    /absolute/i
  );

  const exitCode = await uploadModule.main(
    ["node", "uploadPostgresBackup.js", failedSource, backupKey],
    { objectStorage: falseVerificationStorage, fs: fsPromises, log() {}, error() {} }
  );
  assert.equal(exitCode, 1, "Upload CLI must return nonzero when verification fails");
}

async function verifyDownloadBehavior(downloadModule, temporaryRoot) {
  const destinationPath = path.join(temporaryRoot, "restore", "backup.sql.gz");
  const source = Buffer.from("downloaded-postgres-backup");
  const trustedSha256 = "ded5dfa3eed159f5885922a2c69d76867545dbab18622db7e1b2795adb9f25b5";
  let reads = 0;
  const objectStorage = {
    async getObjectStream({ key }) {
      reads += 1;
      assert.equal(key, backupKey);
      return { body: Readable.from([source.subarray(0, 4), source.subarray(4, 13), source.subarray(13)]) };
    },
    async getObject() {
      throw new Error("Download must not request an unbounded object buffer");
    }
  };
  const result = await downloadModule.downloadPostgresBackup(
    { objectKey: backupKey, destinationPath, expectedSha256: trustedSha256, production: false },
    { objectStorage, fs: fsPromises, randomBytes: () => Buffer.from("a1b2c3", "hex") }
  );
  assert.equal(reads, 1, "Download must fetch exactly the approved object");
  assert.deepEqual(await fsPromises.readFile(destinationPath), source, "Download must atomically publish the complete object");
  assert.equal(result.bytes, source.length, "Download must report the published byte count");

  await assert.rejects(
    downloadModule.downloadPostgresBackup(
      { objectKey: backupKey, destinationPath, expectedSha256: trustedSha256, production: false },
      { objectStorage, fs: fsPromises, randomBytes: () => Buffer.from("d4e5f6", "hex") }
    ),
    /exist|overwrite/i
  );
  assert.deepEqual(await fsPromises.readFile(destinationPath), source, "Download must never overwrite an existing destination");

  const outsidePath = path.join(temporaryRoot, "outside.sql.gz");
  await assert.rejects(
    downloadModule.downloadPostgresBackup(
      { objectKey: backupKey, destinationPath: outsidePath, expectedSha256: trustedSha256, production: true },
      { objectStorage, fs: fsPromises }
    ),
    /restore directory/i
  );
  assert.equal(reads, 1, "Invalid or existing destinations must be rejected before object storage is read");
  await assert.rejects(
    downloadModule.downloadPostgresBackup(
      { objectKey: "frame/tasks/not-a-backup.sql.gz", destinationPath: path.join(temporaryRoot, "bad.sql.gz"), expectedSha256: trustedSha256, production: false },
      { objectStorage, fs: fsPromises }
    ),
    /backup key/i
  );

  await assert.rejects(
    downloadModule.downloadPostgresBackup(
      { objectKey: backupKey, destinationPath: "/var/backups/frame/restore/config-check.sql.gz", expectedSha256: trustedSha256, production: true },
      {
        objectStorage,
        fs: fsPromises,
        env: { NODE_ENV: "production", OBJECT_STORAGE_DRIVER: "local", OSS_BUCKET: "other", OSS_PREFIX: "other/" }
      }
    ),
    /private object storage configuration/i,
    "Production download must reject non-approved object storage before touching the destination"
  );

  const mismatchPath = path.join(temporaryRoot, "restore", "mismatch.sql.gz");
  await assert.rejects(
    downloadModule.downloadPostgresBackup(
      { objectKey: backupKey, destinationPath: mismatchPath, expectedSha256: "0".repeat(64), production: false },
      { objectStorage, fs: fsPromises, randomBytes: () => Buffer.from("010203", "hex") }
    ),
    /trusted SHA-256|checksum/i
  );
  await assert.rejects(fsPromises.access(mismatchPath), /ENOENT/, "Checksum mismatch must never publish the downloaded object");
}

function verifyChildProcessInjection(verifierModule) {
  const calls = [];
  verifierModule.verifyBashSyntax(["first.sh", "second.sh"], (command, args) => {
    calls.push({ command, args });
    return { status: 0, stderr: "" };
  });
  assert.deepEqual(calls, [
    { command: "bash", args: ["-n", "first.sh"] },
    { command: "bash", args: ["-n", "second.sh"] }
  ], "Shell syntax verification must parse every artifact without executing it");
  assert.throws(
    () => verifierModule.verifyBashSyntax(["broken.sh"], () => ({ status: 2, stderr: "syntax error" })),
    /broken\.sh.*syntax error/i,
    "Shell syntax failures must fail the verifier"
  );
}

function verifyRestoreMetaCommandRuntime() {
  const restoreSource = readRequired("deploy/scripts/restore-postgres.sh");
  const guard = extractShellFunction(restoreSource, "scan_dump_forbidden_meta_commands");
  const disableErrexit = guard.indexOf("set +e");
  const captureStatuses = guard.indexOf("PIPESTATUS");
  const restoreErrexit = guard.indexOf("set -e");
  assert(disableErrexit !== -1 && disableErrexit < captureStatuses && captureStatuses < restoreErrexit,
    "Restore scan must capture PIPESTATUS immediately between disabling and restoring errexit");

  for (const testCase of [
    { gzipStatus: 0, grepStatus: 1, allowed: true },
    { gzipStatus: 1, grepStatus: 1, allowed: false },
    { gzipStatus: 0, grepStatus: 2, allowed: false },
    { gzipStatus: 0, grepStatus: 0, allowed: false }
  ]) {
    const result = runBashHarness(`
set -Eeuo pipefail
BACKUP_FILE=/unused/backup.sql.gz
GZIP_STATUS=${testCase.gzipStatus}
GREP_STATUS=${testCase.grepStatus}
gzip() { return "$GZIP_STATUS"; }
grep() { return "$GREP_STATUS"; }
notify_failure() { printf 'NOTIFIED\\n' >&2; exit "$1"; }
${guard}
scan_dump_forbidden_meta_commands
printf 'PSQL_RAN\\n'
`);
    assert.equal(result.error, undefined, "Git Bash must be available for restore guard runtime verification");
    if (testCase.allowed) {
      assert.equal(result.status, 0, `gzip=${testCase.gzipStatus}, grep=${testCase.grepStatus} must be the safe no-match result: ${result.stderr}`);
      assert.equal(result.stdout, "PSQL_RAN\n", "Only the safe no-match result may continue toward psql");
      assert.doesNotMatch(result.stderr, /NOTIFIED/, "Safe no-match result must not notify");
    } else {
      assert.notEqual(result.status, 0, `gzip=${testCase.gzipStatus}, grep=${testCase.grepStatus} must fail closed`);
      assert.match(result.stderr, /NOTIFIED/, "Every forbidden or scan-error result must notify");
      assert.doesNotMatch(result.stdout, /PSQL_RAN/, "Forbidden or scan-error results must not continue toward psql");
    }
  }
}

function verifyRestoreLockRuntime() {
  const restoreSource = readRequired("deploy/scripts/restore-postgres.sh");
  const acquireLock = extractShellFunction(restoreSource, "acquire_restore_lock");
  for (const testCase of [
    { name: "available", flockStatus: 0, expectedStatus: 0, continued: true },
    { name: "competing-process", flockStatus: 1, expectedStatus: 75, continued: false }
  ]) {
    const result = runBashHarness(`
set -Eeuo pipefail
LOCK_FILE="$1/${testCase.name}.lock"
flock() { return ${testCase.flockStatus}; }
notify_failure() { printf 'LOCKED\\n' >&2; exit "$1"; }
${acquireLock}
acquire_restore_lock
printf 'CONTINUED\\n'
`, [bashPath(os.tmpdir())]);
    assert.equal(result.error, undefined, "Git Bash must be available for restore lock verification");
    assert.equal(result.status, testCase.expectedStatus, `${testCase.name} restore lock result must be deterministic`);
    assert.equal(result.stdout.includes("CONTINUED"), testCase.continued, "Only the lock owner may continue toward restore side effects");
    if (!testCase.continued) assert.match(result.stderr, /LOCKED/, "A competing restore must fail through the notification boundary");
  }
}

function withStubbedNotificationHook(functionSource) {
  const stubbed = functionSource
    .replace("/srv/frame/app/notify-ops.sh", "notify_ops")
    .replace("$NOTIFY_HOOK", "notify_ops");
  assert.notEqual(stubbed, functionSource, "Health failure handler must call the fixed notification hook");
  return stubbed;
}

function verifyHealthFailureRuntime() {
  const healthSource = readRequired("deploy/scripts/check-frame.sh");
  for (const testCase of [
    { name: "notify_unexpected", call: "notify_unexpected 7 42", exitCode: 7 },
    { name: "fail_check", call: "fail_check 'disk command failed' 2", exitCode: 2 }
  ]) {
    const handler = withStubbedNotificationHook(extractShellFunction(healthSource, testCase.name));
    const ordered = runBashHarness(`
set -Eeuo pipefail
notify_ops() { printf 'NOTIFY:%s:%s\\n' "$1" "$2" >&2; }
${handler}
${testCase.call}
`);
    assert.equal(ordered.error, undefined, "Git Bash must be available for health handler runtime verification");
    assert.equal(ordered.status, testCase.exitCode, `${testCase.name} must preserve its requested exit status`);
    assert.match(ordered.stderr, /^NOTIFY:/, `${testCase.name} must notify before writing its journal summary`);

    const brokenJournal = runBashHarness(`
set -Eeuo pipefail
notify_ops() { printf 'NOTIFIED_BEFORE_BROKEN_JOURNAL\\n'; }
${handler}
exec 2>/dev/full
${testCase.call}
`);
    assert.equal(brokenJournal.error, undefined, "Git Bash must be available for broken-journal verification");
    assert.equal(brokenJournal.status, testCase.exitCode, `${testCase.name} must exit as requested even when journal output fails`);
    assert.equal(brokenJournal.stdout, "NOTIFIED_BEFORE_BROKEN_JOURNAL\n", `${testCase.name} must notify even when its later journal write fails`);
  }
}

function verifyHealthFinalOutputRuntime() {
  const healthSource = readRequired("deploy/scripts/check-frame.sh");
  const lines = healthSource.split(/\r?\n/);
  const trapInstall = lines.find((line) => line === "trap 'notify_unexpected \"$?\" \"$LINENO\"' ERR");
  const finalOutputIndex = lines.findIndex((line) => line.includes('"status":"ok","diskPercent"'));
  assert(trapInstall, "Health must install its unexpected-failure ERR trap");
  assert.notEqual(finalOutputIndex, -1, "Health must write its final success journal summary");
  const lastCompletedCheck = lines.slice(0, finalOutputIndex).lastIndexOf("fi");
  const finalPrelude = lines.slice(lastCompletedCheck + 1, finalOutputIndex).filter(Boolean).join("\n");
  const finalOutput = lines[finalOutputIndex];
  const handler = withStubbedNotificationHook(extractShellFunction(healthSource, "notify_unexpected"));
  const result = runBashHarness(`
set -Eeuo pipefail
notify_ops() { printf 'FINAL_OUTPUT_NOTIFY\\n' >&2; }
${handler}
${trapInstall}
  DISK_PERCENT=10
  NOW_EPOCH=200
  BACKUP_SUCCESS_EPOCH=100
  BACKUP_AGE_SECONDS=100
${finalPrelude}
exec 1>/dev/full
${finalOutput}
`);
  assert.equal(result.error, undefined, "Git Bash must be available for final-output runtime verification");
  assert.notEqual(result.status, 0, "A failed final health journal write must remain a health failure");
  assert.match(result.stderr, /^FINAL_OUTPUT_NOTIFY/m, "A failed final health journal write must notify through the ERR handler");
  assert.doesNotMatch(finalPrelude, /trap\s+-\s+ERR/, "Health must keep the ERR trap active through final success output");
}

function verifyBackupMarkerAgeRuntime() {
  const healthSource = readRequired("deploy/scripts/check-frame.sh");
  const ageFunction = extractShellFunction(healthSource, "backup_age_seconds");
  for (const testCase of [
    { name: "exact-36-hours", now: 200000, backup: 70400, expectedStatus: 0, expectedAge: "129600" },
    { name: "just-over-36-hours", now: 200000, backup: 70399, expectedStatus: 3 },
    { name: "future-at-tolerance", now: 200000, backup: 200300, expectedStatus: 0, expectedAge: "0" },
    { name: "future-beyond-tolerance", now: 200000, backup: 200301, expectedStatus: 2 }
  ]) {
    const result = runBashHarness(`
set -Eeuo pipefail
BACKUP_MAX_AGE_SECONDS=129600
BACKUP_FUTURE_SKEW_SECONDS=300
${ageFunction}
backup_age_seconds ${testCase.backup} ${testCase.now}
`);
    assert.equal(result.error, undefined, "Git Bash must be available for backup marker age verification");
    assert.equal(result.status, testCase.expectedStatus, `${testCase.name} must use the documented age boundary`);
    if (testCase.expectedAge !== undefined) assert.equal(result.stdout.trim(), testCase.expectedAge);
  }
}

function verifyReleaseHealthPayloadRuntime() {
  const releaseSource = readRequired("deploy/scripts/release.sh");
  const containerFunction = extractShellFunction(releaseSource, "health_payload_matches");
  const localFunction = containerFunction.replace("docker exec -i frame-app node", "node");
  assert.notEqual(localFunction, containerFunction, "Release health parsing must run inside the existing app container");
  const expectedSha = "0123456789abcdef0123456789abcdef01234567";
  for (const testCase of [
    { name: "exact", payload: { success: true, data: { status: "ok", version: expectedSha } }, accepted: true },
    { name: "wrong-version", payload: { success: true, data: { status: "ok", version: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" } }, accepted: false },
    { name: "wrong-status", payload: { success: true, data: { status: "starting", version: expectedSha } }, accepted: false },
    { name: "false-success", payload: { success: false, data: { status: "ok", version: expectedSha } }, accepted: false },
    { name: "substring-only", raw: '{"message":"\\\"status\\\":\\\"ok\\\"","version":"' + expectedSha + '"}', accepted: false },
    { name: "malformed", raw: '{"success":true', accepted: false }
  ]) {
    const payload = testCase.raw || JSON.stringify(testCase.payload);
    const result = runBashHarness(`
set -Eeuo pipefail
${localFunction}
health_payload_matches '${payload}' '${expectedSha}'
`);
    assert.equal(result.error, undefined, "Git Bash and Node must be available for release health parsing verification");
    assert.equal(result.status === 0, testCase.accepted, `${testCase.name} health payload acceptance must be structural and SHA-bound`);
  }
}

function verifyBackupRetentionRuntime(temporaryRoot) {
  const backupSource = readRequired("deploy/scripts/backup-postgres.sh");
  const retentionLine = backupSource.split(/\r?\n/).find((line) => line.startsWith("find \"$VERIFIED_DIR\""));
  assert(retentionLine, "Backup must define one verified-file retention command");
  const verifiedDir = path.join(temporaryRoot, "retention", "verified");
  fs.mkdirSync(verifiedDir, { recursive: true });
  const withinBoundary = path.join(verifiedDir, "within-seven-days.sql.gz");
  const expiredBackup = path.join(verifiedDir, "expired.sql.gz");
  const recentChecksum = path.join(verifiedDir, "recent.sql.gz.sha256");
  const unrelated = path.join(verifiedDir, "incident-note.txt");
  for (const file of [withinBoundary, expiredBackup, recentChecksum, unrelated]) fs.writeFileSync(file, "fixture\n");
  const nowSeconds = Date.now() / 1000;
  fs.utimesSync(withinBoundary, nowSeconds - 10079 * 60, nowSeconds - 10079 * 60);
  fs.utimesSync(expiredBackup, nowSeconds - 10082 * 60, nowSeconds - 10082 * 60);
  fs.utimesSync(recentChecksum, nowSeconds - 60, nowSeconds - 60);
  fs.utimesSync(unrelated, nowSeconds - 20000 * 60, nowSeconds - 20000 * 60);
  const rewritten = retentionLine.replace("$VERIFIED_DIR", bashPath(verifiedDir));
  const result = runBashHarness(`set -Eeuo pipefail\n${rewritten}\n`);
  assert.equal(result.error, undefined, "Git Bash must be available for retention boundary verification");
  assert.equal(result.status, 0, `Retention command must execute against isolated files: ${result.stderr}`);
  assert.equal(fs.existsSync(withinBoundary), true, "Verified files within the final seven-day minute must be retained");
  assert.equal(fs.existsSync(expiredBackup), false, "Verified backups older than seven days must be deleted without an extra day bucket");
  assert.equal(fs.existsSync(recentChecksum), true, "Recent checksums must be retained");
  assert.equal(fs.existsSync(unrelated), true, "Retention must not delete unrelated incident evidence");
}

function verifyBackupTemporaryCleanupRuntime(temporaryRoot) {
  const backupSource = readRequired("deploy/scripts/backup-postgres.sh");
  const cleanupFunction = extractShellFunction(backupSource, "cleanup_unpublished_temporaries");
  const cleanupRoot = path.join(temporaryRoot, "backup-cleanup");
  fs.mkdirSync(cleanupRoot, { recursive: true });
  const temporaryBackup = path.join(cleanupRoot, ".backup.tmp");
  const temporaryChecksum = path.join(cleanupRoot, ".checksum.tmp");
  const completedStaging = path.join(cleanupRoot, "2026-08-01-023000.sql.gz");
  const unrelatedHiddenEvidence = path.join(cleanupRoot, ".operator-evidence.tmp");
  for (const file of [temporaryBackup, temporaryChecksum, completedStaging, unrelatedHiddenEvidence]) fs.writeFileSync(file, "fixture\n");
  const result = runBashHarness(`
set -Eeuo pipefail
TEMP_BACKUP='${bashPath(temporaryBackup)}'
TEMP_CHECKSUM='${bashPath(temporaryChecksum)}'
SUCCESS_TEMP=''
${cleanupFunction}
trap cleanup_unpublished_temporaries EXIT
exit 17
`);
  assert.equal(result.error, undefined, "Git Bash must be available for backup cleanup verification");
  assert.equal(result.status, 17, "Temporary cleanup must preserve the original backup failure status");
  assert.equal(fs.existsSync(temporaryBackup), false, "Unpublished hidden backup temporary must be removed");
  assert.equal(fs.existsSync(temporaryChecksum), false, "Unpublished hidden checksum temporary must be removed");
  assert.equal(fs.existsSync(completedStaging), true, "Completed named staging backup must survive a later upload failure");
  assert.equal(fs.existsSync(unrelatedHiddenEvidence), true, "Cleanup must not remove untracked incident evidence");
}

const rootOperationAssets = [
  "deploy/docker-compose.production.yml",
  "deploy/gitlab/compose.override.yml",
  "deploy/gitlab/gitlab-proxy.rb",
  "deploy/logrotate/frame-nginx",
  "deploy/nginx/frame.heciai.net.bootstrap.conf",
  "deploy/nginx/frame.heciai.net.conf",
  "deploy/nginx/gitlab.heciai.net.bootstrap.conf",
  "deploy/nginx/gitlab.heciai.net.conf",
  "deploy/nginx/shared-tls.conf",
  "deploy/nginx/shared-ingress-default-reject.conf",
  "deploy/scripts/backup-postgres.sh",
  "deploy/scripts/bootstrap-ubuntu.sh",
  "deploy/scripts/certbot-deploy-hook.sh",
  "deploy/scripts/check-frame.sh",
  "deploy/scripts/frame-operations.sh",
  "deploy/scripts/frame-mihomo-refresh.sh",
  "deploy/scripts/frame-mihomo-rollback.sh",
  "deploy/scripts/mihomo-stage-a.sh",
  "deploy/scripts/mihomo-fixed-socks5.sh",
  "deploy/scripts/mihomo-stage-b.sh",
  "deploy/scripts/mihomo-stage-b-update.sh",
  "deploy/scripts/mihomo-subscription-rotate.sh",
  "deploy/scripts/release.sh",
  "deploy/scripts/restore-postgres.sh",
  "deploy/scripts/switch-shared-ingress.sh",
  "deploy/systemd/frame-backup.service",
  "deploy/systemd/frame-backup.timer",
  "deploy/systemd/frame-health.service",
  "deploy/systemd/frame-health.timer",
  "deploy/mihomo/config.stage-a.yaml",
  "deploy/mihomo/config.stage-b.yaml",
  "deploy/systemd/mihomo.service",
  "deploy/systemd/frame-mihomo-refresh.service",
  "deploy/systemd/frame-mihomo-refresh.timer",
  "deploy/systemd/frame-mihomo-rollback.service",
  "deploy/systemd/frame-mihomo-rollback.timer",
  "deploy/systemd/resolved-frame-mihomo.conf"
];

function verifyRootOperationsArtifact() {
  const source = readRequired("deploy/scripts/frame-operations.sh");
  const statements = parseShell(source);
  assert.deepEqual(statements[0].tokens, ["set", "-Eeuo", "pipefail"], "Root operations launcher must enable strict shell mode first");
  assert.equal(assignmentValue(statements, "REPO_DIR"), "/srv/frame/app");
  assert.equal(assignmentValue(statements, "OPERATIONS_ROOT"), "/usr/local/lib/frame-operations");
  assert.equal(assignmentValue(statements, "LAUNCHER_PATH"), "/usr/local/sbin/frame-operations");
  requireStatement(statements, ["sudo", "-u", "frame-deploy", "--", "git", "-c", "safe.directory=$REPO_DIR", "--no-replace-objects", "-C", "$REPO_DIR"], "The installer must narrowly trust the root-owned checkout while disabling replacement objects for every approved-object read");
  assert.doesNotMatch(source, /git config[^\n]*(?:--global|--system)[^\n]*safe\.directory/, "The installer must not persist a global or system safe.directory exception");
  requireStatement(statements, ["cat-file", "blob", "$candidate:deploy/scripts/frame-operations.sh"], "The fixed launcher must export the candidate's own installer before interpreting its asset list");
  requireStatement(statements, ["/usr/bin/bash", "$CANDIDATE_INSTALLER", "--install-candidate", "$candidate"], "The fixed launcher must execute the exact candidate installer");
  requireStatement(statements, ["cat-file", "blob", "$candidate:$asset"], "The installer must export each fixed asset from the approved exact object");
  const launcherPublish = requireStatement(statements,
    ["atomic_install", "$release_directory/deploy/scripts/frame-operations.sh", "$LAUNCHER_PATH", "0755"],
    "The candidate installer must atomically publish the validated snapshot launcher");
  const currentPublish = requireStatement(statements,
    ["mv", "-T", "--", "$current_temporary", "$CURRENT_LINK"],
    "The current snapshot pointer must publish atomically");
  assert(launcherPublish < currentPublish, "The validated v3 launcher must publish before the current snapshot pointer changes");
  requireStatement(statements, ["exec", "/usr/bin/bash", "$snapshot/deploy/scripts/frame-operations.sh", "$@"], "The fixed trampoline must delegate dispatch to the published candidate launcher without interpreting future verbs");
  requireStatement(statements, ["require_checkout_candidate", "$2"], "Launcher bootstrap dispatch must require an explicit exact checkout candidate");
  requireStatement(statements, ["atomic_install", "$release_directory/deploy/nginx/shared-tls.conf", "$NGINX_SNIPPETS_DIRECTORY/frame-shared-tls.conf", "0644"], "The installer must publish the reviewed TLS policy from the approved snapshot");
  requireStatement(statements, ["install", "-d", "-o", "root", "-g", "root", "-m", "0755", "$CERTBOT_DEPLOY_DIRECTORY"], "The installer must create trusted Certbot deploy-hook ancestry without installing checkout bytes");
  requireStatement(statements, ["/usr/bin/env", "-i", "PATH=/usr/sbin:/usr/bin:/sbin:/bin", "/usr/bin/bash", "$OPERATIONS_SNAPSHOT_ROOT/deploy/scripts/mihomo-stage-a.sh", "--snapshot-sha", "$candidate", "$@"], "Mihomo Stage A must execute only the snapshot-owned script with a clean fixed environment and exact snapshot SHA");
  requireStatement(statements, ["/usr/bin/env", "-i", "PATH=/usr/sbin:/usr/bin:/sbin:/bin", "/usr/bin/bash", "$OPERATIONS_SNAPSHOT_ROOT/deploy/scripts/mihomo-stage-b.sh", "--snapshot-sha", "$candidate"], "Mihomo Stage B must execute only the snapshot-owned script with a clean fixed environment and exact snapshot SHA");
  requireStatement(statements, ["/usr/bin/env", "-i", "PATH=/usr/sbin:/usr/bin:/sbin:/bin", "/usr/bin/bash", "$OPERATIONS_SNAPSHOT_ROOT/deploy/scripts/mihomo-stage-b-update.sh", "--snapshot-sha", "$candidate"], "Mihomo Stage B update must execute only the snapshot-owned script with a clean fixed environment and exact snapshot SHA");
  requireStatement(statements, ["atomic_install", "$MIHOMO_AUTHORIZED_SHA_TEMPORARY", "$MIHOMO_AUTHORIZATION_ROOT/snapshot-sha", "0444"], "Mihomo Stage A authorization must publish the exact validated snapshot SHA outside the candidate snapshot");
  requireStatement(statements, ["atomic_install", "$MIHOMO_AUTHORIZED_MANIFEST_TEMPORARY", "$MIHOMO_AUTHORIZATION_ROOT/manifest.sha256", "0444"], "Mihomo Stage A authorization must publish the validated snapshot-manifest digest outside the candidate snapshot");
  assert.doesNotMatch(source, /git\s+(?:archive|checkout-index)|find\s+"?\$REPO_DIR|exec\s+[^\n]*\$REPO_DIR/, "The fixed installer must not discover or execute arbitrary checkout paths");
  assert.doesNotMatch(source, /\/srv\/frame\/app\/deploy\/scripts\/mihomo-stage-a\.sh/, "Mihomo Stage A must never execute the mutable checkout script");
  for (const asset of rootOperationAssets) assert(source.includes(`"${asset}"`), `Root operations manifest must include ${asset}`);
  assert.match(source, /^\s*install\)$/m, "Root operations launcher must expose the fixed install dispatch");
  for (const verb of ["bootstrap", "release", "backup", "restore", "check", "switch", "mihomo-stage-a", "mihomo-stage-b", "mihomo-stage-b-update"]) {
    assert.match(source, new RegExp(`^\\s*${verb}\\)` , "m"), `Root operations launcher must explicitly dispatch ${verb}`);
  }
}

function verifyRootOperationsRuntime(temporaryRoot) {
  const source = readRequired("deploy/scripts/frame-operations.sh");
  const fixtureRoot = path.join(temporaryRoot, "root-operations");
  const repository = path.join(fixtureRoot, "repo");
  const operationsRoot = path.join(fixtureRoot, "usr-local-lib", "frame-operations");
  const launcherPath = path.join(fixtureRoot, "usr-local-sbin", "frame-operations");
  const systemdDirectory = path.join(fixtureRoot, "etc", "systemd", "system");
  const logrotatePath = path.join(fixtureRoot, "etc", "logrotate.d", "frame-nginx");
  const snippetsDirectory = path.join(fixtureRoot, "etc", "nginx", "snippets");
  const certbotDeployDirectory = path.join(fixtureRoot, "etc", "letsencrypt", "renewal-hooks", "deploy");
  const lockDirectory = path.join(fixtureRoot, "run", "lock", "frame-operations-install.lock.d");
  const eventFile = path.join(fixtureRoot, "events");
  fs.mkdirSync(repository, { recursive: true });
  fs.mkdirSync(path.dirname(launcherPath), { recursive: true });
  fs.mkdirSync(path.dirname(lockDirectory), { recursive: true });
  fs.writeFileSync(eventFile, "");

  const rewritten = source
    .replace(/^REPO_DIR=.*$/m, `REPO_DIR="${bashPath(repository)}"`)
    .replace(/^OPERATIONS_ROOT=.*$/m, `OPERATIONS_ROOT="${bashPath(operationsRoot)}"`)
    .replace(/^LAUNCHER_PATH=.*$/m, `LAUNCHER_PATH="${bashPath(launcherPath)}"`)
    .replace(/^SYSTEMD_DIRECTORY=.*$/m, `SYSTEMD_DIRECTORY="${bashPath(systemdDirectory)}"`)
    .replace(/^LOGROTATE_PATH=.*$/m, `LOGROTATE_PATH="${bashPath(logrotatePath)}"`)
    .replace(/^NGINX_SNIPPETS_DIRECTORY=.*$/m, `NGINX_SNIPPETS_DIRECTORY="${bashPath(snippetsDirectory)}"`)
    .replace(/^CERTBOT_DEPLOY_DIRECTORY=.*$/m, `CERTBOT_DEPLOY_DIRECTORY="${bashPath(certbotDeployDirectory)}"`)
    .replace(/^LOCK_DIRECTORY=.*$/m, `LOCK_DIRECTORY="${bashPath(lockDirectory)}"`)
    .replace('[[ -L "$CURRENT_LINK" ]] || die "current root operations pointer is missing or not a symlink"',
      '[[ -f "$CURRENT_LINK" ]] || die "current root operations pointer is missing or not a symlink"');
  const legacyTrampoline = rewritten
    .replace(/^FRAME_OPERATIONS_TRAMPOLINE_VERSION=.*$/m, "FRAME_OPERATIONS_TRAMPOLINE_VERSION=2")
    .replace('  "deploy/scripts/certbot-deploy-hook.sh"\n', "");
  assert.notEqual(legacyTrampoline, rewritten, "Cross-version fixture must remove one future asset from the old trampoline");
  const futureSnapshotLauncher = rewritten.replace(
    "    mihomo-stage-a)\n",
    "    future-operation)\n      [[ \"$#\" -eq 1 ]] || die \"future-operation requires one argument\"\n      printf 'future-operation %s\\n' \"$1\"\n      return\n      ;;\n    mihomo-stage-a)\n"
  );
  assert.notEqual(futureSnapshotLauncher, rewritten, "Future-verb fixture must add one snapshot-only operation");
  fs.writeFileSync(launcherPath, legacyTrampoline, { mode: 0o755 });

  for (const asset of rootOperationAssets) {
    const target = path.join(repository, asset);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (asset === "deploy/scripts/frame-operations.sh") fs.writeFileSync(target, futureSnapshotLauncher);
    else if (asset === "deploy/scripts/check-frame.sh") fs.writeFileSync(target, "#!/usr/bin/env bash\nprintf 'approved-check\\n'\n");
    else if (asset === "deploy/scripts/mihomo-stage-a.sh") fs.writeFileSync(target, "#!/usr/bin/env bash\n[[ -z \"${MIHOMO_TEST_ESCAPE:-}\" ]] || exit 82\nprintf 'mihomo-stage-a %s\\n' \"$*\"\n");
    else if (asset.endsWith(".sh")) fs.writeFileSync(target, "#!/usr/bin/env bash\nexit 0\n");
    else fs.copyFileSync(path.join(projectRoot, asset), target);
  }

  const git = (args, options = {}) => {
    const result = spawnSync("git", args, { cwd: repository, encoding: "utf8", ...options });
    assert.equal(result.status, 0, `Git fixture command failed: git ${args.join(" ")}\n${result.stderr}`);
    return result.stdout.trim();
  };
  git(["init", "--quiet"]);
  git(["config", "user.name", "Frame Test"]);
  git(["config", "user.email", "frame-test@example.invalid"]);
  git(["add", "."]);
  git(["commit", "--quiet", "-m", "approved snapshot"]);
  const approvedSha = git(["rev-parse", "HEAD"]);
  const safeDirectoryHarness = `
REPO_DIR='${bashPath(repository)}'
sudo() {
  [[ "$1 $2 $3 $4" == "-u frame-deploy -- git" ]] || return 91
  shift 4
  GIT_TEST_ASSUME_DIFFERENT_OWNER=1 command git "$@"
}
export -f sudo
${extractShellFunction(source, "run_trusted_git")}
run_trusted_git rev-parse --verify 'HEAD^{commit}'
run_trusted_git --no-optional-locks status --porcelain --untracked-files=normal
`;
  const safeDirectoryResult = runBashHarness(safeDirectoryHarness);
  assert.equal(safeDirectoryResult.status, 0,
    `The frame-deploy Git wrapper must narrowly allow the root-owned checkout: ${safeDirectoryResult.stderr}`);
  assert.equal(safeDirectoryResult.stdout, `${approvedSha}\n`,
    "The scoped safe.directory path must preserve exact HEAD and clean-status output");
  const approvedHealth = fs.readFileSync(path.join(repository, "deploy/systemd/frame-health.service"), "utf8");
  const originalBlob = git(["rev-parse", `${approvedSha}:deploy/systemd/frame-health.service`]);
  const maliciousHealth = "[Service]\nExecStart=/bin/sh -c 'malicious replacement'\n";
  const replacementBlob = git(["hash-object", "-w", "--stdin"], { input: maliciousHealth });
  git(["replace", originalBlob, replacementBlob]);
  fs.rmSync(path.join(repository, "deploy/systemd/frame-health.service"));
  git(["add", "-u"]);
  git(["commit", "--quiet", "-m", "incomplete snapshot"]);
  const incompleteSha = git(["rev-parse", "HEAD"]);

  const harnessFor = (launcherSource) => `
HARNESS_EVENTS='${bashPath(eventFile)}'
HARNESS_MUTATE_CURRENT="\${HARNESS_MUTATE_CURRENT:-false}"
HARNESS_FAIL_CURRENT_PUBLICATION="\${HARNESS_FAIL_CURRENT_PUBLICATION:-false}"
HARNESS_FAIL_LAUNCHER_PUBLICATION="\${HARNESS_FAIL_LAUNCHER_PUBLICATION:-false}"
id() { [[ "\${1:-}" == -u ]] && printf '0\\n'; }
sudo() {
  printf 'sudo %s\\n' "$*" >> "$HARNESS_EVENTS"
  [[ "$1 $2 $3 $4" == "-u frame-deploy -- git" ]] || return 91
  shift 4
  command git "$@"
}

chown() { :; }
install() {
  local directory=false mode="" argument
  local -a operands=()
  while [[ "$#" -gt 0 ]]; do
    case "$1" in
      -o|-g) shift 2 ;;
      -m) mode="$2"; shift 2 ;;
      -d) directory=true; shift ;;
      --) shift ;;
      *) operands+=("$1"); shift ;;
    esac
  done
  if [[ "$directory" == true ]]; then
    for argument in "\${operands[@]}"; do command mkdir -p -- "$argument"; [[ -z "$mode" ]] || command chmod "$mode" "$argument"; done
  else
    command cp -- "\${operands[0]}" "\${operands[1]}"
    [[ -z "$mode" ]] || command chmod "$mode" "\${operands[1]}"
  fi
}
ln() {
  local target="\${@: -2:1}" link="\${@: -1}"
  printf '%s\\n' "$target" > "$link"
}
realpath() {
  local target="\${@: -1}"
  if [[ "$target" == "$CURRENT_LINK" && -f "$CURRENT_LINK" ]]; then
    local relative
    IFS= read -r relative < "$CURRENT_LINK"
    printf '%s/%s\\n' "$OPERATIONS_ROOT" "$relative"
    if [[ "$HARNESS_MUTATE_CURRENT" == true ]]; then printf 'releases/malicious\\n' > "$CURRENT_LINK"; fi
  else
    command realpath "$@"
  fi
}
stat() {
  if [[ "$1 $2" == "-c %u:%g:%a" ]]; then
    local mode target="\${@: -1}"
    if [[ "$target" == "$OPERATIONS_ROOT/authorizations/mihomo-stage-a" ]]; then
      printf '0:0:700\\n'
    else
      mode="$(command stat -c '%a' "$target")" || return 1
      printf '0:0:%s\\n' "$mode"
    fi
  else
    command stat "$@"
  fi
}
systemctl() { printf 'systemctl %s\\n' "$*" >> "$HARNESS_EVENTS"; }
mv() {
  if [[ "$HARNESS_FAIL_CURRENT_PUBLICATION" == true && "\${@: -1}" == "$CURRENT_LINK" ]]; then return 97; fi
  if [[ "$HARNESS_FAIL_LAUNCHER_PUBLICATION" == true && "\${@: -1}" == "$LAUNCHER_PATH" ]]; then return 98; fi
  command mv "$@"
}
export HARNESS_EVENTS HARNESS_MUTATE_CURRENT HARNESS_FAIL_CURRENT_PUBLICATION HARNESS_FAIL_LAUNCHER_PUBLICATION
export -f id sudo chown install ln realpath stat systemctl mv
${launcherSource}
`;
  const harness = harnessFor(rewritten);
  const legacyHarness = harnessFor(legacyTrampoline);

  const incomplete = runBashHarness(harness, ["install", incompleteSha]);
  assert.notEqual(incomplete.status, 0, "A candidate missing one fixed asset must fail installation");
  assert.match(incomplete.stderr, /approved operations candidate is missing deploy\/systemd\/frame-health\.service/);
  assert.equal(fs.existsSync(path.join(operationsRoot, "current")), false, "Failed extraction must not publish current");

  git(["--no-replace-objects", "checkout", "--quiet", "--detach", approvedSha]);
  fs.writeFileSync(eventFile, "");
  const installed = runBashHarness(legacyHarness, ["install", approvedSha]);
  assert.equal(installed.status, 0, `Approved snapshot installation must succeed: ${installed.stderr}`);
  const releaseDirectory = path.join(operationsRoot, "releases", approvedSha);
  assert.equal(fs.readFileSync(path.join(releaseDirectory, "deploy/systemd/frame-health.service"), "utf8"), approvedHealth,
    "A real refs/replace blob must not change approved snapshot bytes");
  assert.notEqual(fs.readFileSync(path.join(releaseDirectory, "deploy/systemd/frame-health.service"), "utf8"), maliciousHealth);
  assert.equal(fs.existsSync(path.join(releaseDirectory, "deploy/scripts/certbot-deploy-hook.sh")), true,
    "An old trampoline must let the candidate installer export a newly introduced asset");
  const gitEvents = fs.readFileSync(eventFile, "utf8").split(/\r?\n/).filter((line) => line.startsWith("sudo "));
  assert(gitEvents.length > rootOperationAssets.length, "The installer fixture must execute real Git object reads");
  assert(gitEvents.every((line) => line.includes(` git -c safe.directory=${bashPath(repository)} --no-replace-objects -C `)),
    "Every installer Git invocation must narrowly trust the checkout and disable replacement objects");
  assert.equal(fs.readFileSync(path.join(operationsRoot, "current"), "utf8"), `releases/${approvedSha}\n`, "Current must point at the approved immutable release");
  assert.equal(fs.readFileSync(launcherPath, "utf8"), futureSnapshotLauncher,
    "A v2 fixed trampoline must atomically upgrade to the validated candidate's v3 launcher");
  assert.match(fs.readFileSync(launcherPath, "utf8"), /^FRAME_OPERATIONS_TRAMPOLINE_VERSION=3$/m,
    "The installed fixed trampoline must advertise the v3 delegation contract");

  fs.writeFileSync(path.join(repository, "deploy", "scripts", "check-frame.sh"), "#!/usr/bin/env bash\nprintf 'future-check\\n'\n");
  git(["add", "deploy/scripts/check-frame.sh"]);
  git(["commit", "--quiet", "-m", "future candidate"]);
  const futureSha = git(["rev-parse", "HEAD"]);
  const failedPublication = runBashHarness(`export HARNESS_FAIL_CURRENT_PUBLICATION=true\n${legacyHarness}`, ["install", futureSha]);
  assert.notEqual(failedPublication.status, 0, "A failed atomic current publication must fail candidate installation");
  assert.equal(fs.readFileSync(path.join(operationsRoot, "current"), "utf8"), `releases/${approvedSha}\n`,
    "A publication fault must leave the previous current snapshot authoritative");
  assert.equal(fs.readFileSync(launcherPath, "utf8"), futureSnapshotLauncher,
    "A current publication fault must retain the already validated v3 trampoline");

  fs.writeFileSync(launcherPath, legacyTrampoline, { mode: 0o755 });
  const failedLauncherPublication = runBashHarness(`export HARNESS_FAIL_LAUNCHER_PUBLICATION=true\n${legacyHarness}`, ["install", futureSha]);
  assert.notEqual(failedLauncherPublication.status, 0, "A failed atomic launcher publication must fail candidate installation");
  assert.equal(fs.readFileSync(path.join(operationsRoot, "current"), "utf8"), `releases/${approvedSha}\n`,
    "A launcher publication fault must leave the previous current snapshot authoritative");
  assert.equal(fs.readFileSync(launcherPath, "utf8"), legacyTrampoline,
    "A launcher publication fault must retain the previous fixed trampoline bytes");

  const maliciousDirectory = path.join(operationsRoot, "releases", "malicious", "deploy", "scripts");
  fs.mkdirSync(maliciousDirectory, { recursive: true });
  fs.writeFileSync(path.join(maliciousDirectory, "check-frame.sh"), "#!/usr/bin/env bash\nprintf 'malicious-check\\n'\n");
  const dispatched = runBashHarness(`export HARNESS_MUTATE_CURRENT=true\n${legacyHarness}`, ["check"]);
  assert.equal(dispatched.status, 0, `Pinned dispatch must succeed: ${dispatched.stderr}`);
  assert.equal(dispatched.stdout, "approved-check\n", "Changing current during dispatch must not change the pinned script version");
  const unknown = runBashHarness(legacyHarness, ["../../bin/sh"]);
  assert.notEqual(unknown.status, 0, "The root launcher must reject arbitrary dispatch paths");

  fs.writeFileSync(path.join(operationsRoot, "current"), `releases/${approvedSha}\n`);
  fs.writeFileSync(launcherPath, futureSnapshotLauncher, { mode: 0o755 });
  const installedHarness = harnessFor(fs.readFileSync(launcherPath, "utf8"));
  const futureVerb = runBashHarness(installedHarness, ["future-operation", "accepted"]);
  assert.equal(futureVerb.status, 0, `The v3 trampoline must delegate a future snapshot verb: ${futureVerb.stderr}`);
  assert.equal(futureVerb.stdout, "future-operation accepted\n");
  const snapshotUnknown = runBashHarness(installedHarness, ["not-implemented"]);
  assert.notEqual(snapshotUnknown.status, 0, "The current snapshot must remain fail-closed for an unimplemented verb");
  assert.match(snapshotUnknown.stderr, /unknown root operations command: not-implemented/);
  const invalidUppercaseVerb = runBashHarness(installedHarness, ["Future-Operation"]);
  assert.notEqual(invalidUppercaseVerb.status, 0, "The fixed trampoline must reject a future verb containing uppercase characters");

  const optionVerb = runBashHarness(legacyHarness, ["--mihomo-stage-a"]);
  assert.notEqual(optionVerb.status, 0, "The root launcher must reject options as operation verbs");
  const forgedSha = runBashHarness(legacyHarness, ["mihomo-stage-a", "--snapshot-sha", futureSha]);
  assert.notEqual(forgedSha.status, 0, "Mihomo Stage A must reject caller-supplied snapshot authorization");

  fs.writeFileSync(path.join(operationsRoot, "current"), `releases/${approvedSha}\n`);
  const mihomoDispatch = runBashHarness(`export MIHOMO_TEST_ESCAPE=1\n${legacyHarness}`, ["mihomo-stage-a"]);
  assert.equal(mihomoDispatch.status, 0, `Mihomo Stage A snapshot dispatch must succeed: ${mihomoDispatch.stderr}`);
  assert.equal(mihomoDispatch.stdout, `mihomo-stage-a --snapshot-sha ${approvedSha}\n`,
    "Mihomo Stage A must receive only the pinned snapshot SHA and preserve its inherited terminal descriptors");
  const authorizationRoot = path.join(operationsRoot, "authorizations", "mihomo-stage-a");
  assert.equal(fs.readFileSync(path.join(authorizationRoot, "snapshot-sha"), "utf8"), `${approvedSha}\n`,
    "Mihomo Stage A authorization must bind the exact current snapshot SHA");
  const manifestDigest = crypto.createHash("sha256").update(fs.readFileSync(path.join(releaseDirectory, "manifest.sha256"))).digest("hex");
  assert.equal(fs.readFileSync(path.join(authorizationRoot, "manifest.sha256"), "utf8"), `${manifestDigest}  ${approvedSha}/manifest.sha256\n`,
    "Mihomo Stage A authorization must bind the validated current snapshot manifest outside the snapshot");
}

function verifyCertbotDeployHookRuntime() {
  const source = readRequired("deploy/scripts/certbot-deploy-hook.sh");
  const statements = parseShell(source);
  assert.deepEqual(statements[0].tokens, ["set", "-Eeuo", "pipefail"], "Certbot deploy hook must use strict shell mode");
  assert.equal(assignmentValue(statements, "NGINX_BIN"), "/usr/sbin/nginx");
  assert.equal(assignmentValue(statements, "SYSTEMCTL_BIN"), "/usr/bin/systemctl");
  const syntax = requireStatement(statements, ["$NGINX_BIN", "-t"], "Deploy hook must validate Nginx first");
  const reload = requireStatement(statements, ["$SYSTEMCTL_BIN", "reload", "nginx"], "Deploy hook must reload Nginx after validation");
  assert(syntax < reload, "Deploy hook must validate before reload");
  const rewritten = source
    .replace(/^NGINX_BIN=.*$/m, "NGINX_BIN=nginx")
    .replace(/^SYSTEMCTL_BIN=.*$/m, "SYSTEMCTL_BIN=systemctl");
  const harness = `
set -Eeuo pipefail
EVENTS=""
id() { [[ "\${1:-}" == -u ]] && printf '0\\n'; }
nginx() { EVENTS+="nginx $*|"; [[ "\${FAIL_NGINX:-false}" != true ]]; }
systemctl() { EVENTS+="systemctl $*|"; }
${rewritten}
printf '%s\\n' "$EVENTS"
`;
  const success = runBashHarness(harness);
  assert.equal(success.status, 0, `Certbot deploy hook must succeed against isolated stubs: ${success.stderr}`);
  assert.equal(success.stdout, "nginx -t|systemctl reload nginx|\n");
  const failure = runBashHarness(`export FAIL_NGINX=true\n${harness}`);
  assert.notEqual(failure.status, 0, "Failed Nginx validation must fail the deploy hook");
  assert.doesNotMatch(failure.stdout, /systemctl reload nginx/, "Failed validation must prevent reload");
}

function verifyBootstrapEnvironmentMigrationRuntime(temporaryRoot) {
  const source = readRequired("deploy/scripts/bootstrap-ubuntu.sh");
  const migrationSource = [
    extractShellFunction(source, "require_root_directory_mode"),
    extractShellFunction(source, "require_root_regular_mode"),
    extractShellFunction(source, "prepare_production_environment")
  ].join("\n");

  function scenario(name, options = {}) {
    const root = path.join(temporaryRoot, name);
    const envDirectory = path.join(root, "etc", "frame");
    const envFile = path.join(envDirectory, "production.env");
    const legacyFile = path.join(root, "srv", "frame", "app", "production.env");
    const eventFile = path.join(root, "migration.events");
    fs.mkdirSync(path.dirname(legacyFile), { recursive: true });
    fs.writeFileSync(eventFile, "");
    if (options.envDirectory !== "absent") fs.mkdirSync(envDirectory, { recursive: true });

    const createState = (file, state, value) => {
      if (state === "file") fs.writeFileSync(file, value, { mode: 0o600 });
      else if (state === "directory") fs.mkdirSync(file, { recursive: true });
      else if (state === "symlink") {
        const target = `${file}-target`;
        fs.mkdirSync(target, { recursive: true });
        fs.symlinkSync(target, file, process.platform === "win32" ? "junction" : "dir");
      }
    };
    createState(legacyFile, options.legacy, "LEGACY_SECRET=preserved\n");
    createState(envFile, options.target, "TARGET_SECRET=preserved\n");

    const result = runBashHarness(`
set -Eeuo pipefail
ENV_DIRECTORY='${bashPath(envDirectory)}'
ENV_FILE='${bashPath(envFile)}'
LEGACY_ENV_FILE='${bashPath(legacyFile)}'
EVENT_FILE='${bashPath(eventFile)}'
STAT_ENV_DIRECTORY='${options.envDirectoryMetadata || "0:0:700"}'
STAT_ENV_FILE='${options.targetMetadata || "0:0:600"}'
STAT_LEGACY_ENV_FILE='${options.legacyMetadata || "0:0:600"}'
stat() {
  if [[ "$1 $2" == "-c %u:%g:%a" ]]; then
    case "\${@: -1}" in
      "$ENV_DIRECTORY") printf '%s\\n' "$STAT_ENV_DIRECTORY" ;;
      "$ENV_FILE") printf '%s\\n' "$STAT_ENV_FILE" ;;
      "$LEGACY_ENV_FILE") printf '%s\\n' "$STAT_LEGACY_ENV_FILE" ;;
      *) return 1 ;;
    esac
  else
    command stat "$@"
  fi
}
chown() { printf 'chown %s\\n' "$*" >> "$EVENT_FILE"; }
chmod() { printf 'chmod %s\\n' "$*" >> "$EVENT_FILE"; command chmod "$@"; }
install() {
  local directory=false mode="" argument
  local -a operands=()
  while [[ "$#" -gt 0 ]]; do
    case "$1" in
      -o|-g) shift 2 ;;
      -m) mode="$2"; shift 2 ;;
      -d) directory=true; shift ;;
      --) shift ;;
      *) operands+=("$1"); shift ;;
    esac
  done
  if [[ "$directory" == true ]]; then
    for argument in "\${operands[@]}"; do
      printf 'install-directory %s\n' "$argument" >> "$EVENT_FILE"
      command mkdir -p -- "$argument"
      [[ -z "$mode" ]] || command chmod "$mode" "$argument"
    done
  else
    command cp -- "\${operands[0]}" "\${operands[1]}"
    [[ -z "$mode" ]] || command chmod "$mode" "\${operands[1]}"
  fi
}
${migrationSource}
prepare_production_environment
`);
    const leftovers = fs.existsSync(envDirectory)
      ? fs.readdirSync(envDirectory).filter((entry) => entry.startsWith(".production.env."))
      : [];
    return { result, envFile, legacyFile, leftovers, events: fs.readFileSync(eventFile, "utf8") };
  }

  const fresh = scenario("env-migration-fresh", { envDirectory: "absent" });
  assert.equal(fresh.result.status, 0, `Fresh production environment creation must succeed: ${fresh.result.stderr}`);
  assert.equal(fs.readFileSync(fresh.envFile, "utf8"), "");
  assert.match(fresh.events, /chmod 0600 .*\.production\.env\./, "Fresh production.env staging must be mode 600 before publication");
  assert.match(fresh.events, /chown root:root .*\.production\.env\./, "Fresh production.env staging must be root-owned before publication");
  assert.deepEqual(fresh.leftovers, []);
  assert.match(fresh.events, /install-directory .*etc\/frame/, "An absent environment directory must be created once");

  const migrated = scenario("env-migration-legacy", { legacy: "file" });
  assert.equal(migrated.result.status, 0, `A valid legacy secret must migrate: ${migrated.result.stderr}`);
  assert.equal(fs.readFileSync(migrated.envFile, "utf8"), "LEGACY_SECRET=preserved\n");
  assert.equal(fs.existsSync(migrated.legacyFile), false, "Successful migration must remove the writable-checkout secret copy");
  assert.deepEqual(migrated.leftovers, []);

  const existing = scenario("env-migration-existing", { target: "file" });
  assert.equal(existing.result.status, 0, `A valid existing target must be idempotent: ${existing.result.stderr}`);
  assert.equal(fs.readFileSync(existing.envFile, "utf8"), "TARGET_SECRET=preserved\n");

  const both = scenario("env-migration-both", { legacy: "file", target: "file" });
  assert.notEqual(both.result.status, 0, "Legacy and target files together must fail closed");
  assert.match(both.result.stderr, /production environment migration is ambiguous/);
  assert.equal(fs.readFileSync(both.legacyFile, "utf8"), "LEGACY_SECRET=preserved\n");
  assert.equal(fs.readFileSync(both.envFile, "utf8"), "TARGET_SECRET=preserved\n");

  for (const [name, options] of [
    ["env-migration-legacy-symlink", { legacy: "symlink" }],
    ["env-migration-legacy-directory", { legacy: "directory" }],
    ["env-migration-target-symlink", { target: "symlink" }],
    ["env-migration-target-directory", { target: "directory" }],
    ["env-migration-legacy-owner", { legacy: "file", legacyMetadata: "1000:1000:600" }],
    ["env-migration-legacy-mode", { legacy: "file", legacyMetadata: "0:0:660" }],
    ["env-migration-target-owner", { target: "file", targetMetadata: "1000:1000:600" }],
    ["env-migration-target-mode", { target: "file", targetMetadata: "0:0:644" }],
    ["env-migration-unsafe-directory", { target: "file", envDirectoryMetadata: "0:0:770" }]
  ]) {
    const unsafe = scenario(name, options);
    assert.notEqual(unsafe.result.status, 0, `${name} must fail closed`);
    assert.deepEqual(unsafe.leftovers, [], `${name} must not leave migration staging files`);
    if (name === "env-migration-unsafe-directory") {
      assert.doesNotMatch(unsafe.events, /install-directory/, "An existing unsafe environment directory must be rejected before mutation");
    }
  }
}

function verifyBootstrapArtifact() {
  const source = readRequired("deploy/scripts/bootstrap-ubuntu.sh");
  const statements = parseShell(source);
  assert.deepEqual(statements[0].tokens, ["set", "-Eeuo", "pipefail"], "Bootstrap must enable strict shell mode first");
  requireStatement(statements, ["${VERSION_ID:-}", "!=", "24.04"], "Bootstrap must refuse non-Ubuntu-24.04 hosts");
  const keyring = requireStatement(statements, ["install", "-m", "0755", "-d", "/etc/apt/keyrings"], "Bootstrap must create the official APT keyring directory");
  const dockerKey = requireStatement(statements, ["curl", "-fsSL", "https://download.docker.com/linux/ubuntu/gpg", "|", "gpg", "--dearmor"], "Bootstrap must install Docker's official signing key");
  const dockerRepository = requireStatement(statements, ["https://download.docker.com/linux/ubuntu"], "Bootstrap must configure Docker's official Ubuntu repository");
  assert.match(statements[dockerRepository].line, /\bstable\\n/, "Docker's official repository must use the stable channel");
  const packages = requireStatement(statements, ["apt-get", "install", "-y", "docker-ce", "docker-ce-cli", "containerd.io", "docker-buildx-plugin", "docker-compose-plugin", "nginx", "certbot", "python3-certbot-nginx", "logrotate", "curl", "ca-certificates", "openssl", "dnsutils", "sudo"], "Bootstrap must install the required production packages including sudo for frame-deploy Git execution");
  assert(keyring < dockerKey && dockerKey < dockerRepository && dockerRepository < packages, "Docker key and repository must be configured before Docker packages are installed");
  requireStatement(statements, ["useradd", "--system", "--home-dir", "/nonexistent", "--shell", "/usr/sbin/nologin", "frame-deploy"], "Bootstrap must create a non-login deployment account");
  const launcherInstall = requireStatement(statements, ["install", "-o", "root", "-g", "root", "-m", "0755", "$ROOT_LAUNCHER_SOURCE", "$ROOT_LAUNCHER_TEMP"], "Bootstrap must stage the trusted fixed root launcher outside the checkout");
  const launcherPublish = requireStatement(statements, ["mv", "-f", "--", "$ROOT_LAUNCHER_TEMP", "$ROOT_LAUNCHER"], "Bootstrap must atomically publish the backwards-compatible fixed trampoline");
  const rootLauncherFunction = extractShellFunction(source, "ensure_root_launcher");
  assert.match(rootLauncherFunction, /FRAME_OPERATIONS_TRAMPOLINE_VERSION=3/,
    "Bootstrap must recognize the current v3 root trampoline as already installed");
  assert.doesNotMatch(rootLauncherFunction, /FRAME_OPERATIONS_TRAMPOLINE_VERSION=2/,
    "Bootstrap must not preserve the obsolete v2 root trampoline contract");
  requireStatement(statements, ["install", "-d", "-o", "root", "-g", "frame-deploy", "-m", "0750", "/srv/frame/app"], "Bootstrap must retain root ownership while granting the deployment identity read access before handoff");
  const snapshotInstall = requireStatement(statements, ["$ROOT_LAUNCHER", "install", "$FRAME_OPERATIONS_CANDIDATE_SHA"], "Bootstrap must install an approved root-owned operational snapshot");
  const ownershipRepair = requireStatement(statements, ["exec", "/usr/bin/find", "/srv/frame/app", "-xdev", "-exec", "chown", "-h", "frame-deploy:frame-deploy", "{}", "+"], "Bootstrap must make checkout ownership handoff its terminal command");
  assert(launcherInstall < launcherPublish, "Bootstrap must stage the fixed trampoline before atomic publication");
  const launcherCall = source.lastIndexOf("\nensure_root_launcher\n");
  const snapshotCall = source.lastIndexOf("\n\"$ROOT_LAUNCHER\" install \"$FRAME_OPERATIONS_CANDIDATE_SHA\"\n");
  const continuationCall = source.lastIndexOf("\nexec /usr/bin/bash \"$OPERATIONS_SNAPSHOT_ROOT/deploy/scripts/bootstrap-ubuntu.sh\" --complete-from-snapshot \"$FRAME_OPERATIONS_CANDIDATE_SHA\"\n");
  assert(launcherCall >= 0 && launcherCall < snapshotCall && snapshotCall < continuationCall,
    "Checkout bootstrap must publish the compatible trampoline, install the snapshot, then leave checkout execution");
  const completionStatements = parseShell(extractShellFunction(source, "complete_bootstrap_from_snapshot"));
  const completionOutput = requireStatement(completionStatements, ["printf", "bootstrap complete; final TLS site and Frame timers remain disabled pending the runbook checks\\n"], "Snapshot continuation must finish operator output before handoff");
  const completionHandoff = requireStatement(completionStatements, ["exec", "/usr/bin/find", "/srv/frame/app", "-xdev", "-exec", "chown", "-h", "frame-deploy:frame-deploy", "{}", "+"], "Snapshot continuation must end with terminal checkout handoff");
  assert(completionOutput < completionHandoff, "Snapshot continuation must emit all output before terminal checkout handoff");
  assert.equal(statements[ownershipRepair].tokens.includes("-L"), false, "Checkout ownership repair must not make find follow symlinks");
  assert.doesNotMatch(source, /if \[\[ -z "\$FRAME_OPERATIONS_CANDIDATE_SHA" \]\]/, "Bootstrap must never infer approval from checkout HEAD");
  requireStatement(statements, ["$FRAME_OPERATIONS_CANDIDATE_SHA", "=~", "^[a-f0-9]{40}$"], "Bootstrap must require an explicit approved full SHA");
  requireStatement(statements, ["exec", "/usr/bin/bash", "$OPERATIONS_SNAPSHOT_ROOT/deploy/scripts/bootstrap-ubuntu.sh", "--complete-from-snapshot", "$FRAME_OPERATIONS_CANDIDATE_SHA"], "Checkout bootstrap must continue only from its root-owned snapshot before terminal handoff");
  requireStatement(statements, ["install", "-d", "-o", "root", "-g", "root", "-m", "0700", "/srv/frame/backups", "/srv/frame/logs", "/srv/frame/releases"], "Bootstrap must restrict operational data directories");
  requireStatement(statements, ["install", "-d", "-o", "root", "-g", "root", "-m", "0700", "$ENV_DIRECTORY"], "Bootstrap must place production secrets under root-owned ancestry");
  assert.equal(assignmentValue(statements, "REPOSITORY_ROOT"), "/srv/frame/app");
  requireStatement(statements, [
    "sudo", "-u", "frame-deploy", "--", "git",
    "-c", "safe.directory=$REPOSITORY_ROOT",
    "--no-replace-objects", "-C", "$REPOSITORY_ROOT"
  ], "Bootstrap Git reads must narrowly trust only the root-owned checkout");
  assert.doesNotMatch(
    source,
    /git config[^\n]*(?:--global|--system)[^\n]*safe\.directory/
  );
  assert.equal(assignmentValue(statements, "ENV_DIRECTORY"), "/etc/frame");
  assert.equal(assignmentValue(statements, "LEGACY_ENV_FILE"), "$REPOSITORY_ROOT/production.env", "Bootstrap must recognize the one fixed legacy secret path");
  assert.equal(assignmentValue(statements, "ENV_FILE"), "$ENV_DIRECTORY/production.env", "Bootstrap must publish production secrets outside the writable checkout");
  assert.match(source, /production environment migration is ambiguous/, "Bootstrap must fail closed when legacy and target secret files both exist");
  assert.match(source, /rm -f -- "\$LEGACY_ENV_FILE"/, "A successful migration must remove the checkout secret copy");
  assert.match(source, /FRAME_SHARED_INGRESS/);
  assert.match(source, /shared ingress prepared; nginx remains stopped pending the GitLab cutover/);
  requireStatement(statements, ["systemctl", "enable", "--now", "docker"], "Bootstrap must start Docker after preparing the host");
  assert.equal(statements.some(({ tokens }) => tokens.some((token) => ["ufw", "iptables", "ip6tables", "firewall-cmd"].includes(token))), false, "Bootstrap must not change host or cloud firewall policy");
  assert.equal(statements.some(({ tokens }) => hasSequence(tokens, ["git", "clone"])), false, "Bootstrap must not clone a repository");
  assert.doesNotMatch(source, /AccessKey(?:Id|Secret)/, "Bootstrap must not create long-lived cloud credentials");
}

function verifyBootstrapSharedIngressRuntime(temporaryRoot) {
  const source = readRequired("deploy/scripts/bootstrap-ubuntu.sh");
  assert.match(source, /if \[\[ -L "\$POLICY_RC_D" \|\| \( -e "\$POLICY_RC_D" && ! -f "\$POLICY_RC_D" \) \]\]; then/, "Production bootstrap must reject symlink and non-regular policy-rc.d paths");
  assert.match(source, /cp --preserve=mode,ownership,timestamps -- "\$POLICY_RC_D"/, "Production bootstrap must preserve policy-rc.d mode and ownership when backing it up");
  assert.match(source, /trap 'exit 130' INT/, "Production bootstrap must retain a nonzero INT status through EXIT cleanup");
  assert.match(source, /trap 'exit 143' TERM/, "Production bootstrap must retain a nonzero TERM status through EXIT cleanup");
  assert.match(source, /if \[\[ -L "\$site_link" \]\]; then/, "Production shared-ingress cleanup must accept only FRAME site symlinks");
  function hasRawSystemctlInvocation(events, requiredTokens) {
    return events.split(/\r?\n/).some((line) => {
      if (!line.startsWith("raw ")) return false;
      const tokens = line.slice(4).split(" ").filter(Boolean);
      return requiredTokens.every((token) => tokens.includes(token));
    });
  }

  function scenario(name, frameSharedIngress, options = {}) {
    const distroComposeState = options.distroComposeState ?? "absent";
    const root = path.join(temporaryRoot, name);
    const eventFile = path.join(root, "events");
    const sitesAvailable = path.join(root, "sites-available");
    const sitesEnabled = path.join(root, "sites-enabled");
    const finalAvailable = path.join(sitesAvailable, "frame.heciai.net.conf");
    const bootstrapAvailable = path.join(sitesAvailable, "frame.heciai.net.bootstrap.conf");
    const finalLink = path.join(sitesEnabled, "frame.heciai.net.conf");
    const bootstrapLink = path.join(sitesEnabled, "frame.heciai.net.bootstrap.conf");
    const policy = path.join(root, "usr-sbin", "policy-rc.d");
    fs.mkdirSync(sitesAvailable, { recursive: true });
    fs.mkdirSync(sitesEnabled, { recursive: true });
    fs.mkdirSync(path.dirname(policy), { recursive: true });
    if (options.existingLinks) {
      fs.writeFileSync(finalAvailable, "final\n");
      fs.writeFileSync(bootstrapAvailable, "bootstrap\n");
      fs.writeFileSync(finalLink, "final-link-marker\n");
      fs.writeFileSync(bootstrapLink, "bootstrap-link-marker\n");
    }
    if (options.existingPolicy) {
      fs.writeFileSync(policy, "#!/bin/sh\nexit 0\n", { mode: 0o666 });
      fs.chmodSync(policy, 0o666);
    }
    if (options.policyDirectory) fs.mkdirSync(policy);
    if (options.policySymlink) {
      const policyLink = runBashHarness(`MSYS=winsymlinks:native ln -s '/nonexistent/policy-rc.d' '${bashPath(policy)}'`);
      assert.equal(policyLink.status, 0, `Git Bash must create an isolated policy-rc.d symlink: ${policyLink.stderr}`);
    }
    const originalPolicyMode = options.existingPolicy ? fs.statSync(policy).mode & 0o777 : undefined;

    const runnableSource = source
      .replace(/if \(\( EUID != 0 \)\); then\r?\n  printf 'bootstrap-ubuntu\.sh must run as root\\n' >&2\r?\n  exit 1\r?\nfi\r?\n\r?\n/, "")
      .replace(/if \[\[ ! -r \/etc\/os-release \]\]; then\r?\n  printf 'cannot identify the operating system\\n' >&2\r?\n  exit 1\r?\nfi\r?\n\. \/etc\/os-release\r?\nif \[\[ \"\$\{ID:-\}\" != \"ubuntu\" \|\| \"\$\{VERSION_ID:-\}\" != \"24\.04\" \]\]; then\r?\n  printf 'this bootstrap supports only Ubuntu 24\.04\\n' >&2\r?\n  exit 1\r?\nfi\r?\n\r?\n/, "ID=ubuntu\nVERSION_ID=24.04\nVERSION_CODENAME=noble\n\n")
      .replace(/^ensure_root_launcher$/m, ": # root launcher boundary is covered by the dedicated runtime fixture")
      .replace(/^prepare_production_environment$/m, ": # environment migration is covered by the dedicated runtime matrix")
      .replace(/^resolve_operations_candidate$/m, "FRAME_OPERATIONS_CANDIDATE_SHA=0123456789abcdef0123456789abcdef01234567")
      .replace(/^"\$ROOT_LAUNCHER" install "\$FRAME_OPERATIONS_CANDIDATE_SHA"$/m, ": # approved snapshot installation is covered by the real-Git fixture")
      .replace(/  snapshot_root="\$\(cd -- "\$\(dirname -- "\$\{BASH_SOURCE\[0\]\}"\)\/\.\.\/\.\." && pwd -P\)" \|\| return 1\r?\n[\s\S]*?  OPERATIONS_SNAPSHOT_ROOT="\$snapshot_root"\r?\n/,
        '  snapshot_root="$STUB_ROOT"\n  OPERATIONS_SNAPSHOT_ROOT="$snapshot_root"\n')
      .replace('  exec /usr/bin/find /srv/frame/app -xdev -exec chown -h frame-deploy:frame-deploy {} +', '  : # terminal handoff is covered by the ownership runtime')
      .replace('exec /usr/bin/bash "$OPERATIONS_SNAPSHOT_ROOT/deploy/scripts/bootstrap-ubuntu.sh" --complete-from-snapshot "$FRAME_OPERATIONS_CANDIDATE_SHA"',
        'complete_bootstrap_from_snapshot "$FRAME_OPERATIONS_CANDIDATE_SHA"')
      .replace(/^FINAL_SITE_AVAILABLE=.*$/m, `FINAL_SITE_AVAILABLE='${bashPath(finalAvailable)}'`)
      .replace(/^FINAL_SITE_LINK=.*$/m, `FINAL_SITE_LINK='${bashPath(finalLink)}'`)
      .replace(/^BOOTSTRAP_SITE_AVAILABLE=.*$/m, `BOOTSTRAP_SITE_AVAILABLE='${bashPath(bootstrapAvailable)}'`)
      .replace(/^BOOTSTRAP_SITE_LINK=.*$/m, `BOOTSTRAP_SITE_LINK='${bashPath(bootstrapLink)}'`)
      .replace(/^POLICY_RC_D=\"\/usr\/sbin\/policy-rc\.d\"$/m, `POLICY_RC_D='${bashPath(policy)}'`)
      .replace('if [[ -L "$site_link" ]]; then', 'if [[ -f "$site_link" ]]; then');
    const frameAssignment = frameSharedIngress === undefined ? "" : `FRAME_SHARED_INGRESS=${frameSharedIngress}\n`;
    const result = runBashHarness(`
set -Eeuo pipefail
EVENT_FILE='${bashPath(eventFile)}'
STUB_ROOT='${bashPath(root)}'
TEST_POLICY='${bashPath(policy)}'
${frameAssignment}FRAME_OPERATIONS_CANDIDATE_SHA=0123456789abcdef0123456789abcdef01234567
DISTRO_COMPOSE_STATE=${distroComposeState}
NGINX_ACTIVE=${options.nginxActive ? "true" : "false"}
COPY_FAILS=${options.copyFails ? "true" : "false"}
apt-get() {
  local policy_active=false policy_status=0
  if [[ -f "$TEST_POLICY" ]]; then
    if "$TEST_POLICY" apt >/dev/null 2>&1; then
      :
    else
      policy_status="$?"
      [[ "$policy_status" == 101 ]] && policy_active=true
    fi
  fi
  printf 'apt needrestart=%s policy=%s %s\\n' \\
    "\${NEEDRESTART_MODE:-unset}" "$policy_active" "$*" >> "$EVENT_FILE"
  local installs_nginx=false
  for argument in "$@"; do [[ "$argument" == nginx ]] && installs_nginx=true; done
  if [[ "$installs_nginx" == true ]]; then
    printf 'apt nginx policy=%s\\n' "$policy_active" >> "$EVENT_FILE"
    [[ "$policy_active" == true ]] || systemctl start nginx
  fi
}
install() {
  local destination="\${!#}"
  if [[ "$destination" == "$TEST_POLICY" ]]; then
    command cat > "$destination"
    command chmod 0755 "$destination"
  fi
}
curl() { :; }
gpg() { :; }
chmod() { :; }
mv() {
  local destination="\${!#}"
  if [[ "$destination" == "$TEST_POLICY" ]]; then command mv "$@"; else :; fi
}
cp() {
  local destination="\${!#}"
  if [[ "$COPY_FAILS" == true ]]; then
    printf 'partial policy backup\\n' > "$destination"
    return 1
  fi
  command cat "$3" > "$destination"
}
dpkg() { printf 'amd64\\n'; }
DISTRO_COMPOSE_STATE=\${DISTRO_COMPOSE_STATE:-absent}
dpkg-query() {
  [[ "\${!#}" == docker-compose-v2 ]] || return 91
  case "$DISTRO_COMPOSE_STATE" in
    installed) printf 'install ok installed' ;;
    config-files) printf 'deinstall ok config-files' ;;
    unpacked) printf 'install ok unpacked' ;;
    absent) return 1 ;;
    *) return 92 ;;
  esac
}
mktemp() {
  local template="\${!#}"
  if [[ "$template" == "$TEST_POLICY".* ]]; then command mktemp "$template"; else command mktemp "$STUB_ROOT/tmp.XXXXXX"; fi
}
id() { return 1; }
useradd() { :; }
usermod() { :; }
find() { :; }
chown() { :; }
grep() { return 0; }
rm() { printf 'rm %s\\n' "$*" >> "$EVENT_FILE"; command rm "$@"; }
ln() { printf 'ln %s\\n' "$*" >> "$EVENT_FILE"; }
nginx() { printf 'nginx %s\\n' "$*" >> "$EVENT_FILE"; }
systemctl() {
  printf 'raw %s\\n' "$*" >> "$EVENT_FILE"
  local action="" has_now=false has_nginx=false
  for argument in "$@"; do
    case "$argument" in
      enable|start|restart|is-active) action="$argument" ;;
      --now) has_now=true ;;
      nginx) has_nginx=true ;;
    esac
  done
  if [[ "$action" == is-active && "$has_nginx" == true ]]; then
    [[ "$NGINX_ACTIVE" == true ]]
    return
  fi
  for argument in "$@"; do
    [[ "$argument" == --* || "$argument" == "$action" ]] && continue
    printf '%s %s\\n' "$action" "$argument" >> "$EVENT_FILE"
    if [[ "$action" == enable && "$has_now" == true ]]; then
      printf 'start %s\\n' "$argument" >> "$EVENT_FILE"
      [[ "$argument" == nginx ]] && NGINX_ACTIVE=true
    elif [[ "$action" == start || "$action" == restart ]]; then
      [[ "$argument" == nginx ]] && NGINX_ACTIVE=true
    fi
  done
  return 0
}
${runnableSource}
`);

    return { result, events: fs.existsSync(eventFile) ? fs.readFileSync(eventFile, "utf8") : "", finalLink, bootstrapLink, policy, policyMode: originalPolicyMode };
  }

  const shared = scenario("bootstrap-shared-ingress", "true", { existingLinks: true, existingPolicy: true });
  assert.equal(shared.result.status, 0, `Shared-ingress bootstrap harness must succeed: ${shared.result.stderr}\n${shared.events}`);
  assert.match(shared.result.stdout, /shared ingress prepared; nginx remains stopped pending the GitLab cutover/, "Shared-ingress bootstrap must report that Nginx remains stopped");
  assert.match(shared.events, /^apt needrestart=l policy=true install -y ca-certificates curl gnupg$/m, "Shared-ingress bootstrap must suppress package restarts before package installation");
  assert.match(shared.events, /^apt nginx policy=true$/m, "Shared-ingress policy must exist before Nginx package post-install runs");
  assert.match(shared.events, /^enable docker$/m, "Shared-ingress bootstrap must enable Docker");
  assert.match(shared.events, /^enable nginx$/m, "Shared-ingress bootstrap must enable Nginx without starting it");
  assert.doesNotMatch(shared.events, /^(?:start|restart) nginx$/m, "Shared-ingress bootstrap must never start or restart Nginx");
  assert.equal(hasRawSystemctlInvocation(shared.events, ["enable", "--now", "nginx"]), false, "Shared-ingress bootstrap must never enable Nginx with --now in any argument order");
  assert.doesNotMatch(shared.events, /^nginx -t$/m, "Shared-ingress bootstrap must not validate or load FRAME Nginx configuration");
  assert.doesNotMatch(shared.events, /^ln /m, "Shared-ingress bootstrap must not configure a FRAME Nginx site");
  assert.equal(fs.existsSync(shared.finalLink), false, "Shared-ingress bootstrap must remove a pre-existing final FRAME site link");
  assert.equal(fs.existsSync(shared.bootstrapLink), false, "Shared-ingress bootstrap must remove a pre-existing bootstrap FRAME site link");
  assert.equal(fs.readFileSync(shared.policy, "utf8"), "#!/bin/sh\nexit 0\n", "Shared-ingress bootstrap must restore an existing policy-rc.d");
  assert.equal(fs.statSync(shared.policy).mode & 0o777, shared.policyMode, "Shared-ingress bootstrap must restore the existing policy-rc.d mode");

  const failedCopy = scenario("bootstrap-shared-ingress-policy-copy-fails", "true", { existingPolicy: true, copyFails: true });
  assert.notEqual(failedCopy.result.status, 0, "Shared-ingress bootstrap must fail when policy-rc.d backup copy fails");
  assert.equal(fs.readFileSync(failedCopy.policy, "utf8"), "#!/bin/sh\nexit 0\n", "A failed policy-rc.d backup copy must preserve the original content");
  assert.equal(fs.statSync(failedCopy.policy).mode & 0o777, failedCopy.policyMode, "A failed policy-rc.d backup copy must preserve the original mode");
  assert.doesNotMatch(failedCopy.events, /^apt /m, "A failed policy-rc.d backup copy must stop before package installation");

  const sharedFresh = scenario("bootstrap-shared-ingress-fresh", "true");
  assert.equal(sharedFresh.result.status, 0, `Fresh shared-ingress bootstrap harness must succeed: ${sharedFresh.result.stderr}`);
  assert.match(sharedFresh.events, /^apt needrestart=l policy=true install -y ca-certificates curl gnupg$/m, "Fresh shared-ingress bootstrap must suppress package restarts before package installation");
  assert.equal(fs.existsSync(sharedFresh.policy), false, "Shared-ingress bootstrap must remove the policy-rc.d it created");

  const installed = scenario("bootstrap-shared-compose-installed", "true", {
    distroComposeState: "installed"
  });
  assert.equal(installed.result.status, 0);
  const events = installed.events.split(/\r?\n/);
  const removeIndex = events.findIndex((line) =>
    line.includes("apt needrestart=l policy=true remove -y docker-compose-v2")
  );
  const installIndex = events.findIndex((line) =>
    line.includes("apt needrestart=l policy=true install -y docker-ce")
  );
  assert(removeIndex >= 0);
  assert(installIndex > removeIndex);

  for (const state of ["absent", "config-files"]) {
    const noConflict = scenario(`bootstrap-shared-compose-${state}`, "true", {
      distroComposeState: state
    });
    assert.equal(noConflict.result.status, 0);
    assert.doesNotMatch(noConflict.events, /remove -y docker-compose-v2/);
  }

  const unpacked = scenario("bootstrap-shared-compose-unpacked", "true", {
    distroComposeState: "unpacked"
  });
  assert.notEqual(unpacked.result.status, 0);
  assert.match(unpacked.result.stderr, /unexpected docker-compose-v2 package state/);

  const dedicated = scenario("bootstrap-dedicated-compose-installed", "false", {
    distroComposeState: "installed"
  });
  assert.equal(dedicated.result.status, 0);
  assert.doesNotMatch(dedicated.events, /remove -y docker-compose-v2/);
  assert.match(dedicated.events, /apt needrestart=unset policy=false/);

  const active = scenario("bootstrap-shared-ingress-active", "true", { existingLinks: true, nginxActive: true });
  assert.notEqual(active.result.status, 0, "Shared-ingress bootstrap must fail rather than stopping an active Nginx");
  assert.match(active.result.stderr, /nginx is active; refusing to stop an existing ingress service/, "Shared-ingress active-Nginx failure must explain that it will not stop an existing ingress");
  assert.doesNotMatch(active.result.stdout, /shared ingress prepared/, "Shared-ingress bootstrap must not report readiness while Nginx is active");
  assert.equal(fs.existsSync(active.finalLink), false, "Shared-ingress active-Nginx failure must still remove the final FRAME site link");
  assert.equal(fs.existsSync(active.bootstrapLink), false, "Shared-ingress active-Nginx failure must still remove the bootstrap FRAME site link");

  for (const [name, value] of [["bootstrap-dedicated-unset", undefined], ["bootstrap-dedicated-false", "false"]]) {
    const dedicated = scenario(name, value);
    assert.equal(dedicated.result.status, 0, `${name} bootstrap harness must succeed: ${dedicated.result.stderr}`);
    assert.match(dedicated.events, /^apt nginx policy=false$/m, `${name} bootstrap must not suppress package service activation`);
    assert.match(dedicated.events, /^nginx -t$/m, `${name} bootstrap must validate Nginx`);
    assert.equal(hasRawSystemctlInvocation(dedicated.events, ["enable", "--now", "nginx"]), true, `${name} bootstrap must enable and start Nginx`);
    assert(dedicated.events.split(/\r?\n/).some((line) => line.startsWith("ln ") && line.includes(bashPath(dedicated.bootstrapLink))), `${name} bootstrap must configure the bootstrap FRAME site`);
  }

  const invalid = scenario("bootstrap-shared-ingress-invalid", "invalid");
  assert.notEqual(invalid.result.status, 0, "Invalid FRAME_SHARED_INGRESS must fail");
  assert.match(invalid.result.stderr, /FRAME_SHARED_INGRESS must be true or false/, "Invalid FRAME_SHARED_INGRESS failure must explain accepted values");
  assert.doesNotMatch(invalid.events, /^apt /m, "Invalid FRAME_SHARED_INGRESS must fail before package installation");
  assert.doesNotMatch(invalid.events, /^raw /m, "Invalid FRAME_SHARED_INGRESS must fail before systemctl");

  for (const [name, options] of [["bootstrap-shared-ingress-policy-symlink", { policySymlink: true }], ["bootstrap-shared-ingress-policy-directory", { policyDirectory: true }]]) {
    const invalidPolicy = scenario(name, "true", options);
    assert.notEqual(invalidPolicy.result.status, 0, `${name} must reject an unsafe policy-rc.d`);
    assert.match(invalidPolicy.result.stderr, /policy-rc\.d must be a regular file or absent/, `${name} must explain the policy-rc.d safety requirement`);
    assert.doesNotMatch(invalidPolicy.events, /^apt /m, `${name} must fail before package installation`);
  }
}

function verifyBootstrapOwnershipRuntime(temporaryRoot) {
  const source = readRequired("deploy/scripts/bootstrap-ubuntu.sh");
  const ownershipLine = source.split(/\r?\n/).find((line) => line.trimStart().startsWith("exec /usr/bin/find /srv/frame/app "));
  assert(ownershipLine, "Bootstrap ownership repair command must exist");
  const root = path.join(temporaryRoot, "bootstrap-ownership");
  const appDir = path.join(root, "app");
  const externalDir = path.join(root, "external");
  const stubDir = path.join(root, "stub-bin");
  const eventFile = path.join(root, "chown.events");
  const externalMarker = path.join(externalDir, "must-not-be-traversed");
  const notificationHook = path.join(root, "usr-local-sbin", "frame-notify-ops");
  fs.mkdirSync(appDir, { recursive: true });
  fs.mkdirSync(externalDir, { recursive: true });
  fs.mkdirSync(stubDir, { recursive: true });
  fs.mkdirSync(path.dirname(notificationHook), { recursive: true });
  fs.writeFileSync(path.join(appDir, "production.env"), "secret-placeholder\n");
  fs.writeFileSync(externalMarker, "outside\n");
  fs.writeFileSync(notificationHook, "root-owned-hook\n");
  fs.symlinkSync(externalDir, path.join(appDir, "outside-link"), process.platform === "win32" ? "junction" : "dir");
  fs.writeFileSync(path.join(stubDir, "chown"), `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "$CHOWN_EVENT_FILE"\n[[ "$1" == "-h" ]] || exit 41\n[[ "$*" != *"$EXTERNAL_MARKER"* ]] || exit 42\n`, { mode: 0o700 });
  const rewrittenOwnership = ownershipLine.replaceAll("/srv/frame/app", bashPath(appDir));
  const result = runBashHarness(`
set -Eeuo pipefail
export PATH='${bashPath(stubDir)}':"$PATH"
export CHOWN_EVENT_FILE='${bashPath(eventFile)}'
export EXTERNAL_MARKER='${bashPath(externalMarker)}'
${rewrittenOwnership}
printf 'post-handoff-command\\n' >> "$CHOWN_EVENT_FILE"
`);
  assert.equal(result.status, 0, `Checkout ownership repair must use link-safe chown: ${result.stderr}`);
  const events = fs.readFileSync(eventFile, "utf8");
  assert.match(events, /^-h frame-deploy:frame-deploy /m, "Ownership repair must invoke chown with no-dereference mode");
  assert.doesNotMatch(events, /must-not-be-traversed/, "Ownership repair must not traverse the external symlink target");
  assert.equal(fs.readFileSync(externalMarker, "utf8"), "outside\n", "External symlink target must remain untouched by ownership repair");
  assert.equal(fs.readFileSync(notificationHook, "utf8"), "root-owned-hook\n", "Bootstrap checkout ownership repair must not touch the external notification hook");
  assert.doesNotMatch(events, /frame-notify-ops/, "Bootstrap reruns must not chown the root-owned notification hook");
  assert.doesNotMatch(events, /post-handoff-command/, "Terminal ownership handoff must leave no later checkout-script command to execute");
}

function verifyBootstrapNginxRuntime(temporaryRoot) {
  const source = readRequired("deploy/scripts/bootstrap-ubuntu.sh");
  const configureNginx = extractShellFunction(source, "configure_nginx_site");

  function scenario(name, options = {}) {
    const root = path.join(temporaryRoot, name);
    const available = path.join(root, "sites-available");
    const enabled = path.join(root, "sites-enabled");
    const certificate = path.join(root, "letsencrypt", "fullchain.pem");
    const privateKey = path.join(root, "letsencrypt", "privkey.pem");
    const finalAvailable = path.join(available, "frame.final.conf");
    const bootstrapAvailable = path.join(available, "frame.bootstrap.conf");
    const finalLink = path.join(enabled, "frame.final.conf");
    const bootstrapLink = path.join(enabled, "frame.bootstrap.conf");
    fs.mkdirSync(available, { recursive: true });
    fs.mkdirSync(enabled, { recursive: true });
    fs.writeFileSync(finalAvailable, "final\n");
    fs.writeFileSync(bootstrapAvailable, "bootstrap\n");
    if (options.certificate || options.privateKey) {
      fs.mkdirSync(path.dirname(certificate), { recursive: true });
    }
    if (options.certificate) fs.writeFileSync(certificate, "certificate\n");
    if (options.privateKey) fs.writeFileSync(privateKey, "private-key\n");
    if (options.finalLink === "correct") fs.copyFileSync(finalAvailable, finalLink);
    if (options.finalLink === "wrong") fs.copyFileSync(bootstrapAvailable, finalLink);
    if (options.bootstrapLink) fs.copyFileSync(bootstrapAvailable, bootstrapLink);
    const result = runBashHarness(`
set -Eeuo pipefail
FINAL_SITE_AVAILABLE='${bashPath(finalAvailable)}'
FINAL_SITE_LINK='${bashPath(finalLink)}'
BOOTSTRAP_SITE_AVAILABLE='${bashPath(bootstrapAvailable)}'
BOOTSTRAP_SITE_LINK='${bashPath(bootstrapLink)}'
CERTIFICATE_PATH='${bashPath(certificate)}'
PRIVATE_KEY_PATH='${bashPath(privateKey)}'
${configureNginx}
configure_nginx_site
`);
    return { result, finalAvailable, bootstrapAvailable, finalLink, bootstrapLink };
  }

  const fresh = scenario("nginx-fresh");
  assert.equal(fresh.result.status, 0, `Fresh Nginx bootstrap must succeed: ${fresh.result.stderr}`);
  assert.equal(fs.readFileSync(fresh.bootstrapLink, "utf8"), "bootstrap\n", "Fresh bootstrap must enable the HTTP-only site before certificates exist");
  assert.equal(fs.existsSync(fresh.finalLink), false, "Fresh bootstrap must not enable final TLS without certificates");

  const tls = scenario("nginx-tls-rerun", { certificate: true, privateKey: true, finalLink: "correct", bootstrapLink: true });
  assert.equal(tls.result.status, 0, `Nginx TLS rerun must succeed: ${tls.result.stderr}`);
  assert.equal(fs.readFileSync(tls.finalLink, "utf8"), "final\n", "Bootstrap rerun must preserve the exact final TLS site");
  assert.equal(fs.existsSync(tls.bootstrapLink), false, "Final TLS state must not retain the HTTP bootstrap site");

  const missingLink = scenario("nginx-tls-missing-link", { certificate: true, privateKey: true });
  assert.equal(missingLink.result.status, 0, `Complete TLS material must restore a missing final-site symlink: ${missingLink.result.stderr}`);
  assert.equal(fs.existsSync(missingLink.finalLink), true, "Complete TLS material must create the missing final-site symlink");
  assert.equal(fs.readFileSync(missingLink.finalLink, "utf8"), "final\n", "Complete TLS material must enable the exact final site");
  assert.equal(fs.existsSync(missingLink.bootstrapLink), false, "Complete TLS material must not enable bootstrap HTTP");

  const wrongLink = scenario("nginx-tls-wrong-link", { certificate: true, privateKey: true, finalLink: "wrong" });
  assert.equal(wrongLink.result.status, 0, `Complete TLS material must repair a wrong final-site symlink: ${wrongLink.result.stderr}`);
  assert.equal(fs.existsSync(wrongLink.finalLink), true, "Complete TLS material must retain a final-site link");
  assert.equal(fs.readFileSync(wrongLink.finalLink, "utf8"), "final\n", "TLS bootstrap must point the final symlink at the installed final config");

  for (const [name, options] of [
    ["nginx-cert-only", { certificate: true }],
    ["nginx-key-only", { privateKey: true }],
    ["nginx-final-without-tls", { finalLink: "correct" }]
  ]) {
    const ambiguous = scenario(name, options);
    assert.notEqual(ambiguous.result.status, 0, `${name} must fail closed without changing Nginx activation state`);
    assert.equal(fs.existsSync(ambiguous.bootstrapLink), false, `${name} must not enable the HTTP bootstrap site`);
  }
}

function verifyReleaseArtifact() {
  const source = readRequired("deploy/scripts/release.sh");
  const statements = parseShell(source);
  assert.deepEqual(statements[0].tokens, ["set", "-Eeuo", "pipefail"], "Release must enable strict shell mode first");
  assert.equal(assignmentValue(statements, "REPO_DIR"), "/srv/frame/app");
  assert.equal(assignmentValue(statements, "COMPOSE_FILE"), "$OPERATIONS_SNAPSHOT_ROOT/deploy/docker-compose.production.yml");
  assert.equal(assignmentValue(statements, "ENV_FILE"), "/etc/frame/production.env");
  assert.equal(assignmentValue(statements, "STATE_FILE"), "/srv/frame/releases/state", "Release state must use one authoritative artifact");
  assert.equal(assignmentValue(statements, "BUILD_EVIDENCE_DIR"), "$RELEASES_DIR/build-evidence",
    "Exact build evidence must be retained below the root-only releases directory");
  assert.equal(assignmentValue(statements, "CURRENT_FILE"), undefined, "Separate current state must not remain authoritative");
  assert.equal(assignmentValue(statements, "PREVIOUS_FILE"), undefined, "Separate previous state must not remain authoritative");
  assert.equal(statements.some(({ tokens }) => hasSequence(tokens, ["git", "pull"])), false, "Release must never use git pull");
  assert.equal(statements.some(({ tokens }) => hasSequence(tokens, ["git", "clone"])), false, "Release must use the existing private checkout");
  requireStatement(statements, ["sudo", "-u", "frame-deploy", "--", "git", "--no-replace-objects"], "Release must disable replacement objects for every checkout Git operation");
  requireStatement(statements, ["${APPROVED_RELEASE_SHA:-}"], "Tag releases must require independent approval-time SHA evidence");
  requireStatement(statements, ["--resume-first"], "Release must expose an explicit first-release recovery mode");

  const resolveStatements = parseShell(extractShellFunction(source, "resolve_release_sha"));
  const fetch = requireStatement(resolveStatements, ["run_git", "fetch", "--no-tags", "origin"], "Release must fetch only the requested ref");
  const commit = requireStatement(resolveStatements, ["run_git", "rev-parse", "--verify", "FETCH_HEAD^{commit}"], "Release must resolve the fetched requested commit");
  const releaseStatements = parseShell(extractShellFunction(source, "perform_release"));
  const clean = requireStatement(releaseStatements, ["run_git", "status", "--porcelain"], "Release must reject a dirty checkout");
  const checkout = requireStatement(releaseStatements, ["run_git", "checkout", "--detach", "$RELEASE_SHA"], "Release must use an exact detached commit");
  const backup = requireStatement(releaseStatements, ["$BACKUP_SCRIPT"], "Release must complete a pinned root-owned snapshot backup before replacement");
  const build = requireStatement(releaseStatements, ["build_release_image", "$RELEASE_SHA"], "Release must build from the exact approved Git archive context");
  const record = requireStatement(releaseStatements, ["record_release", "$RELEASE_SHA", "$CURRENT_SHA"], "Release must record state only after health succeeds");
  const buildStatements = parseShell(extractShellFunction(source, "build_release_image"));
  requireStatement(buildStatements, ["create_exact_build_context", "$sha"], "Image build must create a context from the approved commit object");
  requireStatement(buildStatements, ["docker", "build", "--build-arg", "APP_VERSION=$sha", "--tag", "frame-app:$sha", "$BUILD_CONTEXT"],
    "Docker must consume only the exact-SHA archive context");
  requireStatement(buildStatements, ["record_build_evidence", "$sha", "$BUILD_ARCHIVE_SHA256"],
    "A successful image build must atomically retain its commit and archive digest evidence");
  const contextStatements = parseShell(extractShellFunction(source, "create_exact_build_context"));
  requireStatement(contextStatements, ["run_git", "archive", "--format=tar", "$sha"], "Build context bytes must come from the exact approved Git object");
  requireStatement(contextStatements, ["validate_archive_entries", "$BUILD_ARCHIVE"], "Archive entries must be validated before extraction");
  requireStatement(contextStatements, ["validate_context_symlinks", "$BUILD_CONTEXT"], "Extracted symlinks must remain inside the build context");
  assert.equal(statements.some(({ tokens }) => hasSequence(tokens, ["docker", "build"]) && tokens.includes("$REPO_DIR")), false,
    "Docker must never build from the mutable checkout directory");
  const activationStatements = parseShell(extractShellFunction(source, "activate_image"));
  const postgres = requireStatement(activationStatements, ["docker", "compose", "-f", "$COMPOSE_FILE", "--env-file", "$ENV_FILE", "-p", "frame", "up", "-d", "postgres"], "Release must start PostgreSQL in the exact production Compose context");
  const app = requireStatement(activationStatements, ["docker", "compose", "-f", "$COMPOSE_FILE", "--env-file", "$ENV_FILE", "-p", "frame", "up", "-d", "app"], "Release must start the app in the exact production Compose context");
  requireStatement(statements, ["curl", "--fail", "--silent", "--show-error", "--max-time", "$timeout", "$url"], "Release health polls must use bounded curl calls");
  assert.equal(assignmentValue(statements, "LOOPBACK_HEALTH_URL"), "http://127.0.0.1:3000/api/health");
  assert.equal(assignmentValue(statements, "PUBLIC_HEALTH_URL"), "https://frame.heciai.net/api/health");
  requireStatement(statements, ["health_payload_matches", "$response", "$expected_sha"], "Release health polls must parse the complete JSON identity contract");
  const loopback = requireStatement(activationStatements, ["poll_health_url", "$LOOPBACK_HEALTH_URL", "5", "$sha"], "Release must poll loopback health for the expected SHA");
  const publicHealth = requireStatement(activationStatements, ["poll_health_url", "$PUBLIC_HEALTH_URL", "10", "$sha"], "Release must poll public HTTPS health for the expected SHA");
  assert(fetch < commit, "Exact fetch must resolve before release activation");
  assert(clean < checkout && checkout < backup && backup < build && build < record, "Release must preserve clean-check, checkout, backup, build, and record order");
  assert(postgres < app && app < loopback && loopback < publicHealth, "Release activation must preserve database, app, loopback, and public health order");
  requireStatement(statements, ["docker", "image", "inspect", "--format"], "Rollback must inspect an existing local image");
  requireStatement(statements, ["org.opencontainers.image.revision"], "Release must verify the immutable image revision label");
  requireStatement(statements, ["docker", "exec", "frame-app", "printenv", "APP_VERSION"], "Release must compare the running APP_VERSION with the SHA");
  const stateMoves = statements.filter(({ tokens }) => hasSequence(tokens, ["mv", "--", "$STATE_TEMP", "$STATE_FILE"]));
  assert.equal(stateMoves.length, 1, "Release state must publish through exactly one atomic rename");
  requireStatement(statements, ["chown", "root:root", "$STATE_TEMP"], "Atomic release state must be root-owned before publication");
  requireStatement(statements, ["chmod", "0600", "$STATE_TEMP"], "Atomic release state must be mode 600 before publication");
  requireStatement(statements, ["postgres_directory_is_new"], "First release must prove the PostgreSQL data directory is empty/new");
  requireStatement(statements, ["production_containers_absent"], "First release must prove no production containers exist");
  requireStatement(statements, ["postgres_directory_is_initialized"], "First-release recovery must recognize only an initialized PostgreSQL directory");
  requireStatement(statements, ["production_containers_match_unpublished_release", "$sha"], "First-release recovery must bind existing containers to the exact unpublished SHA");
  requireStatement(statements, ["resume_first_release", "$TARGET"], "First-release recovery must use its dedicated fail-closed path");
  requireStatement(statements, ["restore_original_app_version"], "Every failed activation must restore the prior APP_VERSION");
  requireStatement(statements, ["stop_unpublished_app"], "An unsafe unpublished app must be stopped explicitly");
  assert.equal(statements.some(({ tokens }) => tokens.some((token) => token === "frame-app:latest" || token === "IMAGE_TAG=latest")), false, "Release must never select the latest tag");

  const preparationStatements = parseShell(extractShellFunction(source, "prepare_first_release"));
  requireStatement(preparationStatements, ["run_git", "--no-optional-locks", "status", "--porcelain"], "First-release preparation must inspect the local checkout without optional locks");
  requireStatement(preparationStatements, ["run_git", "rev-parse", "--verify", "HEAD^{commit}"], "First-release preparation must bind to the already verified local HEAD");
  assert.equal(preparationStatements.some(({ tokens }) => tokens.includes("fetch") || tokens.includes("checkout")), false, "First-release preparation must not fetch or move the independently cloned checkout");
  requireStatement(preparationStatements, ["build_release_image", "$RELEASE_SHA"],
    "First-release preparation must use the same exact-SHA archive build path");
}

function releaseHarnessSource(source, frameRoot, eventFile, options = {}) {
  const operationsRoot = path.join(frameRoot, "operations", "current");
  const envFile = path.join(frameRoot, "etc", "frame", "production.env");
  const rewritten = source
    .replaceAll("/srv/frame", bashPath(frameRoot))
    .replaceAll("/usr/local/lib/frame-operations/current", bashPath(operationsRoot))
    .replaceAll("/etc/frame", bashPath(path.dirname(envFile)))
    .replaceAll("/run/lock/frame-release.lock", `${bashPath(frameRoot)}/releases/frame-release.lock`)
    .replace(/^SCRIPT_DIR=.*$/m, `SCRIPT_DIR="${bashPath(path.join(operationsRoot, "deploy", "scripts"))}"`)
    .replace(/^OPERATIONS_SNAPSHOT_ROOT=.*$/m, `OPERATIONS_SNAPSHOT_ROOT="${bashPath(operationsRoot)}"`)
    .replace(/if \[\[ "\$OPERATIONS_SNAPSHOT_ROOT" != \/usr\/local\/lib\/frame-operations\/releases\/\* \]\]; then\r?\n  printf 'release\.sh must run from a pinned root-owned operations snapshot\\n' >&2\r?\n  exit 1\r?\nfi\r?\n/, "");
  const escapedEventFile = bashPath(eventFile).replaceAll("'", "'\\''");
  const expectedSha = "0123456789abcdef0123456789abcdef01234567";
  const approvedSha = options.approvedSha === undefined ? expectedSha : options.approvedSha;
  return `
EVENT_FILE='${escapedEventFile}'
EXPECTED_SHA=${expectedSha}
RESOLVED_SHA=${options.resolvedSha || expectedSha}
OLD_SHA=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
GIT_MODE=${options.gitMode || "clean"}
EXISTING_CONTAINERS='${options.existingContainers || ""}'
EXISTING_IMAGES='${(options.existingImages || []).join(" ")}'
IMAGE_REMOVE_FAIL=${options.imageRemoveFails ? "true" : "false"}
FAIL_HEALTH=${options.failHealth || "none"}
FAIL_LOOPBACK=${options.failLoopback ? "true" : "false"}
MIHOMO_ACTIVE=${options.mihomoActive ? "true" : "false"}
MIHOMO_INSPECTION_FAIL=${options.mihomoInspectionFails ? "true" : "false"}
TUN_READY_AFTER=${options.tunReadyAfter || 1}
MIHOMO_TLS_READY_AFTER=${options.mihomoTlsReadyAfter || 1}
FAIL_MIHOMO_TLS=${options.failMihomoTls || "none"}
CONTAINER_TLS_READY_AFTER=${options.containerTlsReadyAfter || 1}
FAIL_CONTAINER_TLS=${options.failContainerTls ? "true" : "false"}
WRONG_RECOVERED_IDENTITY=${options.wrongRecoveredIdentity ? "true" : "false"}
WRONG_RECOVERED_HEALTH=${options.wrongRecoveredHealth ? "true" : "false"}
STATE_FAIL=${options.stateFail ? "true" : "false"}
STATE_OWNERSHIP=${options.stateOwnership || "root:root"}
STATE_MODE=${options.stateMode || "600"}
FIND_FAIL=${options.findFails ? "true" : "false"}
RESTORE_FAIL=${options.restoreFails ? "true" : "false"}
STOP_FAIL=${options.stopFails ? "true" : "false"}
ENV_MOVE_COUNT=0
  RUNNING_SHA=${options.initialRunningSha || "$OLD_SHA"}
${approvedSha ? `export APPROVED_RELEASE_SHA=${approvedSha}` : "unset APPROVED_RELEASE_SHA"}
git() {
  printf 'git:%s\\n' "$*" >> "$EVENT_FILE"
  case "$*" in
    *" status --porcelain"*)
      status_count="$(grep -c '^git:.* status --porcelain' "$EVENT_FILE")"
      if [[ "$GIT_MODE" == dirty || ( "$GIT_MODE" == dirty-after-checkout && "$status_count" -ge 2 ) ]]; then printf ' M tracked-file\\n'; fi
      ;;
    *" rev-parse --verify"*) printf '%s\\n' "$RESOLVED_SHA" ;;
    *" archive --format=tar "*) command tar -cf - --exclude=.git -C "$REPO_DIR" . ;;
    *) return 0 ;;
  esac
}
sudo() {
  printf 'sudo:%s\\n' "$*" >> "$EVENT_FILE"
  [[ "$1 $2 $3 $4" == "-u frame-deploy -- git" ]] || return 1
  shift 4
  git "$@"
}
docker() {
  printf 'docker:%s:IMAGE_TAG=%s\\n' "$*" "\${IMAGE_TAG:-}" >> "$EVENT_FILE"
  if [[ "$1 $2" == "ps -a" ]]; then printf '%s\\n' "$EXISTING_CONTAINERS"; return; fi
  if [[ "$1 $2" == "image ls" ]]; then
    for image in $EXISTING_IMAGES; do printf '%s\\n' "$image"; done
    return
  fi
  if [[ "$1 $2" == "image rm" ]]; then
    [[ "$IMAGE_REMOVE_FAIL" != true ]]
    return
  fi
  if [[ "$1 $2" == "builder prune" ]]; then return; fi
  if [[ "$1 $2" == "image inspect" ]]; then printf '%s\\n' "\${*: -1}" | sed 's/^frame-app://'; return; fi
  if [[ "$1" == compose && "$*" == *" stop app"* ]]; then
    if [[ "$STOP_FAIL" == true ]]; then printf 'stop-failed\\n' >> "$EVENT_FILE"; return 1; fi
    return 0
  fi
  if [[ "$1" == compose && "$*" == *" up -d app"* ]]; then RUNNING_SHA="$IMAGE_TAG"; return; fi
  if [[ "$1" == inspect && "$*" == *State.Health* ]]; then
    if [[ "$FAIL_HEALTH" == all || ( "$FAIL_HEALTH" == new && "$RUNNING_SHA" == "$EXPECTED_SHA" && "$*" == *frame-app* ) ]]; then printf 'unhealthy\\n'; else printf 'healthy\\n'; fi
    return
  fi
  if [[ "$1" == inspect && "$*" == *frame-app* ]]; then
    if [[ "$WRONG_RECOVERED_IDENTITY" == true && "$RUNNING_SHA" == "$OLD_SHA" ]]; then printf '%s\\n' "$EXPECTED_SHA"; else printf '%s\\n' "$RUNNING_SHA"; fi
    return
  fi
  if [[ "\${1:-} \${2:-} \${3:-} \${4:-} \${5:-}" == "exec -i frame-app node -e" ]]; then command node -e "$6" "$7"; return; fi
  if [[ "$1 $2 $3 $4" == "exec frame-app printenv APP_VERSION" ]]; then printf '%s\\n' "$RUNNING_SHA"; return; fi
  if [[ "$1 $2 $3 $4" == "exec frame-app node -e" && "$*" == *"api.apimart.ai"* ]]; then
    container_tls_calls="$(grep -c '^docker:exec frame-app node -e.*api.apimart.ai' "$EVENT_FILE")"
    if (( container_tls_calls < CONTAINER_TLS_READY_AFTER )) || [[ "$FAIL_CONTAINER_TLS" == true ]]; then return 1; fi
    return 0
  fi
}
curl() {
  printf 'curl:%s\\n' "$*" >> "$EVENT_FILE"
  if [[ "$*" == *"https://api.apimart.ai/"* ]]; then
    mihomo_tls_calls="$(grep -c '^curl:.*https://api.apimart.ai/' "$EVENT_FILE")"
    if (( mihomo_tls_calls < MIHOMO_TLS_READY_AFTER )); then return 1; fi
    if [[ "$FAIL_MIHOMO_TLS" == all || ( "$FAIL_MIHOMO_TLS" == new && "$RUNNING_SHA" == "$EXPECTED_SHA" ) ]]; then return 1; fi
    return 0
  fi
  if [[ "$WRONG_RECOVERED_HEALTH" == true && "$RUNNING_SHA" == "$OLD_SHA" ]]; then
    printf '{"success":true,"data":{"status":"ok","version":"%s"}}\\n' "$EXPECTED_SHA"
  elif [[ "$FAIL_LOOPBACK" == true && "$*" == *"http://127.0.0.1:3000/api/health"* ]]; then
    printf '{"success":true,"data":{"status":"ok","version":"%s"}}\\n' "$OLD_SHA"
  else
    printf '{"success":true,"data":{"status":"ok","version":"%s"}}\\n' "$RUNNING_SHA"
  fi
}
systemctl() {
  printf 'systemctl:%s\\n' "$*" >> "$EVENT_FILE"
  if [[ "$1 $2" == "is-active mihomo.service" ]]; then
    if [[ "$MIHOMO_INSPECTION_FAIL" == true ]]; then return 1; fi
    if [[ "$MIHOMO_ACTIVE" == true ]]; then printf 'active\\n'; return 0; fi
    printf 'inactive\\n'; return 3
  fi
  if [[ "$1 $2" == "is-active --quiet" && "$MIHOMO_ACTIVE" != true ]]; then return 3; fi
  return 0
}
ip() {
  printf 'ip:%s\\n' "$*" >> "$EVENT_FILE"
  if [[ "$MIHOMO_ACTIVE" == true && "$*" == "-o link show type tun" ]]; then
    tun_calls="$(grep -c '^ip:-o link show type tun' "$EVENT_FILE")"
    if (( tun_calls >= TUN_READY_AFTER )); then printf '1: Meta: <POINTOPOINT,UP> mtu 9000\\n'; fi
  fi
}
sleep() { :; }
flock() { printf 'flock:%s\\n' "$*" >> "$EVENT_FILE"; return 0; }
find() { if [[ "$FIND_FAIL" == true ]]; then return 1; fi; command find "$@"; }
stat() {
  if [[ "$*" == *"%U:%G"* && "$*" == *production.env* ]]; then
    printf 'root:root\\n'
  elif [[ "$*" == *"%U:%G"* && "$*" == *build-evidence* ]]; then
    printf 'root:root\\n'
  elif [[ "$*" == *"%U:%G"* && "$*" == *releases/state* ]]; then
    printf '%s\\n' "$STATE_OWNERSHIP"
  elif [[ "$*" == *"%U:%G"* ]]; then
    printf 'frame-deploy:frame-deploy\\n'
  elif [[ "$*" == *releases/state* ]]; then
    printf '%s\\n' "$STATE_MODE"
  elif [[ "$*" == *build-evidence* ]]; then
    printf '700\\n'
  else
    printf '600\\n'
  fi
}
install() {
  printf 'install:%s\\n' "$*" >> "$EVENT_FILE"
  if [[ " $* " == *" -d "* ]]; then command mkdir -p -- "\${@: -1}"; fi
}
chown() { :; }
chmod() { :; }
mv() {
  printf 'mv:%s\\n' "$*" >> "$EVENT_FILE"
  if [[ "\${*: -1}" == */production.env ]]; then
    ENV_MOVE_COUNT=$((ENV_MOVE_COUNT + 1))
    if [[ "$RESTORE_FAIL" == true && "$ENV_MOVE_COUNT" -ge 2 ]]; then printf 'env-restore-failed\\n' >> "$EVENT_FILE"; return 1; fi
  fi
  if [[ "$STATE_FAIL" == true && "\${*: -1}" == */state ]]; then printf 'state-publish-failed\\n' >> "$EVENT_FILE"; return 1; fi
  command mv "$@"
}
${rewritten}
`;
}

function verifyReleaseRuntime(temporaryRoot) {
  const source = readRequired("deploy/scripts/release.sh");
  const NEW_SHA = "0123456789abcdef0123456789abcdef01234567";
  const OLD_SHA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const FIXED_ROLLBACK_SHA = "6918f33ad3f9e445b70d97a078d7b7c4efdb876e";
  const STALE_SHA = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

  function scenario(name, options = {}) {
    const frameRoot = path.join(temporaryRoot, name, "srv", "frame");
    const appDir = path.join(frameRoot, "app");
    const releasesDir = path.join(frameRoot, "releases");
    const postgresDir = path.join(frameRoot, "postgres");
    const eventFile = path.join(temporaryRoot, name, "release.events");
    fs.mkdirSync(path.join(appDir, "deploy", "scripts"), { recursive: true });
    fs.mkdirSync(path.join(appDir, ".git"), { recursive: true });
    fs.mkdirSync(releasesDir, { recursive: true });
    fs.mkdirSync(postgresDir, { recursive: true });
    fs.writeFileSync(eventFile, "");
    const operationsRoot = path.join(frameRoot, "operations", "current");
    const envDir = path.join(frameRoot, "etc", "frame");
    fs.mkdirSync(path.join(operationsRoot, "deploy", "scripts"), { recursive: true });
    fs.mkdirSync(envDir, { recursive: true });
    fs.writeFileSync(path.join(operationsRoot, "deploy", "docker-compose.production.yml"), "services: {}\n");
    fs.writeFileSync(path.join(operationsRoot, "deploy", "scripts", "backup-postgres.sh"), `#!/usr/bin/env bash\nprintf 'backup\\n' >> '${bashPath(eventFile)}'\n${options.backupFails ? "exit 1" : "if [[ \"${BACKUP_REQUIRES_APP:-false}\" == true ]] && ! grep -q 'up -d app' \"$EVENT_FILE\"; then exit 1; fi"}\n`, { mode: 0o700 });
    fs.writeFileSync(path.join(envDir, "production.env"), options.originalVersionAbsent ? "NODE_ENV=production\n" : `APP_VERSION=${options.originalVersion || OLD_SHA}\n`, { mode: 0o600 });
    if (options.state !== false) fs.writeFileSync(path.join(releasesDir, "state"), options.stateContent === undefined ? `${OLD_SHA}\n\n` : options.stateContent, { mode: 0o600 });
    if (options.postgresNonempty) fs.writeFileSync(path.join(postgresDir, "PG_VERSION"), "16\n");
    if (options.postgresHidden) fs.writeFileSync(path.join(postgresDir, ".unexpected"), "not empty\n");
    if (options.postgresLostFound) fs.mkdirSync(path.join(postgresDir, "lost+found"));
    if (options.postgresLostFoundFile) fs.writeFileSync(path.join(postgresDir, "lost+found"), "not a filesystem directory\n");
    const harnessOptions = { ...options };
    const script = `export EVENT_FILE='${bashPath(eventFile)}'\nexport BACKUP_REQUIRES_APP=${options.backupRequiresApp ? "true" : "false"}\nexport HARNESS_OPERATIONS_ROOT='${bashPath(operationsRoot)}'\nexport HARNESS_ENV_FILE='${bashPath(path.join(envDir, "production.env"))}'\n${releaseHarnessSource(source, frameRoot, eventFile, harnessOptions)}`;
    const result = runBashHarness(script, options.args || ["v1.2.3"]);
    return { result, events: fs.readFileSync(eventFile, "utf8"), frameRoot, appDir, envFile: path.join(envDir, "production.env"), releasesDir };
  }

  const existing = scenario("existing", {
    existingImages: [
      `frame-app:${NEW_SHA}`,
      `frame-app:${OLD_SHA}`,
      `frame-app:${FIXED_ROLLBACK_SHA}`,
      `frame-app:${STALE_SHA}`,
      "frame-app:manual-debug"
    ]
  });
  const release = existing.result;
  assert.equal(release.error, undefined, "Git Bash must be available for release runtime verification");
  assert.equal(release.status, 0, `A clean exact release must succeed against isolated stubs: ${release.stderr}`);
  const events = existing.events.trim().split(/\r?\n/);
  const eventIndex = (fragment) => events.findIndex((entry) => entry.includes(fragment));
  assert(eventIndex("sudo:-u frame-deploy -- git") !== -1, "Release Git operations must run as frame-deploy");
  assert.equal(events.filter((entry) => entry.startsWith("sudo:-u frame-deploy -- git -C ")).length, events.filter((entry) => entry.startsWith("git:-C ")).length, "The isolated sudo stub must execute every Git operation through the exact frame-deploy command shape");
  assert(eventIndex("checkout --detach 0123456789abcdef0123456789abcdef01234567") < eventIndex("backup"), "Detached checkout must precede backup");
  assert(eventIndex("backup") < eventIndex("docker:build"), "Backup must precede image build and service replacement");
  assert(eventIndex("docker:build") < eventIndex("up -d postgres") && eventIndex("up -d postgres") < eventIndex("up -d app"), "PostgreSQL must be healthy before app replacement");
  assert(eventIndex("http://127.0.0.1:3000/api/health") < eventIndex("https://frame.heciai.net/api/health"), "Loopback health must precede public HTTPS health");
  assert.equal(fs.readFileSync(path.join(existing.releasesDir, "state"), "utf8"), `${NEW_SHA}\n${OLD_SHA}\n`, "Successful release must atomically publish current and previous in one state artifact");
  assert.equal(fs.existsSync(path.join(existing.releasesDir, "current")), false, "Release must not create a drifting current file");
  assert(eventIndex("mv:") < eventIndex(`docker:image rm -- frame-app:${STALE_SHA}`),
    "Historical image cleanup must run only after authoritative state publication");
  assert(eventIndex(`docker:image rm -- frame-app:${STALE_SHA}`) >= 0,
    "A successful release must delete obsolete immutable FRAME images");
  for (const retainedSha of [NEW_SHA, OLD_SHA, FIXED_ROLLBACK_SHA]) {
    assert.equal(eventIndex(`docker:image rm -- frame-app:${retainedSha}`), -1,
      `Cleanup must preserve retained release image ${retainedSha}`);
  }
  assert.equal(eventIndex("docker:image rm -- frame-app:manual-debug"), -1,
    "Cleanup must not delete non-SHA FRAME image tags");
  assert(eventIndex("docker:builder prune --force:IMAGE_TAG=") > eventIndex(`docker:image rm -- frame-app:${STALE_SHA}`),
    "All unused BuildKit cache must be pruned after obsolete release images");

  const cleanupFailure = scenario("cleanup-failure", {
    existingImages: [`frame-app:${NEW_SHA}`, `frame-app:${STALE_SHA}`],
    imageRemoveFails: true
  });
  assert.equal(cleanupFailure.result.status, 0,
    "Post-publication image cleanup failure must not roll back a healthy published release");
  assert.equal(fs.readFileSync(path.join(cleanupFailure.releasesDir, "state"), "utf8"), `${NEW_SHA}\n${OLD_SHA}\n`,
    "Cleanup failure must preserve the published release state");
  assert.match(cleanupFailure.result.stderr, /historical image cleanup failed/i,
    "Cleanup failure must be visible to operators without misreporting release activation");

  const activeWithoutAuthorization = scenario("mihomo-active-without-authorization", { mihomoActive: true });
  assert.notEqual(activeWithoutAuthorization.result.status, 0, "An active Mihomo Stage B route must require explicit per-release authorization");
  assert.match(activeWithoutAuthorization.result.stderr, /Mihomo.*route refresh.*confirmation/i,
    "The rejection must explain the missing Mihomo route-refresh confirmation");
  assert.doesNotMatch(activeWithoutAuthorization.events, /git:|docker:|backup|curl:|systemctl:restart/,
    "Missing route authorization must fail before fetch, backup, build, service replacement, or network mutation");
  assert.doesNotMatch(activeWithoutAuthorization.events, /install:|flock:/,
    "Missing route authorization must fail before release-directory or lock-file mutation");

  const failedInspection = scenario("mihomo-inspection-failure", { mihomoInspectionFails: true });
  assert.notEqual(failedInspection.result.status, 0, "An ambiguous systemd probe must fail closed");
  assert.match(failedInspection.result.stderr, /cannot safely determine Mihomo service state/i);
  assert.doesNotMatch(failedInspection.events, /install:|flock:|git:|docker:|backup|curl:|systemctl:restart/,
    "Mihomo inspection failure must stop before filesystem, Git, backup, or service mutation");

  const activeAuthorized = scenario("mihomo-active-authorized", {
    mihomoActive: true,
    args: ["--confirm-mihomo-route-refresh", "v1.2.3"]
  });
  assert.equal(activeAuthorized.result.status, 0,
    `An explicitly authorized Stage B release must succeed after route verification: ${activeAuthorized.result.stderr}`);
  const activeEvents = activeAuthorized.events.trim().split(/\r?\n/);
  const activeEventIndex = (fragment) => activeEvents.findIndex((entry) => entry.includes(fragment));
  const activeAppIndex = activeEventIndex("up -d app");
  const activeRestartIndex = activeEventIndex("systemctl:restart mihomo.service");
  const activeHostTlsIndex = activeEventIndex("https://api.apimart.ai/");
  const activeContainerTlsIndex = activeEvents.findIndex((entry) => entry.includes("docker:exec frame-app node -e") && entry.includes("api.apimart.ai"));
  const activeContainerHealthIndex = activeEvents.findIndex((entry) => entry.includes("State.Health") && entry.includes("frame-app"));
  const activeLoopbackIndex = activeEventIndex("http://127.0.0.1:3000/api/health");
  assert(activeAppIndex < activeRestartIndex && activeRestartIndex < activeHostTlsIndex,
    "Mihomo must restart after app recreation and before the non-billed host TLS check");
  assert(activeHostTlsIndex < activeContainerTlsIndex && activeContainerTlsIndex < activeContainerHealthIndex && activeContainerHealthIndex < activeLoopbackIndex,
    "Host and container APIMart TLS must pass before container and FRAME health or state publication");
  assert.match(activeEvents[activeHostTlsIndex], /--noproxy \* --ipv4/,
    "The host TLS check must bypass inherited proxies and prove the direct IPv4 TUN route");

  const delayedTun = scenario("mihomo-delayed-tun", {
    mihomoActive: true,
    tunReadyAfter: 2,
    args: ["--confirm-mihomo-route-refresh", "v1.2.3"]
  });
  assert.equal(delayedTun.result.status, 0,
    `An authorized release must wait for Mihomo TUN creation instead of failing on the first active-service sample: ${delayedTun.result.stderr}`);
  assert((delayedTun.events.match(/ip:-o link show type tun/g) || []).length >= 2,
    "TUN readiness must be polled after Mihomo reports active");

  const delayedTls = scenario("mihomo-delayed-tls", {
    mihomoActive: true,
    mihomoTlsReadyAfter: 2,
    args: ["--confirm-mihomo-route-refresh", "v1.2.3"]
  });
  assert.equal(delayedTls.result.status, 0,
    `An authorized release must wait for Mihomo DNS/TLS readiness instead of failing after TUN creation: ${delayedTls.result.stderr}`);
  assert((delayedTls.events.match(/curl:.*https:\/\/api\.apimart\.ai\//g) || []).length >= 2,
    "Host APIMart TLS readiness must be polled after the TUN appears");

  const delayedContainerTls = scenario("mihomo-delayed-container-tls", {
    mihomoActive: true,
    containerTlsReadyAfter: 2,
    args: ["--confirm-mihomo-route-refresh", "v1.2.3"]
  });
  assert.equal(delayedContainerTls.result.status, 0,
    `A transient container TLS failure must be retried before rejecting the release: ${delayedContainerTls.result.stderr}`);
  assert.equal(fs.readFileSync(path.join(delayedContainerTls.releasesDir, "state"), "utf8"), `${NEW_SHA}\n${OLD_SHA}\n`,
    "Container TLS recovery must publish the candidate only after successful checks");

  for (const [name, failure] of [
    ["host", { failMihomoTls: "all" }],
    ["container", { failContainerTls: true }]
  ]) {
    const degradedRoute = scenario(`mihomo-persistent-${name}-failure`, {
      mihomoActive: true,
      ...failure,
      args: ["--confirm-mihomo-route-refresh", "v1.2.3"]
    });
    assert.notEqual(degradedRoute.result.status, 0, "A persistent provider-route failure must reject the candidate");
    assert.equal(fs.readFileSync(path.join(degradedRoute.releasesDir, "state"), "utf8"), `${OLD_SHA}\n\n`,
      "A provider-route failure must not publish the candidate");
    assert.doesNotMatch(degradedRoute.events, / stop app/,
      "Recovery must keep the recorded healthy app online while the external provider route is unavailable");
    assert.match(degradedRoute.result.stderr, /recorded app recovered.*APIMart route/i,
      "Operators must be told that application availability recovered while the provider route remains degraded");
  }

  for (const [name, mismatch] of [
    ["identity", { wrongRecoveredIdentity: true }],
    ["health", { wrongRecoveredHealth: true }]
  ]) {
    const unsafeRecovery = scenario(`mihomo-degraded-wrong-${name}`, {
      mihomoActive: true,
      failMihomoTls: "all",
      ...mismatch,
      args: ["--confirm-mihomo-route-refresh", "v1.2.3"]
    });
    assert.notEqual(unsafeRecovery.result.status, 0);
    assert.match(unsafeRecovery.events, / stop app/,
      "A degraded provider route must never excuse the wrong recovered application identity or health SHA");
    assert.equal(fs.readFileSync(path.join(unsafeRecovery.releasesDir, "state"), "utf8"), `${OLD_SHA}\n\n`);
  }

  const failedRoute = scenario("mihomo-route-tls-failure", {
    mihomoActive: true,
    failMihomoTls: "new",
    args: ["--confirm-mihomo-route-refresh", "v1.2.3"]
  });
  assert.notEqual(failedRoute.result.status, 0, "A failed APIMart route check must fail the candidate release");
  assert.equal(fs.readFileSync(path.join(failedRoute.releasesDir, "state"), "utf8"), `${OLD_SHA}\n\n`,
    "A failed route check must preserve authoritative release state");
  assert.equal((failedRoute.events.match(/systemctl:restart mihomo\.service/g) || []).length, 2,
    "Candidate failure recovery must also refresh Mihomo after recreating the recorded app");
  assert.match(failedRoute.events, new RegExp(`up -d app.*IMAGE_TAG=${OLD_SHA}`),
    "Route verification failure must reactivate the recorded release");

  const failedCandidateHealth = scenario("mihomo-candidate-health-failure", {
    mihomoActive: true,
    failHealth: "new",
    args: ["--confirm-mihomo-route-refresh", "v1.2.3"]
  });
  assert.notEqual(failedCandidateHealth.result.status, 0, "Candidate container health failure must fail the release");
  assert.equal((failedCandidateHealth.events.match(/systemctl:restart mihomo\.service/g) || []).length, 2,
    "Candidate and recorded-image recovery recreations must each refresh Mihomo before container health");

  assert.doesNotMatch(existing.events, /systemctl:restart mihomo\.service|https:\/\/api\.apimart\.ai\/|api\.apimart\.ai.*docker:/,
    "Hosts without active Stage B must retain the ordinary release path without a Mihomo refresh");

  const confirmedPreparation = scenario("prepare-confirmation-rejected", {
    state: false,
    args: ["--confirm-mihomo-route-refresh", "--prepare-first", NEW_SHA]
  });
  assert.notEqual(confirmedPreparation.result.status, 0,
    "First-release preparation must reject a route-refresh confirmation it will not consume");
  assert.doesNotMatch(confirmedPreparation.events, /install:|flock:|git:|docker:|backup|curl:/,
    "Rejected preparation confirmation must have no external side effects");

  for (const invalid of ["", "latest", "--help", "v1;touch-pwned", "refs/heads/main"] ) {
    const invalidRun = scenario(`invalid-${invalid.replace(/[^A-Za-z0-9]/g, "x") || "empty"}`, { args: invalid ? [invalid] : [] });
    assert.notEqual(invalidRun.result.status, 0, `Release must reject unsafe target ${JSON.stringify(invalid)}`);
    assert.doesNotMatch(invalidRun.events, /git:|docker:|backup/, "Invalid release input must fail before Git, Docker, backup, or health calls");
  }

  const dirty = scenario("dirty", { gitMode: "dirty" });
  assert.notEqual(dirty.result.status, 0, "A dirty checkout must be rejected");
  assert.doesNotMatch(dirty.events, /fetch|docker:|curl:|backup/, "Dirty checkout rejection must occur before fetch or service side effects");

  for (const [name, args] of [
    ["prepare-tag", ["--prepare-first", "v1.2.3"]],
    ["prepare-option", ["--prepare-first", "--help"]],
    ["prepare-uppercase-sha", ["--prepare-first", NEW_SHA.toUpperCase()]],
    ["prepare-short-sha", ["--prepare-first", NEW_SHA.slice(0, 39)]],
    ["prepare-long-sha", ["--prepare-first", `${NEW_SHA}0`]],
    ["prepare-extra-argument", ["--prepare-first", NEW_SHA, "unexpected"]]
  ]) {
    const invalidPreparation = scenario(name, { state: false, args });
    assert.notEqual(invalidPreparation.result.status, 0, `First-release preparation must reject invalid arguments ${JSON.stringify(args)}`);
    assert.doesNotMatch(invalidPreparation.events, /git:|docker:|curl:|backup/, "Invalid preparation input must fail before Git, Docker, backup, or health calls");
  }

  const dirtyPreparation = scenario("prepare-dirty", { state: false, gitMode: "dirty", args: ["--prepare-first", NEW_SHA] });
  assert.notEqual(dirtyPreparation.result.status, 0, "First-release preparation must reject a dirty checkout");
  assert.match(dirtyPreparation.result.stderr, /dirty checkout/, "Dirty preparation rejection must come from checkout validation");
  assert.doesNotMatch(dirtyPreparation.events, /fetch|docker:build|curl:|backup/, "Dirty preparation must stop before fetch, build, backup, or health calls");

  const postCheckoutDirtyPreparation = scenario("prepare-dirty-after-checkout", { state: false, gitMode: "dirty-after-checkout", args: ["--prepare-first", NEW_SHA] });
  assert.notEqual(postCheckoutDirtyPreparation.result.status, 0, "First-release preparation must reject a detached checkout that becomes dirty");
  assert.match(postCheckoutDirtyPreparation.result.stderr, /preparation checkout changed after exact HEAD verification/, "Post-HEAD dirtiness must be rejected by the second checkout validation");
  const postCheckoutEvents = postCheckoutDirtyPreparation.events.trim().split(/\r?\n/);
  const postCheckoutStatusIndexes = postCheckoutEvents.flatMap((event, index) => event.startsWith("git:") && event.includes(" status --porcelain") ? [index] : []);
  const postCheckoutHeadIndex = postCheckoutEvents.findIndex((event) => event.startsWith("git:") && event.includes("rev-parse --verify HEAD^{commit}"));
  assert.equal(postCheckoutStatusIndexes.length, 2, "Preparation must inspect checkout cleanliness before and after exact HEAD verification");
  assert(postCheckoutStatusIndexes[0] < postCheckoutHeadIndex && postCheckoutHeadIndex < postCheckoutStatusIndexes[1], "Exact HEAD verification must occur between the two clean-status inspections");
  assert.doesNotMatch(postCheckoutDirtyPreparation.events, /docker:build|docker:compose|curl:|backup/, "Post-checkout dirtiness must stop preparation before build, Compose, backup, or health calls");

  const prepared = scenario("prepare-first-success", { state: false, args: ["--prepare-first", NEW_SHA] });
  assert.equal(prepared.result.status, 0, `First-release preparation must succeed from a clean empty host: ${prepared.result.stderr}`);
  const prepareEvents = prepared.events.trim().split(/\r?\n/);
  const prepareEventIndex = (fragment) => prepareEvents.findIndex((event) => event.includes(fragment));
  assert.equal(prepareEvents.some((event) => /git:.*\bfetch\b/.test(event)), false, "Preparation must not fetch after the exact checkout was independently cloned and verified");
  assert.equal(prepareEvents.some((event) => /git:.*\bcheckout\b/.test(event)), false, "Preparation must not move the independently verified local HEAD");
  assert(prepareEventIndex(`docker:build --build-arg APP_VERSION=${NEW_SHA} --tag frame-app:${NEW_SHA}`) >= 0, "Preparation must build the immutable SHA-labelled image");
  assert(prepareEventIndex(`docker:image inspect --format`) > prepareEventIndex("docker:build"), "Preparation must verify the built image OCI labels before activation");
  const postgresStartIndex = prepareEventIndex("up -d postgres");
  const postgresHealthIndex = prepareEvents.findIndex((event) => event.includes("State.Health") && event.includes("frame-postgres"));
  const appStartIndex = prepareEventIndex("up -d app");
  const appHealthIndex = prepareEvents.findIndex((event) => event.includes("State.Health") && event.includes("frame-app"));
  const loopbackIndex = prepareEventIndex("http://127.0.0.1:3000/api/health");
  const runningRevisionIndex = prepareEvents.findIndex((event, index) => index > loopbackIndex && event.startsWith("docker:inspect") && event.includes("org.opencontainers.image.revision") && event.includes("frame-app"));
  const runningVersionIndex = prepareEvents.findIndex((event, index) => index > loopbackIndex && event.startsWith("docker:inspect") && event.includes("org.opencontainers.image.version") && event.includes("frame-app"));
  const runningAppVersionIndex = prepareEvents.findIndex((event, index) => index > loopbackIndex && event.includes("docker:exec frame-app printenv APP_VERSION"));
  const stopIndex = prepareEventIndex("stop app");
  assert(postgresStartIndex < postgresHealthIndex && postgresHealthIndex < appStartIndex, "Preparation must verify frame-postgres health before starting the app");
  assert(appStartIndex < appHealthIndex && appHealthIndex < loopbackIndex, "Preparation must verify frame-app health before loopback health");
  assert(loopbackIndex >= 0, "Preparation must verify loopback health");
  assert(loopbackIndex < runningRevisionIndex && runningRevisionIndex < stopIndex, "Preparation must verify the running frame-app revision after loopback health and before stop");
  assert(loopbackIndex < runningVersionIndex && runningVersionIndex < stopIndex, "Preparation must verify the running frame-app version after loopback health and before stop");
  assert(loopbackIndex < runningAppVersionIndex && runningAppVersionIndex < stopIndex, "Preparation must verify the running APP_VERSION after loopback health and before stop");
  assert.equal(prepareEventIndex("https://frame.heciai.net/api/health") >= 0, false, "Preparation must never poll public HTTPS before ingress cutover");
  assert.equal(prepareEvents.includes("backup"), false, "Preparation must never run the first-release baseline backup");
  assert.equal(fs.existsSync(path.join(prepared.releasesDir, "state")), false, "Preparation must leave authoritative release state absent");
  assert(appStartIndex < stopIndex, "Preparation must stop the loopback-verified unpublished app");
  assert.match(fs.readFileSync(prepared.envFile, "utf8"), new RegExp(`APP_VERSION=${OLD_SHA}`), "Preparation must restore the original APP_VERSION after stopping the app");

  const failedPreparation = scenario("prepare-loopback-failure", { state: false, failLoopback: true, args: ["--prepare-first", NEW_SHA] });
  assert.notEqual(failedPreparation.result.status, 0, "Loopback failure must keep a prepared release unpublished");
  assert.match(failedPreparation.events, /up -d postgres/, "Preparation failure must preserve the initialized PostgreSQL service");
  assert.match(failedPreparation.events, /docker:build/, "Preparation failure must preserve the built image");
  assert.match(failedPreparation.events, /stop app/, "Preparation failure must stop the unpublished app");
  assert.doesNotMatch(failedPreparation.events, /https:\/\/frame\.heciai\.net\/api\/health|backup|compose .* down|image rm/, "Preparation failure must not poll public HTTPS, back up, or destroy preserved evidence");
  assert.equal(fs.existsSync(path.join(failedPreparation.releasesDir, "state")), false, "Preparation failure must not publish release state");
  assert.match(failedPreparation.result.stderr, /PostgreSQL, image, containers, and logs were preserved/, "Preparation failure must explain the preserved recovery evidence");
  assert.match(fs.readFileSync(failedPreparation.envFile, "utf8"), new RegExp(`APP_VERSION=${OLD_SHA}`), "Loopback failure must restore the original APP_VERSION");

  const failedPreparationWithoutOriginalVersion = scenario("prepare-loopback-failure-no-original-version", { state: false, originalVersionAbsent: true, failLoopback: true, args: ["--prepare-first", NEW_SHA] });
  assert.notEqual(failedPreparationWithoutOriginalVersion.result.status, 0, "Loopback failure without an original APP_VERSION must remain unpublished");
  assert.doesNotMatch(fs.readFileSync(failedPreparationWithoutOriginalVersion.envFile, "utf8"), /^APP_VERSION=/m, "Loopback failure must restore an originally absent APP_VERSION to absent");
  assert.equal(fs.existsSync(path.join(failedPreparationWithoutOriginalVersion.releasesDir, "state")), false, "Absent-version preparation failure must not publish release state");

  const failedPreparationCleanup = scenario("prepare-loopback-failure-cleanup-errors", { state: false, failLoopback: true, stopFails: true, restoreFails: true, args: ["--prepare-first", NEW_SHA] });
  assert.notEqual(failedPreparationCleanup.result.status, 0, "Preparation cleanup errors must remain a failure");
  assert.match(failedPreparationCleanup.events, /stop-failed/, "Preparation failure cleanup must attempt to stop the unpublished app");
  assert.match(failedPreparationCleanup.events, /env-restore-failed/, "Preparation failure cleanup must attempt to restore APP_VERSION even when app stop fails");
  assert.equal(fs.existsSync(path.join(failedPreparationCleanup.releasesDir, "state")), false, "Cleanup errors must leave authoritative state absent");

  const mismatchedPreparation = scenario("prepare-resolved-mismatch", { state: false, resolvedSha: OLD_SHA, args: ["--prepare-first", NEW_SHA] });
  assert.notEqual(mismatchedPreparation.result.status, 0, "First-release preparation must reject a local HEAD that differs from the requested SHA");
  assert.match(mismatchedPreparation.result.stderr, /must equal the independently verified local HEAD/);
  assert.doesNotMatch(mismatchedPreparation.events, /fetch|checkout|docker:build|curl:|backup/, "Mismatched preparation must stop before network, checkout, build, backup, or health calls");

  const preparationWithState = scenario("prepare-with-state", { args: ["--prepare-first", NEW_SHA] });
  assert.notEqual(preparationWithState.result.status, 0, "First-release preparation must reject existing authoritative state");
  assert.match(preparationWithState.result.stderr, /preparation requires absent authoritative state/);
  assert.doesNotMatch(preparationWithState.events, /git:|docker:|curl:|backup/, "Existing state must reject preparation before external side effects");

  const preparationWithPostgres = scenario("prepare-with-postgres", { state: false, postgresNonempty: true, args: ["--prepare-first", NEW_SHA] });
  assert.notEqual(preparationWithPostgres.result.status, 0, "First-release preparation must reject nonempty PostgreSQL data");
  assert.match(preparationWithPostgres.result.stderr, /provably empty\/new PostgreSQL data directory/);
  assert.doesNotMatch(preparationWithPostgres.events, /git:|docker:|curl:|backup/, "Nonempty PostgreSQL data must reject preparation before external side effects");

  for (const containerName of ["frame-app", "frame-postgres"]) {
    const preparationWithContainer = scenario(`prepare-container-${containerName}`, { state: false, existingContainers: containerName, args: ["--prepare-first", NEW_SHA] });
    assert.notEqual(preparationWithContainer.result.status, 0, `First-release preparation must reject existing ${containerName}`);
    assert.match(preparationWithContainer.result.stderr, /no existing production containers/);
    assert.doesNotMatch(preparationWithContainer.events, /git:|docker:build|curl:|backup/, "Existing production containers must reject preparation before checkout or activation");
  }

  const first = scenario("first-dedicated-host", { state: false, backupRequiresApp: true, args: [NEW_SHA] });
  assert.equal(first.result.status, 0, `User ruling A requires the dedicated-host ordinary first-release path to remain successful: ${first.result.stderr}`);
  const firstEvents = first.events.trim().split(/\r?\n/);
  assert(firstEvents.findIndex((entry) => entry.includes("up -d app")) < firstEvents.indexOf("backup"), "First release baseline backup must run after the new app is healthy");
  assert.equal(fs.readFileSync(path.join(first.releasesDir, "state"), "utf8"), `${NEW_SHA}\n\n`, "First release state must publish only after baseline backup");

  const nonempty = scenario("first-nonempty", { state: false, postgresNonempty: true, args: [NEW_SHA] });
  assert.notEqual(nonempty.result.status, 0, "Unrecorded nonempty PostgreSQL must refuse first release");
  assert.doesNotMatch(nonempty.events, /backup|docker:build|up -d app/, "Unsafe first release must stop before backup, build, or app start");

  const hiddenPostgres = scenario("first-hidden-postgres", { state: false, postgresHidden: true, args: [NEW_SHA] });
  assert.notEqual(hiddenPostgres.result.status, 0, "A hidden PostgreSQL-directory entry must make first release fail closed");
  assert.doesNotMatch(hiddenPostgres.events, /backup|docker:build|up -d app/, "Hidden PostgreSQL content must be rejected before activation side effects");

  const lostFound = scenario("first-lost-found", { state: false, postgresLostFound: true, args: [NEW_SHA] });
  assert.notEqual(lostFound.result.status, 0, "Any lost+found entry must make the Compose-mounted PostgreSQL data directory nonempty");
  assert.doesNotMatch(lostFound.events, /backup|docker:build|up -d app/, "lost+found must be rejected before build or container activation");

  for (const [name, options] of [
    ["first-lost-found-file", { postgresLostFoundFile: true }],
    ["first-postgres-scan-error", { findFails: true }]
  ]) {
    const unsafeDirectory = scenario(name, { state: false, ...options, args: [NEW_SHA] });
    assert.notEqual(unsafeDirectory.result.status, 0, `${name} must fail closed before activation`);
    assert.doesNotMatch(unsafeDirectory.events, /backup|docker:build|up -d app/, `${name} must not reach build or container activation`);
  }

  for (const containerName of ["frame-app", "frame-postgres"]) {
    const existingContainer = scenario(`first-container-${containerName}`, { state: false, existingContainers: containerName, args: [NEW_SHA] });
    assert.notEqual(existingContainer.result.status, 0, `First release must reject existing ${containerName}`);
    assert.doesNotMatch(existingContainer.events, /backup|docker:build|up -d app/, "Existing production containers must be rejected before activation side effects");
  }

  const existingBackupFailure = scenario("existing-backup-fail", { backupFails: true, args: [NEW_SHA] });
  assert.notEqual(existingBackupFailure.result.status, 0, "An existing release must stop when its pre-activation backup fails");
  assert.equal(fs.readFileSync(path.join(existingBackupFailure.releasesDir, "state"), "utf8"), `${OLD_SHA}\n\n`, "Pre-activation backup failure must preserve authoritative state");
  assert.match(fs.readFileSync(existingBackupFailure.envFile, "utf8"), new RegExp(`APP_VERSION=${OLD_SHA}`), "Pre-activation backup failure must preserve APP_VERSION");
  assert.doesNotMatch(existingBackupFailure.events, /docker:build|up -d app/, "Pre-activation backup failure must not build or replace containers");

  const baselineFailure = scenario("first-backup-fail", { state: false, backupFails: true, args: [NEW_SHA] });
  assert.notEqual(baselineFailure.result.status, 0, "First release must fail when its baseline backup fails");
  assert.equal(fs.existsSync(path.join(baselineFailure.releasesDir, "state")), false, "Failed baseline backup must not publish release state");
  assert.match(baselineFailure.events, / stop app/, "Failed first release must stop the unpublished app");
  assert.match(fs.readFileSync(baselineFailure.envFile, "utf8"), new RegExp(`APP_VERSION=${OLD_SHA}`), "Failed first release must restore the original APP_VERSION");

  for (const stopFails of [false, true]) {
    const cleanupFailure = scenario(`first-cleanup-restore-fail-stop-${stopFails ? "fail" : "success"}`, { state: false, backupFails: true, restoreFails: true, stopFails, args: [NEW_SHA] });
    assert.notEqual(cleanupFailure.result.status, 0, "Failed APP_VERSION restoration must keep first-release cleanup nonzero");
    assert.match(cleanupFailure.events, /env-restore-failed/, "The isolated harness must inject an APP_VERSION restoration failure");
    assert.match(cleanupFailure.events, / stop app/, "First-release cleanup must attempt app stop even when APP_VERSION restoration fails");
    if (stopFails) assert.match(cleanupFailure.events, /stop-failed/, "The isolated harness must inject the requested app-stop failure");
    else assert.doesNotMatch(cleanupFailure.events, /stop-failed/, "The isolated harness must retain the successful app-stop branch");
  }

  const stopOnlyFailure = scenario("first-cleanup-stop-only-fail", { state: false, backupFails: true, stopFails: true, args: [NEW_SHA] });
  assert.notEqual(stopOnlyFailure.result.status, 0, "Failed app stop alone must keep first-release cleanup nonzero");
  assert.doesNotMatch(stopOnlyFailure.events, /env-restore-failed/, "Stop-only failure must retain successful APP_VERSION restoration");
  assert.match(stopOnlyFailure.events, /stop-failed/, "Stop-only failure must exercise the injected nonzero stop status");

  const firstStateFailure = scenario("first-state-failure", { state: false, stateFail: true, args: [NEW_SHA] });
  assert.notEqual(firstStateFailure.result.status, 0, "First-release state publication failure must fail the release");
  assert.equal(fs.existsSync(path.join(firstStateFailure.releasesDir, "state")), false, "First-release state publication failure must leave authoritative state absent");
  assert.match(fs.readFileSync(firstStateFailure.envFile, "utf8"), new RegExp(`APP_VERSION=${OLD_SHA}`), "First-release state publication failure must restore original APP_VERSION");
  assert.match(firstStateFailure.events, / stop app/, "First-release state publication failure must stop the unpublished app");

  const resumedFirst = scenario("resume-first-success", {
    state: false,
    postgresNonempty: true,
    existingContainers: "frame-app\nframe-postgres",
    initialRunningSha: NEW_SHA,
    backupRequiresApp: true,
    args: ["--resume-first", NEW_SHA]
  });
  assert.equal(resumedFirst.result.status, 0, `Exact first-release recovery must succeed without deleting initialized data: ${resumedFirst.result.stderr}`);
  assert.equal(fs.readFileSync(path.join(resumedFirst.releasesDir, "state"), "utf8"), `${NEW_SHA}\n\n`, "Recovered first release must publish the exact SHA only after backup");
  assert.doesNotMatch(resumedFirst.events, /git:.*fetch|git:.*checkout|docker:build /, "First-release recovery must not fetch, checkout, or rebuild");
  const resumeEvents = resumedFirst.events.trim().split(/\r?\n/);
  assert(resumeEvents.findIndex((entry) => entry.includes("up -d app")) < resumeEvents.indexOf("backup"), "Recovery must re-run app health before its verified baseline backup");
  assert(resumeEvents.some((entry) => entry.includes("https://frame.heciai.net/api/health")), "Recovery must verify public HTTPS after ingress cutover");

  for (const [name, options] of [
    ["resume-with-state", { postgresNonempty: true, existingContainers: "frame-app\nframe-postgres", initialRunningSha: NEW_SHA }],
    ["resume-empty-postgres", { state: false, existingContainers: "frame-app\nframe-postgres", initialRunningSha: NEW_SHA }],
    ["resume-wrong-app-sha", { state: false, postgresNonempty: true, existingContainers: "frame-app\nframe-postgres", initialRunningSha: OLD_SHA }],
    ["resume-missing-postgres-container", { state: false, postgresNonempty: true, existingContainers: "frame-app", initialRunningSha: NEW_SHA }]
  ]) {
    const unsafeResume = scenario(name, { ...options, args: ["--resume-first", NEW_SHA] });
    assert.notEqual(unsafeResume.result.status, 0, `${name} must fail before first-release recovery side effects`);
    assert.doesNotMatch(unsafeResume.events, /backup|up -d app|docker:build/, `${name} must not activate, back up, or rebuild`);
  }

  const resumedBackupFailure = scenario("resume-first-backup-failure", {
    state: false,
    postgresNonempty: true,
    existingContainers: "frame-app\nframe-postgres",
    initialRunningSha: NEW_SHA,
    backupFails: true,
    args: ["--resume-first", NEW_SHA]
  });
  assert.notEqual(resumedBackupFailure.result.status, 0, "Recovered first release must remain unpublished when baseline backup fails");
  assert.equal(fs.existsSync(path.join(resumedBackupFailure.releasesDir, "state")), false);
  assert.match(resumedBackupFailure.events, / stop app/, "Failed recovery backup must stop the unpublished app for another supported retry");

  const missingApproval = scenario("tag-missing-approval", { approvedSha: "" });
  assert.notEqual(missingApproval.result.status, 0, "Tag release must reject missing approval-time SHA");
  assert.doesNotMatch(missingApproval.events, /git:|docker:|backup/, "Missing tag approval must fail before Git, Docker, backup, or health side effects");
  const movedTag = scenario("tag-moved", { approvedSha: OLD_SHA, resolvedSha: NEW_SHA });
  assert.notEqual(movedTag.result.status, 0, "Moved tag must be rejected against approval-time SHA");
  assert.doesNotMatch(movedTag.events, /checkout|backup|docker:/, "Moved tag must fail before checkout, backup, build, or container inspection");

  for (const [name, options] of [
    ["state-wrong-owner", { stateOwnership: "frame-deploy:frame-deploy" }],
    ["state-wrong-mode", { stateMode: "644" }],
    ["state-third-line", { stateContent: `${OLD_SHA}\n\nuntrusted-without-final-newline` }],
    ["state-truncated", { stateContent: `${OLD_SHA}\n` }],
    ["state-no-final-newline", { stateContent: `${OLD_SHA}\n${NEW_SHA}` }],
    ["state-invalid-current", { stateContent: `not-a-sha\n\n` }],
    ["state-invalid-previous", { stateContent: `${OLD_SHA}\nnot-a-sha\n` }]
  ]) {
    const invalidState = scenario(name, { ...options, args: [NEW_SHA] });
    assert.notEqual(invalidState.result.status, 0, `${name} must be rejected before release side effects`);
    assert.doesNotMatch(invalidState.events, /git:|docker:|backup/, `${name} must fail before Git, Docker, or backup calls`);
  }

  const failedActivation = scenario("activation-rollback-fail", { failHealth: "all", args: [NEW_SHA] });
  assert.notEqual(failedActivation.result.status, 0, "Activation and recovery failure must remain an error");
  assert.equal(fs.readFileSync(path.join(failedActivation.releasesDir, "state"), "utf8"), `${OLD_SHA}\n\n`, "Failed activation must not change authoritative state");
  assert.match(fs.readFileSync(failedActivation.envFile, "utf8"), new RegExp(`APP_VERSION=${OLD_SHA}`), "Failed recovery must restore original APP_VERSION");
  assert.match(failedActivation.events, / stop app/, "Failed recovery must stop the unpublished app");

  const stateFailure = scenario("state-failure", { stateFail: true, args: [NEW_SHA] });
  assert.notEqual(stateFailure.result.status, 0, "State publication failure must fail the release");
  assert.equal(fs.readFileSync(path.join(stateFailure.releasesDir, "state"), "utf8"), `${OLD_SHA}\n\n`, "Failed atomic publication must preserve prior state");
  assert.match(fs.readFileSync(stateFailure.envFile, "utf8"), new RegExp(`APP_VERSION=${OLD_SHA}`), "State publication failure must restore recorded APP_VERSION");
  const stateFailureAppStarts = stateFailure.events.split(/\r?\n/).filter((entry) => entry.includes(" up -d app:"));
  assert.match(stateFailureAppStarts.at(-1) || "", new RegExp(`IMAGE_TAG=${OLD_SHA}$`), "State publication failure must leave the recorded application SHA running");

  const rollback = scenario("rollback-success", { args: ["--rollback", NEW_SHA] });
  assert.equal(rollback.result.status, 0, `Rollback to a verified local image must succeed: ${rollback.result.stderr}`);
  assert.equal(fs.readFileSync(path.join(rollback.releasesDir, "state"), "utf8"), `${NEW_SHA}\n${OLD_SHA}\n`, "Successful rollback must atomically publish the rollback and prior SHAs");
  assert.match(rollback.events, /docker:image inspect/, "Rollback must inspect the local image");
  assert.doesNotMatch(rollback.events, /git:|docker:build|backup/, "Rollback must not fetch, checkout, build, or back up");

  const sameShaRollback = scenario("rollback-current-sha", { args: ["--rollback", OLD_SHA] });
  assert.equal(sameShaRollback.result.status, 0, `Rollback to the recorded current SHA must remain idempotent: ${sameShaRollback.result.stderr}`);
  assert.equal(fs.readFileSync(path.join(sameShaRollback.releasesDir, "state"), "utf8"), `${OLD_SHA}\n\n`,
    "Rollback to the current SHA must not publish a duplicate previous SHA");

  const rollbackStateFailure = scenario("rollback-state-failure", { stateFail: true, args: ["--rollback", NEW_SHA] });
  assert.notEqual(rollbackStateFailure.result.status, 0, "Rollback state publication failure must remain an error");
  assert.equal(fs.readFileSync(path.join(rollbackStateFailure.releasesDir, "state"), "utf8"), `${OLD_SHA}\n\n`, "Rollback state publication failure must preserve authoritative state");
  assert.match(fs.readFileSync(rollbackStateFailure.envFile, "utf8"), new RegExp(`APP_VERSION=${OLD_SHA}`), "Rollback state publication failure must restore recorded APP_VERSION");
  const rollbackStateFailureStarts = rollbackStateFailure.events.split(/\r?\n/).filter((entry) => entry.includes(" up -d app:"));
  assert.match(rollbackStateFailureStarts.at(-1) || "", new RegExp(`IMAGE_TAG=${OLD_SHA}$`), "Rollback state publication failure must leave the recorded application SHA running");

  const rollbackFailure = scenario("rollback-failure", { failHealth: "all", args: ["--rollback", NEW_SHA] });
  assert.notEqual(rollbackFailure.result.status, 0, "Failed rollback and failed recovery must not be swallowed");
  assert.equal(fs.readFileSync(path.join(rollbackFailure.releasesDir, "state"), "utf8"), `${OLD_SHA}\n\n`, "Failed rollback must preserve authoritative state");
  assert.match(fs.readFileSync(rollbackFailure.envFile, "utf8"), new RegExp(`APP_VERSION=${OLD_SHA}`), "Failed rollback must restore original APP_VERSION");
}

function verifyExactShaBuildContextRuntime(temporaryRoot) {
  const source = readRequired("deploy/scripts/release.sh");
  const git = (repository, args, options = {}) => {
    const result = spawnSync("git", args, { cwd: repository, encoding: options.encoding || "utf8", ...options });
    assert.equal(result.status, 0, `Git fixture command failed: git ${args.join(" ")}\n${result.stderr || ""}`);
    return typeof result.stdout === "string" ? result.stdout.trim() : result.stdout;
  };
  const initializeRepository = (repository) => {
    fs.mkdirSync(repository, { recursive: true });
    git(repository, ["init", "--quiet"]);
    git(repository, ["config", "user.name", "FRAME build context test"]);
    git(repository, ["config", "user.email", "frame-build@example.invalid"]);
  };
  const helpers = [
    "cleanup",
    "run_git",
    "validate_archive_entries",
    "validate_context_symlinks",
    "create_exact_build_context",
    "record_build_evidence",
    "build_release_image"
  ].map((name) => extractShellFunction(source, name)).join("\n\n");
  const harness = ({ repository, releases, eventFile, producerFailure = false }) => `
set -Eeuo pipefail
umask 077
REPO_DIR='${bashPath(repository)}'
RELEASES_DIR='${bashPath(releases)}'
BUILD_EVIDENCE_DIR="$RELEASES_DIR/build-evidence"
TEMP_FILES=()
TEMP_DIRECTORIES=()
BUILD_ARCHIVE=""
BUILD_CONTEXT=""
BUILD_ARCHIVE_SHA256=""
EVENT_FILE='${bashPath(eventFile)}'
mkdir -p "$RELEASES_DIR"
chown() { :; }
install() { if [[ " $* " == *" -d "* ]]; then command mkdir -p -- "\${@: -1}"; else command install "$@"; fi; }
stat() {
  if [[ "$*" == *"%U:%G"* && "$*" == *build-evidence* ]]; then printf 'root:root\\n'
  elif [[ "$*" == *build-evidence* ]]; then printf '700\\n'
  else command stat "$@"; fi
}
sudo() {
  [[ "$1 $2 $3 $4" == "-u frame-deploy -- git" ]] || return 1
  shift 4
  ${producerFailure ? `if [[ " $* " == *" archive --format=tar "* ]]; then return 97; fi` : ""}
  command git "$@"
}
docker() {
  printf 'docker:%s\\n' "$*" >> "$EVENT_FILE"
  local context="\${@: -1}"
  printf 'context-bytes=' >> "$EVENT_FILE"
  command cat "$context/build-input.txt" >> "$EVENT_FILE"
}
${helpers}
trap cleanup EXIT
`;

  const raceRoot = path.join(temporaryRoot, "exact-build-race");
  const raceRepository = path.join(raceRoot, "repository");
  const raceReleases = path.join(raceRoot, "releases");
  const raceEvents = path.join(raceRoot, "events.log");
  initializeRepository(raceRepository);
  fs.writeFileSync(path.join(raceRepository, "build-input.txt"), "approved-object-bytes\n");
  git(raceRepository, ["add", "build-input.txt"]);
  git(raceRepository, ["commit", "--quiet", "-m", "approved"]);
  const approvedSha = git(raceRepository, ["rev-parse", "HEAD"]);
  fs.writeFileSync(path.join(raceRepository, "build-input.txt"), "replacement-object-bytes\n");
  git(raceRepository, ["commit", "--quiet", "-am", "replacement"]);
  const replacementSha = git(raceRepository, ["rev-parse", "HEAD"]);
  git(raceRepository, ["replace", approvedSha, replacementSha]);
  git(raceRepository, ["--no-replace-objects", "checkout", "--quiet", "--detach", approvedSha]);
  const approvedArchive = git(raceRepository, ["--no-replace-objects", "archive", "--format=tar", approvedSha], { encoding: "buffer" });
  const approvedArchiveSha256 = crypto.createHash("sha256").update(approvedArchive).digest("hex");
  fs.mkdirSync(raceReleases, { recursive: true });
  fs.writeFileSync(raceEvents, "");
  const raceResult = runBashHarness(`${harness({ repository: raceRepository, releases: raceReleases, eventFile: raceEvents })}
dirty="$(run_git --no-optional-locks status --porcelain --untracked-files=normal)"
[[ -z "$dirty" ]]
printf 'checkout-race-bytes\\n' > "$REPO_DIR/build-input.txt"
build_release_image '${approvedSha}'
`);
  assert.equal(raceResult.status, 0, `Exact-SHA archive build must ignore checkout races and refs/replace: ${raceResult.stderr}`);
  const raceLog = fs.readFileSync(raceEvents, "utf8");
  assert.match(raceLog, /context-bytes=approved-object-bytes/,
    "Docker build context must contain the approved Git object's bytes");
  assert.doesNotMatch(raceLog, /checkout-race-bytes|replacement-object-bytes/,
    "Checkout races and replacement objects must not enter the build context");
  assert.equal(fs.readFileSync(path.join(raceReleases, "build-evidence", approvedSha), "utf8"),
    `commit=${approvedSha}\narchive_sha256=${approvedArchiveSha256}\n`,
    "Build evidence must atomically retain the exact commit and archive digest");
  assert.deepEqual(fs.readdirSync(raceReleases).filter((entry) => entry.startsWith(".build-")), [],
    "Successful builds must clean root-only archive/context temporaries");

  const producerRoot = path.join(temporaryRoot, "exact-build-producer-failure");
  const producerReleases = path.join(producerRoot, "releases");
  const producerEvents = path.join(producerRoot, "events.log");
  fs.mkdirSync(producerReleases, { recursive: true });
  fs.writeFileSync(producerEvents, "");
  const producerResult = runBashHarness(`${harness({ repository: raceRepository, releases: producerReleases, eventFile: producerEvents, producerFailure: true })}
if build_release_image '${approvedSha}'; then exit 1; fi
printf 'producer-failure-propagated\\n'
`);
  assert.equal(producerResult.status, 0, `Git archive producer failure must propagate and clean up: ${producerResult.stderr}`);
  assert.match(producerResult.stdout, /producer-failure-propagated/);
  assert.equal(fs.readFileSync(producerEvents, "utf8"), "", "Producer failure must precede Docker build");
  assert.equal(fs.existsSync(path.join(producerReleases, "build-evidence", approvedSha)), false,
    "Producer failure must not retain false build evidence");
  assert.deepEqual(fs.readdirSync(producerReleases).filter((entry) => entry.startsWith(".build-")), [],
    "Producer failure must clean partial archive/context temporaries");

  const symlinkRoot = path.join(temporaryRoot, "exact-build-symlink-escape");
  const symlinkRepository = path.join(symlinkRoot, "repository");
  const symlinkReleases = path.join(symlinkRoot, "releases");
  const symlinkEvents = path.join(symlinkRoot, "events.log");
  initializeRepository(symlinkRepository);
  fs.writeFileSync(path.join(symlinkRepository, "build-input.txt"), "approved-object-bytes\n");
  git(symlinkRepository, ["add", "build-input.txt"]);
  const symlinkBlob = git(symlinkRepository, ["hash-object", "-w", "--stdin"], { input: "../../outside-build-context" });
  git(symlinkRepository, ["update-index", "--add", "--cacheinfo", `120000,${symlinkBlob},escape-link`]);
  git(symlinkRepository, ["commit", "--quiet", "-m", "escaping symlink"]);
  const symlinkSha = git(symlinkRepository, ["rev-parse", "HEAD"]);
  fs.mkdirSync(symlinkReleases, { recursive: true });
  fs.writeFileSync(symlinkEvents, "");
  const symlinkResult = runBashHarness(`${harness({ repository: symlinkRepository, releases: symlinkReleases, eventFile: symlinkEvents })}
if build_release_image '${symlinkSha}'; then exit 1; fi
printf 'symlink-escape-rejected\\n'
`);
  assert.equal(symlinkResult.status, 0, `Escaping archive symlink must be rejected and cleaned: ${symlinkResult.stderr}`);
  assert.match(symlinkResult.stdout, /symlink-escape-rejected/);
  assert.equal(fs.readFileSync(symlinkEvents, "utf8"), "", "Escaping symlink rejection must precede Docker build");
  assert.equal(fs.existsSync(path.join(symlinkReleases, "build-evidence", symlinkSha)), false,
    "Escaping symlink rejection must not retain false build evidence");
  assert.deepEqual(fs.readdirSync(symlinkReleases).filter((entry) => entry.startsWith(".build-")), [],
    "Escaping symlink rejection must clean archive/context temporaries");
}

function verifyShellArtifacts() {
  const relativePaths = [
    "deploy/scripts/backup-postgres.sh",
    "deploy/scripts/restore-postgres.sh",
    "deploy/scripts/check-frame.sh"
  ];
  const parsed = Object.fromEntries(relativePaths.map((relativePath) => {
    const source = readRequired(relativePath);
    assert(source.startsWith("#!/usr/bin/env bash\n") || source.startsWith("#!/usr/bin/env bash\r\n"), `${relativePath} must use bash`);
    assert(!/(?:AccessKeyId|AccessKeySecret|OPS_ALERT_WEBHOOK_URL)/.test(source), `${relativePath} must not handle or log secret values`);
    const statements = parseShell(source);
    assert.deepEqual(statements[0].tokens, ["set", "-Eeuo", "pipefail"], `${relativePath} must enable strict shell mode first`);
    return [relativePath, statements];
  }));

  const backup = parsed[relativePaths[0]];
  assert.equal(assignmentValue(backup, "COMPOSE_FILE"), "$OPERATIONS_SNAPSHOT_ROOT/deploy/docker-compose.production.yml");
  assert.match(readRequired(relativePaths[0]), /backup-postgres\.sh must run from a pinned root-owned operations snapshot/);
  assert.equal(assignmentValue(backup, "ENV_FILE"), "/etc/frame/production.env");
  assert.equal(assignmentValue(backup, "STAGING_DIR"), "/srv/frame/backups/staging");
  assert.equal(assignmentValue(backup, "VERIFIED_DIR"), "/srv/frame/backups/verified");
  assert.equal(assignmentValue(backup, "LOCK_FILE"), "/run/lock/frame-backup.lock", "Backup must use one host-global lock");
  const lock = requireStatement(backup, ["flock", "-n", "9"], "Backup must acquire its global lock without waiting");
  requireStatement(backup, ["trap", "cleanup_unpublished_temporaries", "EXIT"], "Backup must clean tracked unpublished temporaries on every exit");
  const dump = requireStatement(backup, ["docker", "compose", "-f", "$COMPOSE_FILE", "--env-file", "$ENV_FILE", "-p", "frame", "exec", "-T", "postgres", "sh", "-Eeuc", "exec", "pg_dump", "--username", "$POSTGRES_USER", "--dbname", "$POSTGRES_DB", "--format=plain", "--no-owner", "--no-acl", "|", "gzip", "-9"], "Backup must use the container's configured PostgreSQL identity and database through the exact production Compose context");
  const checksum = requireStatement(backup, ["sha256sum", "$BACKUP_FILE"], "Backup must calculate SHA-256 after atomic publication");
  const upload = requireStatement(backup, ["exec", "-T", "--user", "0", "app", "node", "server/scripts/uploadPostgresBackup.js", "$CONTAINER_BACKUP_FILE", "$OBJECT_KEY"], "Backup must upload through the running app container");
  const publish = requireStatement(backup, ["ln", "--", "$BACKUP_FILE", "$VERIFIED_FILE"], "Verified backup publication must fail closed on a name collision");
  const rotate = requireStatement(backup, ["find", "$VERIFIED_DIR", "-maxdepth", "1", "-type", "f", "(", "-name", "*.sql.gz", "-o", "-name", "*.sql.gz.sha256", ")", "-mmin", "+10080", "-delete"], "Retention must use the exact seven-day minute boundary and match only approved backup/checksum files");
  assert(lock < dump && dump < checksum && checksum < upload && upload < publish && publish < rotate, "Backup must lock before dump and preserve dump, verify, publish, rotation order");
  requireStatement(backup, ["ln", "--", "$TEMP_BACKUP", "$BACKUP_FILE"], "Backup staging publication must be atomic and no-clobber");
  requireStatement(backup, ["ln", "--", "$TEMP_CHECKSUM", "$CHECKSUM_FILE"], "Checksum publication must fail closed on a name collision");
  assert.equal(assignmentValue(backup, "NOTIFY_HOOK"), "/usr/local/sbin/frame-notify-ops", "Backup notification hook must live outside the checkout");
  requireStatement(backup, ["$NOTIFY_HOOK", "frame-backup"], "Backup failures must call the external root-owned notification hook with a safe service name");
  requireStatement(backup, ["mv", "--", "$SUCCESS_TEMP", "$SUCCESS_MARKER"], "Backup success marker must be atomically published");

  const restore = parsed[relativePaths[1]];
  assert.equal(assignmentValue(restore, "COMPOSE_FILE"), "$OPERATIONS_SNAPSHOT_ROOT/deploy/docker-compose.production.yml");
  assert.match(readRequired(relativePaths[1]), /restore-postgres\.sh must run from a pinned root-owned operations snapshot/);
  assert.equal(assignmentValue(restore, "LOCK_FILE"), "/run/lock/frame-restore.lock", "Restore drills must use one host-global lock");
  const restoreLock = requireStatement(restore, ["flock", "-n", "9"], "Restore must acquire its lock without waiting");
  const restoreLockCall = restore.findIndex(({ tokens }) => tokens.length === 1 && tokens[0] === "acquire_restore_lock");
  assert.notEqual(restoreLockCall, -1, "Restore must invoke its host-global lock before side effects");
  assert.equal(assignmentValue(restore, "DRILL_DATABASE"), "frame_restore_drill", "Restore database must be the literal drill database");
  assert.equal(assignmentValue(restore, "RESTORE_ROLE"), "frame_restore_runner", "Restore must use the fixed least-privilege role");
  assert.equal(assignmentValue(restore, "RESTORE_DIR"), "/srv/frame/backups/restore");
  assert.equal(assignmentValue(restore, "EXPECTED_SHA256"), "$2", "Restore must require a trusted checksum argument independent of the downloaded bytes");
  requireStatement(restore, ["$EXPECTED_SHA256", "=~", "^[a-f0-9]{64}$"], "Restore must reject a malformed trusted SHA-256 before download");
  const download = requireStatement(restore, ["server/scripts/downloadPostgresBackup.js", "$OBJECT_KEY", "$CONTAINER_BACKUP_FILE", "$EXPECTED_SHA256"], "Restore must pass the explicit trusted checksum into the streaming download verifier");
  const gzipTest = requireStatement(restore, ["gzip", "-t", "$BACKUP_FILE"], "Restore must test gzip integrity before database creation");
  requireStatement(restore, ["CREATE", "ROLE", "frame_restore_runner", "LOGIN", "NOSUPERUSER", "NOCREATEDB", "NOCREATEROLE", "NOINHERIT"], "Restore role must have fixed minimal attributes");
  const create = requireStatement(restore, ["createdb", "--owner", "$RESTORE_ROLE", "$DRILL_DATABASE"], "Restore must create only the drill database owned by the restricted role");
  const metaCommandGuard = restore.find(({ tokens }) => tokens.includes("grep") && tokens.includes("-aE"));
  assert(metaCommandGuard?.tokens.some((token) => token.includes("\\\\(connect|c|!|copy")), "Restore must reject client-side psql meta-commands before execution");
  const restoreData = requireStatement(restore, ["gzip", "-dc", "$BACKUP_FILE", "|", "docker", "compose", "-f", "$COMPOSE_FILE", "--env-file", "$ENV_FILE", "-p", "frame", "exec", "-T", "postgres", "psql", "--username", "$RESTORE_ROLE", "--set", "ON_ERROR_STOP=on", "--dbname", "$DRILL_DATABASE"], "Dump SQL must execute only as the restricted restore role");
  const restoreTokens = restore[restoreData].tokens.flatMap((token) => token.includes(" ") ? shellTokens(token) : [token]);
  assert.equal(hasSequence(restoreTokens, ["psql", "--username", "frame"]), false, "Dump SQL must never execute as production superuser frame");
  const recordStatement = restore.find(({ tokens }) => tokens.some((token) => token.startsWith("RECORD_COUNT=$(docker")));
  const adminStatement = restore.find(({ tokens }) => tokens.some((token) => token.startsWith("ADMIN_COUNT=$(docker")));
  assert(recordStatement?.tokens[0].endsWith(" SELECT") && hasSequence(recordStatement.tokens, ["COUNT", "(", "*", ")", "FROM", "records", ";"]), "Restore must query the restored record count");
  assert(adminStatement?.tokens[0].endsWith(" SELECT") && hasSequence(adminStatement.tokens, ["COUNT", "(", "*", ")", "FROM", "records", "WHERE", "collection", "=", "users", "AND", "data-", ">>", "role", "=", "admin", "AND", "data-", ">>", "status", "=", "active", ";"]), "Restore must query only active restored administrators");
  const recordQuery = restore.indexOf(recordStatement);
  const adminQuery = restore.indexOf(adminStatement);
  requireStatement(restore, ["(", "(", "RECORD_COUNT", "==", "0", "||", "ADMIN_COUNT", "==", "0", ")", ")"], "Restore must fail when records or active administrators are zero");
  const success = requireStatement(restore, ["mv", "--", "$SUCCESS_TEMP", "$SUCCESS_MARKER"], "Restore success marker must be atomically published");
  const literalCheck = requireStatement(restore, ["if", "[[", "$DRILL_DATABASE", "!=", "frame_restore_drill", "]]"], "Restore must validate the literal drill database before any drop");
  const literalRoleCheck = requireStatement(restore, ["if", "[[", "$RESTORE_ROLE", "!=", "frame_restore_runner", "]]"], "Restore must validate the literal role before role cleanup");
  const cleanupGuard = restore.findIndex(({ tokens }) => tokens.length === 1 && tokens[0] === "assert_cleanup_literals");
  assert.notEqual(cleanupGuard, -1, "Every cleanup path must invoke the literal database and role guard");
  const drop = requireStatement(restore, ["dropdb", "--username", "$POSTGRES_USER", "--if-exists", "$DRILL_DATABASE"], "Restore cleanup may drop only the validated drill database as the configured administrator");
  const dropRole = requireStatement(restore, ["DROP", "ROLE", "IF", "EXISTS", "frame_restore_runner"], "Restore cleanup must remove only the fixed restore role");
  assert(literalCheck < cleanupGuard && literalRoleCheck < cleanupGuard && cleanupGuard < drop && cleanupGuard < dropRole, "Literal guards must precede every database and role cleanup command");
  const databaseExists = requireStatement(restore, ["FROM", "pg_database", "WHERE", "datname", "=", "frame_restore_drill"], "Restore must detect an existing drill database before creation");
  const roleExists = requireStatement(restore, ["FROM", "pg_roles", "WHERE", "rolname", "=", "frame_restore_runner"], "Restore must detect an existing restore role before creation");
  const cleanupCalls = restore.map(({ tokens }, index) => ({ tokens, index }))
    .filter(({ tokens }) => tokens.length === 1 && tokens[0] === "cleanup_drill")
    .map(({ index }) => index);
  assert.equal(cleanupCalls.length, 2, "Confirmed runs must clean a prior drill before creation and clean the successful drill before marking success");
  assert(restoreLock < restoreLockCall && restoreLockCall < download && download < gzipTest && gzipTest < databaseExists && databaseExists <= roleExists && roleExists < cleanupCalls[0] && cleanupCalls[0] < create && create < restoreData && restoreData < recordQuery && recordQuery < adminQuery && adminQuery < cleanupCalls[1] && cleanupCalls[1] < success, "Restore must lock before download, safely re-enter, validate, complete required cleanup, then publish success");
  assert(restore.some(({ tokens }) => tokens.some((token) => token.startsWith("existing drill database or role requires --confirm-drop"))), "Default restore must fail clearly instead of destroying existing evidence");
  assert(restore.some(({ tokens }) => tokens.includes("--confirm-drop")), "Restore cleanup must require a non-interactive explicit confirmation flag");
  assert.equal(restore.filter(({ line }) => /\bdropdb\b/.test(line)).length, 1, "Restore must have one guarded database cleanup command");
  assert.equal(restore.filter(({ line }) => /\bDROP\s+ROLE\b/.test(line)).length, 1, "Restore must have one guarded role cleanup command");
  assert.equal(assignmentValue(restore, "NOTIFY_HOOK"), "/usr/local/sbin/frame-notify-ops", "Restore notification hook must live outside the checkout");
  requireStatement(restore, ["$NOTIFY_HOOK", "frame-restore-drill"], "Restore failures must notify with a safe service name");

  const health = parsed[relativePaths[2]];
  assert.equal(assignmentValue(health, "NOTIFY_HOOK"), "/usr/local/sbin/frame-notify-ops", "Health notification hook must live outside the checkout");
  assert.equal(assignmentValue(health, "WARNING_DISK_PERCENT"), "70");
  assert.equal(assignmentValue(health, "CRITICAL_DISK_PERCENT"), "85");
  assert.equal(assignmentValue(health, "CERTIFICATE_WARNING_SECONDS"), "1209600");
  assert.equal(assignmentValue(health, "BACKUP_MAX_AGE_SECONDS"), "129600");
  assert.equal(assignmentValue(health, "BACKUP_FUTURE_SKEW_SECONDS"), "300", "Backup markers may be at most five minutes in the future");
  const unexpectedTrap = requireStatement(health, ["trap", "notify_unexpected \"$?\" \"$LINENO\"", "ERR"], "Health must notify on command failures outside explicit checks");
  const firstProbe = requireStatement(health, ["curl", "--fail", "--silent", "--show-error", "--max-time", "10", "--output", "/dev/null", "https://frame.heciai.net/api/health"], "Health must make a bounded HTTPS request without logging its body");
  assert(unexpectedTrap < firstProbe, "Unexpected-failure notification trap must be active before health probes");
  const unexpectedNotify = requireStatement(health, ["$NOTIFY_HOOK", "frame-health", "unexpected health check failure at line ${failed_line}"], "Unexpected command failures must send only a fixed safe summary");
  const trapDisables = health.map(({ tokens }, index) => ({ tokens, index }))
    .filter(({ tokens }) => hasSequence(tokens, ["trap", "-", "ERR"]))
    .map(({ index }) => index);
  assert(trapDisables.some((index) => index < unexpectedNotify), "Unexpected failure handler must disable ERR recursion before notifying");
  assert.equal(trapDisables.some((index) => index > firstProbe), false, "Health must keep the ERR trap active through final success output");
  requireStatement(health, ["docker", "inspect", "--format"], "Health must inspect exact container health state");
  requireStatement(health, ["frame-app", "frame-postgres"], "Health must require exactly the two production containers");
  requireStatement(health, ["df", "-P", "/srv/frame"], "Health must measure the production volume");
  const certificateGuard = health.find(({ tokens }) => tokens.includes("$CERTIFICATE_PATH") && tokens.includes("-f"));
  assert(certificateGuard, "Health must require the resolved Let's Encrypt certificate file");
  assert.equal(certificateGuard.tokens.includes("-L"), false, "Health must accept Let's Encrypt's normal live-directory certificate symlink");
  requireStatement(health, ["openssl", "x509", "-checkend", "$CERTIFICATE_WARNING_SECONDS", "-noout", "-in", "$CERTIFICATE_PATH"], "Health must fail for a certificate with 14 days or less remaining");
  requireStatement(health, ["stat", "-c", "%Y", "$BACKUP_SUCCESS_MARKER"], "Health must read the successful-backup marker time");
  requireStatement(health, ["fail_check", "disk usage is critical", "2"], "Critical disk status must use the distinct nonzero critical exit");
  requireStatement(health, ["fail_check", "disk usage is warning"], "Warning disk status must fail the health service");
  assert.equal(assignmentValue(health, "exit_code"), "${2:-1}", "Ordinary health failures must default to a nonzero exit");
  requireStatement(health, ["exit", "$exit_code"], "Health failures must return their nonzero status");
  requireStatement(health, ["$NOTIFY_HOOK", "frame-health"], "Health failures must notify with a safe service name");
}

function verifySystemdArtifacts() {
  const backupService = parseIni(readRequired("deploy/systemd/frame-backup.service"));
  const backupTimer = parseIni(readRequired("deploy/systemd/frame-backup.timer"));
  const healthService = parseIni(readRequired("deploy/systemd/frame-health.service"));
  const healthTimer = parseIni(readRequired("deploy/systemd/frame-health.timer"));

  for (const [name, unit, executable] of [
    ["backup", backupService, "backup"],
    ["health", healthService, "check"]
  ]) {
    assert.equal(iniValue(unit, "Service", "Type"), "oneshot", `${name} must be a oneshot service`);
    assert.equal(iniValue(unit, "Service", "User"), "root", `${name} requires root for Docker and host health boundaries`);
    assert.equal(iniValue(unit, "Service", "Group"), "root");
    assert.equal(unit.Service?.WorkingDirectory, undefined,
      `${name} must not enter the mutable checkout before immutable launcher dispatch`);
    assert.equal(iniValue(unit, "Service", "UMask"), "0077");
    assert.equal(iniValue(unit, "Service", "EnvironmentFile"), "/etc/frame/production.env");
    assert.equal(iniValue(unit, "Service", "ExecStart"), `/usr/local/sbin/frame-operations ${executable}`);
  }
  assert.equal(iniValue(backupTimer, "Timer", "OnCalendar"), "*-*-* 02:30:00 Asia/Shanghai", "Backup must run daily at 02:30 Asia/Shanghai");
  assert.equal(iniValue(backupTimer, "Timer", "Persistent"), "true");
  assert.equal(iniValue(backupTimer, "Timer", "RandomizedDelaySec"), "0", "Backup timer must not drift outside the exact window");
  assert.equal(iniValue(healthTimer, "Timer", "OnCalendar"), "*-*-* *:00/5:00", "Health must run every five minutes");
  assert.equal(iniValue(healthTimer, "Timer", "Persistent"), "true");
  assert.equal(iniValue(healthTimer, "Timer", "RandomizedDelaySec"), "0");
  assert.equal(iniValue(backupTimer, "Install", "WantedBy"), "timers.target");
  assert.equal(iniValue(healthTimer, "Install", "WantedBy"), "timers.target");
}

function verifyLogrotateArtifact() {
  const config = parseLogrotate(readRequired("deploy/logrotate/frame-nginx"));
  assert.equal(config.path, "/var/log/nginx/frame.heciai.net.access.log /var/log/nginx/frame.heciai.net.error.log");
  for (const directive of ["daily", "compress", "missingok", "notifempty", "sharedscripts"]) {
    assert(config.directives.has(directive), `Logrotate must enable ${directive}`);
  }
  assert.deepEqual(config.directives.get("rotate"), ["14"], "Logrotate must retain 14 rotations");
  assert(config.postrotate.some((tokens) => hasSequence(tokens, ["kill", "-USR1"])), "Logrotate must signal Nginx to reopen log files");
  assert(config.postrotate.some((tokens) => tokens.includes("/run/nginx.pid")), "Logrotate must use the Nginx PID file");
}

function verifyPackageScript() {
  const packageJson = JSON.parse(readRequired("package.json"));
  assert.equal(packageJson.scripts["verify:operations-artifacts"], "node server/scripts/verifyOperationsArtifacts.js");
}

function verifyRunbookPermissions() {
  const runbook = readRequired("docs/operations/frame-production-runbook.md");
  const shellBlockSources = [...runbook.matchAll(/```sh\r?\n([\s\S]*?)```/g)].map((match) => match[1]);
  const permissionSource = shellBlockSources.find((source) => source.includes("realpath -e -- /etc/frame")) || "";
  assert.match(permissionSource, /test ! -L \/etc\/frame[\s\S]*test -d \/etc\/frame/,
    "Runbook must reject a linked or non-directory secret root without mutating it");
  assert.match(permissionSource, /test ! -L \/etc\/frame\/production\.env[\s\S]*test -f \/etc\/frame\/production\.env/,
    "Runbook must reject a linked or non-regular secret file without mutating it");
  assert.match(permissionSource, /stat -c ["']%u:%g:%a["'] \/etc\/frame[\s\S]*0:0:700/,
    "Runbook must verify the exact root-only environment-directory metadata");
  assert.match(permissionSource, /stat -c ["']%u:%g:%a["'] \/etc\/frame\/production\.env[\s\S]*0:0:600/,
    "Runbook must verify the exact secret-file metadata");
  assert.match(permissionSource, /namei -l \/etc\/frame\/production\.env/,
    "Runbook must verify every parent-directory permission");
  assert.doesNotMatch(permissionSource, /\b(?:chown|chmod)\b/,
    "Post-bootstrap secret checks must not repair unsafe paths or follow links");
  assert.match(runbook, /FRAME_OPERATIONS_CANDIDATE_SHA="\$BOOTSTRAP_SHA"/,
    "The one-time checkout bootstrap must bind root execution to the independently approved exact SHA");
  assert.match(runbook, /stat -c ["']%U:%G %a["'] \/srv\/frame\/app\/deploy\/scripts\/bootstrap-ubuntu\.sh/,
    "The one-time checkout bootstrap must verify its interpreter input is root-owned and non-writable");
  assert.match(runbook, /sudo env BOOTSTRAP_SHA="\$BOOTSTRAP_SHA" \/usr\/bin\/bash -Eeuo pipefail -c/,
    "Initial checkout probes and execution must run together inside one strict root shell");
  assert.match(runbook, /frame-operations bootstrap "\$BOOTSTRAP_SHA"/,
    "Later bootstrap reruns must use the immutable launcher with an explicit approved full SHA");
  assert.match(runbook, /dirty="\$\(git --no-replace-objects -C \/srv\/frame\/app --no-optional-locks status/,
    "Initial bootstrap must capture Git failure status before testing cleanliness");
  assert.doesNotMatch(runbook, /sudo test[^\n]*"\$\((?:stat|git)\b/,
    "Runbook command substitutions must not execute outside the intended sudo boundary");
  assert.doesNotMatch(runbook, /sudo install[^\n]*\/srv\/frame\/app\/deploy\/nginx/,
    "The runbook must enable Nginx bytes already installed from the root snapshot");
  assert.doesNotMatch(runbook, /options-ssl-nginx\.conf|ssl-dhparams\.pem/,
    "The dedicated-host runbook must not require obsolete Certbot helper assets");
  assert.match(runbook, /\/srv\/frame\/releases\/build-evidence\/<sha>/,
    "The runbook must identify retained root-only exact-build evidence");
  assert.match(runbook, /archive SHA-256/i,
    "The runbook must tell operators to retain the approved archive digest evidence");
}

function verifyMigrationRunbook() {
  const runbook = readRequired("docs/operations/frame-production-runbook.md");
  const migrationSection = runbook.split("## Public Nginx and HTTPS boundary")[0];
  const [imageMigrationSection, ownershipMigrationSection = ""] = migrationSection.split("## Workspace ownership migration");
  assert.doesNotMatch(migrationSection, /\bnpm(?:\.cmd)?\s+run\s+db:migrate:local-images\b/, "Production migration must not depend on host Node or repository dependencies");
  const shellStatements = (source) => [...source.matchAll(/```sh\r?\n([\s\S]*?)```/g)]
    .flatMap((match) => parseShell(match[1]));
  const statements = shellStatements(migrationSection);
  const imageStatements = shellStatements(imageMigrationSection);
  const ownershipStatements = shellStatements(ownershipMigrationSection);
  requireStatement(imageStatements, ["$MIGRATION_SHA", "=~", "^[a-f0-9]{40}$"], "Image migration must validate its approved application SHA before Docker side effects");
  requireStatement(imageStatements, ["$FRAME_OPERATIONS_SHA", "=~", "^[a-f0-9]{40}$"], "Image migration must independently validate its approved operations SHA");
  const imageInstall = requireStatement(imageStatements, ["sudo", "/usr/local/sbin/frame-operations", "install", "$FRAME_OPERATIONS_SHA"], "Image migration must install the independently approved operations snapshot");
  const imageManifestValidation = requireStatement(imageStatements, ["sudo", "sha256sum", "--check", "--strict", "manifest.sha256"], "Image migration must validate its pinned operations snapshot");
  assert.match(imageMigrationSection, /FRAME_OPERATIONS_ROOT="\/usr\/local\/lib\/frame-operations\/releases\/\$FRAME_OPERATIONS_SHA"/,
    "Image migration must pin its independently approved root-owned operations snapshot");
  assert.doesNotMatch(imageMigrationSection, /FRAME_OPERATIONS_ROOT="\/usr\/local\/lib\/frame-operations\/releases\/\$MIGRATION_SHA"/,
    "Image migration must not derive operations approval from the application SHA");
  requireStatement(ownershipStatements, ["$OWNERSHIP_SHA", "=~", "^[a-f0-9]{40}$"], "Ownership migration must validate its approved application SHA before Docker side effects");
  requireStatement(ownershipStatements, ["$FRAME_OPERATIONS_SHA", "=~", "^[a-f0-9]{40}$"], "Ownership migration must independently validate its approved operations SHA");
  const ownershipInstall = requireStatement(ownershipStatements, ["sudo", "/usr/local/sbin/frame-operations", "install", "$FRAME_OPERATIONS_SHA"], "Ownership migration must install the independently approved operations snapshot");
  const ownershipManifestValidation = requireStatement(ownershipStatements, ["sudo", "sha256sum", "--check", "--strict", "manifest.sha256"], "Ownership migration must validate its pinned operations snapshot");
  assert.match(ownershipMigrationSection, /FRAME_OPERATIONS_ROOT="\/usr\/local\/lib\/frame-operations\/releases\/\$FRAME_OPERATIONS_SHA"/,
    "Ownership migration must pin its independently approved root-owned operations snapshot");
  assert.doesNotMatch(ownershipMigrationSection, /FRAME_OPERATIONS_ROOT="\/usr\/local\/lib\/frame-operations\/releases\/\$OWNERSHIP_SHA"/,
    "Ownership migration must not derive operations approval from the application SHA");
  assert.doesNotMatch(migrationSection, /-f \/srv\/frame\/app\/deploy\/docker-compose\.production\.yml/,
    "Privileged migration commands must not parse checkout-writable Compose bytes");
  const composeFile = "$FRAME_OPERATIONS_ROOT/deploy/docker-compose.production.yml";
  const imageStop = requireStatement(imageStatements, ["sudo", "env", "IMAGE_TAG=$MIGRATION_SHA", "docker", "compose", "-f", composeFile, "--env-file", "/etc/frame/production.env", "-p", "frame", "stop", "app"], "Image migration must stop the live app with its pinned operations snapshot");
  const ownershipStop = requireStatement(ownershipStatements, ["sudo", "env", "IMAGE_TAG=$OWNERSHIP_SHA", "docker", "compose", "-f", composeFile, "--env-file", "/etc/frame/production.env", "-p", "frame", "stop", "app"], "Ownership migration must stop the live app with its pinned operations snapshot");
  assert(imageInstall < imageManifestValidation && imageManifestValidation < imageStop,
    "Image migration must validate the installed operations snapshot before privileged Compose use");
  assert(ownershipInstall < ownershipManifestValidation && ownershipManifestValidation < ownershipStop,
    "Ownership migration must validate the installed operations snapshot before privileged Compose use");
  const stop = requireStatement(statements, ["sudo", "env", "IMAGE_TAG=$MIGRATION_SHA", "docker", "compose", "-f", composeFile, "--env-file", "/etc/frame/production.env", "-p", "frame", "stop", "app"], "Migration maintenance must stop the live app while leaving PostgreSQL available");
  const dryRun = requireStatement(statements, ["sudo", "env", "IMAGE_TAG=$MIGRATION_SHA", "docker", "compose", "-f", composeFile, "--env-file", "/etc/frame/production.env", "-p", "frame", "run", "--rm", "--no-deps", "--user", "0", "--volume", "/srv/frame/app/server/storage/uploads:/app/server/storage/uploads:ro", "--volume", "/srv/frame/backups:/var/backups/frame", "--workdir", "/app", "app", "node", "server/scripts/migrateLocalImagesToObjectStorage.js", "--dry-run"], "Dry-run migration must use the approved app image with exact mounts and working directory");
  const apply = requireStatement(statements, ["sudo", "env", "IMAGE_TAG=$MIGRATION_SHA", "docker", "compose", "-f", composeFile, "--env-file", "/etc/frame/production.env", "-p", "frame", "run", "--rm", "--no-deps", "--user", "0", "--volume", "/srv/frame/app/server/storage/uploads:/app/server/storage/uploads:ro", "--volume", "/srv/frame/backups:/var/backups/frame", "--workdir", "/app", "app", "node", "server/scripts/migrateLocalImagesToObjectStorage.js", "--apply", "--checkpoint", "/var/backups/frame/migrations/local-images-YYYYMMDD-HHMMSS.jsonl"], "Apply migration must persist its checkpoint through the production backup mount");
  const restart = requireStatement(statements, ["sudo", "env", "IMAGE_TAG=$MIGRATION_SHA", "docker", "compose", "-f", composeFile, "--env-file", "/etc/frame/production.env", "-p", "frame", "up", "-d", "app"], "Migration must restart the same exact app SHA only after reconciliation");
  assert(stop < dryRun && dryRun < apply && apply < restart, "Migration must keep application writes quiesced across dry-run, apply, and reconciliation");

  const expanded = runBashHarness(`
set -Eeuo pipefail
MIGRATION_SHA=0123456789abcdef0123456789abcdef01234567
FRAME_OPERATIONS_SHA=89abcdef0123456789abcdef0123456789abcdef
FRAME_OPERATIONS_ROOT=/usr/local/lib/frame-operations/releases/$FRAME_OPERATIONS_SHA
sudo() { printf '%s\\n' "$*"; }
${statements[dryRun].line}
`);
  assert.equal(expanded.status, 0, `Migration one-off command must be shell-runnable: ${expanded.stderr}`);
  assert.match(expanded.stdout, /IMAGE_TAG=0123456789abcdef0123456789abcdef01234567 docker compose/);
  assert.match(expanded.stdout, /server\/storage\/uploads:\/app\/server\/storage\/uploads:ro/);
  assert.match(expanded.stdout, /\/srv\/frame\/backups:\/var\/backups\/frame/);
}

function verifyNotificationHookRunbook() {
  const runbook = readRequired("docs/operations/frame-production-runbook.md");
  assert.doesNotMatch(runbook, /\/srv\/frame\/app\/notify-ops\.sh/, "The root-owned notification hook must never dirty the release checkout");
  const installationSource = [...runbook.matchAll(/```sh\r?\n([\s\S]*?)```/g)]
    .map((match) => match[1])
    .find((source) => source.includes("/usr/local/sbin/frame-notify-ops")) || "";
  const installation = parseShell(installationSource);
  requireStatement(installation, ["sudo", "install", "-o", "root", "-g", "root", "-m", "0700", "/dev/stdin", "/usr/local/sbin/frame-notify-ops"], "Runbook must install the notification hook root-owned outside the checkout");
}

function verifyFrameCandidatePolicyArtifacts() {
  const skillRoot = ".agents/skills/deploying-frame-single-ecs";
  const checker = readRequired(`${skillRoot}/scripts/check-local-candidate.ps1`);
  const policy = readRequired(`${skillRoot}/scripts/candidate-policy.ps1`);
  const skill = readRequired(`${skillRoot}/SKILL.md`);
  const workflow = readRequired(`${skillRoot}/references/reproducible-deployment-workflow.md`);
  const authorization = readRequired(`${skillRoot}/references/architecture-and-authorization-gates.md`);
  const incidents = readRequired(`${skillRoot}/references/incident-and-recovery-catalog.md`);
  const ledger = readRequired(`${skillRoot}/references/deployment-evidence-ledger.md`);
  const inventory = readRequired(`${skillRoot}/references/production-configuration-inventory.md`);

  const checkerSha = checker.match(/\$CURRENT_PRODUCTION_SHA\s*=\s*'([0-9a-f]{40})'/)?.[1];
  const ledgerSha = ledger.match(/Current deployment SHA\s*\|\s*`([0-9a-f]{40})`/)?.[1];
  const inventorySha = inventory.match(/Current production SHA\s*\|\s*`([0-9a-f]{40})`/)?.[1];
  const workflowSha = workflow.match(/Current production is `([0-9a-f]{40})`/)?.[1];
  assert(checkerSha, "Local candidate checker must bind one current production SHA");
  assert.equal(checkerSha, ledgerSha, "Candidate checker and deployment evidence ledger must agree on current production SHA");
  assert.equal(checkerSha, inventorySha, "Candidate checker and production inventory must agree on current production SHA");
  assert.equal(checkerSha, workflowSha, "Candidate checker and reproducible deployment workflow must agree on current production SHA");

  assert.match(checker, /\[string\]\s+\$HotfixBaseSha/, "Local candidate checker must require an explicit hotfix base parameter");
  assert.match(checker, /\[string\]\s+\$RepositoryRoot/, "Reviewed checker must accept an explicit isolated candidate worktree");
  assert.match(checker, /FRAME_COHOST_PROJECT_ROOT/, "Hotfix checker must run the reviewed cohost verifier against candidate artifacts");
  assert.match(checker, /FRAME_COHOST_FIXTURE_ROOT/, "Hotfix checker must isolate cohost fixtures outside the candidate tree");
  assert.match(checker, /inherited_unchanged_from_production/, "Application-only hotfixes must record inherited cohost evidence explicitly");
  for (const sensitivePath of ["^\\.agents/", "^deploy/", "^docs/operations/", "verifyCoHostedIngress", "verifyOperationsArtifacts"]) {
    assert(checker.includes(sensitivePath), `Cohost evidence inheritance must reject changes matching ${sensitivePath}`);
  }
  assert.match(checker, /Get-FrameCandidatePolicyEvidence/, "Local candidate checker must delegate graph decisions to the candidate policy");
  for (const category of [
    "hotfix_base_not_current_production",
    "hotfix_merge_commit_rejected",
    "hotfix_parent_mismatch",
    "hotfix_commit_count_invalid"
  ]) {
    assert(policy.includes(`'${category}'`), `Candidate policy must fail closed with ${category}`);
  }
  assert.doesNotMatch(policy, /\b(?:checkout|merge(?!-base)|rebase|update-ref|branch|push)\b/i, "Candidate policy must remain read-only");

  assert.match(skill, /production hotfix/i, "FRAME deployment Skill must route production hotfix candidates");
  assert.match(workflow, /-HotfixBaseSha/, "Deployment workflow must document the explicit hotfix checker invocation");
  assert.match(authorization, /candidate check.*does not authorize/i, "Authorization matrix must state that candidate checks grant no mutation authority");
  assert.match(incidents, /hotfix_base_not_current_production/, "Incident catalog must diagnose production hotfix evidence mismatch");
  const cohostVerifier = readRequired("server/scripts/verifyCoHostedIngress.js");
  assert.match(cohostVerifier, /FRAME_COHOST_PROJECT_ROOT/, "Cohost verifier must support a read-only candidate artifact root");
  assert.match(cohostVerifier, /FRAME_COHOST_FIXTURE_ROOT/, "Cohost verifier must support an owned fixture root");
}

function verifyBashSyntax(relativePaths, runCommand) {
  for (const relativePath of relativePaths) {
    const result = runCommand("bash", ["-n", relativePath]);
    assert.equal(result.status, 0, `${relativePath} failed bash syntax verification: ${String(result.stderr || "").trim()}`);
  }
}

async function main() {
  const requiredPaths = [
    "server/scripts/uploadPostgresBackup.js",
    "server/scripts/downloadPostgresBackup.js",
    "deploy/scripts/backup-postgres.sh",
    "deploy/scripts/restore-postgres.sh",
    "deploy/scripts/check-frame.sh",
    "deploy/scripts/frame-operations.sh",
    "deploy/systemd/frame-backup.service",
    "deploy/systemd/frame-backup.timer",
    "deploy/systemd/frame-health.service",
    "deploy/systemd/frame-health.timer",
    "deploy/logrotate/frame-nginx",
    "deploy/scripts/bootstrap-ubuntu.sh",
    "deploy/scripts/certbot-deploy-hook.sh",
    "deploy/nginx/shared-tls.conf",
    "deploy/scripts/release.sh"
  ];
  const missingPaths = requiredPaths.filter((relativePath) => !fs.existsSync(path.join(projectRoot, relativePath)));
  assert.deepEqual(missingPaths, [], `Required operations artifacts are missing: ${missingPaths.join(", ")}`);
  for (const relativePath of requiredPaths) readRequired(relativePath);

  const temporaryRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), "frame-operations-"));
  try {
    const uploadModule = require("./uploadPostgresBackup");
    const downloadModule = require("./downloadPostgresBackup");
    await verifyUploadBehavior(uploadModule, temporaryRoot);
    await verifyDownloadBehavior(downloadModule, temporaryRoot);
    verifyChildProcessInjection(module.exports);
    verifyRestoreMetaCommandRuntime();
    verifyRestoreLockRuntime();
    verifyHealthFailureRuntime();
    verifyHealthFinalOutputRuntime();
    verifyBackupMarkerAgeRuntime();
    verifyReleaseHealthPayloadRuntime();
    verifyRootOperationsArtifact();
    verifyRootOperationsRuntime(temporaryRoot);
    verifyCertbotDeployHookRuntime();
    verifyBootstrapEnvironmentMigrationRuntime(temporaryRoot);
    verifyBootstrapArtifact();
    verifyBootstrapOwnershipRuntime(temporaryRoot);
    verifyBootstrapNginxRuntime(temporaryRoot);
    verifyBootstrapSharedIngressRuntime(temporaryRoot);
    verifyReleaseArtifact();
    verifyReleaseRuntime(temporaryRoot);
    verifyExactShaBuildContextRuntime(temporaryRoot);
    verifyBackupRetentionRuntime(temporaryRoot);
    verifyBackupTemporaryCleanupRuntime(temporaryRoot);
    verifyShellArtifacts();
    verifySystemdArtifacts();
    verifyLogrotateArtifact();
    verifyPackageScript();
    verifyRunbookPermissions();
    verifyMigrationRunbook();
    verifyNotificationHookRunbook();
    verifyFrameCandidatePolicyArtifacts();
    verifyBashSyntax([
      "deploy/scripts/backup-postgres.sh",
      "deploy/scripts/restore-postgres.sh",
      "deploy/scripts/check-frame.sh",
      "deploy/scripts/frame-operations.sh",
      "deploy/scripts/bootstrap-ubuntu.sh",
      "deploy/scripts/certbot-deploy-hook.sh",
      "deploy/scripts/release.sh"
    ], (_command, args) => spawnSync(bashCommand(), args, { cwd: projectRoot, encoding: "utf8" }));
  } finally {
    await fsPromises.rm(temporaryRoot, { recursive: true, force: true });
  }
  console.log(JSON.stringify({ ok: true, checks: 123 }, null, 2));
}

module.exports = { parseShell, parseIni, parseLogrotate, verifyBashSyntax };

if (require.main === module) {
  main().catch((error) => {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  });
}
