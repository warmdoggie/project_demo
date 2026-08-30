const assert = require("assert/strict");
const crypto = require("crypto");
const childProcess = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const projectRoot = path.join(__dirname, "..", "..");
const updateRelativePath = "deploy/scripts/mihomo-stage-b-update.sh";

function readRequired(relativePath) {
  const absolutePath = path.join(projectRoot, relativePath);
  assert(fs.existsSync(absolutePath), `${relativePath} must exist`);
  return fs.readFileSync(absolutePath, "utf8");
}

function bashCommand() {
  const gitBash = "C:/Program Files/Git/bin/bash.exe";
  return process.platform === "win32" && fs.existsSync(gitBash) ? gitBash : "/usr/bin/bash";
}

function bashPath(value) {
  return value.replaceAll("\\", "/").replace(/^([A-Za-z]):/, (_match, drive) => `/${drive.toLowerCase()}`);
}

function writeSnapshot(releases, sha, config) {
  const snapshot = path.join(releases, sha);
  const configPath = path.join(snapshot, "deploy", "mihomo", "config.stage-b.yaml");
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, config);
  const digest = crypto.createHash("sha256").update(config).digest("hex");
  fs.writeFileSync(path.join(snapshot, "candidate-sha"), `${sha}\n`);
  fs.writeFileSync(path.join(snapshot, "manifest.sha256"), `${digest}  deploy/mihomo/config.stage-b.yaml\n`);
  return snapshot;
}

function replaceRequired(source, needle, replacement) {
  assert(source.includes(needle), `fixture replacement missing: ${needle}`);
  return source.replace(needle, replacement);
}

function shellFunction(source, name) {
  const match = source.match(new RegExp(`^${name}\\(\\) \\{\\r?\\n[\\s\\S]*?^\\}`, "m"));
  assert(match, `${name} must exist`);
  return match[0];
}

function verifyAtomicParentModes() {
  const source = readRequired(updateRelativePath);
  const harness = `${shellFunction(source, "atomic_install")}
install() { printf '%s\\n' "$*"; return 1; }
atomic_install /tmp/source /etc/mihomo/config.yaml 0644 || true
`;
  const result = childProcess.spawnSync(bashCommand(), ["-c", harness], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /-m 0755 \/etc\/mihomo/,
    "active config publication must preserve the required 0755 /etc/mihomo parent mode");
}

function verifyListenerParser() {
  const source = readRequired(updateRelativePath);
  const listenerFunction = shellFunction(source, "verify_mihomo_listeners");
  const run = (fixture) => childProcess.spawnSync(bashCommand(), ["-c", `${listenerFunction}
ss() { printf '%s' "$SS_FIXTURE"; }
verify_mihomo_listeners
`], { encoding: "utf8", env: { ...process.env, SS_FIXTURE: fixture } });
  const valid = [
    'tcp LISTEN 0 4096 127.0.0.1:7890 0.0.0.0:* users:(("mihomo",pid=10,fd=1))',
    'udp UNCONN 0 0 127.0.0.1:7890 0.0.0.0:* users:(("mihomo",pid=10,fd=4))',
    'tcp LISTEN 0 4096 127.0.0.1:1053 0.0.0.0:* users:(("mihomo",pid=10,fd=2))',
    'udp UNCONN 0 0 127.0.0.1:1053 0.0.0.0:* users:(("mihomo",pid=10,fd=3))',
    'udp UNCONN 0 0 0.0.0.0:45000 0.0.0.0:* users:(("mihomo",pid=10,fd=5))',
    ''
  ].join("\n");
  assert.equal(run(valid).status, 0, "the exact loopback Mihomo listener set must pass");
  const wildcard = valid.replace("127.0.0.1:7890", "0.0.0.0:7890");
  assert.notEqual(run(wildcard).status, 0,
    "normal ss output with a Mihomo wildcard listener must fail even though owner text follows the endpoint");
  assert.notEqual(run(`${valid}tcp LISTEN 0 4096 0.0.0.0:9090 0.0.0.0:* users:(("mihomo",pid=10,fd=6))\n`).status, 0,
    "an extra Mihomo ingress listener must fail");
}

