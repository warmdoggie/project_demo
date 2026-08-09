const assert = require("assert/strict");
const fs = require("fs");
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
  assert.match(groups, /^    lazy:\s*true$/m, "APIMart Stable must use lazy fallback health checks");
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

function main() {
  verifyConfig();
  verifySystemd();
  verifyPackageScript();
  console.log(JSON.stringify({ ok: true, artifacts: 6 }, null, 2));
}

main();
