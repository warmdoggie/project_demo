const assert = require("assert/strict");
const crypto = require("crypto");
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

function yamlBlock(source, key, indentation = 0) {
  const matches = [...source.matchAll(new RegExp(`^ {${indentation}}${key}:\\s*\\r?\\n([\\s\\S]*?)(?=^ {0,${indentation}}\\S|(?![\\s\\S]))`, "gm"))];
  assert.equal(matches.length, 1, `Mihomo config must define ${key} exactly once`);
  return matches[0][1];
}

function yamlList(block, indentation) {
  return [...block.matchAll(new RegExp(`^ {${indentation}}-\\s+(.+)$`, "gm"))].map((match) => match[1].trim());
}

function assertYamlScalar(source, indentation, key, expected, message) {
  const values = [...source.matchAll(new RegExp(`^ {${indentation}}${key}:\\s*(.+)$`, "gm"))]
    .map((match) => match[1].trim());
  assert.deepEqual(values, [expected], message);
}

function toBashPath(absolutePath) {
  return absolutePath.replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`).replaceAll("\\", "/");
}

function resolveBashPath() {
  if (process.env.MIHOMO_FIXTURE_BASH) return process.env.MIHOMO_FIXTURE_BASH;
  if (process.platform !== "win32") return "/usr/bin/bash";
  const candidates = [
    path.join(process.env.ProgramFiles || "C:\\Program Files", "Git", "bin", "bash.exe"),
    path.join(process.env.LOCALAPPDATA || "", "Programs", "Git", "bin", "bash.exe")
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || "bash.exe";
}

const bashPath = resolveBashPath();

function writeExecutable(filePath, source) {
  fs.writeFileSync(filePath, source, { mode: 0o755 });
}

function replaceRequired(source, from, to) {
  assert(source.includes(from), `Fixture source must contain ${from}`);
  return source.replaceAll(from, to);
}

function runBash(scriptPath, env) {
  return childProcess.spawnSync(bashPath, [toBashPath(scriptPath)], {
    cwd: projectRoot,
    encoding: "utf8",
    env: { ...process.env, ...env }
  });
}

function runStageBConfigValidationFixture(config) {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mihomo-stage-b-config-"));
  const configPath = path.join(fixtureRoot, "config.stage-b.yaml");
  const mihomoPath = path.join(fixtureRoot, "mihomo");
  const harnessPath = path.join(fixtureRoot, "validate-stage-b-config.sh");
  fs.writeFileSync(configPath, config);
  writeExecutable(mihomoPath, "#!/usr/bin/env bash\nexit 0\n");
  let stageB = readRequired("deploy/scripts/mihomo-stage-b.sh");
  stageB = replaceRequired(stageB, "/usr/local/sbin/mihomo", toBashPath(mihomoPath));
  stageB = replaceRequired(stageB, "STAGED_CONFIG=/etc/mihomo/config.stage-b.yaml",
    `STAGED_CONFIG=${toBashPath(configPath)}`);
  stageB = replaceRequired(stageB, 'main "$@"', "validate_stage_b_config");
  writeExecutable(harnessPath, stageB);
  const result = runBash(harnessPath, {});
  fs.rmSync(fixtureRoot, { recursive: true, force: true });
  return result;
}

function verifyStageBConfigValidationFixture() {
  const valid = `dns:
  listen: 127.0.0.1:1053
proxy-groups:
  - name: APIMart Stable
    proxies:
      - APIMart Stable
rules:
  - DOMAIN-SUFFIX,apimart.ai,APIMart Stable
  - DOMAIN-SUFFIX,getapib.org,APIMart Stable
`;
  const cases = [
    [valid, true, "fixed loopback DNS listener"],
    [`external-controller: 127.0.0.1:9090\n${valid}`, false, "controller"],
    [`secret: exposed\n${valid}`, false, "secret"],
    [valid.replace("127.0.0.1:1053", "0.0.0.0:1053"), false, "wildcard listener"],
    [valid.replace("127.0.0.1:1053", "127.0.0.1:5353"), false, "alternate listener"],
    [valid.replace("  listen: 127.0.0.1:1053\n", ""), false, "missing listener"],
    [valid.replace("dns:\n  listen: 127.0.0.1:1053", "dns:\n  enable: true\nother:\n  listen: 127.0.0.1:1053"),
      false, "fixed listener outside dns"],
    [`${valid}other:\n  listen: 127.0.0.1:1053\n`, false, "additional listener"]
  ];
  for (const [config, accepted, description] of cases) {
    const result = runStageBConfigValidationFixture(config);
    assert.equal(result.status === 0, accepted,
      `Runtime validation must ${accepted ? "accept" : "reject"} ${description}: ${result.stderr}`);
  }
}

function runResolvedBaselineDigestFailureFixture() {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mihomo-resolved-baseline-digest-"));
  const shimDirectory = path.join(fixtureRoot, "bin");
  const evidenceDirectory = path.join(fixtureRoot, "evidence");
  const resolvedDirectory = path.join(fixtureRoot, "resolved.conf.d");
  const harnessPath = path.join(fixtureRoot, "capture-resolved-baseline.sh");
  fs.mkdirSync(shimDirectory);
  writeExecutable(path.join(shimDirectory, "install"), [
    "#!/usr/bin/env bash",
    "args=()",
    "directory=false",
    "mode=",
    'while [[ "$#" -gt 0 ]]; do',
    '  case "$1" in',
    "    -o|-g) shift 2 ;;",
    '    -m) mode="$2"; shift 2 ;;',
    "    -d) directory=true; shift ;;",
    '    *) args+=("$1"); shift ;;',
    "  esac",
    "done",
    'if [[ "$directory" == true ]]; then',
    '  /usr/bin/mkdir -p "${args[0]}" || exit 1',
    '  [[ -z "$mode" ]] || /usr/bin/chmod "$mode" "${args[0]}"',
    "else",
    '  /usr/bin/cp -- "${args[0]}" "${args[1]}" || exit 1',
    '  [[ -z "$mode" ]] || /usr/bin/chmod "$mode" "${args[1]}"',
    "fi"
  ].join("\n"));
  writeExecutable(path.join(shimDirectory, "chown"), "#!/usr/bin/env bash\nexit 0\n");
  writeExecutable(path.join(shimDirectory, "sha256sum"), "#!/usr/bin/env bash\nexit 1\n");
  let stageB = readRequired("deploy/scripts/mihomo-stage-b.sh");
  stageB = replaceRequired(stageB, "PATH=/usr/sbin:/usr/bin:/sbin:/bin",
    `PATH=${toBashPath(shimDirectory)}:/usr/sbin:/usr/bin:/sbin:/bin`);
  stageB = replaceRequired(stageB, "EVIDENCE_DIRECTORY=/srv/frame/releases/mihomo-routing/stage-b",
    `EVIDENCE_DIRECTORY=${toBashPath(evidenceDirectory)}`);
  stageB = replaceRequired(stageB, "RESOLVED_DROPIN_DIRECTORY=/etc/systemd/resolved.conf.d",
    `RESOLVED_DROPIN_DIRECTORY=${toBashPath(resolvedDirectory)}`);
  stageB = replaceRequired(stageB, "/etc/resolv.conf", "/proc/self/exe");
  stageB = replaceRequired(stageB, 'main "$@"', `
id() { printf '0\\n'; }
validate_snapshot() { :; }
validate_stage_a_evidence() { :; }
capture_baseline() { :; }
install_stage_b_artifacts() { :; }
validate_stage_b_config() { :; }
arm_watchdog() { :; }
apply_stage_b() { :; }
verify_mihomo_dns_listener() { :; }
install_resolved_handoff() { :; }
activate_resolved_handoff() { :; }
verify_resolved_handoff() { :; }
verify_stage_b() { :; }
disarm_watchdog() { :; }
write_evidence() { :; }
fail() { exit 1; }
main --snapshot-sha ${"a".repeat(40)}
`);
  writeExecutable(harnessPath, stageB);
  const result = runBash(harnessPath, {});
  fs.rmSync(fixtureRoot, { recursive: true, force: true });
  return result;
}

function verifyResolvedBaselineDigestFailureFixture() {
  const result = runResolvedBaselineDigestFailureFixture();
  assert.notEqual(result.status, 0,
    "Resolved baseline capture must fail when it cannot record the resolv.conf target digest");
}

function runMihomoDnsListenerFixture({ udp, tcp }) {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mihomo-dns-listener-"));
  const shimDirectory = path.join(fixtureRoot, "bin");
  const ssPath = path.join(shimDirectory, "ss");
  const harnessPath = path.join(fixtureRoot, "verify-mihomo-dns-listener.sh");
  fs.mkdirSync(shimDirectory);
  writeExecutable(ssPath, `#!/usr/bin/env bash
case "$*" in
  *-lunp*) printf '%s' "$FIXTURE_UDP" ;;
  *-ltnp*) printf '%s' "$FIXTURE_TCP" ;;
  *) exit 2 ;;