function verifyCandidateRouteRules() {
  const source = readRequired(updateRelativePath);
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mihomo-update-rules-"));
  const configDirectory = path.join(fixtureRoot, "deploy", "mihomo");
  fs.mkdirSync(configDirectory, { recursive: true });
  const run = (rules) => {
    fs.writeFileSync(path.join(configDirectory, "config.stage-b.yaml"), `rules:\n${rules.join("\n")}\n`);
    return childProcess.spawnSync(bashCommand(), ["-c", `${shellFunction(source, "validate_candidate_config")}
SNAPSHOT='${bashPath(fixtureRoot)}'
MIHOMO_BINARY=true
validate_candidate_config
`], { encoding: "utf8" });
  };
  try {
    const exactRules = [
      "  - DOMAIN-SUFFIX,apimart.ai,APIMart Stable",
      "  - DOMAIN-SUFFIX,dashscope.aliyuncs.com,DIRECT",
      "  - DOMAIN-SUFFIX,aliyuncs.com,DIRECT",
      "  - MATCH,DIRECT"
    ];
    assert.equal(run(exactRules).status, 0, "active ordered direct rules must pass");
    assert.notEqual(run([
      "  # - DOMAIN-SUFFIX,apimart.ai,APIMart Stable",
      "  # - DOMAIN-SUFFIX,dashscope.aliyuncs.com,DIRECT",
      "  # - DOMAIN-SUFFIX,aliyuncs.com,DIRECT",
      "  - MATCH,APIMart Stable"
    ]).status, 0, "commented route text must not satisfy the candidate contract");
    assert.notEqual(run([
      "  - DOMAIN-SUFFIX,apimart.ai,APIMart Stable",
      "  - MATCH,APIMart Stable",
      "  - DOMAIN-SUFFIX,dashscope.aliyuncs.com,DIRECT",
      "  - DOMAIN-SUFFIX,aliyuncs.com,DIRECT",
      "  - MATCH,DIRECT"
    ]).status, 0, "an early terminal MATCH must not be hidden by a later MATCH");
  } finally {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }
}

function verifyWatchdogStateProof() {
  const source = readRequired(updateRelativePath);
  const harness = `${shellFunction(source, "watchdog_is_armed")}
${shellFunction(source, "arm_watchdog")}
systemctl() { [[ "$1 $2" == "enable --now" ]] && return 1; return 0; }
WATCHDOG_MUTATION_STARTED=false
WATCHDOG_ARMED=false
arm_watchdog
result=$?
printf '%s %s\n' "$WATCHDOG_MUTATION_STARTED" "$WATCHDOG_ARMED"
exit "$result"
`;
  const result = childProcess.spawnSync(bashCommand(), ["-c", harness], { encoding: "utf8" });
  assert.notEqual(result.status, 0, "failed enablement must fail watchdog activation");
  assert.equal(result.stdout, "true false\n", "failed activation may record mutation started but never confirmed armed");
}

