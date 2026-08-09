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

function uncommented(source) {
  return source.split(/\r?\n/)
    .map((line) => line.replace(/\s+#.*$/, "").trimEnd())
    .filter((line) => line.trim())
    .join("\n");
}

function parseIni(source) {
  const sections = {};
  let section;
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const header = line.match(/^\[([^\]]+)\]$/);
    if (header) {
      section = header[1];
      sections[section] ||= {};
      continue;
    }
    const separator = line.indexOf("=");
    assert(separator > 0, `Invalid systemd assignment: ${line}`);
    assert(section, `Systemd assignment must be inside a section: ${line}`);
    const key = line.slice(0, separator).trim();
    assert.equal(sections[section][key], undefined, `Duplicate ${section}.${key}`);
    sections[section][key] = line.slice(separator + 1).trim();
  }
  return sections;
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

function assertYamlKey(source, indentation, key, message) {
  const matches = [...source.matchAll(new RegExp(`^ {${indentation}}${key}:`, "gm"))];
  assert.equal(matches.length, 1, message);
}

function verifyConfig() {
  const source = readRequired("deploy/mihomo/config.stage-a.yaml");
  const config = uncommented(source);
  const providers = yamlBlock(config, "proxy-providers");
  const groups = yamlBlock(config, "proxy-groups");

  assert.match(source, /^# Mihomo version: v1\.19\.29$/m, "Config must record the pinned Mihomo version");
  assert.match(source, /^# Mihomo asset: mihomo-linux-amd64-compatible-v1\.19\.29\.gz$/m, "Config must record the pinned Mihomo asset");
  assert.match(source, /^# Mihomo asset bytes: 17881563$/m, "Config must record the pinned Mihomo asset size");
  assert.match(source, /^# Mihomo asset SHA-256: 5612e698e96c8b8ad15abc4c0a4f098eba9234354b4f248cb97f2528e215b094$/m, "Config must record the pinned Mihomo asset digest");
  assertYamlScalar(config, 0, "mixed-port", "7890", "Mihomo must expose only the approved mixed proxy port");
  assertYamlScalar(config, 0, "allow-lan", "false", "Mihomo must not allow LAN clients");
  assertYamlScalar(config, 0, "bind-address", "127.0.0.1", "Mihomo must bind its mixed proxy to loopback");
  assertYamlScalar(config, 0, "mode", "rule", "Mihomo must use rule mode");
  assertYamlScalar(config, 0, "log-level", "warning", "Mihomo must use warning log level");
  assertYamlScalar(config, 0, "ipv6", "false", "Mihomo must disable IPv6");
  assert.deepEqual([...providers.matchAll(/^  ([^\s:]+):\s*$/gm)].map((match) => match[1]), ["subscription"], "Mihomo must define only the subscription provider");
  assertYamlScalar(providers, 4, "type", "file", "Mihomo subscription provider must be file-backed");
  assertYamlScalar(providers, 4, "path", "/var/lib/mihomo/providers/subscription.yaml", "Mihomo subscription provider must use the approved path");
  const providerHealthCheck = yamlBlock(providers, "health-check", 4);
  assertYamlScalar(providerHealthCheck, 6, "enable", "true", "Mihomo subscription health checking must be enabled");
  assertYamlScalar(providerHealthCheck, 6, "url", "https://www.gstatic.com/generate_204", "Mihomo health checks must use the approved endpoint");
  assertYamlScalar(providerHealthCheck, 6, "interval", "300", "Mihomo health checks must use the approved interval");
  assert.deepEqual([...groups.matchAll(/^  - name:\s*(.+)$/gm)].map((match) => match[1]), ["APIMart Stable"], "Mihomo must define only the APIMart fail-closed group");
  assertYamlScalar(groups, 4, "type", "fallback", "APIMart Stable must use fallback routing");
  assertYamlKey(groups, 4, "use", "APIMart Stable must define its provider list exactly once");
  assert.deepEqual(yamlList(groups, 6), ["subscription"], "APIMart Stable must use only the subscription provider");
  assertYamlScalar(groups, 4, "url", "https://www.gstatic.com/generate_204", "APIMart Stable must use the approved health-check endpoint");
  assertYamlScalar(groups, 4, "interval", "300", "APIMart Stable must use the approved health-check interval");
  assertYamlScalar(groups, 4, "lazy", "true", "APIMart Stable must use lazy fallback health checks");
  assert.deepEqual(yamlList(yamlBlock(config, "rules"), 2), [
    "DOMAIN-SUFFIX,apimart.ai,APIMart Stable",
    "MATCH,DIRECT"
  ], "Mihomo rules must route APIMart through the fail-closed group before the final direct fallback");
  assertYamlScalar(yamlBlock(config, "tun"), 2, "enable", "false", "Mihomo TUN must remain disabled");
  for (const forbiddenField of ["external-controller", "secret", "port", "socks-port", "redir-port", "tproxy-port", "auto-route", "auto-redirect"]) {
    assert.doesNotMatch(config, new RegExp(`^\\s*${forbiddenField}:`, "m"), `Mihomo must not configure ${forbiddenField}`);
  }
  assert.doesNotMatch(config, /^\s*listen:\s*/m, "Mihomo must not configure dns.listen");
}

function verifySystemd() {
  const mihomo = parseIni(readRequired("deploy/systemd/mihomo.service"));
  const refresh = parseIni(readRequired("deploy/systemd/frame-mihomo-refresh.service"));
  const timer = parseIni(readRequired("deploy/systemd/frame-mihomo-refresh.timer"));

  assert.equal(mihomo.Service?.ExecStart, "/usr/local/sbin/mihomo -d /var/lib/mihomo -f /etc/mihomo/config.yaml", "Mihomo service must use only the fixed installed executable and config paths");
  assert.equal(refresh.Service?.Type, "oneshot", "Refresh service must be oneshot");
  assert.equal(refresh.Service?.ExecStart, "/usr/local/libexec/frame-mihomo-refresh", "Refresh service must use only the fixed installed refresh path");
  assert.equal(timer.Timer?.Unit, "frame-mihomo-refresh.service", "Refresh timer must target the refresh service");
  assert.equal(timer.Timer?.OnUnitActiveSec, "5min", "Refresh timer must use a five-minute cadence");
  assert.deepEqual(Object.keys(mihomo.Service || {}).filter((key) => key.startsWith("Exec")), ["ExecStart"], "Mihomo service must not contain additional commands");
  assert.deepEqual(Object.keys(refresh.Service || {}).filter((key) => key.startsWith("Exec")), ["ExecStart"], "Refresh service must not contain additional commands");

  for (const [name, source] of [
    ["mihomo service", readRequired("deploy/systemd/mihomo.service")],
    ["refresh service", readRequired("deploy/systemd/frame-mihomo-refresh.service")],
    ["refresh timer", readRequired("deploy/systemd/frame-mihomo-refresh.timer")]
  ]) {
    assert.doesNotMatch(source, /^\s*(?:ListenStream|ListenDatagram|ListenSequentialPacket)=/m, `${name} must not add a public listener`);
    assert.doesNotMatch(source, /\bsystemctl\s+(?:enable|start)\b/, `${name} must not enable or start units`);
  }
}

function verifyPackageScript() {
  const packageJson = JSON.parse(readRequired("package.json"));
  assert.equal(packageJson.scripts["verify:mihomo-stage-a-artifacts"], "node server/scripts/verifyMihomoStageAArtifacts.js", "Package script must run the Mihomo Stage A verifier");
  const verificationChain = packageJson.scripts.verify.split(" && ");
  const developmentSecurityIndex = verificationChain.indexOf("npm run verify:development-security");
  assert.equal(verificationChain[developmentSecurityIndex + 1], "npm run verify:mihomo-stage-a-artifacts", "Mihomo Stage A verification must run immediately after development security verification");
  assert.equal(verificationChain.filter((command) => command === "npm run verify:mihomo-stage-a-artifacts").length, 1, "Mihomo Stage A verification must appear once in the root verification chain");
}

function bashPath(absolutePath) {
  return absolutePath.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`);
}

function writeFixtureFile(absolutePath, contents, mode = 0o700) {
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, contents, { mode });
  fs.chmodSync(absolutePath, mode);
}

function runFixture(script, fixtureRoot, shimDirectory, args = [], testUid = "0", trace = false) {
  const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "/usr/bin/bash";
  const adaptedScript = path.join(fixtureRoot, "adapted", path.basename(script));
  const fixturePath = bashPath(fixtureRoot);
  let source = fs.readFileSync(path.join(projectRoot, script), "utf8");
  for (const target of ["/usr/local/lib/frame-operations/releases", "/usr/local/lib/mihomo", "/usr/local/libexec", "/usr/local/sbin", "/var/lib/mihomo", "/etc/systemd/system", "/etc/mihomo", "/srv/frame/releases/mihomo-routing"]) {
    source = source.split(target).join(`${fixturePath}${target}`);
  }
  source = source.replace("PATH=/usr/sbin:/usr/bin:/sbin:/bin", `PATH=${bashPath(shimDirectory)}:/usr/bin:/bin`);
  writeFixtureFile(adaptedScript, source);
  writeFixtureFile(path.join(shimDirectory, "id"), `#!/usr/bin/env bash\nprintf '${testUid}\\n'\n`);
  return childProcess.spawnSync(bash, [...(trace ? ["-x"] : []), bashPath(adaptedScript), ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      FIXTURE_ROOT: fixturePath,
      PATH: `${bashPath(shimDirectory)}:${process.env.PATH}`
    }
  });
}

function verifyInstallerRequiresRoot() {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mihomo-installer-root-"));
  const shims = path.join(fixtureRoot, "shims");
  try {
    const result = runFixture("deploy/scripts/mihomo-stage-a.sh", fixtureRoot, shims, [], "1000");
    assert.equal(result.status, 1, "the installer must reject a non-root invocation");
    assert.equal(result.stdout, "", "a rejected installer invocation must not emit sensitive data");
    assert.equal(result.stderr, "MIHOMO_STAGE_A_FAILED\n", "the installer must report only the sanitized boundary marker");
  } finally {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }
}

function createSnapshotFixture(fixtureRoot) {
  for (const relativePath of [
    "deploy/mihomo/config.stage-a.yaml",
    "deploy/scripts/frame-mihomo-refresh.sh",
    "deploy/systemd/mihomo.service",
    "deploy/systemd/frame-mihomo-refresh.service",
    "deploy/systemd/frame-mihomo-refresh.timer"
  ]) {
    writeFixtureFile(path.join(fixtureRoot, "operations", relativePath), "fixture\n", 0o755);
  }
}

function verifyInstallerRejectsOutsideStagingAsset() {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mihomo-installer-asset-"));
  const shims = path.join(fixtureRoot, "shims");
  const outsideAsset = path.join(fixtureRoot, "outside.gz");
  try {
    writeFixtureFile(path.join(shims, "stat"), "#!/usr/bin/env bash\ncase \"$1\" in\n  -c) case \"$2\" in '%s') printf '17881563\\n' ;; *) printf '0:0:755\\n' ;; esac ;;\nesac\n");
    createSnapshotFixture(fixtureRoot);
    for (const directory of ["usr", "usr/local", "usr/local/lib", "usr/local/lib/mihomo"]) fs.mkdirSync(path.join(fixtureRoot, directory), { recursive: true });
    writeFixtureFile(outsideAsset, "not-used\n", 0o600);

    const result = runFixture("deploy/scripts/mihomo-stage-a.sh", fixtureRoot, shims, ["--asset", bashPath(outsideAsset)]);
    assert.equal(result.status, 1, "an asset outside the root-owned staging directory must be rejected");
    assert.equal(result.stderr, "MIHOMO_STAGE_A_FAILED\n", "an untrusted local asset must not reveal its path or contents");
  } finally {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }
}

function verifyInstallerCleanupStopsAndDisablesEveryUnit() {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mihomo-installer-cleanup-"));
  const shims = path.join(fixtureRoot, "shims");
  try {
    writeFixtureFile(path.join(shims, "systemctl"), "#!/usr/bin/env bash\nprintf '%s\\n' \"$*\" >> \"$FIXTURE_ROOT/systemctl.log\"\ncase \"$1\" in is-active|is-enabled) exit 1 ;; esac\n");
    const result = runFixture("deploy/scripts/mihomo-stage-a.sh", fixtureRoot, shims);
    assert.equal(result.status, 1, "a failed installer run must exit unsuccessfully");
    assert.equal(result.stderr, "MIHOMO_STAGE_A_FAILED\n", "cleanup failures must keep the installer output redacted");
    assert.deepEqual(fs.readFileSync(path.join(fixtureRoot, "systemctl.log"), "utf8").trim().split("\n").filter((line) => /^(stop|disable) /.test(line)), [
      "stop mihomo.service",
      "disable mihomo.service",
      "stop frame-mihomo-refresh.service",
      "disable frame-mihomo-refresh.service",
      "stop frame-mihomo-refresh.timer",
      "disable frame-mihomo-refresh.timer"
    ], "every installer exit must stop and disable the Mihomo service and refresh units");
  } finally {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }
}

function verifySubscriptionValidation() {
  const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "/usr/bin/bash";
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mihomo-subscription-"));
  const adaptedScript = path.join(fixtureRoot, "mihomo-stage-a.sh");
  let source = fs.readFileSync(path.join(projectRoot, "deploy/scripts/mihomo-stage-a.sh"), "utf8");
  source = source.replace('main "$@"', ':');
  writeFixtureFile(adaptedScript, source);
  const result = childProcess.spawnSync(bash, ["-c", `source \"${bashPath(adaptedScript)}\"; trap - EXIT; set +e; valid_subscription 'https://subscription.invalid/path'; a=$?; valid_subscription 'https://subscription.invalid/#inject'; b=$?; valid_subscription \"https://subscription.invalid/'inject\"; c=$?; valid_subscription 'https://subscription.invalid/\"inject'; d=$?; valid_subscription 'https://'; e=$?; printf '%s%s%s%s%s' \"$a\" \"$b\" \"$c\" \"$d\" \"$e\"; exit 0`], { encoding: "utf8" });
  assert.equal(result.status, 0, `subscription validation helper must be callable in the controlled shell fixture: ${result.stderr}`);
  assert.equal(result.stdout, "01111", "subscription validation must accept HTTPS and reject empty or config-injection values");
  assert.equal(result.stderr, "", "subscription validation must not echo candidate input");
  fs.rmSync(fixtureRoot, { recursive: true, force: true });
}

function verifyRefreshFailurePreservesProviderCache() {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mihomo-refresh-"));
  const shims = path.join(fixtureRoot, "shims");
  try {
    writeFixtureFile(path.join(shims, "curl"), "#!/usr/bin/env bash\nexit 22\n");
    writeFixtureFile(path.join(shims, "chown"), "#!/usr/bin/env bash\nexit 0\n");
    writeFixtureFile(path.join(shims, "stat"), "#!/usr/bin/env bash\ncase \"${*: -1}\" in\n  */subscription.curl.conf|*/subscription.yaml) printf '0:0:600\\n' ;;\n  */providers) printf '0:0:700\\n' ;;\n  *) printf '0:0:755\\n' ;;\nesac\n");
    writeFixtureFile(path.join(fixtureRoot, "etc/mihomo/subscription.curl.conf"), "url = https://subscription.invalid/hidden\n", 0o600);
    writeFixtureFile(path.join(fixtureRoot, "var/lib/mihomo/providers/subscription.yaml"), "proxies: [old]\n", 0o600);

    const result = runFixture("deploy/scripts/frame-mihomo-refresh.sh", fixtureRoot, shims);
    assert.equal(result.status, 1, "a failed refresh must exit unsuccessfully");
    assert.equal(result.stdout, "", "a failed refresh must not emit subscription diagnostics");
    assert.equal(result.stderr, "MIHOMO_SUBSCRIPTION_REFRESH_FAILED\n", "a failed refresh must emit only the redacted failure marker");
    assert.equal(fs.readFileSync(path.join(fixtureRoot, "var/lib/mihomo/providers/subscription.yaml"), "utf8"), "proxies: [old]\n", "a failed refresh must preserve the existing provider cache");
  } finally {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }
}

function verifyRefreshPublishesOnlyValidatedProviderCache() {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mihomo-refresh-success-"));
  const shims = path.join(fixtureRoot, "shims");
  try {
    writeFixtureFile(path.join(shims, "curl"), "#!/usr/bin/env bash\nwhile [[ \"$#\" -gt 0 ]]; do\n  if [[ \"$1\" == --output ]]; then printf 'proxies: []\\n' > \"$2\"; exit 0; fi\n  shift\ndone\nexit 1\n");
    writeFixtureFile(path.join(shims, "chown"), "#!/usr/bin/env bash\nexit 0\n");
    writeFixtureFile(path.join(shims, "stat"), "#!/usr/bin/env bash\ncase \"${*: -1}\" in\n  */subscription.curl.conf|*/subscription.yaml) printf '0:0:600\\n' ;;\n  */providers) printf '0:0:700\\n' ;;\n  *) printf '0:0:755\\n' ;;\nesac\n");
    writeFixtureFile(path.join(fixtureRoot, "etc/mihomo/subscription.curl.conf"), "url = https://subscription.invalid/hidden\n", 0o600);
    writeFixtureFile(path.join(fixtureRoot, "var/lib/mihomo/providers/subscription.yaml"), "proxies: [old]\n", 0o600);
    writeFixtureFile(path.join(fixtureRoot, "usr/local/sbin/mihomo"), "#!/usr/bin/env bash\nexit 0\n");

    const result = runFixture("deploy/scripts/frame-mihomo-refresh.sh", fixtureRoot, shims);
    assert.equal(result.status, 0, "a syntactically validated refresh must succeed");
    assert.equal(result.stdout, "", "a successful refresh must not emit subscription data");
    assert.equal(result.stderr, "", "a successful refresh must not emit subscription data");
    assert.equal(fs.readFileSync(path.join(fixtureRoot, "var/lib/mihomo/providers/subscription.yaml"), "utf8"), "proxies: []\n", "only the validated temporary provider cache may replace the prior cache");
  } finally {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }
}

function main() {
  verifyConfig();
  verifySystemd();
  verifyPackageScript();
  verifyInstallerRequiresRoot();
  verifyInstallerRejectsOutsideStagingAsset();
  verifyInstallerCleanupStopsAndDisablesEveryUnit();
  verifySubscriptionValidation();
  verifyRefreshFailurePreservesProviderCache();
  verifyRefreshPublishesOnlyValidatedProviderCache();
  console.log(JSON.stringify({ ok: true, artifacts: 6 }, null, 2));
}

main();