esac
`);
  let stageB = readRequired("deploy/scripts/mihomo-stage-b.sh");
  stageB = replaceRequired(stageB, "PATH=/usr/sbin:/usr/bin:/sbin:/bin",
    `PATH=${toBashPath(shimDirectory)}:/usr/sbin:/usr/bin:/sbin:/bin`);
  stageB = replaceRequired(stageB, 'main "$@"', "verify_mihomo_dns_listener");
  writeExecutable(harnessPath, stageB);
  const result = runBash(harnessPath, { FIXTURE_UDP: udp, FIXTURE_TCP: tcp });
  fs.rmSync(fixtureRoot, { recursive: true, force: true });
  return result;
}

function verifyMihomoDnsListenerFixtures() {
  const udp = 'UNCONN 0 0 127.0.0.1:1053 0.0.0.0:* users:(("mihomo",pid=123,fd=9))\n';
  const tcp = 'LISTEN 0 4096 127.0.0.1:1053 0.0.0.0:* users:(("mihomo",pid=123,fd=10))\n';
  const cases = [
    [udp, tcp, true, "one UDP and one TCP Mihomo listener"],
    [udp, "", false, "missing TCP listener"],
    [udp.replace("127.0.0.1:1053", "0.0.0.0:1053"), tcp, false, "wildcard UDP listener"],
    [udp.replace('"mihomo"', '"dnsmasq"'), tcp, false, "UDP listener owned by another process"],
    [`${udp}${udp}`, tcp, false, "duplicate UDP listeners"],
    [udp, `${tcp}${tcp}`, false, "duplicate TCP listeners"],
    [`${udp}${udp.replace("127.0.0.1:1053", "0.0.0.0:1053")}`, tcp,
      false, "valid plus wildcard UDP listener"],
    [`${udp}${udp.replace("127.0.0.1:1053", "[::]:1053")}`, tcp,
      false, "valid plus IPv6 wildcard UDP listener"],
    [`${udp}${udp.replace('"mihomo"', '"dnsmasq"')}`, tcp,
      false, "valid plus wrong-owner UDP listener"],
    [udp.replace('))', '),("dnsmasq",pid=124,fd=10))'), tcp,
      false, "mixed-owner UDP listener"]
  ];
  for (const [udpRows, tcpRows, accepted, description] of cases) {
    const result = runMihomoDnsListenerFixture({ udp: udpRows, tcp: tcpRows });
    assert.equal(result.status === 0, accepted,
      `Listener validation must ${accepted ? "accept" : "reject"} ${description}: ${result.stderr}`);
  }
}

function runStageBListenerBoundaryFixture(listeners) {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mihomo-stage-b-listeners-"));
  const shimDirectory = path.join(fixtureRoot, "bin");
  const harnessPath = path.join(fixtureRoot, "verify-stage-b-listeners.sh");
  fs.mkdirSync(shimDirectory);
  writeExecutable(path.join(shimDirectory, "ss"), `#!/usr/bin/env bash