function runFixture(scenario) {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mihomo-stage-b-update-"));
  const releases = path.join(fixtureRoot, "releases");
  const configPath = path.join(fixtureRoot, "config.yaml");
  const evidenceDirectory = path.join(fixtureRoot, "evidence");
  const authorizationEnvelope = path.join(fixtureRoot, "authorization");
  const eventsPath = path.join(fixtureRoot, "events.log");
  const oldSha = "1".repeat(40);
  const candidateSha = "2".repeat(40);
  const oldConfig = "marker: old-stage-b\n";
  const candidateConfig = "marker: hardened-stage-b\n";
  fs.mkdirSync(releases, { recursive: true });
  writeSnapshot(releases, oldSha, oldConfig);
  const candidateSnapshot = writeSnapshot(releases, candidateSha, candidateConfig);
  fs.mkdirSync(authorizationEnvelope, { recursive: true });
  const manifest = fs.readFileSync(path.join(candidateSnapshot, "manifest.sha256"));
  const manifestDigest = crypto.createHash("sha256").update(manifest).digest("hex");
  fs.writeFileSync(path.join(authorizationEnvelope, "snapshot-sha"), `${candidateSha}\n`);
  fs.writeFileSync(path.join(authorizationEnvelope, "manifest.sha256"), `${manifestDigest}  ${candidateSha}/manifest.sha256\n`);
  fs.writeFileSync(configPath, oldConfig);
  fs.writeFileSync(eventsPath, "");
  if (scenario === "active-edited") fs.appendFileSync(configPath, "manual: edit\n");
  if (scenario === "authorization-mismatch") fs.writeFileSync(path.join(authorizationEnvelope, "snapshot-sha"), `${"3".repeat(40)}\n`);
  if (scenario === "candidate-invalid") {
    fs.appendFileSync(path.join(candidateSnapshot, "deploy", "mihomo", "config.stage-b.yaml"), "tampered: true\n");
  }

  let source = readRequired(updateRelativePath);
  source = replaceRequired(source, "OPERATIONS_RELEASES=/usr/local/lib/frame-operations/releases", `OPERATIONS_RELEASES=${bashPath(releases)}`);
  source = replaceRequired(source, "AUTHORIZATION_ENVELOPE=/usr/local/lib/frame-operations/authorizations/mihomo-stage-b-update", `AUTHORIZATION_ENVELOPE=${bashPath(authorizationEnvelope)}`);
  source = replaceRequired(source, "ACTIVE_CONFIG=/etc/mihomo/config.yaml", `ACTIVE_CONFIG=${bashPath(configPath)}`);
  source = replaceRequired(source, "EVIDENCE_DIRECTORY=/srv/frame/releases/mihomo-routing/stage-b-update", `EVIDENCE_DIRECTORY=${bashPath(evidenceDirectory)}`);
  source = replaceRequired(source, "if [[ \"${BASH_SOURCE[0]}\" == \"$0\" ]]; then", "if false; then");
  source += `
require_root_directory() { [[ -d "$1" && ! -L "$1" ]]; }
require_root_regular() { [[ -f "$1" && ! -L "$1" ]]; }
require_root_nonwritable_regular() { [[ -f "$1" && ! -L "$1" ]]; }
atomic_install() {
  if [[ '${scenario}' == publish-failure && "$2" == '${bashPath(configPath)}' && "$1" != '${bashPath(path.join(evidenceDirectory, "previous-config.yaml"))}' ]]; then return 1; fi
  mkdir -p -- "$(dirname -- "$2")"; cp -- "$1" "$2.tmp" && mv -f -- "$2.tmp" "$2"
}
install() { [[ '${scenario}' == evidence-failure && "$CURRENT_STAGE" == evidence ]] && return 1; [[ "$1" == -d ]] && mkdir -p -- "\${@: -1}"; }
chown() { :; }
chmod() { :; }
acquire_update_lock() { :; }
validate_runtime_baseline() { :; }
validate_candidate_config() { [[ "${scenario}" != candidate-config-invalid ]]; }
pause_refresh_timer() { TIMER_ENABLED=true; TIMER_ACTIVE=true; TIMER_PAUSED=true; printf '%s\\n' 'systemctl stop frame-mihomo-refresh.timer' 'systemctl stop frame-mihomo-refresh.service' >> '${bashPath(eventsPath)}'; }
restore_refresh_timer() { printf '%s\\n' 'systemctl enable frame-mihomo-refresh.timer' 'systemctl start frame-mihomo-refresh.timer' >> '${bashPath(eventsPath)}'; TIMER_PAUSED=false; }
restart_mihomo() {
  printf '%s\\n' 'systemctl restart mihomo.service' >> '${bashPath(eventsPath)}'
  if [[ '${scenario}' == interrupt-after-publish && "$PUBLISHED" == true && "$ROLLING_BACK" == false ]]; then kill -TERM $$; fi
  if [[ '${scenario}' == restart-failure && "$PUBLISHED" == true && "$ROLLING_BACK" == false ]]; then return 1; fi
}
wait_runtime_ready() { :; }
arm_watchdog() { WATCHDOG_MUTATION_STARTED=true; WATCHDOG_ARMED=true; printf '%s\\n' 'systemctl enable --now frame-mihomo-rollback.timer' >> '${bashPath(eventsPath)}'; }
disarm_watchdog() { WATCHDOG_MUTATION_STARTED=false; WATCHDOG_ARMED=false; printf '%s\\n' 'systemctl stop frame-mihomo-rollback.timer' 'systemctl disable frame-mihomo-rollback.timer' >> '${bashPath(eventsPath)}'; }
watchdog_is_armed() { [[ "$WATCHDOG_ARMED" == true ]]; }
reset_watchdog_deadline() { printf '%s\\n' 'systemctl restart frame-mihomo-rollback.timer' >> '${bashPath(eventsPath)}'; }
verify_update() { [[ '${scenario}' != acceptance-failure && '${scenario}' != rollback-verification-failure ]] && cmp -s -- "$SNAPSHOT/deploy/mihomo/config.stage-b.yaml" "$ACTIVE_CONFIG"; }
verify_rollback() { [[ '${scenario}' != rollback-verification-failure ]] && cmp -s -- "$ACTIVE_STAGE_B_SNAPSHOT/deploy/mihomo/config.stage-b.yaml" "$ACTIVE_CONFIG"; }
id() { [[ "$1" == -u ]] && printf '0\\n'; }
run_transaction --snapshot-sha '${candidateSha}'
`;
  const harnessPath = path.join(candidateSnapshot, "deploy", "scripts", "harness.sh");
  fs.mkdirSync(path.dirname(harnessPath), { recursive: true });
  fs.writeFileSync(harnessPath, source);
  const result = childProcess.spawnSync(bashCommand(), [bashPath(harnessPath)], { encoding: "utf8" });
  return {
    ...result,
    activeConfig: fs.readFileSync(configPath, "utf8"),
    events: fs.readFileSync(eventsPath, "utf8"),
    evidenceDirectory,
    fixtureRoot,
    oldConfig,
    candidateConfig
  };
}

