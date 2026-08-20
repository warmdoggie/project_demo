const assert = require("assert/strict");
const childProcess = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const projectRoot = path.join(__dirname, "..", "..");
const fixtureTemporaryRoot = path.join(projectRoot, ".superpowers", "tmp");
fs.mkdirSync(fixtureTemporaryRoot, { recursive: true });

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
  assertYamlScalar(providerHealthCheck, 6, "url", "https://api.apimart.ai/v1", "Mihomo health checks must exercise the non-billed APIMart route");
  assertYamlScalar(providerHealthCheck, 6, "interval", "300", "Mihomo health checks must retain the approved bounded probe cadence");
  assertYamlScalar(providerHealthCheck, 6, "timeout", "5000", "Mihomo health checks must bound each node probe");
  assertYamlScalar(providerHealthCheck, 6, "lazy", "false", "Mihomo health checks must run continuously");
  assertYamlScalar(providerHealthCheck, 6, "expected-status", "200-499", "Mihomo health checks must accept the non-billed APIMart response while rejecting server failures");
  assert.deepEqual([...groups.matchAll(/^  - name:\s*(.+)$/gm)].map((match) => match[1]), ["APIMart Stable"], "Mihomo must define only the APIMart fail-closed group");
  assertYamlScalar(groups, 4, "type", "fallback", "APIMart Stable must use fallback routing");
  assertYamlKey(groups, 4, "use", "APIMart Stable must define its provider list exactly once");
  assert.deepEqual(yamlList(yamlBlock(groups, "use", 4), 6), ["subscription"], "APIMart Stable must use only the subscription provider");
  assert.deepEqual(yamlList(yamlBlock(groups, "proxies", 4), 6), ["REJECT"], "APIMart Stable must reject traffic when every provider node is unhealthy");
  assertYamlScalar(groups, 4, "url", "https://api.apimart.ai/v1", "APIMart Stable must exercise the non-billed APIMart route");
  assertYamlScalar(groups, 4, "interval", "300", "APIMart Stable must retain the approved bounded probe cadence");
  assertYamlScalar(groups, 4, "lazy", "false", "APIMart Stable must not defer failover checks");
  assertYamlScalar(groups, 4, "timeout", "5000", "APIMart Stable must bound failover probes");
  assertYamlScalar(groups, 4, "max-failed-times", "1", "APIMart Stable must use Mihomo's minimum forced-refresh threshold for repeated live failures");
  assertYamlScalar(groups, 4, "expected-status", "200-499", "APIMart Stable must accept the non-billed APIMart response while rejecting server failures");
  assertYamlScalar(groups, 4, "empty-fallback", "REJECT", "APIMart Stable must reject traffic when its provider is empty");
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

const installerRelativePath = "deploy/scripts/mihomo-stage-a.sh";
const refreshRelativePath = "deploy/scripts/frame-mihomo-refresh.sh";
const snapshotSha = "0123456789abcdef0123456789abcdef01234567";
const pinnedAssetSha256 = "5612e698e96c8b8ad15abc4c0a4f098eba9234354b4f248cb97f2528e215b094";
const secretFixtureValue = "https://subscription.invalid/SECRET-token";

function sha256(contents) {
  return crypto.createHash("sha256").update(contents).digest("hex");
}

function adaptScript(relativePath, fixtureRoot, shimDirectory) {
  const fixturePath = bashPath(fixtureRoot);
  let source = fs.readFileSync(path.join(projectRoot, relativePath), "utf8");
  for (const target of [
    "/usr/local/lib/frame-operations/authorizations",
    "/usr/local/lib/frame-operations/releases",
    "/srv/frame/releases/mihomo-routing",
    "/usr/local/lib/mihomo",
    "/usr/local/libexec",
    "/usr/local/sbin",
    "/var/lib/mihomo",
    "/run/lock",
    "/etc/systemd/system",
    "/etc/mihomo"
  ]) source = source.split(target).join(`${fixturePath}${target}`);
  source = source.replace("PATH=/usr/sbin:/usr/bin:/sbin:/bin", `PATH=${bashPath(shimDirectory)}`);
  if (relativePath === installerRelativePath) source = source.split("/dev/tty").join(`${fixturePath}/dev/tty`);
  if (process.env.MIHOMO_FIXTURE_TRACE === "1") {
    source = source.replace('if (trap cleanup EXIT; main "$@") >/dev/null 2>&1; then', 'if (trap cleanup EXIT; main "$@"); then');
  }
  return source;
}

function writeShim(shimDirectory, name, body) {
  writeFixtureFile(path.join(shimDirectory, name), `#!/usr/bin/bash\nset -u\n${body}`);
}