printf '%s' "$FIXTURE_LISTENERS"
`);
  let stageB = readRequired("deploy/scripts/mihomo-stage-b.sh");
  stageB = replaceRequired(stageB, "PATH=/usr/sbin:/usr/bin:/sbin:/bin",
    `PATH=${toBashPath(shimDirectory)}:/usr/sbin:/usr/bin:/sbin:/bin`);
  stageB = replaceRequired(stageB, 'main "$@"', "verify_mihomo_listeners");
  writeExecutable(harnessPath, stageB);
  const result = runBash(harnessPath, { FIXTURE_LISTENERS: listeners });
  fs.rmSync(fixtureRoot, { recursive: true, force: true });
  return result;
}

function verifyStageBListenerBoundaryFixtures() {
  const baseline = [
    'LISTEN 0 4096 127.0.0.1:7890 0.0.0.0:* users:(("mihomo",pid=123,fd=3))',
    'LISTEN 0 4096 127.0.0.1:1053 0.0.0.0:* users:(("mihomo",pid=123,fd=8))'
  ].join("\n") + "\n";
  const netidBaseline = [
    'tcp LISTEN 0 4096 127.0.0.1:7890 0.0.0.0:* users:(("mihomo",pid=123,fd=3))',
    'tcp LISTEN 0 4096 127.0.0.1:1053 0.0.0.0:* users:(("mihomo",pid=123,fd=8))'
  ].join("\n") + "\n";
  const tunInternal = [
    baseline.trimEnd(),
    'tcp LISTEN 0 4096 198.18.0.1:39461 0.0.0.0:* users:(("mihomo",pid=123,fd=12))',
    'tcp LISTEN 0 4096 0.0.0.0:33673 0.0.0.0:* users:(("mihomo",pid=123,fd=13))'
  ].join("\n") + "\n";
  const wildcard = `${baseline}LISTEN 0 4096 0.0.0.0:8080 0.0.0.0:* users:(("mihomo",pid=123,fd=13))\n`;
  const vpc = `${baseline}LISTEN 0 4096 10.0.0.1:40573 0.0.0.0:* users:(("mihomo",pid=123,fd=12))\n`;
  const baselineResult = runStageBListenerBoundaryFixture(baseline);
  assert.equal(baselineResult.status, 0,
    `Stage B must accept only the two loopback listeners: ${baselineResult.stderr}`);
  assert.equal(runStageBListenerBoundaryFixture(netidBaseline).status, 0,
    "Stage B must accept ss output with explicit tcp netid columns");
  assert.equal(runStageBListenerBoundaryFixture(tunInternal).status, 0,
    "Stage B must accept Mihomo TUN internal high-port listeners");
  assert.notEqual(runStageBListenerBoundaryFixture(wildcard).status, 0,
    "Stage B must reject wildcard Mihomo listeners");
  assert.notEqual(runStageBListenerBoundaryFixture(vpc).status, 0,
    "Stage B must reject non-loopback Mihomo listeners");
  assert.notEqual(runStageBListenerBoundaryFixture(
    `${baseline}LISTEN 0 4096 0.0.0.0:8080 0.0.0.0:* users:(("mihomo",pid=123,fd=13))\n`
  ).status, 0, "Stage B must reject fixed low-port wildcard listeners");
}

function runResolvedHandoffFixture(address) {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mihomo-resolved-handoff-"));
  const shimDirectory = path.join(fixtureRoot, "bin");
  const harnessPath = path.join(fixtureRoot, "verify-resolved-handoff.sh");
  fs.mkdirSync(shimDirectory);
  writeExecutable(path.join(shimDirectory, "getent"), `#!/usr/bin/env bash
[[ "$*" == "ahostsv4 api.apimart.ai" ]] || exit 2
printf '%s STREAM api.apimart.ai\n' "$FIXTURE_ADDRESS"
`);
  let stageB = readRequired("deploy/scripts/mihomo-stage-b.sh");
  stageB = replaceRequired(stageB, "PATH=/usr/sbin:/usr/bin:/sbin:/bin",
    `PATH=${toBashPath(shimDirectory)}:/usr/sbin:/usr/bin:/sbin:/bin`);
  stageB = replaceRequired(stageB, 'main "$@"', "verify_resolved_handoff");
  writeExecutable(harnessPath, stageB);
  const result = runBash(harnessPath, { FIXTURE_ADDRESS: address });
  fs.rmSync(fixtureRoot, { recursive: true, force: true });
  return result;
}

function verifyResolvedHandoffCidrFixtures() {
  const cases = [
    ["198.18.0.0", true, "lower 198.18/16 boundary"],
    ["198.18.42.7", true, "ordinary 198.18/16 address"],
    ["198.18.255.255", true, "upper 198.18/16 boundary"],
    ["198.19.0.0", false, "lower adjacent 198.19/16 address"],
    ["198.19.255.255", false, "upper adjacent 198.19/16 address"]
  ];
  for (const [address, accepted, description] of cases) {
    const result = runResolvedHandoffFixture(address);
    assert.equal(result.status === 0, accepted,
      `Resolved handoff must ${accepted ? "accept" : "reject"} ${description}: ${result.stderr}`);
  }
}

function runArmWatchdogFailureFixture(baseline) {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), `mihomo-watchdog-arm-${baseline}-`));
  const dropInDirectory = path.join(fixtureRoot, "resolved.conf.d");
  const dropInPath = path.join(dropInDirectory, "frame-mihomo.conf");
  const harnessPath = path.join(fixtureRoot, "mihomo-stage-b.sh");
  fs.mkdirSync(dropInDirectory, { recursive: true });
  if (baseline === "present") fs.writeFileSync(dropInPath, "[Resolve]\nDNS=127.0.0.53\n", { mode: 0o644 });

  let stageB = readRequired("deploy/scripts/mihomo-stage-b.sh");
  stageB = replaceRequired(stageB, "RESOLVED_DROPIN_DIRECTORY=/etc/systemd/resolved.conf.d",
    `RESOLVED_DROPIN_DIRECTORY=${toBashPath(dropInDirectory)}`);
  stageB = replaceRequired(stageB, 'main "$@"', `
id() { printf '0\\n'; }
validate_snapshot() { :; }
validate_stage_a_evidence() { :; }
capture_baseline() { :; }
capture_resolved_baseline() { :; }
install_stage_b_artifacts() { :; }
validate_stage_b_config() { :; }
install_resolved_handoff() { printf '[Resolve]\\nDNS=127.0.0.1:1053\\n' > "$RESOLVED_DROPIN_PATH"; }
arm_watchdog() { return 1; }
fail() { exit 1; }
main --snapshot-sha ${"a".repeat(40)}
`);
  writeExecutable(harnessPath, stageB);
  const result = runBash(harnessPath, {});
  result.fixture = { fixtureRoot, dropInPath };
  return result;
}

function verifyArmWatchdogFailureFixtures() {
  for (const baseline of ["present", "absent"]) {
    const result = runArmWatchdogFailureFixture(baseline);
    try {
      assert.notEqual(result.status, 0, `Watchdog arming must fail for the ${baseline} baseline fixture`);
      const dropIn = fs.existsSync(result.fixture.dropInPath)
        ? fs.readFileSync(result.fixture.dropInPath, "utf8") : null;
      assert.equal(dropIn, baseline === "present" ? "[Resolve]\nDNS=127.0.0.53\n" : null,
        `Watchdog arm failure must preserve the exact ${baseline} resolver baseline`);
    } finally {
      fs.rmSync(result.fixture.fixtureRoot, { recursive: true, force: true });
    }
  }
}

function runRollbackFixture({ baseline, mismatchLinkDigest = false, unsafeStateMetadata = false }) {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), `mihomo-rollback-${baseline}-`));
  const root = toBashPath(fixtureRoot);
  const shimDirectory = path.join(fixtureRoot, "bin");
  const evidenceDirectory = path.join(fixtureRoot, "evidence");
  const baselineDirectory = path.join(evidenceDirectory, "resolved-baseline");
  const dropInDirectory = path.join(fixtureRoot, "resolved.conf.d");
  const dropInPath = path.join(dropInDirectory, "frame-mihomo.conf");
  const authorizationEnvelope = path.join(fixtureRoot, "authorization");
  const operationsRoot = path.join(fixtureRoot, "releases");
  const snapshotSha = "a".repeat(40);
  const snapshot = path.join(operationsRoot, snapshotSha);
  const snapshotConfig = path.join(snapshot, "deploy", "mihomo", "config.stage-a.yaml");
  const configPath = path.join(fixtureRoot, "etc", "mihomo", "config.yaml");
  const eventsPath = path.join(fixtureRoot, "events.log");
  const metadataPath = path.join(fixtureRoot, "metadata");
  const mihomoActivePath = path.join(fixtureRoot, "mihomo-active");
  const mihomoEnabledPath = path.join(fixtureRoot, "mihomo-enabled");
  const fixtureLibraryPath = path.join(fixtureRoot, "fixture-library.sh");
  const stageBHarness = path.join(fixtureRoot, "capture-resolved-baseline.sh");
  const rollbackHarness = path.join(fixtureRoot, "frame-mihomo-rollback.sh");
  const resolvTarget = "/proc/self/exe";

  for (const directory of [shimDirectory, evidenceDirectory, baselineDirectory, dropInDirectory,
    authorizationEnvelope, path.dirname(snapshotConfig), path.dirname(configPath)]) {
    fs.mkdirSync(directory, { recursive: true });
  }

  if (baseline === "present") fs.writeFileSync(dropInPath, "[Resolve]\nDNS=127.0.0.53\n", { mode: 0o644 });

  fs.writeFileSync(metadataPath, "");
  fs.writeFileSync(mihomoActivePath, "active\n");
  fs.writeFileSync(mihomoEnabledPath, "enabled\n");
  const env = {
    FIXTURE_EVENTS: toBashPath(eventsPath),
    FIXTURE_LIBRARY: toBashPath(fixtureLibraryPath),
    FIXTURE_METADATA: toBashPath(metadataPath),
    FIXTURE_MIHOMO_ACTIVE: toBashPath(mihomoActivePath),
    FIXTURE_MIHOMO_ENABLED: toBashPath(mihomoEnabledPath),
    FIXTURE_RESOLV_TARGET: resolvTarget
  };
  writeExecutable(fixtureLibraryPath, `#!/usr/bin/env bash
