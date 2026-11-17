const assert = require("assert/strict");
const childProcess = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const projectRoot = path.join(__dirname, "..", "..");

function readRequired(relativePath) {
  const absolutePath = path.join(projectRoot, relativePath);
  assert(fs.existsSync(absolutePath), `${relativePath} must exist`);
  return fs.readFileSync(absolutePath, "utf8");
}

function requireOrdered(source, snippets, message) {
  let previous = -1;
  for (const snippet of snippets) {
    const index = source.indexOf(snippet);
    assert(index > previous, `${message}: missing or out of order: ${snippet}`);
    previous = index;
  }
}

function functionBody(source, name) {
  const start = source.indexOf(`${name}() {`);
  assert.notEqual(start, -1, `${name} must exist`);
  const bodyStart = start + `${name}() {`.length;
  const end = source.indexOf("\n}", bodyStart);
  assert.notEqual(end, -1, `${name} must be closed`);
  return source.slice(bodyStart, end);
}

function verifyProviderNormalizer() {
  const rotationScript = path.join(projectRoot, "deploy/scripts/mihomo-subscription-rotate.sh");
  const refreshScript = path.join(projectRoot, "deploy/scripts/frame-mihomo-refresh.sh");
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "mihomo-normalizer-"));
  const fixture = path.join(temporaryDirectory, "full-config.yaml");
  fs.writeFileSync(fixture, [
    "mixed-port: 7890",
    "proxies:",
    "  - name: node-one",
    "    type: ss",
    "    server: 192.0.2.10",
    "    port: 443",
    "    cipher: aes-128-gcm",
    "    password: fixture-secret",
    "proxy-groups:",
    "  - name: automatic",
    "    type: select",
    "    proxies: [node-one]",
    "rules:",
    "  - MATCH,automatic",
    ""
  ].join("\n"), { mode: 0o600 });
  const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "/usr/bin/bash";
  const toBashPath = (value) => value.replaceAll("\\", "/").replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`);
  const runNormalizer = (script) => {
    const rawDownload = path.join(temporaryDirectory, `${path.basename(script)}.yaml`);
    fs.copyFileSync(fixture, rawDownload);
    return childProcess.spawnSync(bash, ["-c",
      "source \"$1\"; chown(){ :; }; PROVIDER_DIRECTORY=\"$2\"; RAW_DOWNLOAD=\"$3\"; normalize_provider; cat -- \"$DOWNLOAD\"; cleanup",
      "normalizer", toBashPath(script), toBashPath(temporaryDirectory), toBashPath(rawDownload)], { encoding: "utf8" });
  };
  const result = runNormalizer(rotationScript);
  assert.equal(result.status, 0, `full Clash config normalization must succeed: ${result.stderr}`);
  assert.equal(result.stdout, [
    "proxies:",
    "  - name: node-one",
    "    type: ss",
    "    server: 192.0.2.10",
    "    port: 443",
    "    cipher: aes-128-gcm",
    "    password: fixture-secret",
    ""
  ].join("\n"), "normalization must retain only the complete top-level proxies list");
  const refreshResult = runNormalizer(refreshScript);
  assert.equal(refreshResult.status, 0, `scheduled refresh normalization must succeed: ${refreshResult.stderr}`);
  assert.equal(refreshResult.stdout, result.stdout,
    "manual rotation and scheduled refresh must publish the same provider bytes");
  fs.rmSync(temporaryDirectory, { recursive: true, force: true });
}

function verifyGeneratedValidationRule() {
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "mihomo-validation-rule-"));
  const fixture = path.join(temporaryDirectory, "provider.yaml");
  const captured = path.join(temporaryDirectory, "validation.yaml");
  fs.writeFileSync(fixture, "proxies: []\n");
  const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "/usr/bin/bash";
  const toBashPath = (value) => value.replaceAll("\\", "/").replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`);
  try {
    const result = childProcess.spawnSync(bash, ["-c",
      'source "$1"; PROVIDER_DIRECTORY="$2"; DOWNLOAD="$3"; CAPTURED_CONFIG="$4"; capture_config(){ cp -- "${@: -1}" "$CAPTURED_CONFIG"; }; MIHOMO_BINARY=capture_config; validate_provider; cleanup',
      "validation-rule", toBashPath(path.join(projectRoot, "deploy/scripts/mihomo-subscription-rotate.sh")),
      toBashPath(temporaryDirectory), toBashPath(fixture), toBashPath(captured)], { encoding: "utf8" });
    assert.equal(result.status, 0, `validation config generation must succeed: ${result.stderr}`);
    const rules = fs.readFileSync(captured, "utf8").match(/^rules:\s*(\[.*\])$/m);
    assert(rules, "generated validation config must contain its terminal rule");
    assert.doesNotThrow(() => JSON.parse(rules[1]), "flow-list rules must quote the comma-containing rule as one scalar");
    assert.deepEqual(JSON.parse(rules[1]), ["MATCH,DIRECT"], "validation must emit one complete Mihomo rule");
  } finally {
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

function verifyRotationScript() {
  const source = readRequired("deploy/scripts/mihomo-subscription-rotate.sh");
  const refresh = readRequired("deploy/scripts/frame-mihomo-refresh.sh");
  const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "/usr/bin/bash";
  const syntax = childProcess.spawnSync(bash, ["-n", path.join(projectRoot, "deploy/scripts/mihomo-subscription-rotate.sh")], { encoding: "utf8" });
  assert.equal(syntax.status, 0, `rotation script must parse as Bash: ${syntax.stderr}`);
  assert.match(source, /IFS= read -r -s SUBSCRIPTION_URL < \/dev\/tty/,
    "subscription URL must be read silently from the protected terminal");
  assert.doesNotMatch(source, /(?:echo|logger)[^\n]*SUBSCRIPTION_URL/,
    "subscription URL must never be printed or logged");
  assert.match(source, /printf[^\n]*SUBSCRIPTION_URL[^\n]*> "\$CURL_TEMPORARY"/,
    "subscription URL may only be written to the protected staged curl config");
  assert.doesNotMatch(source, /curl[^\n]*\$SUBSCRIPTION_URL/,
    "subscription URL must reach curl only through a protected config file");
  assert.doesNotMatch(source, /systemctl\s+(?:restart|stop|start)\s+(?:docker|gitlab|nginx|postgres|frame-app|frame-postgres)/,
    "subscription rotation must not restart unrelated services");
  assert.doesNotMatch(source, /config\.stage-a\.yaml/,
    "subscription rotation must not replace active Stage B routing with Stage A");
  const activeStageB = functionBody(source, "validate_active_stage_b");
  assert.match(activeStageB, /OPERATIONS_RELEASES"\/\*\/deploy\/mihomo\/config\.stage-b\.yaml/,
    "rotation must recognize an unchanged Stage B config from an immutable historical snapshot");
  assert.match(activeStageB, /validate_snapshot_directory/,
    "a historical Stage B match must come from a manifest-validated snapshot");
  assert.match(activeStageB, /ACTIVE_STAGE_B_SNAPSHOT=/,
    "the validated historical Stage B identity must be retained for post-restart verification");
  const snapshotValidation = functionBody(source, "validate_snapshot_directory");
  assert.match(snapshotValidation, /find "\$directory" -type l/,
    "historical snapshot validation must reject every symlink in the envelope");
  assert.match(snapshotValidation, /manifest path/,
    "historical snapshot validation must constrain every manifest path");
  const verifyRotation = functionBody(source, "verify_rotation");
  assert.match(verifyRotation, /validate_snapshot_directory "\$ACTIVE_STAGE_B_SNAPSHOT"/,
    "post-restart verification must revalidate the same historical snapshot");
  assert.match(verifyRotation, /ACTIVE_STAGE_B_SNAPSHOT\/deploy\/mihomo\/config\.stage-b\.yaml/,
    "post-restart verification must bind to the retained historical Stage B config");
  assert.match(source, /MIHOMO_SUBSCRIPTION_LOCK=\/run\/lock\/frame-mihomo-subscription\.lock/,
    "rotation must use the shared subscription mutation lock");
  assert.match(refresh, /MIHOMO_SUBSCRIPTION_LOCK=\/run\/lock\/frame-mihomo-subscription\.lock/,
    "scheduled refresh must use the same subscription mutation lock");
  assert.match(source, /flock --exclusive --nonblock 9/);
  assert.match(refresh, /flock --exclusive --nonblock 9/);
  requireOrdered(functionBody(source, "main"), [
    "validate_snapshot",
    "validate_active_stage_b",
    "pause_refresh_timer",
    "read_subscription",
    "stage_subscription_config",
    "download_provider",
    "normalize_provider",
    "validate_provider",
    "publish_subscription",
    "restart_mihomo",
    "restore_refresh_timer"
  ], "rotation transaction");
  requireOrdered(functionBody(refresh, "main"), ["curl --config", "normalize_provider", "validate_provider", "mv -T"],
    "scheduled refresh must normalize and validate before publication");
  const publish = functionBody(source, "publish_subscription");
  requireOrdered(publish, ["CURL_BACKUP", "PROVIDER_BACKUP", "mv -T", "PUBLISHED=true"],
    "rotation publication must preserve rollback copies before commit");
  const rollback = functionBody(source, "rollback_publication");
  assert.match(rollback, /CURL_BACKUP/);
  assert.match(rollback, /PROVIDER_BACKUP/);
  assert.match(rollback, /systemctl restart mihomo\.service/,
    "rollback must reactivate the prior provider state");
  assert.match(rollback, /systemctl is-active --quiet mihomo\.service/,
    "rollback must prove the prior Mihomo state is active");
  assert.match(functionBody(source, "fail_rotation"), /rollback_publication\s*&&\s*restore_refresh_timer/,
    "refresh must remain paused when rollback cannot restore Mihomo");
  requireOrdered(functionBody(source, "main"), ["restore_refresh_timer", "commit_publication", "finalize_publication"],
    "rollback copies must remain available until the verified state and timer restoration are committed");
  assert.doesNotMatch(functionBody(source, "finalize_publication"), /return 1/,
    "post-commit backup cleanup must not re-enter rollback after partially deleting rollback material");
  assert.match(source, /MIHOMO_SUBSCRIPTION_ROTATED/,
    "successful rotation must emit only a non-secret completion marker");
  assert.match(source, /MIHOMO_SUBSCRIPTION_ROTATION_FAILED/,
    "failed rotation must emit only a non-secret failure marker");
}

function verifyLauncher() {
  const source = readRequired("deploy/scripts/frame-operations.sh");
  assert.match(source, /"deploy\/scripts\/mihomo-subscription-rotate\.sh"/,
    "operations snapshot must include the rotation script");
  assert.match(source, /mihomo-subscription-rotate\)/,
    "operations launcher must dispatch the rotation verb");
  assert.match(source, /mihomo-subscription-rotate accepts no arguments/,
    "rotation URL must never be accepted as a command argument");
  assert.match(source, /env -i PATH=\/usr\/sbin:\/usr\/bin:\/sbin:\/bin \/usr\/bin\/bash[^\n]*mihomo-subscription-rotate\.sh/,
    "rotation must run from the validated snapshot with a cleared environment");
}

function verifyPackageScript() {
  const packageJson = JSON.parse(readRequired("package.json"));
  assert.equal(packageJson.scripts["verify:mihomo-subscription-rotation"],
    "node server/scripts/verifyMihomoSubscriptionRotation.js");
  const chain = packageJson.scripts.verify.split(" && ");
  const stageB = chain.indexOf("npm run verify:mihomo-stage-b-artifacts");
  assert.equal(chain[stageB + 1], "npm run verify:mihomo-stage-b-update");
  assert.equal(chain[stageB + 2], "npm run verify:mihomo-subscription-rotation");
}

verifyRotationScript();
verifyProviderNormalizer();
verifyGeneratedValidationRule();
verifyLauncher();
verifyPackageScript();
console.log(JSON.stringify({ ok: true, checks: 5 }, null, 2));