function verifyTransactionFixtures() {
  const success = runFixture("success");
  try {
    const evidence = fs.existsSync(path.join(success.evidenceDirectory, "latest.json"))
      ? fs.readFileSync(path.join(success.evidenceDirectory, "latest.json"), "utf8") : "missing";
    assert.equal(success.status, 0, `valid update must succeed: ${success.stderr}; events=${success.events}; evidence=${evidence}`);
    assert.equal(success.activeConfig, success.candidateConfig);
    assert.equal((success.events.match(/restart mihomo\.service/g) || []).length, 1);
    assert(fs.existsSync(path.join(success.evidenceDirectory, "previous-config.yaml")), "old config must remain root-only rollback evidence");
  } finally {
    fs.rmSync(success.fixtureRoot, { recursive: true, force: true });
  }

  for (const scenario of ["candidate-invalid", "candidate-config-invalid", "publish-failure", "restart-failure", "acceptance-failure", "interrupt-after-publish", "evidence-failure", "rollback-verification-failure", "authorization-mismatch"]) {
    const result = runFixture(scenario);
    try {
      assert.notEqual(result.status, 0, `${scenario} must fail closed`);
      assert.equal(result.activeConfig, result.oldConfig, `${scenario} must preserve or restore the old config`);
      const restarts = (result.events.match(/restart mihomo\.service/g) || []).length;
      assert.equal(restarts, scenario.includes("candidate") || scenario === "publish-failure" || scenario === "authorization-mismatch" ? 0 : 2,
        `${scenario} must restart only when publication began, including one rollback restart`);
      if (scenario === "evidence-failure") {
        assert.equal((result.events.match(/enable --now frame-mihomo-rollback\.timer/g) || []).length, 2,
          "post-disarm failure must re-arm the persistent watchdog before rollback");
      }
      if (scenario === "rollback-verification-failure") {
        assert.match(result.stderr, /MIHOMO_STAGE_B_UPDATE_RECOVERY_FAILED/);
        assert.doesNotMatch(result.events, /systemctl disable frame-mihomo-rollback\.timer/,
          "failed rollback verification must leave the watchdog armed");
      }
    } finally {
      fs.rmSync(result.fixtureRoot, { recursive: true, force: true });
    }
  }

  const edited = runFixture("active-edited");
  try {
    assert.notEqual(edited.status, 0, "a manually edited active config must be rejected");
    assert.match(edited.activeConfig, /manual: edit/);
    assert.doesNotMatch(edited.events, /restart mihomo\.service/);
  } finally {
    fs.rmSync(edited.fixtureRoot, { recursive: true, force: true });
  }
}

function verifySafetyContract() {
  const source = readRequired(updateRelativePath);
  const syntax = childProcess.spawnSync(bashCommand(), ["-n", path.join(projectRoot, updateRelativePath)], { encoding: "utf8" });
  assert.equal(syntax.status, 0, `update script must parse as Bash: ${syntax.stderr}`);
  assert.match(source, /openssl s_client -4[^\n]*api\.apimart\.ai:443/);
  assert.match(source, /docker exec frame-app node -e[^\n]*api\.apimart\.ai/);
  assert.match(source, /openssl s_client -4[^\n]*dashscope\.aliyuncs\.com:443/);
  assert(source.includes("DOMAIN-SUFFIX,dashscope[.]aliyuncs[.]com,DIRECT"),
    "candidate validation must enforce Qwen direct routing rather than infer it from TLS success");
  assert.match(source, /systemctl enable --now frame-mihomo-rollback\.timer/,
    "a persistent system watchdog must cover process death or host restart after publication");
  assert.doesNotMatch(source, /systemctl\s+(?:restart|stop|start)\s+(?:docker|gitlab|postgresql|postgres|nginx|frame-app|frame-postgres)/);
  assert.doesNotMatch(source, /APIMART_API_KEY|\/images\/generations/);
}

function verifyLauncherAndPackage() {
  const operations = readRequired("deploy/scripts/frame-operations.sh");
  assert(operations.includes(`"${updateRelativePath}"`), "operations snapshot must contain the updater");
  assert.match(operations, /mihomo-stage-b-update\)/);
  assert.match(operations, /authorizations\/mihomo-stage-b-update/);
  const packageJson = JSON.parse(readRequired("package.json"));
  assert.equal(packageJson.scripts["verify:mihomo-stage-b-update"], "node server/scripts/verifyMihomoStageBUpdate.js");
  const chain = packageJson.scripts.verify.split(" && ");
  const stageB = chain.indexOf("npm run verify:mihomo-stage-b-artifacts");
  assert.equal(chain[stageB + 1], "npm run verify:mihomo-stage-b-update");
}

verifyTransactionFixtures();
verifyAtomicParentModes();
verifyListenerParser();
verifyCandidateRouteRules();
verifyWatchdogStateProof();
verifySafetyContract();
verifyLauncherAndPackage();
console.log(JSON.stringify({ ok: true, checks: 3 }, null, 2));