meta_line() { /usr/bin/awk -F '|' -v target="$1" '$1 == target { print; found=1 } END { exit found ? 0 : 1 }' "$FIXTURE_METADATA"; }
meta_set() {
  local target="$1" owner="$2" group="$3" mode="$4" temporary
  mode="\${mode#0}"
  temporary="$FIXTURE_METADATA.tmp"
  /usr/bin/awk -F '|' -v target="$target" '$1 != target' "$FIXTURE_METADATA" > "$temporary"
  printf '%s|%s|%s|%s\n' "$target" "$owner" "$group" "$mode" >> "$temporary"
  /usr/bin/mv "$temporary" "$FIXTURE_METADATA"
}
meta_remove() {
  local target="$1" temporary="$FIXTURE_METADATA.tmp"
  /usr/bin/awk -F '|' -v target="$target" '$1 != target' "$FIXTURE_METADATA" > "$temporary"
  /usr/bin/mv "$temporary" "$FIXTURE_METADATA"
}
meta_seed_real() {
  local target="$1" actual owner remainder group mode
  actual="$(/usr/bin/stat -c '%u|%g|%a' "$target")" || return 1
  owner="\${actual%%|*}"
  remainder="\${actual#*|}"
  group="\${remainder%%|*}"
  mode="\${actual##*|}"
  meta_set "$target" "$owner" "$group" "$mode"
}
reject_resolv_write() {
  local argument
  printf 'filesystem %s\n' "$*" >> "$FIXTURE_EVENTS"
  for argument in "$@"; do [[ "$argument" != "$FIXTURE_RESOLV_TARGET" ]] || exit 97; done
}
`);
  const shims = {
    id: "[[ \"${1:-}\" == -u ]] && printf '0\\n' || exit 1",
    stat: "source \"$FIXTURE_LIBRARY\"; target=\"${@: -1}\"; line=\"$(meta_line \"$target\")\" || exit 1; IFS='|' read -r _ owner group mode <<< \"$line\"; printf '%s:%s:%s\\n' \"$owner\" \"$group\" \"$mode\"",
    chown: "source \"$FIXTURE_LIBRARY\"; spec=\"$1\"; target=\"${@: -1}\"; line=\"$(meta_line \"$target\" 2>/dev/null)\" || { meta_seed_real \"$target\"; line=\"$(meta_line \"$target\")\"; }; IFS='|' read -r _ _ _ mode <<< \"$line\"; owner=\"${spec%%:*}\"; group=\"${spec#*:}\"; [[ \"$owner\" == root ]] && owner=0; [[ \"$group\" == root ]] && group=0; meta_set \"$target\" \"$owner\" \"$group\" \"$mode\"",
    chmod: "source \"$FIXTURE_LIBRARY\"; mode=\"$1\"; target=\"${@: -1}\"; line=\"$(meta_line \"$target\" 2>/dev/null)\" || { meta_seed_real \"$target\"; line=\"$(meta_line \"$target\")\"; }; IFS='|' read -r _ owner group _ <<< \"$line\"; meta_set \"$target\" \"$owner\" \"$group\" \"$mode\"",
    install: "source \"$FIXTURE_LIBRARY\"; reject_resolv_write \"install\" \"$@\"; args=(); skip=0; directory=0; owner=0; group=0; mode=755; for arg in \"$@\"; do if (( skip )); then case \"$option\" in -o) owner=\"$arg\" ;; -g) group=\"$arg\" ;; -m) mode=\"$arg\" ;; esac; skip=0; continue; fi; case \"$arg\" in -o|-g|-m) option=\"$arg\"; skip=1 ;; -d) directory=1 ;; *) args+=(\"$arg\") ;; esac; done; [[ \"$owner\" == root ]] && owner=0; [[ \"$group\" == root ]] && group=0; if (( directory )); then for target in \"${args[@]}\"; do /usr/bin/mkdir -p \"$target\" && meta_set \"$target\" \"$owner\" \"$group\" \"$mode\" || exit 1; done; else source_path=\"${args[0]}\"; target=\"${args[1]}\"; /usr/bin/cp \"$source_path\" \"$target\" && meta_set \"$target\" \"$owner\" \"$group\" \"$mode\"; fi",
    mv: "source \"$FIXTURE_LIBRARY\"; reject_resolv_write \"mv\" \"$@\"; args=(); for arg in \"$@\"; do [[ \"$arg\" == -* ]] || args+=(\"$arg\"); done; source_path=\"${args[0]}\"; target=\"${args[1]}\"; line=\"$(meta_line \"$source_path\" 2>/dev/null || true)\"; /usr/bin/mv \"$source_path\" \"$target\" || exit 1; meta_remove \"$source_path\"; if [[ -n \"$line\" ]]; then IFS='|' read -r _ owner group mode <<< \"$line\"; meta_set \"$target\" \"$owner\" \"$group\" \"$mode\"; fi",
    rm: "source \"$FIXTURE_LIBRARY\"; reject_resolv_write \"rm\" \"$@\"; args=(); for arg in \"$@\"; do [[ \"$arg\" == -* ]] || args+=(\"$arg\"); done; /usr/bin/rm \"$@\"; for target in \"${args[@]}\"; do meta_remove \"$target\"; done",
    ln: "source \"$FIXTURE_LIBRARY\"; reject_resolv_write \"ln\" \"$@\"; exec /usr/bin/ln \"$@\"",
    systemctl: "printf 'systemctl %s\\n' \"$*\" >> \"$FIXTURE_EVENTS\"; case \"$1:$2\" in stop:mihomo.service) printf 'inactive\\n' > \"$FIXTURE_MIHOMO_ACTIVE\" ;; start:mihomo.service) printf 'active\\n' > \"$FIXTURE_MIHOMO_ACTIVE\" ;; disable:mihomo.service) printf 'disabled\\n' > \"$FIXTURE_MIHOMO_ENABLED\" ;; is-active:--quiet) [[ \"${3:-}\" != mihomo.service ]] || grep -Fqx active \"$FIXTURE_MIHOMO_ACTIVE\" ;; esac",
    resolvectl: "printf 'resolvectl %s\\n' \"$*\" >> \"$FIXTURE_EVENTS\"; exit 0",
    ip: "printf 'ip %s\\n' \"$*\" >> \"$FIXTURE_EVENTS\"; exit 0",
    ss: "printf 'ss %s\\n' \"$*\" >> \"$FIXTURE_EVENTS\"; exit 0",
    sleep: "exit 0",
    docker: "if [[ \"$*\" == *gitlab* ]]; then printf 'healthy\\n'; else printf '/frame-app healthy\\n/frame-postgres healthy\\n'; fi",
    nginx: "exit 0",
    mihomo: "exit 0"
  };
  for (const [name, body] of Object.entries(shims)) {
    writeExecutable(path.join(shimDirectory, name), `#!/usr/bin/env bash\n${body}\n`);
  }

  function seedMetadata(filePath, owner, group, mode) {
    fs.appendFileSync(metadataPath, `${toBashPath(filePath)}|${owner}|${group}|${mode}\n`);
  }
  if (baseline === "present") seedMetadata(dropInPath, 0, 0, 644);

  let stageB = readRequired("deploy/scripts/mihomo-stage-b.sh");
  stageB = replaceRequired(stageB, "PATH=/usr/sbin:/usr/bin:/sbin:/bin", `PATH=${root}/bin:/usr/sbin:/usr/bin:/sbin:/bin`);
  stageB = replaceRequired(stageB, "EVIDENCE_DIRECTORY=/srv/frame/releases/mihomo-routing/stage-b", `EVIDENCE_DIRECTORY=${root}/evidence`);
  stageB = replaceRequired(stageB, "RESOLVED_DROPIN_DIRECTORY=/etc/systemd/resolved.conf.d", `RESOLVED_DROPIN_DIRECTORY=${root}/resolved.conf.d`);
  stageB = replaceRequired(stageB, "/etc/resolv.conf", resolvTarget);
  stageB = replaceRequired(stageB, 'main "$@"', "capture_resolved_baseline");
  writeExecutable(stageBHarness, stageB);
  const capture = runBash(stageBHarness, env);
  assert.equal(capture.status, 0, `Fixture must capture ${baseline} resolved baseline: ${capture.stderr}`);

  assert.equal(fs.readFileSync(path.join(baselineDirectory, "state"), "utf8"), `${baseline}\n`);
  assert.equal(fs.existsSync(path.join(baselineDirectory, "original.conf")), baseline === "present");
  if (mismatchLinkDigest) fs.writeFileSync(path.join(baselineDirectory, "resolv-link.sha256"), `${"0".repeat(64)}\n`);
  if (unsafeStateMetadata) {
    const statePath = toBashPath(path.join(baselineDirectory, "state"));
    const metadata = fs.readFileSync(metadataPath, "utf8").replace(
      new RegExp(`^${statePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\|[^\\n]+$`, "m"),
      `${statePath}|1000|1000|666`);
    fs.writeFileSync(metadataPath, metadata);
  }
  fs.writeFileSync(dropInPath, "[Resolve]\nDNS=127.0.0.1:1053\n", { mode: 0o644 });

  fs.writeFileSync(snapshotConfig, "mixed-port: 7890\n", { mode: 0o644 });
  const configDigest = crypto.createHash("sha256").update(fs.readFileSync(snapshotConfig)).digest("hex");
  const manifest = `${configDigest}  deploy/mihomo/config.stage-a.yaml\n`;
  const manifestPath = path.join(snapshot, "manifest.sha256");
  fs.writeFileSync(manifestPath, manifest, { mode: 0o444 });
  const manifestDigest = crypto.createHash("sha256").update(manifest).digest("hex");
  fs.writeFileSync(path.join(authorizationEnvelope, "snapshot-sha"), `${snapshotSha}\n`, { mode: 0o444 });
  fs.writeFileSync(path.join(authorizationEnvelope, "manifest.sha256"),
    `${manifestDigest}  ${snapshotSha}/manifest.sha256\n`, { mode: 0o444 });
  seedMetadata(snapshotConfig, 0, 0, 644);
  seedMetadata(manifestPath, 0, 0, 444);
  seedMetadata(path.join(authorizationEnvelope, "snapshot-sha"), 0, 0, 444);
  seedMetadata(path.join(authorizationEnvelope, "manifest.sha256"), 0, 0, 444);

  let rollback = readRequired("deploy/scripts/frame-mihomo-rollback.sh");
  rollback = replaceRequired(rollback, "PATH=/usr/sbin:/usr/bin:/sbin:/bin", `PATH=${root}/bin:/usr/sbin:/usr/bin:/sbin:/bin`);
  rollback = replaceRequired(rollback, "AUTHORIZATION_ENVELOPE=/usr/local/lib/frame-operations/authorizations/mihomo-stage-b", `AUTHORIZATION_ENVELOPE=${root}/authorization`);
  rollback = replaceRequired(rollback, "OPERATIONS_ROOT=/usr/local/lib/frame-operations/releases", `OPERATIONS_ROOT=${root}/releases`);
  rollback = replaceRequired(rollback, "CONFIG_PATH=/etc/mihomo/config.yaml", `CONFIG_PATH=${root}/etc/mihomo/config.yaml`);
  rollback = replaceRequired(rollback, "EVIDENCE_DIRECTORY=/srv/frame/releases/mihomo-routing/stage-b", `EVIDENCE_DIRECTORY=${root}/evidence`);
  rollback = replaceRequired(rollback, "/usr/local/sbin/mihomo", `${root}/bin/mihomo`);
  if (rollback.includes("RESOLVED_DROPIN_DIRECTORY=/etc/systemd/resolved.conf.d")) {
    rollback = replaceRequired(rollback, "RESOLVED_DROPIN_DIRECTORY=/etc/systemd/resolved.conf.d", `RESOLVED_DROPIN_DIRECTORY=${root}/resolved.conf.d`);
  }
  rollback = rollback.replaceAll("/etc/resolv.conf", resolvTarget);
  writeExecutable(rollbackHarness, rollback);

  const result = runBash(rollbackHarness, env);
  result.fixture = { baseline, dropInPath, eventsPath, fixtureRoot, metadataPath,
    mihomoActivePath, mihomoEnabledPath, resolvTarget };
  return result;
}