function shell(strings, ...values) {
  return String.raw({ raw: strings.raw }, ...values).replace(/\\\$\{/g, "${");
}

function createCommandShims(fixtureRoot, shimDirectory, options) {
  const passThrough = ["awk", "cat", "cmp", "dirname", "grep", "mktemp", "realpath"];
  for (const command of passThrough) writeShim(shimDirectory, command, `exec /usr/bin/${command} \"$@\"\n`);
  writeShim(shimDirectory, "bash", "exec /usr/bin/bash \"$@\"\n");
  writeShim(shimDirectory, "id", `printf '${options.uid || "0"}\\n'\n`);
  writeShim(shimDirectory, "env", "exec /usr/bin/env \"$@\"\n");
  writeShim(shimDirectory, "chown", "exit 0\n");
  writeShim(shimDirectory, "chmod", "exec /usr/bin/chmod \"$@\"\n");
  writeShim(shimDirectory, "install", shell`args=(); directory=0; mode=''
while [[ "$#" -gt 0 ]]; do
  case "$1" in -o|-g) shift 2 ;; -d) directory=1; shift ;; -m) mode="$2"; shift 2 ;; *) args+=("$1"); shift ;; esac
done
if [[ "$directory" == 1 ]]; then
  /usr/bin/mkdir -p "\${args[0]}" || exit
  [[ -z "$mode" ]] || /usr/bin/chmod "$mode" "\${args[0]}"
else
  /usr/bin/cp -- "\${args[0]}" "\${args[1]}" || exit
  [[ -z "$mode" ]] || /usr/bin/chmod "$mode" "\${args[1]}"
fi
`);
  writeShim(shimDirectory, "rm", shell`printf 'rm %s\n' "$*" >> "$FIXTURE_ROOT/events.log"
exec /usr/bin/rm "$@"
`);
  writeShim(shimDirectory, "mv", shell`printf 'mv %s\n' "$*" >> "$FIXTURE_ROOT/events.log"
destination="\${!#}"
if [[ "\${FIXTURE_FAIL_SUBSCRIPTION_MOVE:-0}" == 1 && "$destination" == */subscription.curl.conf ]]; then
  printf 'SECRET-token subscription rename failed at %s\n' "$destination" >&2
  exit 94
fi
if [[ "\${FIXTURE_FAIL_LINK_MOVE:-0}" == 1 && "$destination" == */usr/local/sbin/mihomo ]]; then exit 95; fi
exec /usr/bin/mv "$@"
`);
  writeShim(shimDirectory, "ln", "exec /usr/bin/ln \"$@\"\n");
  writeShim(shimDirectory, "dd", shell`output=''
for argument in "$@"; do case "$argument" in of=*) output="\${argument#of=}" ;; esac; done
[[ -n "$output" ]] || exit 2
/usr/bin/cat <&9 > "$output"
`);
  writeShim(shimDirectory, "stat", shell`format=''
target="\${!#}"
case "\${1:-}" in -c|-Lc) format="\${2:-}" ;; esac
if [[ "\${FIXTURE_FAIL_STAT_SECRET:-0}" == 1 && "$target" == */manifest.sha256 ]]; then
  printf 'SECRET-token leaked from %s\n' "$target" >&2
  exit 91
fi
case "$format" in
  %s) if [[ "$target" == */.mihomo-asset.* ]]; then printf '17881563\n'; else /usr/bin/stat -c %s "$target"; fi ;;
  %F:%u:%g:%a) printf 'regular file:0:0:600\n' ;;
  %u:%g:%a)
    case "$target" in
      */srv/frame/releases) printf '0:0:700\n' ;;
      */authorizations/mihomo-stage-a|*/providers|*/mihomo-routing/stage-a) printf '0:0:700\n' ;;
      */snapshot-sha|*/candidate-sha|*/manifest.sha256) printf '0:0:444\n' ;;
      */subscription.curl.conf|*/subscription.yaml|*/.subscription.*|*/.stage-a.*) printf '0:0:600\n' ;;
      */mihomo-stage-a.sh|*/frame-mihomo-refresh.sh|*/frame-mihomo-refresh|*/mihomo) printf '0:0:755\n' ;;
      *) if [[ -d "$target" ]]; then printf '0:0:755\n'; else printf '0:0:644\n'; fi ;;
    esac ;;
  *) exit 2 ;;
esac
`);
  writeShim(shimDirectory, "sha256sum", shell`if [[ "\${1:-}" == --check ]]; then exec /usr/bin/sha256sum "$@"; fi
target="\${!#}"
if [[ "$target" == */.mihomo-asset.* ]]; then printf '${pinnedAssetSha256}  %s\n' "$target"; else exec /usr/bin/sha256sum "$@"; fi
`);
  writeShim(shimDirectory, "gzip", shell`printf '%s\n' '#!/usr/bin/bash' 'if [[ "\${1:-}" == -v ]]; then printf "Mihomo Meta v1.19.29 linux amd64\\n"; exit 0; fi' 'config="\${!#}"' 'if [[ "$config" == *".mihomo-provider-config."* ]]; then [[ "$*" == *"-d $FIXTURE_ROOT/var/lib/mihomo"* ]] || exit 9; provider=$(/usr/bin/sed -n "s/^[[:space:]]*path:[[:space:]]*//p" "$config" | /usr/bin/head -n1); grep -Eq "^[[:space:]]*proxies:" "$provider" || exit 8; fi' 'if [[ "$*" == *"/etc/mihomo/config.yaml"* && ! -f "$FIXTURE_ROOT/var/lib/mihomo/providers/subscription.yaml" ]]; then exit 7; fi' 'exit 0'
`);
  writeShim(shimDirectory, "file", "printf 'ELF 64-bit LSB executable, x86-64, statically linked, stripped\\n'\n");
  writeShim(shimDirectory, "flock", "exit 0\n");
  writeShim(shimDirectory, "curl", shell`printf 'curl %s\n' "$*" >> "$FIXTURE_ROOT/curl.log"
[[ "\${FIXTURE_FAIL_CURL:-0}" == 1 ]] && exit 22
output=''
config=''
while [[ "$#" -gt 0 ]]; do
  if [[ "$1" == --output ]]; then output="$2"; shift 2
  elif [[ "$1" == --config ]]; then config="$2"; shift 2
  else shift; fi
done
[[ -n "$output" ]] || exit 90
[[ -n "$config" ]] && grep -Fqx 'user-agent = clash.meta' "$config" || { printf 'dGVzdA==\n' > "$output"; exit 0; }
printf 'proxies: []\n' > "$output"
`);
  writeShim(shimDirectory, "systemctl", shell`printf 'systemctl %s\n' "$*" >> "$FIXTURE_ROOT/events.log"
command="\${1:-}"; shift || true
case "$command" in
  start)
    [[ "\${1:-}" == mihomo.service ]] && : > "$FIXTURE_ROOT/state/running"
    ;;
  stop)
    if [[ "\${1:-}" == mihomo.service && -f "$FIXTURE_ROOT/state/running" ]]; then
      /usr/bin/rm -f "$FIXTURE_ROOT/state/running"
      : > "$FIXTURE_ROOT/state/cleanup"
    fi
    ;;
  show)
    if [[ "\${FIXTURE_FAIL_UNIT_BASELINE_ONCE:-0}" == 1 && "$*" == *'-p ActiveState -p UnitFileState'* && ! -e "$FIXTURE_ROOT/state/unit-failed" ]]; then
      : > "$FIXTURE_ROOT/state/unit-failed"; exit 92
    fi
    property=''; unit=''
    while [[ "$#" -gt 0 ]]; do
      case "$1" in --property=*) property="\${1#--property=}" ;; *.service|*.timer) unit="$1" ;; esac
      shift
    done
    if [[ -n "$property" ]]; then
      if [[ "$property" == ActiveState ]]; then
        if [[ "$unit" == mihomo.service && -f "$FIXTURE_ROOT/state/running" ]]; then printf 'active\n'; else printf 'inactive\n'; fi
      else
        if [[ "$unit" == frame-mihomo-refresh.service ]]; then printf 'static\n'; else printf 'disabled\n'; fi
      fi
    else
      if [[ -f "$FIXTURE_ROOT/state/running" ]]; then printf 'active\ndisabled\ninactive\nstatic\ninactive\ndisabled\n'; else printf 'inactive\ndisabled\ninactive\nstatic\ninactive\ndisabled\n'; fi
    fi
    ;;
  is-active) [[ "\${2:-\${1:-}}" == nginx ]] || exit 3 ;;
esac
`);
  writeShim(shimDirectory, "ip", shell`printf 'ip %s\n' "$*" >> "$FIXTURE_ROOT/events.log"
running=0; cleanup=0
[[ -f "$FIXTURE_ROOT/state/running" ]] && running=1
[[ -f "$FIXTURE_ROOT/state/cleanup" ]] && cleanup=1
if [[ "$cleanup" == 1 && "\${FIXTURE_FAIL_CLEANUP_ROUTE_PROBE:-0}" == 1 && "$*" == '-4 route show table all' ]]; then
  printf 'SECRET-token route probe path /private/route\n' >&2; exit 93
fi
if [[ "$*" == '-o link show type tun' ]]; then exit 0; fi
if [[ "$*" == *'route show table all'* || "$*" == 'route show table all' ]]; then
  if [[ "$running" == 1 && "\${FIXTURE_MUTATE_ROUTE_WHILE_RUNNING:-0}" == 1 ]] || [[ "$cleanup" == 1 && "\${FIXTURE_MUTATE_ROUTE_AFTER_CLEANUP:-0}" == 1 ]]; then
    printf 'default via 192.0.2.2 dev eth0\n'
  elif [[ "$*" == -6* ]]; then printf 'default via 2001:db8::1 dev eth0\n'; else printf 'default via 192.0.2.1 dev eth0\n'; fi
elif [[ "$*" == 'rule show' ]]; then printf '0: from all lookup local\n32766: from all lookup main\n'; else exit 2; fi
`);
  writeShim(shimDirectory, "ss", shell`printf 'ss %s\n' "$*" >> "$FIXTURE_ROOT/events.log"
printf 'tcp LISTEN 0 4096 127.0.0.1:3000 0.0.0.0:* users:(("node",pid=2,fd=3))\n'
if [[ -f "$FIXTURE_ROOT/state/running" ]]; then
  printf 'tcp LISTEN 0 4096 127.0.0.1:7890 0.0.0.0:* users:(("mihomo",pid=3,fd=4))\n'
  printf 'udp UNCONN 0 0 127.0.0.1:7890 0.0.0.0:* users:(("mihomo",pid=3,fd=7))\n'
  printf 'udp UNCONN 0 0 0.0.0.0:45000 0.0.0.0:* users:(("mihomo",pid=3,fd=8))\n'
  [[ "\${FIXTURE_EXTRA_MIHOMO_LISTENER:-0}" == 1 ]] && printf 'tcp LISTEN 0 4096 0.0.0.0:9090 0.0.0.0:* users:(("mihomo",pid=3,fd=5))\n'
elif [[ -f "$FIXTURE_ROOT/state/cleanup" && "\${FIXTURE_MUTATE_LISTENER_AFTER_CLEANUP:-0}" == 1 ]]; then
  printf 'tcp LISTEN 0 4096 127.0.0.1:8181 0.0.0.0:* users:(("gitlab",pid=4,fd=6))\n'
fi
exit 0
`);
  writeShim(shimDirectory, "docker", shell`printf 'docker %s\n' "$*" >> "$FIXTURE_ROOT/events.log"
if [[ "$*" == *--format*frame-app*frame-postgres* ]]; then
  if [[ "\${FIXTURE_UNHEALTHY_FRAME:-0}" == 1 ]]; then printf '/frame-app unhealthy\n/frame-postgres healthy\n'; else printf '/frame-app healthy\n/frame-postgres healthy\n'; fi
elif [[ "$*" == *--format*gitlab* ]]; then printf 'healthy\n'; fi
`);
  writeShim(shimDirectory, "nginx", "printf 'nginx %s\\n' \"$*\" >> \"$FIXTURE_ROOT/events.log\"\nexit 0\n");
  writeShim(shimDirectory, "getent", "printf '192.0.2.10 STREAM api.apimart.ai\\n'\n");
  writeShim(shimDirectory, "openssl", "printf 'openssl %s\\n' \"$*\" >> \"$FIXTURE_ROOT/openssl.log\"\nprintf 'Verification: OK\\n'\n");
}

function createInstallerFixture(options = {}) {
  fs.mkdirSync(fixtureTemporaryRoot, { recursive: true });
  const fixtureRoot = fs.mkdtempSync(path.join(fixtureTemporaryRoot, "mihomo-stage-a-runtime-"));
  const shimDirectory = path.join(fixtureRoot, "commands");
  const fixturePath = bashPath(fixtureRoot);
  const adaptedInstaller = adaptScript(installerRelativePath, fixtureRoot, shimDirectory);
  const adaptedRefresh = adaptScript(refreshRelativePath, fixtureRoot, shimDirectory);
  const adaptedInstallerPath = path.join(fixtureRoot, "adapted", "mihomo-stage-a.sh");
  writeFixtureFile(adaptedInstallerPath, adaptedInstaller);
  createCommandShims(fixtureRoot, shimDirectory, options);

  for (const directory of [
    "state", "dev", "run/lock", "usr/local/lib/frame-operations/releases", "usr/local/lib/frame-operations/authorizations/mihomo-stage-a",
    "usr/local/lib/mihomo/releases/v1.19.29", "usr/local/libexec", "usr/local/sbin", "var/lib/mihomo/providers", "etc/systemd/system",
    "etc/mihomo", "srv/frame/releases/mihomo-routing/staging/incoming", "srv/frame/releases/mihomo-routing/stage-a"
  ]) fs.mkdirSync(path.join(fixtureRoot, directory), { recursive: true });

  const snapshotRoot = path.join(fixtureRoot, "usr/local/lib/frame-operations/releases", snapshotSha);
  const config = options.invalidConfig
    ? fs.readFileSync(path.join(projectRoot, "deploy/mihomo/config.stage-a.yaml"), "utf8") + "external-controller: 0.0.0.0:9090\n"
    : fs.readFileSync(path.join(projectRoot, "deploy/mihomo/config.stage-a.yaml"), "utf8");
  const snapshotFiles = new Map([
    ["deploy/scripts/mihomo-stage-a.sh", adaptedInstaller],
    ["deploy/scripts/frame-mihomo-refresh.sh", adaptedRefresh],
    ["deploy/mihomo/config.stage-a.yaml", config],
    ["deploy/systemd/mihomo.service", fs.readFileSync(path.join(projectRoot, "deploy/systemd/mihomo.service"), "utf8")],
    ["deploy/systemd/frame-mihomo-refresh.service", fs.readFileSync(path.join(projectRoot, "deploy/systemd/frame-mihomo-refresh.service"), "utf8")],
    ["deploy/systemd/frame-mihomo-refresh.timer", fs.readFileSync(path.join(projectRoot, "deploy/systemd/frame-mihomo-refresh.timer"), "utf8")]
  ]);
  for (const [relativePath, contents] of snapshotFiles) writeFixtureFile(path.join(snapshotRoot, relativePath), contents, relativePath.endsWith(".sh") ? 0o755 : 0o644);
  writeFixtureFile(path.join(snapshotRoot, "candidate-sha"), `${snapshotSha}\n`, 0o444);
  const manifest = [...snapshotFiles].map(([relativePath, contents]) => `${sha256(contents)}  ${relativePath}`).join("\n") + "\n";
  writeFixtureFile(path.join(snapshotRoot, "manifest.sha256"), manifest, 0o444);
  const authorizationRoot = path.join(fixtureRoot, "usr/local/lib/frame-operations/authorizations/mihomo-stage-a");
  writeFixtureFile(path.join(authorizationRoot, "snapshot-sha"), `${snapshotSha}\n`, 0o444);
  writeFixtureFile(path.join(authorizationRoot, "manifest.sha256"), `${sha256(manifest)}  ${snapshotSha}/manifest.sha256\n`, 0o444);
  const asset = path.join(fixtureRoot, "srv/frame/releases/mihomo-routing/staging/incoming/mihomo.gz");
  writeFixtureFile(asset, "fixture asset bytes\n", 0o600);
  writeFixtureFile(path.join(fixtureRoot, "dev/tty"), options.subscription || `${secretFixtureValue}\n`, 0o600);
  if (options.existingSubscriptionSymlink) {
    const target = path.join(fixtureRoot, "secret-subscription-target");
    writeFixtureFile(target, "do-not-replace\n", 0o600);
    const unsafeTarget = path.join(fixtureRoot, "etc/mihomo/subscription.curl.conf");
    if (process.platform === "win32") fs.mkdirSync(unsafeTarget);
    else fs.symlinkSync(target, unsafeTarget);
  }

  const environment = { ...process.env, PATH: bashPath(shimDirectory), FIXTURE_ROOT: fixturePath };
  const optionEnvironment = {
    failStatSecret: "FIXTURE_FAIL_STAT_SECRET",
    failUnitBaselineOnce: "FIXTURE_FAIL_UNIT_BASELINE_ONCE",
    failCleanupRouteProbe: "FIXTURE_FAIL_CLEANUP_ROUTE_PROBE",
    mutateRouteWhileRunning: "FIXTURE_MUTATE_ROUTE_WHILE_RUNNING",
    mutateRouteAfterCleanup: "FIXTURE_MUTATE_ROUTE_AFTER_CLEANUP",
    mutateListenerAfterCleanup: "FIXTURE_MUTATE_LISTENER_AFTER_CLEANUP",
    extraMihomoListener: "FIXTURE_EXTRA_MIHOMO_LISTENER",
    unhealthyFrame: "FIXTURE_UNHEALTHY_FRAME",
    failSubscriptionMove: "FIXTURE_FAIL_SUBSCRIPTION_MOVE",
    failLinkMove: "FIXTURE_FAIL_LINK_MOVE"
  };
  for (const [option, variable] of Object.entries(optionEnvironment)) if (options[option]) environment[variable] = "1";
  const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "/usr/bin/bash";
  const run = () => childProcess.spawnSync(bash, [...(process.env.MIHOMO_FIXTURE_TRACE === "1" ? ["-x"] : []), bashPath(adaptedInstallerPath), "--snapshot-sha", snapshotSha, "--asset", bashPath(asset)], {
    encoding: "utf8",
    env: environment,
    timeout: 30000
  });
  return { fixtureRoot, run };
}

function withInstallerFixture(options, check) {
  const fixture = createInstallerFixture(options);
  try {
    check(fixture.run(), fixture.fixtureRoot, fixture.run);
  } finally {
    if (process.env.MIHOMO_PRESERVE_FIXTURE === "1") console.error(`preserved fixture ${fixture.fixtureRoot}`);
    else fs.rmSync(fixture.fixtureRoot, { recursive: true, force: true });
  }
}

function assertSanitizedFailure(result, message) {
  assert.equal(result.status, 1, message);
  assert.equal(result.stdout, "", "a failed installer must not emit internal output");
  assert.equal(result.stderr, "MIHOMO_STAGE_A_FAILED\n", "a failed installer must emit exactly one sanitized marker");
}

function verifyInstallerRequiresRoot() {
  withInstallerFixture({ uid: "1000" }, (result) => assertSanitizedFailure(result, "the installer must reject a non-root invocation"));
}

function verifyInstallerRejectsOutsideStagingAsset() {
  const fixture = createInstallerFixture();
  const outsideAsset = path.join(fixture.fixtureRoot, "outside.gz");
  try {
    writeFixtureFile(outsideAsset, "not trusted\n", 0o600);
    const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "/usr/bin/bash";
    const result = childProcess.spawnSync(bash, [bashPath(path.join(fixture.fixtureRoot, "adapted/mihomo-stage-a.sh")), "--snapshot-sha", snapshotSha, "--asset", bashPath(outsideAsset)], {
      encoding: "utf8", env: { ...process.env, PATH: bashPath(path.join(fixture.fixtureRoot, "commands")), FIXTURE_ROOT: bashPath(fixture.fixtureRoot) }, timeout: 30000
    });
    assertSanitizedFailure(result, "an asset outside the root-owned staging directory must be rejected under the current CLI contract");
  } finally {
    fs.rmSync(fixture.fixtureRoot, { recursive: true, force: true });
  }
}

function verifySubscriptionValidation() {
  const fixtureRoot = fs.mkdtempSync(path.join(fixtureTemporaryRoot, "mihomo-subscription-validation-"));
  const candidates = [
    "https://subscription.invalid/path",
    "https://",
    "https://subscription.invalid/#inject",
    "https://subscription.invalid/'inject",
    "https://subscription.invalid/\"inject",
    "https://subscription.invalid/back\\slash",
    "http://subscription.invalid/path",
    "https://subscription.invalid/white space",
    "https://subscription.invalid/tab\tvalue"
  ];
  try {
    const candidatesPath = path.join(fixtureRoot, "candidates.txt");
    const checkPath = path.join(fixtureRoot, "check.sh");
    writeFixtureFile(candidatesPath, `${candidates.join("\n")}\n`, 0o600);
    writeFixtureFile(checkPath, shell`#!/usr/bin/bash
set -u
source "${bashPath(path.join(projectRoot, installerRelativePath))}"
set +e
while IFS= read -r candidate; do
  valid_subscription "$candidate"
  printf '%s' "$?"
done < "${bashPath(candidatesPath)}"
printf '\n'
`);
    const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "/usr/bin/bash";
    const result = childProcess.spawnSync(bash, [bashPath(checkPath)], { encoding: "utf8", timeout: 10000 });
    assert.equal(result.status, 0, `subscription validation fixture must run: ${result.stderr}`);
    assert.equal(result.stdout, "011111111\n", "subscription validation must accept one complete HTTPS URL and reject every forbidden class");
    assert.equal(result.stderr, "", "subscription validation must not echo candidate input");
  } finally {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }
  assert.match(fs.readFileSync(path.join(projectRoot, installerRelativePath), "utf8"), /IFS= read -r -s SUBSCRIPTION_URL < \/dev\/tty/, "subscription input must use hidden reads from /dev/tty");
}

function verifyCleanupRestoresExactBaselines() {
  for (const options of [{ mutateRouteAfterCleanup: true }, { mutateListenerAfterCleanup: true }, { failCleanupRouteProbe: true }]) {
    withInstallerFixture(options, (result, fixtureRoot) => {
      assertSanitizedFailure(result, "cleanup must fail closed when a route/listener baseline differs or a cleanup probe fails");
      const evidence = fs.readFileSync(path.join(fixtureRoot, "srv/frame/releases/mihomo-routing/stage-a/latest.json"), "utf8");
      assert.match(evidence, /"status":"failed"/, "cleanup failure must never publish accepted evidence");
    });
  }
}

function verifyPreAcceptanceBoundary() {
  withInstallerFixture({ invalidConfig: true }, (result, fixtureRoot) => {
    assertSanitizedFailure(result, "a controller-bearing installed config must fail before service start");
    const events = fs.readFileSync(path.join(fixtureRoot, "events.log"), "utf8");
    assert.doesNotMatch(events, /systemctl start mihomo\.service/, "invalid config invariants must stop before listener activation");
  });
  withInstallerFixture({ extraMihomoListener: true }, (result) => assertSanitizedFailure(result, "Mihomo must own exactly one loopback listener"));
  withInstallerFixture({ mutateRouteWhileRunning: true }, (result, fixtureRoot) => {
    assertSanitizedFailure(result, "route changes must fail before non-billed acceptance traffic");
    assert.equal(fs.existsSync(path.join(fixtureRoot, "openssl.log")), false, "TLS acceptance must not run before route/rule invariants pass");
  });
}

function verifyBaselineAndHealthChecks() {
  withInstallerFixture({ failUnitBaselineOnce: true }, (result) => assertSanitizedFailure(result, "a failed unit-state baseline probe must not hash empty output"));
  withInstallerFixture({ unhealthyFrame: true }, (result) => assertSanitizedFailure(result, "FRAME and PostgreSQL must be exactly healthy, not merely inspectable"));
}

function verifyDiagnosticRedactionBoundary() {
  withInstallerFixture({ failStatSecret: true }, (result) => {
    assertSanitizedFailure(result, "an injected external-command failure must remain behind the top-level diagnostic boundary");
    assert.doesNotMatch(`${result.stdout}${result.stderr}`, /SECRET-token|private|manifest\.sha256/, "secret/path-shaped diagnostics must not cross the boundary");
  });
}

function verifyExistingSubscriptionTargetSafety() {
  withInstallerFixture({ existingSubscriptionSymlink: true }, (result, fixtureRoot) => {
    assertSanitizedFailure(result, "an existing linked subscription target must be rejected rather than replaced");
    const metadata = fs.lstatSync(path.join(fixtureRoot, "etc/mihomo/subscription.curl.conf"));
    assert.equal(metadata.isSymbolicLink() || metadata.isDirectory(), true, "the rejected non-regular subscription target must remain untouched");
  });
}

function verifySubscriptionTemporaryCleanup() {
  withInstallerFixture({ failSubscriptionMove: true }, (result, fixtureRoot) => {
    assertSanitizedFailure(result, "a failed subscription-config rename must remain behind the sanitized boundary");
    assert.doesNotMatch(`${result.stdout}${result.stderr}`, /SECRET-token|subscription rename|subscription\.curl\.conf/, "subscription rename diagnostics must remain redacted");
    const leftovers = fs.readdirSync(path.join(fixtureRoot, "etc/mihomo")).filter((name) => name.startsWith(".subscription."));
    assert.deepEqual(leftovers, [], "a failed subscription-config rename must remove the secret temporary file");
  });
}

function verifyLinkTemporaryCleanup() {
  withInstallerFixture({ failLinkMove: true }, (result, fixtureRoot) => {
    assertSanitizedFailure(result, "a failed immutable-link rename must fail closed");
    const leftovers = fs.readdirSync(path.join(fixtureRoot, "usr/local/sbin")).filter((name) => name.startsWith(".mihomo-link."));
    assert.deepEqual(leftovers, [], "a failed immutable-link rename must remove the temporary symlink");
  });
}

function verifyAuthorizedDenyByDefaultAcceptance() {
  withInstallerFixture({}, (result, fixtureRoot, retryRun) => {
    assert.equal(result.status, 0, `a valid exact-SHA and independently authorized candidate must pass: ${result.stderr}`);
    assert.equal(result.stdout, "", "accepted Stage A must remain silent");
    assert.equal(result.stderr, "", "accepted Stage A must remain silent");
    const evidencePath = path.join(fixtureRoot, "srv/frame/releases/mihomo-routing/stage-a/latest.json");
    assert.match(fs.readFileSync(evidencePath, "utf8"), /"status":"accepted"/, "accepted evidence must be published after final cleanup");
    const combined = [result.stdout, result.stderr, fs.readFileSync(path.join(fixtureRoot, "events.log"), "utf8"), fs.readFileSync(path.join(fixtureRoot, "curl.log"), "utf8"), fs.readFileSync(evidencePath, "utf8")].join("\n");
    assert.doesNotMatch(combined, /SECRET-token/, "subscription data must not enter output, command logs, or evidence");
    assert.doesNotMatch(fs.readFileSync(path.join(fixtureRoot, "curl.log"), "utf8"), /api\.apimart\.ai|https?:\/\//, "acceptance must not make an HTTP request");
    assert.match(fs.readFileSync(path.join(fixtureRoot, "openssl.log"), "utf8"), /^openssl s_client -proxy 127\.0\.0\.1:7890 -connect api\.apimart\.ai:443 /, "acceptance must use TLS-only loopback probing");
    const events = fs.readFileSync(path.join(fixtureRoot, "events.log"), "utf8").trim().split("\n");
    const temporaryRemoval = events.findIndex((line) => line.startsWith("rm ") && line.includes(".mihomo-asset."));
    const acceptedEvidence = events.findIndex((line) => line.startsWith("mv ") && line.endsWith("/stage-a/latest.json"));
    assert(temporaryRemoval >= 0 && acceptedEvidence > temporaryRemoval, "accepted evidence must be the final publication after transient cleanup");
    if (process.platform !== "win32") {
      const retry = retryRun();
      assert.equal(retry.status, 0, `an accepted immutable Stage A installation must be safely retryable: ${retry.stderr}`);
    }
  });
}

function verifyClashSubscriptionNegotiation() {
  withInstallerFixture({}, (result) => {
    assert.equal(result.status, 0, `Stage A must request a Mihomo-compatible YAML subscription representation: ${result.stderr}`);
  });
}

function verifyRefreshFailurePreservesProviderCache() {
  const fixtureRoot = fs.mkdtempSync(path.join(fixtureTemporaryRoot, "mihomo-refresh-"));
  const shims = path.join(fixtureRoot, "shims");
  try {
    createCommandShims(fixtureRoot, shims, {});
    fs.mkdirSync(path.join(fixtureRoot, "run/lock"), { recursive: true });
    writeFixtureFile(path.join(fixtureRoot, "etc/mihomo/subscription.curl.conf"), "url = https://subscription.invalid/hidden\nuser-agent = clash.meta\n", 0o600);
    writeFixtureFile(path.join(fixtureRoot, "var/lib/mihomo/providers/subscription.yaml"), "proxies: [old]\n", 0o600);
    writeFixtureFile(path.join(fixtureRoot, "usr/local/sbin/mihomo"), "#!/usr/bin/bash\nexit 0\n");
    const adapted = path.join(fixtureRoot, "adapted/frame-mihomo-refresh.sh");
    writeFixtureFile(adapted, adaptScript(refreshRelativePath, fixtureRoot, shims));

    const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "/usr/bin/bash";
    const result = childProcess.spawnSync(bash, [bashPath(adapted)], { encoding: "utf8", env: { ...process.env, PATH: bashPath(shims), FIXTURE_ROOT: bashPath(fixtureRoot), FIXTURE_FAIL_CURL: "1" }, timeout: 30000 });
    assert.equal(result.status, 1, "a failed refresh must exit unsuccessfully");
    assert.equal(result.stdout, "", "a failed refresh must not emit subscription diagnostics");
    assert.equal(result.stderr, "MIHOMO_SUBSCRIPTION_REFRESH_FAILED\n", "a failed refresh must emit only the redacted failure marker");
    assert.equal(fs.readFileSync(path.join(fixtureRoot, "var/lib/mihomo/providers/subscription.yaml"), "utf8"), "proxies: [old]\n", "a failed refresh must preserve the existing provider cache");
  } finally {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }
}

function verifyRefreshPublishesOnlyValidatedProviderCache() {
  const fixtureRoot = fs.mkdtempSync(path.join(fixtureTemporaryRoot, "mihomo-refresh-success-"));
  const shims = path.join(fixtureRoot, "shims");
  try {
    createCommandShims(fixtureRoot, shims, {});
    fs.mkdirSync(path.join(fixtureRoot, "run/lock"), { recursive: true });
    writeFixtureFile(path.join(fixtureRoot, "etc/mihomo/subscription.curl.conf"), "url = https://subscription.invalid/hidden\nuser-agent = clash.meta\n", 0o600);
    writeFixtureFile(path.join(fixtureRoot, "var/lib/mihomo/providers/subscription.yaml"), "proxies: [old]\n", 0o600);
    writeFixtureFile(path.join(fixtureRoot, "usr/local/sbin/mihomo"), "#!/usr/bin/bash\nexit 0\n");
    const adapted = path.join(fixtureRoot, "adapted/frame-mihomo-refresh.sh");
    writeFixtureFile(adapted, adaptScript(refreshRelativePath, fixtureRoot, shims));

    const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "/usr/bin/bash";
    const result = childProcess.spawnSync(bash, [bashPath(adapted)], { encoding: "utf8", env: { ...process.env, PATH: bashPath(shims), FIXTURE_ROOT: bashPath(fixtureRoot) }, timeout: 30000 });
    assert.equal(result.status, 0, "a syntactically validated refresh must succeed");
    assert.equal(result.stdout, "", "a successful refresh must not emit subscription data");
    assert.equal(result.stderr, "", "a successful refresh must not emit subscription data");
    assert.equal(fs.readFileSync(path.join(fixtureRoot, "var/lib/mihomo/providers/subscription.yaml"), "utf8"), "proxies: []\n", "only the validated temporary provider cache may replace the prior cache");
  } finally {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }
}

function main() {
  for (const [name, check] of [
    ["config", verifyConfig],
    ["systemd", verifySystemd],
    ["package", verifyPackageScript],
    ["root", verifyInstallerRequiresRoot],
    ["outside-asset", verifyInstallerRejectsOutsideStagingAsset],
    ["subscription", verifySubscriptionValidation],
    ["refresh-failure", verifyRefreshFailurePreservesProviderCache],
    ["refresh-success", verifyRefreshPublishesOnlyValidatedProviderCache],
    ["cleanup", verifyCleanupRestoresExactBaselines],
    ["pre-acceptance", verifyPreAcceptanceBoundary],
    ["baseline-health", verifyBaselineAndHealthChecks],
    ["redaction", verifyDiagnosticRedactionBoundary],
    ["subscription-target", verifyExistingSubscriptionTargetSafety],
    ["subscription-temp-cleanup", verifySubscriptionTemporaryCleanup],
    ["link-temp-cleanup", verifyLinkTemporaryCleanup],
    ["clash-subscription", verifyClashSubscriptionNegotiation],
    ["authorized-acceptance", verifyAuthorizedDenyByDefaultAcceptance]
  ]) {
    if (process.env.MIHOMO_VERIFIER_ONLY && process.env.MIHOMO_VERIFIER_ONLY !== name) continue;
    if (process.env.MIHOMO_VERIFIER_DEBUG === "1") console.error(`running ${name}`);
    check();
  }
  console.log(JSON.stringify({ ok: true, artifacts: 6 }, null, 2));
}

main();
