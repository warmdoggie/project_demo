const assert = require("assert/strict");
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

function runBashHarness(source) {
  return spawnSync(bashCommand(), ["-c", source], {
    cwd: projectRoot,
    encoding: "utf8",
    env: process.env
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

function withStubbedNotificationHook(functionSource) {
  const stubbed = functionSource.replace("/srv/frame/app/notify-ops.sh", "notify_ops");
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
${finalPrelude}
exec 1>/dev/full
${finalOutput}
`);
  assert.equal(result.error, undefined, "Git Bash must be available for final-output runtime verification");
  assert.notEqual(result.status, 0, "A failed final health journal write must remain a health failure");
  assert.match(result.stderr, /^FINAL_OUTPUT_NOTIFY/m, "A failed final health journal write must notify through the ERR handler");
  assert.doesNotMatch(finalPrelude, /trap\s+-\s+ERR/, "Health must keep the ERR trap active through final success output");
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
  assert.equal(assignmentValue(backup, "COMPOSE_FILE"), "/srv/frame/app/deploy/docker-compose.production.yml");
  assert.equal(assignmentValue(backup, "ENV_FILE"), "/srv/frame/app/production.env");
  assert.equal(assignmentValue(backup, "STAGING_DIR"), "/srv/frame/backups/staging");
  assert.equal(assignmentValue(backup, "VERIFIED_DIR"), "/srv/frame/backups/verified");
  assert.equal(assignmentValue(backup, "LOCK_FILE"), "/run/lock/frame-backup.lock", "Backup must use one host-global lock");
  const lock = requireStatement(backup, ["flock", "-n", "9"], "Backup must acquire its global lock without waiting");
  const dump = requireStatement(backup, ["docker", "compose", "-f", "$COMPOSE_FILE", "--env-file", "$ENV_FILE", "-p", "frame", "exec", "-T", "postgres", "sh", "-Eeuc", "exec", "pg_dump", "--username", "$POSTGRES_USER", "--dbname", "$POSTGRES_DB", "--format=plain", "--no-owner", "--no-acl", "|", "gzip", "-9"], "Backup must use the container's configured PostgreSQL identity and database through the exact production Compose context");
  const checksum = requireStatement(backup, ["sha256sum", "$BACKUP_FILE"], "Backup must calculate SHA-256 after atomic publication");
  const upload = requireStatement(backup, ["exec", "-T", "--user", "0", "app", "node", "server/scripts/uploadPostgresBackup.js", "$CONTAINER_BACKUP_FILE", "$OBJECT_KEY"], "Backup must upload through the running app container");
  const publish = requireStatement(backup, ["ln", "--", "$BACKUP_FILE", "$VERIFIED_FILE"], "Verified backup publication must fail closed on a name collision");
  const rotate = requireStatement(backup, ["find", "$VERIFIED_DIR", "-maxdepth", "1", "-type", "f", "(", "-name", "*.sql.gz", "-o", "-name", "*.sql.gz.sha256", ")", "-mtime", "+7", "-delete"], "Retention must stay at verified root and match only approved backup/checksum files");
  assert(lock < dump && dump < checksum && checksum < upload && upload < publish && publish < rotate, "Backup must lock before dump and preserve dump, verify, publish, rotation order");
  requireStatement(backup, ["ln", "--", "$TEMP_BACKUP", "$BACKUP_FILE"], "Backup staging publication must be atomic and no-clobber");
  requireStatement(backup, ["ln", "--", "$TEMP_CHECKSUM", "$CHECKSUM_FILE"], "Checksum publication must fail closed on a name collision");
  requireStatement(backup, ["/srv/frame/app/notify-ops.sh", "frame-backup"], "Backup failures must call the root-owned notification hook with a safe service name");
  requireStatement(backup, ["mv", "--", "$SUCCESS_TEMP", "$SUCCESS_MARKER"], "Backup success marker must be atomically published");

  const restore = parsed[relativePaths[1]];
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
  assert(download < gzipTest && gzipTest < databaseExists && databaseExists <= roleExists && roleExists < cleanupCalls[0] && cleanupCalls[0] < create && create < restoreData && restoreData < recordQuery && recordQuery < adminQuery && adminQuery < cleanupCalls[1] && cleanupCalls[1] < success, "Restore must safely re-enter, validate, complete required cleanup, then publish success");
  assert(restore.some(({ tokens }) => tokens.some((token) => token.startsWith("existing drill database or role requires --confirm-drop"))), "Default restore must fail clearly instead of destroying existing evidence");
  assert(restore.some(({ tokens }) => tokens.includes("--confirm-drop")), "Restore cleanup must require a non-interactive explicit confirmation flag");
  assert.equal(restore.filter(({ line }) => /\bdropdb\b/.test(line)).length, 1, "Restore must have one guarded database cleanup command");
  assert.equal(restore.filter(({ line }) => /\bDROP\s+ROLE\b/.test(line)).length, 1, "Restore must have one guarded role cleanup command");
  requireStatement(restore, ["/srv/frame/app/notify-ops.sh", "frame-restore-drill"], "Restore failures must notify with a safe service name");

  const health = parsed[relativePaths[2]];
  assert.equal(assignmentValue(health, "WARNING_DISK_PERCENT"), "70");
  assert.equal(assignmentValue(health, "CRITICAL_DISK_PERCENT"), "85");
  assert.equal(assignmentValue(health, "CERTIFICATE_WARNING_SECONDS"), "1209600");
  assert.equal(assignmentValue(health, "BACKUP_MAX_AGE_SECONDS"), "129600");
  const unexpectedTrap = requireStatement(health, ["trap", "notify_unexpected \"$?\" \"$LINENO\"", "ERR"], "Health must notify on command failures outside explicit checks");
  const firstProbe = requireStatement(health, ["curl", "--fail", "--silent", "--show-error", "--max-time", "10", "--output", "/dev/null", "https://frame.heciai.net/api/health"], "Health must make a bounded HTTPS request without logging its body");
  assert(unexpectedTrap < firstProbe, "Unexpected-failure notification trap must be active before health probes");
  const unexpectedNotify = requireStatement(health, ["/srv/frame/app/notify-ops.sh", "frame-health", "unexpected health check failure at line ${failed_line}"], "Unexpected command failures must send only a fixed safe summary");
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
  requireStatement(health, ["/srv/frame/app/notify-ops.sh", "frame-health"], "Health failures must notify with a safe service name");
}

function verifySystemdArtifacts() {
  const backupService = parseIni(readRequired("deploy/systemd/frame-backup.service"));
  const backupTimer = parseIni(readRequired("deploy/systemd/frame-backup.timer"));
  const healthService = parseIni(readRequired("deploy/systemd/frame-health.service"));
  const healthTimer = parseIni(readRequired("deploy/systemd/frame-health.timer"));

  for (const [name, unit, executable] of [
    ["backup", backupService, "/srv/frame/app/deploy/scripts/backup-postgres.sh"],
    ["health", healthService, "/srv/frame/app/deploy/scripts/check-frame.sh"]
  ]) {
    assert.equal(iniValue(unit, "Service", "Type"), "oneshot", `${name} must be a oneshot service`);
    assert.equal(iniValue(unit, "Service", "User"), "root", `${name} requires root for Docker and host health boundaries`);
    assert.equal(iniValue(unit, "Service", "Group"), "root");
    assert.equal(iniValue(unit, "Service", "WorkingDirectory"), "/srv/frame/app");
    assert.equal(iniValue(unit, "Service", "UMask"), "0077");
    assert.equal(iniValue(unit, "Service", "ExecStart"), `/usr/bin/bash ${executable}`);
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
  const shellBlocks = [...runbook.matchAll(/```sh\r?\n([\s\S]*?)```/g)].map((match) => parseShell(match[1]));
  const permissions = shellBlocks.find((statements) => statements.some(({ tokens }) => tokens.includes("/srv/frame/app/production.env")))
    || [];
  requireStatement(permissions, ["chown", "root:root", "/srv/frame/app/production.env"], "Runbook must make production.env root-owned");
  requireStatement(permissions, ["chown", "root:root", "/srv/frame", "/srv/frame/app"], "Runbook must make secret-bearing parent directories administrator-owned");
  requireStatement(permissions, ["chmod", "0600", "/srv/frame/app/production.env"], "Runbook must make production.env readable only by root");
  requireStatement(permissions, ["chmod", "0755", "/srv/frame"], "Runbook must prevent non-root writes to the deployment root");
  requireStatement(permissions, ["chmod", "0750", "/srv/frame/app"], "Runbook must restrict the environment file's parent directory");
  requireStatement(permissions, ["stat", "-c", "%U:%G %a %n", "/srv/frame/app/production.env"], "Runbook must verify secret ownership and mode");
  requireStatement(permissions, ["namei", "-l", "/srv/frame/app/production.env"], "Runbook must verify every parent-directory permission");
}

function verifyBashSyntax(relativePaths, runCommand) {
  for (const relativePath of relativePaths) {
    const result = runCommand("bash", ["-n", relativePath]);
    assert.equal(result.status, 0, `${relativePath} failed bash syntax verification: ${String(result.stderr || "").trim()}`);
  }
}

async function main() {
  for (const relativePath of [
    "server/scripts/uploadPostgresBackup.js",
    "server/scripts/downloadPostgresBackup.js",
    "deploy/scripts/backup-postgres.sh",
    "deploy/scripts/restore-postgres.sh",
    "deploy/scripts/check-frame.sh",
    "deploy/systemd/frame-backup.service",
    "deploy/systemd/frame-backup.timer",
    "deploy/systemd/frame-health.service",
    "deploy/systemd/frame-health.timer",
    "deploy/logrotate/frame-nginx"
  ]) readRequired(relativePath);

  const temporaryRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), "frame-operations-"));
  try {
    const uploadModule = require("./uploadPostgresBackup");
    const downloadModule = require("./downloadPostgresBackup");
    await verifyUploadBehavior(uploadModule, temporaryRoot);
    await verifyDownloadBehavior(downloadModule, temporaryRoot);
    verifyChildProcessInjection(module.exports);
    verifyRestoreMetaCommandRuntime();
    verifyHealthFailureRuntime();
    verifyHealthFinalOutputRuntime();
    verifyShellArtifacts();
    verifySystemdArtifacts();
    verifyLogrotateArtifact();
    verifyPackageScript();
    verifyRunbookPermissions();
  } finally {
    await fsPromises.rm(temporaryRoot, { recursive: true, force: true });
  }
  console.log(JSON.stringify({ ok: true, checks: 74 }, null, 2));
}

module.exports = { parseShell, parseIni, parseLogrotate, verifyBashSyntax };

if (require.main === module) {
  main().catch((error) => {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  });
}