function verifyResolvedRollbackFixtures() {
  for (const baseline of ["present", "absent"]) {
    const result = runRollbackFixture({ baseline });
    try {
      assert.equal(result.status, 0, `${baseline} resolved baseline must roll back: ${result.stderr}`);
      const dropIn = fs.existsSync(result.fixture.dropInPath)
        ? fs.readFileSync(result.fixture.dropInPath, "utf8") : null;
      assert.equal(dropIn, baseline === "present" ? "[Resolve]\nDNS=127.0.0.53\n" : null);
      const events = fs.readFileSync(result.fixture.eventsPath, "utf8");
      assert.match(events, /systemctl restart systemd-resolved\.service/);
      assert.match(events, /resolvectl flush-caches/);
      assert.match(events, /systemctl stop mihomo\.service/);
      const refreshStopIndex = events.indexOf("systemctl stop frame-mihomo-refresh.timer");
      const mihomoStopIndex = events.indexOf("systemctl stop mihomo.service");
      assert(
        refreshStopIndex >= 0 && refreshStopIndex < mihomoStopIndex,
        "Rollback must stop the refresh timer before stopping Mihomo"
      );
      assert.doesNotMatch(events, /systemctl start mihomo\.service/);
      assert.equal(fs.readFileSync(result.fixture.mihomoActivePath, "utf8"), "inactive\n");
      assert.equal(fs.readFileSync(result.fixture.mihomoEnabledPath, "utf8"), "disabled\n");
      assert.doesNotMatch(events, new RegExp(`filesystem [^\\n]*${result.fixture.resolvTarget.replaceAll("/", "\\/")}`));
    } finally {
      fs.rmSync(result.fixture.fixtureRoot, { recursive: true, force: true });
    }
  }
  const mismatch = runRollbackFixture({ baseline: "absent", mismatchLinkDigest: true });
  try {
    assert.notEqual(mismatch.status, 0, "Rollback must reject a changed resolv.conf link digest");
    const events = fs.existsSync(mismatch.fixture.eventsPath)
      ? fs.readFileSync(mismatch.fixture.eventsPath, "utf8") : "";
    assert.doesNotMatch(events, /systemctl stop mihomo\.service/,
      "Digest mismatch must fail before Mihomo is stopped");
    assert.doesNotMatch(events, /systemctl restart systemd-resolved\.service|resolvectl flush-caches/,
      "Digest mismatch must leave systemd-resolved untouched");
    assert.equal(fs.readFileSync(mismatch.fixture.mihomoActivePath, "utf8"), "active\n");
    assert.equal(fs.readFileSync(mismatch.fixture.dropInPath, "utf8"), "[Resolve]\nDNS=127.0.0.1:1053\n",
      "Digest mismatch must preserve the active resolver handoff");
  } finally {
    fs.rmSync(mismatch.fixture.fixtureRoot, { recursive: true, force: true });
  }
  const unsafeMetadata = runRollbackFixture({ baseline: "present", unsafeStateMetadata: true });
  try {
    assert.notEqual(unsafeMetadata.status, 0, "Rollback must reject unsafe resolved baseline owner or mode");
    const events = fs.existsSync(unsafeMetadata.fixture.eventsPath)
      ? fs.readFileSync(unsafeMetadata.fixture.eventsPath, "utf8") : "";
    assert.doesNotMatch(events, /systemctl stop mihomo\.service/,
      "Unsafe baseline metadata must fail before Mihomo is stopped");
    assert.doesNotMatch(events, /systemctl restart systemd-resolved\.service|resolvectl flush-caches/,
      "Unsafe baseline metadata must leave systemd-resolved untouched");
    assert.equal(fs.readFileSync(unsafeMetadata.fixture.mihomoActivePath, "utf8"), "active\n");
    assert.equal(fs.readFileSync(unsafeMetadata.fixture.dropInPath, "utf8"), "[Resolve]\nDNS=127.0.0.1:1053\n",
      "Unsafe baseline metadata must preserve the active resolver handoff");
  } finally {
    fs.rmSync(unsafeMetadata.fixture.fixtureRoot, { recursive: true, force: true });
  }
}

function requireOrdered(source, snippets, message) {
  let previous = -1;
  for (const snippet of snippets) {
    const index = source.indexOf(snippet);
    assert(index > previous, `${message}: missing or out of order: ${snippet}`);
    previous = index;
  }
}

function extractMainBody(source) {
  const start = source.indexOf("main() {");
  assert.notEqual(start, -1, "Stage B script must define main()");
  const bodyStart = start + "main() {".length;
  const end = source.indexOf("\n}", bodyStart);
  assert.notEqual(end, -1, "Stage B main() must be closed");
  return source.slice(bodyStart, end);
}

function verifyMainCallSequenceGuard() {
  const functionDefinitions = [
    "capture_resolved_baseline() { :; }",
    "arm_watchdog() { :; }",
    "apply_stage_b() { :; }",
    "verify_mihomo_dns_listener() { :; }",
    "activate_resolved_handoff() { :; }",
    "verify_resolved_handoff() { :; }",
    "verify_stage_b() { :; }",
    "disarm_watchdog() { :; }"
  ].join("\n");
  const orderedCalls = [
    "validate_stage_a_evidence",
    "capture_baseline",
    "capture_resolved_baseline",
    "install_stage_b_artifacts",
    "validate_stage_b_config",
    "arm_watchdog",
    "apply_stage_b",
    "verify_mihomo_dns_listener",
    "install_resolved_handoff",
    "activate_resolved_handoff",
    "verify_resolved_handoff",
    "verify_stage_b",
    "disarm_watchdog"
  ];
  const deletedCall = `${functionDefinitions}\n\nmain() {\n  arm_watchdog || fail\n}\n\nmain \"$@\"\n`;
  const reorderedCalls = `${functionDefinitions}\n\nmain() {\n  arm_watchdog || fail\n  capture_resolved_baseline || fail\n}\n\nmain \"$@\"\n`;
  for (const source of [deletedCall, reorderedCalls]) {
    assert.throws(() => requireOrdered(extractMainBody(source), orderedCalls,
      "Stage B main call sequence"), /missing or out of order/);
  }
}

function verifyConfig() {
  const source = readRequired("deploy/mihomo/config.stage-b.yaml");
  const providers = yamlBlock(source, "proxy-providers");
  const providerHealthCheck = yamlBlock(providers, "health-check", 4);
  const groups = yamlBlock(source, "proxy-groups");
  const providerUse = yamlBlock(groups, "use", 4);
  const fallbackProxies = yamlBlock(groups, "proxies", 4);
  for (const line of [
    "mixed-port: 7890",
    "allow-lan: false",
    "bind-address: 127.0.0.1",
    "  enable: true",
    "  stack: mixed",
    "  auto-route: true",
    "  auto-redirect: true",
    "  auto-detect-interface: true",
    "  strict-route: true",
    "  override-destination: true",
    "  enhanced-mode: fake-ip",
    "  fake-ip-range: 198.18.0.1/16",
    "  fake-ip-filter-mode: whitelist",
    "    - +.apimart.ai",
    "  dns-hijack:",
    "    - any:53",
    "    - tcp://any:53",
    "  - DOMAIN-SUFFIX,apimart.ai,APIMart Stable",
    "  - DOMAIN-SUFFIX,getapib.org,APIMart Stable",
    "  - MATCH,DIRECT"
  ]) assert(source.includes(line), `Stage B config must contain ${line}`);
  assertYamlScalar(providerHealthCheck, 6, "enable", "true", "Stage B provider health checking must be enabled");
  assertYamlScalar(providerHealthCheck, 6, "url", "https://api.apimart.ai/v1", "Stage B provider health must exercise APIMart");
  assertYamlScalar(providerHealthCheck, 6, "interval", "300", "Stage B provider health must retain the bounded probe cadence");
  assertYamlScalar(providerHealthCheck, 6, "timeout", "5000", "Stage B provider health checks must be bounded");
  assertYamlScalar(providerHealthCheck, 6, "lazy", "false", "Stage B provider health checks must run continuously");
  assertYamlScalar(providerHealthCheck, 6, "expected-status", "200-499", "Stage B provider health must accept the non-billed APIMart response");
  assert.deepEqual(yamlList(providerUse, 6), ["subscription"], "Stage B fallback must use only the subscription provider");
  assert.deepEqual(yamlList(fallbackProxies, 6), ["REJECT"], "Stage B fallback must end with only REJECT");
  assertYamlScalar(groups, 4, "type", "fallback", "Stage B APIMart group must use fallback routing");
  assertYamlScalar(groups, 4, "url", "https://api.apimart.ai/v1", "Stage B fallback must exercise APIMart");
  assertYamlScalar(groups, 4, "interval", "300", "Stage B fallback must retain the bounded probe cadence");
  assertYamlScalar(groups, 4, "lazy", "false", "Stage B fallback must not defer health checks");
  assertYamlScalar(groups, 4, "timeout", "5000", "Stage B fallback health checks must be bounded");
  assertYamlScalar(groups, 4, "max-failed-times", "1", "Stage B fallback must use Mihomo's minimum repeated-failure threshold");
  assertYamlScalar(groups, 4, "expected-status", "200-499", "Stage B fallback must accept the non-billed APIMart response");
  assertYamlScalar(groups, 4, "empty-fallback", "REJECT", "Stage B fallback must reject an empty provider");
  assert.equal((source.match(/https:\/\/api\.apimart\.ai\/v1/g) || []).length, 2,
    "Stage B provider and fallback group must both target the non-billed APIMart route");
  assert.doesNotMatch(source, /gstatic\.com\/generate_204/,
    "Stage B must not treat generic Internet reachability as APIMart health");
  assert(!/^\s*(?:external-controller|secret):/m.test(source), "Stage B must not expose a controller");
  assert.match(source, /^\s+listen:\s+127\.0\.0\.1:1053$/m,
    "Stage B DNS must listen only on the fixed loopback endpoint");
  assert.equal((source.match(/^\s+listen:/gm) || []).length, 1,
    "Stage B must define exactly one DNS listener");
  assert.doesNotMatch(source, /^\s+listen:\s+(?:0\.0\.0\.0|\[?::\]?|10\.|172\.|192\.168\.)/m,
    "Stage B DNS must not listen on public, VPC, or wildcard addresses");
  assert.match(source, /^dns:\s*\n\s+enable: true$/m, "Stage B must enable internal DNS for fake-IP routing");
  assert.match(source, /^\s+nameserver:\s*\n(?:\s+-\s+\d{1,3}(?:\.\d{1,3}){3}\s*\n){2}/m, "Stage B must use two fixed DNS resolvers");
  assert(!/APIMart Stable[\s\S]*?\n\s+- DIRECT\s*$/m.test(source), "APIMart fallback must fail closed");
  const rules = source.slice(source.indexOf("rules:"));
  requireOrdered(rules, [
    "DOMAIN-SUFFIX,apimart.ai,APIMart Stable",
    "DOMAIN-SUFFIX,getapib.org,APIMart Stable",
    "DOMAIN-SUFFIX,dashscope.aliyuncs.com,DIRECT",
    "DOMAIN-SUFFIX,aliyuncs.com,DIRECT",
    "IP-CIDR,127.0.0.0/8,DIRECT,no-resolve",
    "MATCH,DIRECT"
  ], "Stage B routing policy");
}

function verifyWatchdogUnits() {
  const service = readRequired("deploy/systemd/frame-mihomo-rollback.service");
  const timer = readRequired("deploy/systemd/frame-mihomo-rollback.timer");
  assert.match(service, /^Type=oneshot$/m);
  assert.match(service, /^ExecStart=\/usr\/local\/libexec\/frame-mihomo-rollback$/m);
  assert.match(timer, /^OnActiveSec=5min$/m);
  assert.match(timer, /^Unit=frame-mihomo-rollback.service$/m);
  assert.doesNotMatch(service + timer, /systemctl\s+(?:restart|stop)\s+(?:docker|gitlab|nginx|postgres|frame)/);
}

function verifyResolvedDropIn() {
  const source = readRequired("deploy/systemd/resolved-frame-mihomo.conf");
  assert.equal(source, "[Resolve]\nDNS=127.0.0.1:1053\nDomains=~.\nDNSStubListener=yes\n");
}

function verifyScripts() {
  const stageB = readRequired("deploy/scripts/mihomo-stage-b.sh");
  const rollback = readRequired("deploy/scripts/frame-mihomo-rollback.sh");
  requireOrdered(extractMainBody(stageB), [
    "validate_stage_a_evidence",
    "capture_baseline",
    "capture_resolved_baseline",
    "install_stage_b_artifacts",
    "validate_stage_b_config",
    "arm_watchdog",
    "apply_stage_b",
    "verify_mihomo_dns_listener",
    "install_resolved_handoff",
    "activate_resolved_handoff",
    "verify_resolved_handoff",
    "verify_stage_b",
    "disarm_watchdog"
  ], "Stage B must switch resolved only after the Mihomo DNS listener is ready");
  requireOrdered(extractMainBody(stageB), [
    "validate_stage_a_evidence",
    "capture_baseline",
    "arm_watchdog",
    "apply_stage_b",
    "verify_stage_b",
    "disarm_watchdog",
    "write_evidence accepted"
  ], "Stage B must arm rollback before routing and disarm only after acceptance");
  assert.match(stageB, /systemctl start frame-mihomo-rollback\.timer/);
  assert.match(stageB, /systemctl restart systemd-resolved\.service/);
  assert.match(stageB, /resolvectl flush-caches/);
  assert.match(stageB, /127\.0\.0\.1:1053/);
  assert.doesNotMatch(stageB, /(?:rm|mv|ln|install)[^\n]*\/etc\/resolv\.conf/);
  assert.doesNotMatch(stageB, /systemctl\s+(?:restart|stop)\s+(?:docker|gitlab|nginx|postgres|frame)/);
  assert.match(stageB, /openssl s_client -4[^\n]*api\.apimart\.ai:443/);
  assert.match(stageB, /openssl s_client -proxy 127\.0\.0\.1:7890[^\n]*api\.apimart\.ai:443/);
  assert.match(stageB, /openssl s_client -4[^\n]*getapib\.org:443/);
  assert.match(stageB, /openssl s_client -4[^\n]*dashscope\.aliyuncs\.com:443/);
  assert.match(stageB, /docker exec frame-app node -e[^\n]*api\.apimart\.ai[^\n]*family:4/);
  assert.doesNotMatch(stageB, /APIMART_API_KEY|gpt-image|\/images\/generations|curl[^\n]*api\.apimart\.ai/);
  assert.match(stageB, /last-failure\.json/, "Stage B must preserve a sanitized failure-stage record across rollback");
  for (const stage of [
    "snapshot", "stage-a-evidence", "baseline", "resolved-baseline", "install-artifacts", "config", "resolved-install",
    "watchdog", "apply", "mihomo-dns-listener", "resolved-activate", "resolved-verify", "tun", "listeners", "dns-apimart-fake", "dns-direct-real", "loopback-apimart-tls", "host-apimart-tls", "host-download-tls",
    "host-qwen-tls", "container-apimart-tls", "health", "disarm", "evidence"
  ]) assert(stageB.includes(`CURRENT_STAGE=${stage}`), `Stage B must identify the sanitized ${stage} boundary`);
  assert.doesNotMatch(stageB, /failureStage[^\n]*(?:\$\(|`|journalctl|ss |ip |docker |openssl )/, "Failure evidence must contain only a fixed stage label");
  assert.match(rollback, /systemctl stop mihomo\.service/);
  assert.doesNotMatch(rollback, /systemctl start mihomo\.service/);
  assert.match(rollback, /config\.stage-a\.yaml/);
  assert.deepEqual(stageB.match(/^.*\/etc\/resolv\.conf.*$/gm), [
    "  [[ -L /etc/resolv.conf ]] || return 1",
    "  readlink -f /etc/resolv.conf | sha256sum | awk '{print $1}' > \"$digest_temporary\" || {"
  ], "Stage B may reference /etc/resolv.conf only through its exact read-only baseline checks");
  assert.deepEqual(rollback.match(/^.*\/etc\/resolv\.conf.*$/gm), [
    "  [[ -L /etc/resolv.conf ]] || return 1",
    "  actual_digest=\"$(readlink -f /etc/resolv.conf | sha256sum | awk '{print $1}')\" || return 1"
  ], "Rollback may reference /etc/resolv.conf only through its exact read-only link checks");
  assert.doesNotMatch(rollback,
    /nft\s+flush|iptables\s+-F|systemctl\s+(?:restart|stop)\s+(?:docker|gitlab|nginx|postgres|frame(?!-mihomo-refresh\.timer))/);
}

function verifyOperationsDispatch() {
  const operations = readRequired("deploy/scripts/frame-operations.sh");
  for (const asset of [
    "deploy/mihomo/config.stage-b.yaml",
    "deploy/scripts/mihomo-stage-b.sh",
    "deploy/scripts/frame-mihomo-rollback.sh",
    "deploy/systemd/frame-mihomo-rollback.service",
    "deploy/systemd/frame-mihomo-rollback.timer",
    "deploy/systemd/resolved-frame-mihomo.conf"
  ]) assert(operations.includes(`\"${asset}\"`), `Operations snapshot must include ${asset}`);
  assert.match(operations, /mihomo-stage-b\)/);
  assert.match(operations, /mihomo-stage-b\.sh/);
}

function verifyPackageScript() {
  const packageJson = JSON.parse(readRequired("package.json"));
  assert.equal(packageJson.scripts["verify:mihomo-stage-b-artifacts"], "node server/scripts/verifyMihomoStageBArtifacts.js");
  const chain = packageJson.scripts.verify.split(" && ");
  const stageA = chain.indexOf("npm run verify:mihomo-stage-a-artifacts");
  assert.equal(chain[stageA + 1], "npm run verify:mihomo-stage-b-artifacts");
}

function main() {
  if (process.env.FRAME_MIHOMO_FINAL_FINDING === "rollback-preflight") {
    verifyResolvedRollbackFixtures();
    console.log(JSON.stringify({ ok: true, checks: 1 }, null, 2));
    return;
  }
  if (process.env.FRAME_MIHOMO_FINAL_FINDING === "resolved-cidr") {
    verifyResolvedHandoffCidrFixtures();
    console.log(JSON.stringify({ ok: true, checks: 1 }, null, 2));
    return;
  }
  verifyMainCallSequenceGuard();
  verifyStageBConfigValidationFixture();
  verifyResolvedBaselineDigestFailureFixture();
  verifyMihomoDnsListenerFixtures();
  verifyStageBListenerBoundaryFixtures();
  verifyResolvedHandoffCidrFixtures();
  verifyArmWatchdogFailureFixtures();
  verifyResolvedRollbackFixtures();
  verifyConfig();
  verifyResolvedDropIn();
  verifyWatchdogUnits();
  verifyScripts();
  verifyOperationsDispatch();
  verifyPackageScript();
  console.log(JSON.stringify({ ok: true, checks: 10 }, null, 2));
}

main();
