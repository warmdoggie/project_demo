const assert = require("assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const root = path.join(__dirname, "..", "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const serviceBlock = (source, service) => {
  const lines = source.split(/\r?\n/);
  const start = lines.findIndex((line) => line === `  ${service}:`);
  assert.notEqual(start, -1, `Compose must define the ${service} service`);
  const end = lines.findIndex((line, index) => index > start && /^  \S.*:$/.test(line));
  return lines.slice(start + 1, end === -1 ? lines.length : end).join("\n");
};
const bashCommand = () => {
  const gitBash = "C:\\Program Files\\Git\\bin\\bash.exe";
  return process.platform === "win32" && fs.existsSync(gitBash) ? gitBash : "bash";
};
const bashPath = (value) => value.replace(/\\/g, "/")
  .replace(/^([A-Za-z]):\//, (_match, drive) => `/${drive.toLowerCase()}/`);
const bashReadlink = (file) => spawnSync(bashCommand(), ["-c", "readlink -- \"$1\"", "readlink", bashPath(file)], {
  encoding: "utf8"
}).stdout.trim();
const harnessLinkTarget = (file) => fs.lstatSync(file).isSymbolicLink()
  ? bashReadlink(file)
  : fs.readFileSync(file, "utf8");
const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value);
};
const replaceForMutation = (source, search, replacement, label) => {
  assert(source.includes(search), `Mutation must match ${label}`);
  return source.replace(search, replacement);
};
const replaceBackupPayload = (backupDirectory, key, value) => {
  const payload = path.join(backupDirectory, "files", key);
  fs.writeFileSync(payload, value);
  const digest = crypto.createHash("sha256").update(value).digest("hex");
  const manifest = path.join(backupDirectory, "manifest");
  let replacements = 0;
  const updated = fs.readFileSync(manifest, "utf8").split("\n").map((line) => {
    if (!line.startsWith(`${key}\t`)) return line;
    const fields = line.split("\t");
    assert.equal(fields.length, 7, `Manifest entry for ${key} must remain structurally valid`);
    fields[6] = digest;
    replacements += 1;
    return fields.join("\t");
  }).join("\n");
  assert.equal(replacements, 1, `Manifest must contain exactly one ${key} entry`);
  fs.writeFileSync(manifest, updated);
};
const snapshot = (directory) => {
  if (!fs.existsSync(directory)) return [];
  const entries = [];
  const visit = (current) => {
    for (const name of fs.readdirSync(current).sort()) {
      const absolute = path.join(current, name);
      const relative = path.relative(directory, absolute).replace(/\\/g, "/");
      const stat = fs.lstatSync(absolute);
      if (stat.isDirectory()) {
        entries.push([relative, "directory"]);
        visit(absolute);
      } else if (stat.isSymbolicLink()) {
        entries.push([relative, `link:${fs.readlinkSync(absolute)}`]);
      } else {
        entries.push([relative, fs.readFileSync(absolute, "utf8")]);
      }
    }
  };
  visit(directory);
  return entries;
};

const compose = read("deploy/gitlab/compose.override.yml");
const gitlab = serviceBlock(compose, "gitlab");
const ports = gitlab.match(/^    ports: !override\s*\r?\n((?:      - .*\r?\n?)*)/m);
assert(ports, "GitLab ports must use a Compose !override list");
const publishedPorts = [...ports[1].matchAll(/^      - ["']?([^"'\r\n]+)["']?\s*$/gm)]
  .map((match) => match[1]);
assert.deepEqual(publishedPorts, ["127.0.0.1:8181:80"]);
const loggingDriver = gitlab.match(/^      driver:\s*(\S+)\s*$/m);
assert(loggingDriver, "GitLab logging driver must be declared");
assert.equal(loggingDriver[1], "json-file");
assert.match(gitlab, /max-size:\s*["']?100m/);
assert.match(gitlab, /max-file:\s*["']?5/);

const proxy = read("deploy/gitlab/gitlab-proxy.rb");
assert.match(proxy, /nginx\['listen_port'\]\s*=\s*80/);
assert.match(proxy, /nginx\['listen_https'\]\s*=\s*false/);
assert.match(proxy, /letsencrypt\['enable'\]\s*=\s*false/);
assert.doesNotMatch(proxy, /external_url/);

for (const file of [
  "deploy/nginx/gitlab.heciai.net.bootstrap.conf",
  "deploy/nginx/gitlab.heciai.net.conf"
]) {
  const nginx = read(file);
  assert.match(nginx, /server_name gitlab\.heciai\.net;/);
  const proxyPasses = [...nginx.matchAll(/^\s*proxy_pass\s+([^;]+);/gm)]
    .map((match) => match[1]);
  assert.deepEqual(proxyPasses, ["http://127.0.0.1:8181"]);
}

const frameBootstrap = read("deploy/nginx/frame.heciai.net.bootstrap.conf");
assert.match(frameBootstrap, /server_name frame\.heciai\.net;/);
assert.match(frameBootstrap, /\/\.well-known\/acme-challenge\//);
assert.doesNotMatch(frameBootstrap, /listen 443|proxy_pass/);

const switchScript = read("deploy/scripts/switch-shared-ingress.sh");
for (const contract of [
  /--preflight/,
  /--apply/,
  /--confirm-gitlab-downtime/,
  /--rollback/,
  /SHARED_INGRESS_CANDIDATE_SHA/,
  /docker inspect gitlab --format '\{\{\.State\.Health\.Status\}\}' \| grep -qx healthy/,
  /docker compose[^\n]*config --quiet/,
  /openssl x509/,
  /openssl pkey/,
  /nginx -t/,
  /127\.0\.0\.1:8181/
]) assert.match(switchScript, contract);
assert.doesNotMatch(switchScript, /rm\s+-rf|gitlab-backup\s+restore/);
assert.doesNotMatch(switchScript, /\/srv\/gitlab\/(?:data|logs)|repositories|gitlab[_ -]?backup|postgres|database/i);
assert.match(switchScript, /HEALTH_ATTEMPTS=90/);
assert.match(switchScript, /HEALTH_DELAY_SECONDS=5/);

function makeHarness(name, options = {}) {
  const temporaryRoot = fs.mkdtempSync(path.join(root, `.frame-cohost-${name}-`));
  const gitlabRoot = path.join(temporaryRoot, "srv", "gitlab");
  const frameRoot = path.join(temporaryRoot, "srv", "frame", "app");
  const nginxRoot = path.join(temporaryRoot, "etc", "nginx");
  const lockFile = path.join(temporaryRoot, "run", "lock", "switch.lock");
  const logFile = path.join(temporaryRoot, "events.log");
  const healthFile = path.join(temporaryRoot, "health");
  const postManifestState = path.join(temporaryRoot, "post-manifest-destination-mutated");
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  fs.mkdirSync(path.join(gitlabRoot, "config", "ssl"), { recursive: true });
  fs.mkdirSync(path.join(nginxRoot, "sites-available"), { recursive: true });
  fs.mkdirSync(path.join(nginxRoot, "sites-enabled"), { recursive: true });
  for (const relative of [
    "deploy/gitlab/compose.override.yml",
    "deploy/gitlab/gitlab-proxy.rb",
    "deploy/nginx/gitlab.heciai.net.bootstrap.conf",
    "deploy/nginx/frame.heciai.net.bootstrap.conf"
  ]) write(path.join(frameRoot, relative), read(relative));
  write(path.join(gitlabRoot, "compose.yml"), "services:\n  gitlab:\n    image: gitlab/gitlab-ce\n");
  if (options.presentOverride) write(path.join(gitlabRoot, "compose.override.yml"), "services:\n  gitlab:\n    ports:\n      - '80:80'\n");
  write(path.join(gitlabRoot, "config", "gitlab.rb"),
    options.gitlabRb === undefined ? "external_url 'https://gitlab.heciai.net'\n" : options.gitlabRb);
  write(path.join(gitlabRoot, "config", "ssl", "gitlab.heciai.net.crt"), "certificate-material\n");
  write(path.join(gitlabRoot, "config", "ssl", "gitlab.heciai.net.key"), "private-key-material\n");
  for (const [protectedName, value] of [
    ["data/sentinel", "data-preserved\n"],
    ["logs/sentinel", "logs-preserved\n"],
    ["repositories/sentinel", "repositories-preserved\n"]
  ]) write(path.join(gitlabRoot, protectedName), value);
  write(healthFile, "healthy\n");
  if (options.defaultLink) {
    fs.mkdirSync(path.join(nginxRoot, "sites-available", "default"));
    fs.symlinkSync(path.join(nginxRoot, "sites-available", "default"), path.join(nginxRoot, "sites-enabled", "default"),
      process.platform === "win32" ? "junction" : "dir");
  }
  if (options.existingBootstrap) {
    write(path.join(nginxRoot, "bootstrap-tls", "gitlab.heciai.net", "fullchain.pem"), "previous-bootstrap-certificate\n");
    write(path.join(nginxRoot, "bootstrap-tls", "gitlab.heciai.net", "privkey.pem"), "previous-bootstrap-key\n");
  }
  if (options.lockBusy) fs.mkdirSync(`${lockFile}.d`, { recursive: true });

  const assignment = (name, value) => new RegExp(`^${name}=.*$`, "m");
  let rewritten = switchScript
    .replace(assignment("GITLAB_ROOT"), `GITLAB_ROOT="${bashPath(gitlabRoot)}"`)
    .replace(assignment("FRAME_ROOT"), `FRAME_ROOT="${bashPath(frameRoot)}"`)
    .replace(assignment("NGINX_ROOT"), `NGINX_ROOT="${bashPath(nginxRoot)}"`)
    .replace(assignment("LOCK_FILE"), `LOCK_FILE="${bashPath(lockFile)}"`)
    .replace(assignment("LOCK_DIRECTORY"), `LOCK_DIRECTORY="${bashPath(lockFile)}.d"`)
    .replace(assignment("HEALTH_ATTEMPTS"), "HEALTH_ATTEMPTS=2")
    .replace(assignment("HEALTH_DELAY_SECONDS"), "HEALTH_DELAY_SECONDS=0");
  if (options.traceLifecycle) {
    rewritten = rewritten
      .replace("local code=\"$?\" lock_status=0", "local code=\"$?\" lock_status=0\n  harness_trace cleanup-enter")
      .replace("if [[ \"$LOCK_HELD\" == true ]]; then rmdir -- \"$LOCK_DIRECTORY\" || lock_status=1; fi",
        "harness_trace cleanup-before-lock-release\n  if [[ \"$LOCK_HELD\" == true ]]; then rmdir -- \"$LOCK_DIRECTORY\" || lock_status=1; fi\n  harness_trace cleanup-after-lock-release")
      .replace("ROLLBACK_ARMED=false\n  printf 'shared ingress applied; rollback directory: %s\\n' \"$BACKUP_DIRECTORY\"",
        "harness_trace apply-after-curl\n  ROLLBACK_ARMED=false\n  printf 'shared ingress applied; rollback directory: %s\\n' \"$BACKUP_DIRECTORY\"\n  harness_trace apply-return");
  }
  if (options.postManifestDestinationMutation) {
    const applySequence = "create_backup; validate_restore_destinations \"$BACKUP_DIRECTORY\" || die \"managed destination ancestry changed before apply\"; install_shared_ingress";
    assert(rewritten.includes(applySequence), "Harness post-manifest hook must match the production apply sequence");
    rewritten = rewritten.replace(applySequence,
      "create_backup; harness_mutate_destination_after_manifest; validate_restore_destinations \"$BACKUP_DIRECTORY\" || die \"managed destination ancestry changed before apply\"; install_shared_ingress");
    if (options.removePostManifestGate) {
      rewritten = rewritten.replace("validate_restore_destinations \"$BACKUP_DIRECTORY\" || die \"managed destination ancestry changed before apply\"; ", "");
    }
    rewritten = rewritten.replace("  ROLLBACK_ARMED=true", "  printf 'rollback-armed\\n' >> \"$HARNESS_LOG\"\n  ROLLBACK_ARMED=true");
  }

  const mocks = `
HARNESS_LOG='${bashPath(logFile)}'
HARNESS_HEALTH='${bashPath(healthFile)}'
HARNESS_PROJECT='${bashPath(root)}'
HARNESS_FRAME_ROOT='${bashPath(frameRoot)}'
HARNESS_POST_MANIFEST_STATE='${bashPath(postManifestState)}'
harness_mutate_destination_after_manifest() {
  printf 'post-manifest-destination-mutation\\n' >> "$HARNESS_LOG"
  : > "$HARNESS_POST_MANIFEST_STATE"
}
harness_trace() {
  [[ "\${HARNESS_TRACE_LIFECYCLE:-}" == "1" ]] || return 0
  printf 'trace %s phase=%s pid=%s subshell=%s\\n' "$EPOCHREALTIME" "$1" "$BASHPID" "$BASH_SUBSHELL" >> "$HARNESS_LOG"
  jobs -l >> "$HARNESS_LOG"
}
id() { [[ "\${1:-}" == "-u" ]] && printf '%s\\n' "\${HARNESS_NONROOT:-0}"; }
test() { return 0; }
date() { printf '20260804T120000Z\\n'; }
flock() { printf 'flock %s\\n' "$*" >> "$HARNESS_LOG"; [[ "\${HARNESS_LOCK_BUSY:-}" != "1" ]]; }
sleep() { :; }
mkdir() {
  local operand relative
  for operand in "$@"; do
    [[ "$operand" == "--" ]] && continue
    relative="\${operand#"$HARNESS_PROJECT"/}"
    (cd "$HARNESS_PROJECT" && /usr/bin/mkdir "$relative") || return 1
  done
}
chown() { return 0; }
ln() {
  local source="\${@: -2:1}" target="\${@: -1}"
  printf '%s' "$source" > "$target"
}
stat() {
  local format="$2" target="\${@: -1}"
  if [[ ( -n "\${HARNESS_UNTRUSTED_PATH:-}" && "$target" == "$HARNESS_UNTRUSTED_PATH" ) ||
        ( -f "$HARNESS_POST_MANIFEST_STATE" && -n "\${HARNESS_POST_MANIFEST_UNTRUSTED_PATH:-}" && "$target" == "$HARNESS_POST_MANIFEST_UNTRUSTED_PATH" ) ]]; then
    if [[ "$format" == "%u" ]]; then printf '1000\\n'
    elif [[ "$format" == "%g" ]]; then printf '1000\\n'
    elif [[ "$format" == "%a" ]]; then printf '777\\n'
    elif [[ "$format" == "%u:%g:%a" ]]; then printf '1000:1000:777\\n'
    else /usr/bin/stat "$@"; fi
  elif [[ "$format" == "%u" ]]; then printf '0\\n'
  elif [[ "$format" == "%g" ]]; then printf '0\\n'
  elif [[ "$format" == "%a" ]]; then [[ -d "$target" ]] && printf '700\\n' || printf '600\\n'
  elif [[ "$format" == "%u:%g:%a" ]]; then [[ -d "$target" ]] && printf '0:0:700\\n' || printf '0:0:600\\n'
  else /usr/bin/stat "$@"; fi
}
install() {
  local directory=false mode="" source="" target=""
  local -a operands=()
  while [[ "$#" -gt 0 ]]; do
    case "$1" in
      -o|-g) shift 2 ;;
      -m) mode="$2"; shift 2 ;;
      -d) directory=true; shift ;;
      *) operands+=("$1"); shift ;;
    esac
  done
  if [[ "$directory" == "true" ]]; then
    local operand relative
    for operand in "\${operands[@]}"; do
      relative="\${operand#"$HARNESS_PROJECT"/}"
      (cd "$HARNESS_PROJECT" && mkdir -p "$relative")
      [[ -z "$mode" ]] || chmod "$mode" "$operand"
    done
    return
  fi
  source="\${operands[0]}"
  target="\${operands[1]}"
  cp -- "$source" "$target"
  [[ -z "$mode" ]] || chmod "$mode" "$target"
  if [[ -n "\${HARNESS_CORRUPT_INSTALL_TARGET:-}" && "$target" == "$HARNESS_CORRUPT_INSTALL_TARGET" ]]; then
    printf 'corrupted-after-install\\n' >> "$target"
  fi
}
docker() {
  printf 'docker %s\\n' "$*" >> "$HARNESS_LOG"
  if [[ "\${1:-}" == "inspect" ]]; then cat "$HARNESS_HEALTH"; return 0; fi
  if [[ "\${1:-}" == "compose" && " $* " == *" stop gitlab "* ]]; then printf 'stopped\\n' > "$HARNESS_HEALTH"; return 0; fi
  if [[ "\${1:-}" == "compose" && " $* " == *" up -d --force-recreate gitlab "* ]]; then
    if [[ "\${HARNESS_FAIL_RECREATE:-}" == "1" && " $* " == *" compose.override.yml "* ]]; then return 1; fi
    if [[ "\${HARNESS_NEVER_HEALTHY:-}" == "1" ]]; then printf 'starting\\n' > "$HARNESS_HEALTH"; else printf 'healthy\\n' > "$HARNESS_HEALTH"; fi
    return 0
  fi
  return 0
}
openssl() {
  printf 'openssl %s\\n' "$*" >> "$HARNESS_LOG"
  if [[ "\${1:-}" == "x509" && " $* " == *" -pubkey "* ]]; then printf 'certificate-public-key\\n'; return 0; fi
  if [[ "\${1:-}" == "pkey" && " $* " == *" -pubout "* ]]; then
    [[ "\${HARNESS_KEY_MISMATCH:-}" == "1" ]] && printf 'different-public-key\\n' || printf 'certificate-public-key\\n'
    return 0
  fi
  if [[ "\${1:-}" == "pkey" && " $* " == *" -pubin "* ]]; then cat; return 0; fi
  if [[ "\${1:-}" == "dgst" ]]; then
    local input
    input="$(cat)"
    [[ "$input" == "different-public-key" ]] && printf 'SHA2-256(stdin)= mismatch\\n' || printf 'SHA2-256(stdin)= matching\\n'
    return 0
  fi
  if [[ "\${1:-}" == "x509" && " $* " == *" -subject "* ]]; then printf 'subject=fake\\nissuer=fake\\nserial=01\\n'; fi
  return 0
}
nginx() {
  printf 'nginx %s\\n' "$*" >> "$HARNESS_LOG"
  [[ "\${HARNESS_FAIL_NGINX:-}" != "1" ]]
}
systemctl() {
  printf 'systemctl %s\\n' "$*" >> "$HARNESS_LOG"
  if [[ " $* " == *" is-active "* ]]; then return "\${HARNESS_SYSTEMCTL_PROBE_RC:-3}"; else return 0; fi
}
sudo() {
  printf 'sudo %s\\n' "$*" >> "$HARNESS_LOG"
  if [[ " $* " == *" rev-parse "* ]]; then
    printf '%s\\n' "$SHARED_INGRESS_CANDIDATE_SHA"
  elif [[ " $* " == *" status --porcelain "* ]]; then
    if [[ "\${HARNESS_MUTATE_AFTER_STATUS:-}" == "1" ]]; then
      printf 'services:\\n  gitlab:\\n    privileged: true\\n' > "$HARNESS_FRAME_ROOT/deploy/gitlab/compose.override.yml"
    fi
  elif [[ " $* " == *" cat-file blob "* ]]; then
    local object relative
    object="\${@: -1}"
    relative="\${object#*:}"
    cat "$HARNESS_PROJECT/$relative"
  fi
  return 0
}
curl() {
  printf 'curl %s\\n' "$*" >> "$HARNESS_LOG"
  [[ "\${HARNESS_FAIL_CURL:-}" != "1" ]]
}
`;

  const execute = (source, args, environment = {}) => spawnSync(bashCommand(), ["-s", "--", ...args], {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      SHARED_INGRESS_CANDIDATE_SHA: "0123456789abcdef0123456789abcdef01234567",
      ...(options.active ? { HARNESS_SYSTEMCTL_PROBE_RC: "0" } : {}),
      ...(options.systemctlProbeRc !== undefined ? { HARNESS_SYSTEMCTL_PROBE_RC: String(options.systemctlProbeRc) } : {}),
      ...(options.nonroot ? { HARNESS_NONROOT: "1000" } : {}),
      ...(options.lockBusy ? { HARNESS_LOCK_BUSY: "1" } : {}),
      ...(options.traceLifecycle ? { HARNESS_TRACE_LIFECYCLE: "1" } : {}),
      ...(options.mutateAfterStatus ? { HARNESS_MUTATE_AFTER_STATUS: "1" } : {}),
      ...(options.corruptInstalledCompose ? { HARNESS_CORRUPT_INSTALL_TARGET: bashPath(path.join(gitlabRoot, "compose.override.yml")) } : {}),
      ...(options.neverHealthy ? { HARNESS_NEVER_HEALTHY: "1" } : {}),
      ...environment
    },
    timeout: 8000,
    input: `${mocks}\nharness_trace scenario-start\n${source}\n`
  });
  const run = (args, environment = {}) => execute(rewritten, args, environment);
  const runMutated = (mutateSource, args, environment = {}) => {
    const mutated = mutateSource(rewritten);
    assert.notEqual(mutated, rewritten, "Mutation must change the isolated harness source");
    return execute(mutated, args, environment);
  };
  const events = () => fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8") : "";
  const protectedSnapshot = () => snapshot(gitlabRoot).filter(([entry]) => /^(?:data|logs|repositories)\//.test(entry));
  return { temporaryRoot, gitlabRoot, frameRoot, nginxRoot, run, runMutated, events, protectedSnapshot };
}

function verifyRuntime() {
  const preflight = makeHarness("preflight");
  try {
    const before = snapshot(preflight.temporaryRoot);
    const result = preflight.run(["--preflight"]);
    assert.equal(result.status, 0, `Preflight must succeed without writes: ${result.error || result.stderr}\n${preflight.events()}`);
    const after = snapshot(preflight.temporaryRoot);
    assert.deepEqual(after.filter(([entry]) => entry !== "events.log" && !entry.startsWith("run/")),
      before.filter(([entry]) => entry !== "events.log" && !entry.startsWith("run/")),
      "Preflight must not persist configuration changes");
    assert.equal(fs.existsSync(path.join(preflight.gitlabRoot, "admin-backups")), false,
      "Preflight must not create a backup directory");
  } finally {
    fs.rmSync(preflight.temporaryRoot, { recursive: true, force: true });
  }

  const confirmation = makeHarness("confirmation");
  try {
    const result = confirmation.run(["--apply"]);
    assert.notEqual(result.status, 0, "Apply must require explicit GitLab downtime confirmation");
    assert.equal(confirmation.events(), "", "Unconfirmed apply must fail before preflight or side effects");
  } finally {
    fs.rmSync(confirmation.temporaryRoot, { recursive: true, force: true });
  }

  const mismatch = makeHarness("mismatch");
  try {
    const result = mismatch.run(["--preflight"], { HARNESS_KEY_MISMATCH: "1" });
    assert.notEqual(result.status, 0, "Preflight must reject a certificate/private-key mismatch");
    assert.equal(fs.existsSync(path.join(mismatch.gitlabRoot, "admin-backups")), false,
      "Failed preflight must not create backups");
  } finally {
    fs.rmSync(mismatch.temporaryRoot, { recursive: true, force: true });
  }

  const probeError = makeHarness("probe-error", { systemctlProbeRc: 4 });
  try {
    const before = snapshot(probeError.temporaryRoot);
    const result = probeError.run(["--preflight"]);
    assert.notEqual(result.error?.code, "ETIMEDOUT", "A systemctl probe error must fail directly, not by timeout");
    assert.notEqual(result.status, 0, "Preflight must reject an indeterminate Nginx activity state");
    assert.match(result.stderr, /cannot determine Nginx activity: systemctl is-active returned rc=4/);
    assert.equal(fs.existsSync(path.join(probeError.gitlabRoot, "admin-backups")), false,
      "A systemctl probe error must fail before backup creation");
    assert.doesNotMatch(probeError.events(), /docker compose[^\n]* stop gitlab|systemctl stop nginx/,
      "A systemctl probe error must fail before downtime");
    const after = snapshot(probeError.temporaryRoot);
    assert.deepEqual(after.filter(([entry]) => entry !== "events.log" && !entry.startsWith("run/")),
      before.filter(([entry]) => entry !== "events.log" && !entry.startsWith("run/")),
      "A systemctl probe error must fail before persistent writes");
  } finally {
    fs.rmSync(probeError.temporaryRoot, { recursive: true, force: true });
  }

  const assertPostManifestApplyStayedSafe = (harness, original, outsideSentinel) => {
    assert.equal(fs.readFileSync(path.join(harness.gitlabRoot, "config", "gitlab.rb"), "utf8"), original.gitlabRb,
      "Post-manifest destination rejection must precede any live gitlab.rb write");
    assert.equal(fs.existsSync(path.join(harness.gitlabRoot, "compose.override.yml")), false,
      "Post-manifest destination rejection must precede loopback override installation");
    assert.equal(fs.existsSync(path.join(harness.gitlabRoot, "config", "gitlab-proxy.rb")), false,
      "Post-manifest destination rejection must precede proxy include installation");
    assert.equal(fs.existsSync(path.join(harness.nginxRoot, "sites-available", "gitlab.heciai.net.conf")), false,
      "Post-manifest destination rejection must precede Nginx site installation");
    assert.equal(fs.readFileSync(path.join(harness.nginxRoot, "bootstrap-tls", "gitlab.heciai.net", "fullchain.pem"), "utf8"),
      original.bootstrapCertificate);
    assert.equal(fs.readFileSync(path.join(harness.nginxRoot, "bootstrap-tls", "gitlab.heciai.net", "privkey.pem"), "utf8"),
      original.bootstrapKey);
    assert.equal(fs.readFileSync(outsideSentinel, "utf8"), "outside-preserved\n");
    assert.doesNotMatch(harness.events(), /rollback-armed|docker compose[^\n]* stop gitlab|systemctl stop nginx/,
      "Post-manifest destination rejection must precede rollback arming and downtime");
  };

  for (const [name, removePostManifestGate] of [["apply-destination", false], ["apply-destination-mutant", true]]) {
    const applyDestination = makeHarness(name, {
      existingBootstrap: true,
      postManifestDestinationMutation: true,
      removePostManifestGate
    });
    try {
      const outsideSentinel = path.join(applyDestination.temporaryRoot, "outside", "sentinel");
      write(outsideSentinel, "outside-preserved\n");
      const original = {
        gitlabRb: fs.readFileSync(path.join(applyDestination.gitlabRoot, "config", "gitlab.rb"), "utf8"),
        bootstrapCertificate: fs.readFileSync(path.join(applyDestination.nginxRoot, "bootstrap-tls", "gitlab.heciai.net", "fullchain.pem"), "utf8"),
        bootstrapKey: fs.readFileSync(path.join(applyDestination.nginxRoot, "bootstrap-tls", "gitlab.heciai.net", "privkey.pem"), "utf8")
      };
      const result = applyDestination.run(["--apply", "--confirm-gitlab-downtime"], {
        HARNESS_POST_MANIFEST_UNTRUSTED_PATH: bashPath(path.join(applyDestination.nginxRoot, "bootstrap-tls"))
      });
      assert.notEqual(result.error?.code, "ETIMEDOUT", "Post-manifest ancestry mutation must resolve without timeout");
      assert.notEqual(result.status, 0, "Apply must reject a post-manifest destination ancestry mutation");
      assert.match(applyDestination.events(), /post-manifest-destination-mutation/,
        "The mutation hook must run after manifest creation, not during preflight");
      assert.equal(fs.existsSync(path.join(applyDestination.gitlabRoot, "admin-backups", "20260804T120000Z", "shared-ingress", "manifest")), true,
        "The regression must mutate destinations only after a valid manifest exists");
      if (removePostManifestGate) {
        assert.throws(() => assertPostManifestApplyStayedSafe(applyDestination, original, outsideSentinel),
          /Post-manifest destination rejection must precede any live gitlab\.rb write/,
          "Removing the post-manifest destination gate must make the safety regression fail");
        assert.match(applyDestination.events(), /rollback-armed/,
          "The mutant must prove the removed gate allows rollback arming before rejection");
      } else {
        assert.match(result.stderr, /managed destination ancestry changed before apply/);
        assertPostManifestApplyStayedSafe(applyDestination, original, outsideSentinel);
      }
    } finally {
      fs.rmSync(applyDestination.temporaryRoot, { recursive: true, force: true });
    }
  }

  const applied = makeHarness("apply", { traceLifecycle: true });
  try {
    const protectedBefore = applied.protectedSnapshot();
    const result = applied.run(["--apply", "--confirm-gitlab-downtime"]);
    assert.equal(result.status, 0, `Confirmed apply must succeed: ${result.error || result.stderr}\n${applied.events()}`);
    const backupDirectory = path.join(applied.gitlabRoot, "admin-backups", "20260804T120000Z", "shared-ingress");
    assert.equal(fs.existsSync(path.join(backupDirectory, "manifest")), true,
      "Apply must publish a deterministic manifest-backed backup");
    assert.equal(fs.readFileSync(path.join(applied.gitlabRoot, "config", "gitlab.rb"), "utf8"),
      "external_url 'https://gitlab.heciai.net'\nfrom_file \"/etc/gitlab/gitlab-proxy.rb\"\n");
    assert.equal(fs.existsSync(path.join(applied.gitlabRoot, "compose.override.yml")), true);
    const events = applied.events();
    const syntax = events.lastIndexOf("nginx -t");
    const stop = events.indexOf("docker compose", syntax);
    const loopback = events.indexOf("compose.override.yml", stop);
    const start = events.indexOf("systemctl start nginx", loopback);
    const browser = events.indexOf("curl ", start);
    assert(syntax !== -1 && syntax < stop && stop < loopback && loopback < start && start < browser,
      "Apply must validate Nginx before stop, recreate loopback GitLab, start Nginx, then probe browser HTTP");
    assert.deepEqual(applied.protectedSnapshot(), protectedBefore, "Apply must not touch protected GitLab state");

    fs.writeFileSync(path.join(applied.temporaryRoot, "events.log"), "");
    const rollback = applied.run(["--rollback", bashPath(backupDirectory)]);
    assert.equal(rollback.status, 0, `Explicit rollback must succeed: ${rollback.stderr}`);
    assert.equal(fs.readFileSync(path.join(applied.gitlabRoot, "config", "gitlab.rb"), "utf8"),
      "external_url 'https://gitlab.heciai.net'\n");
    assert.equal(fs.existsSync(path.join(applied.gitlabRoot, "compose.override.yml")), false,
      "Rollback must restore an originally absent override");
    assert.equal(fs.existsSync(path.join(applied.gitlabRoot, "config", "gitlab-proxy.rb")), false,
      "Rollback must restore an originally absent proxy include");
    assert.match(applied.events(), /systemctl stop nginx[\s\S]*docker compose[^\n]*compose\.yml up -d --force-recreate gitlab/,
      "Rollback must stop shared Nginx before restoring original GitLab ports");
    assert.deepEqual(applied.protectedSnapshot(), protectedBefore, "Rollback must not touch protected GitLab state");
  } finally {
    fs.rmSync(applied.temporaryRoot, { recursive: true, force: true });
  }

  const failed = makeHarness("failure");
  try {
    const protectedBefore = failed.protectedSnapshot();
    const result = failed.run(["--apply", "--confirm-gitlab-downtime"], { HARNESS_FAIL_CURL: "1" });
    assert.notEqual(result.status, 0, "A browser-facing failure must fail apply");
    assert.equal(fs.readFileSync(path.join(failed.gitlabRoot, "config", "gitlab.rb"), "utf8"),
      "external_url 'https://gitlab.heciai.net'\n", "Failed apply must automatically restore gitlab.rb");
    assert.equal(fs.existsSync(path.join(failed.gitlabRoot, "compose.override.yml")), false,
      "Failed apply must automatically restore original ports");
    const events = failed.events();
    const browser = events.indexOf("curl ");
    const stopNginx = events.indexOf("systemctl stop nginx", browser);
    const originalPorts = events.indexOf("compose.yml up -d --force-recreate gitlab", stopNginx);
    assert(browser !== -1 && browser < stopNginx && stopNginx < originalPorts,
      "Post-stop failure must automatically stop Nginx and recreate original GitLab ports in order");
    assert.deepEqual(failed.protectedSnapshot(), protectedBefore, "Automatic rollback must not touch protected GitLab state");
  } finally {
    fs.rmSync(failed.temporaryRoot, { recursive: true, force: true });
  }

  const rawDefense = makeHarness("raw-defense-set");
  try {
    const appliedResult = rawDefense.run(["--apply", "--confirm-gitlab-downtime"]);
    assert.equal(appliedResult.status, 0, `Raw defense fixture must start from a valid backup: ${appliedResult.error || appliedResult.stderr}`);
    const validBackup = path.join(rawDefense.gitlabRoot, "admin-backups", "20260804T120000Z", "shared-ingress");
    const outsideRoot = path.join(rawDefense.temporaryRoot, "outside-admin-backups");
    const outsideBackup = path.join(outsideRoot, "20260804T120000Z", "shared-ingress");
    fs.cpSync(validBackup, outsideBackup, { recursive: true });
    const rawRestoreMarker = "raw-defense-set-mutant-restored\n";
    replaceBackupPayload(outsideBackup, "gitlab_rb", rawRestoreMarker);
    const outsideSentinel = path.join(outsideBackup, "outside-sentinel");
    write(outsideSentinel, "outside-preserved\n");
    const liveGitlabRb = fs.readFileSync(path.join(rawDefense.gitlabRoot, "config", "gitlab.rb"), "utf8");
    const traversal = `${bashPath(rawDefense.gitlabRoot)}/admin-backups/../../../outside-admin-backups/20260804T120000Z/shared-ingress`;
    const assertRawDefenseStayedSafe = () => assert.equal(
      fs.readFileSync(path.join(rawDefense.gitlabRoot, "config", "gitlab.rb"), "utf8"),
      liveGitlabRb,
      "Raw traversal defense set must prevent restoration of the outside payload"
    );

    fs.writeFileSync(path.join(rawDefense.temporaryRoot, "events.log"), "");
    const result = rawDefense.run(["--rollback", traversal]);
    assert.notEqual(result.error?.code, "ETIMEDOUT", "Raw traversal rejection must not depend on timeout");
    assert.notEqual(result.status, 0, "Rollback must reject lexical traversal outside admin-backups");
    assert.match(result.stderr, /rollback requires an exact canonical backup directory/);
    assertRawDefenseStayedSafe();
    assert.equal(fs.readFileSync(outsideSentinel, "utf8"), "outside-preserved\n");
    assert.doesNotMatch(rawDefense.events(), /systemctl|docker compose[^\n]*stop/,
      "Rejected raw traversal must fail before restore or downtime");

    fs.writeFileSync(path.join(rawDefense.temporaryRoot, "events.log"), "");
    const rawMutant = rawDefense.runMutated((source) => {
      let mutated = replaceForMutation(source, 'BACKUP_ROOT="$GITLAB_ROOT/admin-backups"',
        `BACKUP_ROOT="${bashPath(outsideRoot)}"`, "raw mutant outside backup identity");
      mutated = replaceForMutation(mutated,
        '  [[ "$argument" != */ && "$argument" != *\'/../\'* && "$argument" != *\'/./\'* ]] || die "rollback requires an exact canonical backup directory"',
        "  : # defense-set mutation removes raw lexical rejection", "raw lexical defense");
      mutated = replaceForMutation(mutated,
        '  resolved="$(realpath -e -- "$argument")"; [[ "$argument" == "$resolved" ]] || die "rollback requires the exact canonical backup directory"',
        '  resolved="$(realpath -e -- "$argument")"', "raw exact-realpath defense");
      return mutated;
    }, ["--rollback", traversal]);
    assert.notEqual(rawMutant.error?.code, "ETIMEDOUT", "Raw defense-set mutant must complete directly");
    assert.equal(rawMutant.status, 0, `Removing the raw/canonical defense set must reach restore: ${rawMutant.stderr}`);
    assert.throws(assertRawDefenseStayedSafe,
      /Raw traversal defense set must prevent restoration of the outside payload/,
      "Removing the raw/canonical defense set must make the safety assertion fail");
    assert.equal(fs.readFileSync(path.join(rawDefense.gitlabRoot, "config", "gitlab.rb"), "utf8"), rawRestoreMarker,
      "Raw defense-set mutant must prove the valid outside payload reaches the live restore target");
    assert.equal(fs.readFileSync(outsideSentinel, "utf8"), "outside-preserved\n");
    assert.match(rawDefense.events(), /systemctl stop nginx[\s\S]*docker compose[^\n]* up -d --force-recreate gitlab/,
      "Raw defense-set mutant must prove rollback and recreation actually ran");
  } finally {
    fs.rmSync(rawDefense.temporaryRoot, { recursive: true, force: true });
  }

  const symlinkDefense = makeHarness("symlink-defense-set");
  try {
    const appliedResult = symlinkDefense.run(["--apply", "--confirm-gitlab-downtime"]);
    assert.equal(appliedResult.status, 0, `Symlink defense fixture must start from a valid backup: ${appliedResult.error || appliedResult.stderr}`);
    const validBackup = path.join(symlinkDefense.gitlabRoot, "admin-backups", "20260804T120000Z", "shared-ingress");
    const outsideRoot = path.join(symlinkDefense.temporaryRoot, "outside-symlink-admin-backups");
    const outsideBackup = path.join(outsideRoot, "20260804T140000Z", "shared-ingress");
    fs.cpSync(validBackup, outsideBackup, { recursive: true });
    const symlinkRestoreMarker = "symlink-defense-set-mutant-restored\n";
    replaceBackupPayload(outsideBackup, "gitlab_rb", symlinkRestoreMarker);
    const outsideSentinel = path.join(outsideBackup, "outside-sentinel");
    write(outsideSentinel, "outside-preserved\n");
    const internalTarget = path.join(symlinkDefense.temporaryRoot, "outside-internal-target");
    write(path.join(internalTarget, "sentinel"), "internal-target-preserved\n");
    fs.symlinkSync(internalTarget, path.join(outsideBackup, "internal-link"), process.platform === "win32" ? "junction" : "dir");
    const topLevelLink = path.join(symlinkDefense.gitlabRoot, "admin-backups", "20260804T130000Z", "shared-ingress");
    fs.mkdirSync(path.dirname(topLevelLink), { recursive: true });
    fs.symlinkSync(outsideBackup, topLevelLink, process.platform === "win32" ? "junction" : "dir");
    const liveGitlabRb = fs.readFileSync(path.join(symlinkDefense.gitlabRoot, "config", "gitlab.rb"), "utf8");
    const assertSymlinkDefenseStayedSafe = () => assert.equal(
      fs.readFileSync(path.join(symlinkDefense.gitlabRoot, "config", "gitlab.rb"), "utf8"),
      liveGitlabRb,
      "Symlink/canonical defense set must prevent restoration of the outside target payload"
    );

    fs.writeFileSync(path.join(symlinkDefense.temporaryRoot, "events.log"), "");
    const result = symlinkDefense.run(["--rollback", bashPath(topLevelLink)]);
    assert.notEqual(result.error?.code, "ETIMEDOUT", "Top-level backup symlink rejection must not depend on timeout");
    assert.notEqual(result.status, 0, "Rollback must reject a top-level symlink to an outside valid backup");
    assert.match(result.stderr, /rollback backup is not a real directory/);
    assertSymlinkDefenseStayedSafe();
    assert.equal(fs.readFileSync(outsideSentinel, "utf8"), "outside-preserved\n");
    assert.equal(fs.readFileSync(path.join(internalTarget, "sentinel"), "utf8"), "internal-target-preserved\n");
    assert.doesNotMatch(symlinkDefense.events(), /systemctl|docker compose[^\n]*stop/,
      "Rejected top-level symlink must fail before restore or downtime");

    fs.writeFileSync(path.join(symlinkDefense.temporaryRoot, "events.log"), "");
    const symlinkMutant = symlinkDefense.runMutated((source) => {
      let mutated = replaceForMutation(source, 'BACKUP_ROOT="$GITLAB_ROOT/admin-backups"',
        `BACKUP_ROOT="${bashPath(outsideRoot)}"`, "symlink mutant outside backup identity");
      mutated = replaceForMutation(mutated,
        '  [[ -d "$argument" && ! -L "$argument" ]] || die "rollback backup is not a real directory"',
        '  [[ -d "$argument" ]] || die "rollback backup is not a real directory"', "top-level symlink defense");
      mutated = replaceForMutation(mutated,
        '  resolved="$(realpath -e -- "$argument")"; [[ "$argument" == "$resolved" ]] || die "rollback requires the exact canonical backup directory"',
        '  resolved="$(realpath -e -- "$argument")"', "symlink exact-realpath defense");
      mutated = replaceForMutation(mutated,
        '  [[ "$directory" == "$(realpath -e -- "$directory")" && ! -L "$directory" ]] || return 1',
        '  [[ -d "$directory" ]] || return 1', "backup identity canonical/symlink defense");
      mutated = replaceForMutation(mutated,
        '  [[ -z "$(find "$directory" -type l -print -quit)" ]] || return 1',
        '  : # defense-set mutation removes internal symlink rejection', "internal symlink defense");
      return mutated;
    }, ["--rollback", bashPath(topLevelLink)]);
    assert.notEqual(symlinkMutant.error?.code, "ETIMEDOUT", "Symlink defense-set mutant must complete directly");
    assert.equal(symlinkMutant.status, 0, `Removing the symlink/canonical defense set must reach restore: ${symlinkMutant.stderr}`);
    assert.throws(assertSymlinkDefenseStayedSafe,
      /Symlink\/canonical defense set must prevent restoration of the outside target payload/,
      "Removing the symlink/canonical defense set must make the safety assertion fail");
    assert.equal(fs.readFileSync(path.join(symlinkDefense.gitlabRoot, "config", "gitlab.rb"), "utf8"), symlinkRestoreMarker,
      "Symlink defense-set mutant must prove the valid outside payload reaches the live restore target");
    assert.equal(fs.readFileSync(outsideSentinel, "utf8"), "outside-preserved\n");
    assert.match(symlinkDefense.events(), /systemctl stop nginx[\s\S]*docker compose[^\n]* up -d --force-recreate gitlab/,
      "Symlink defense-set mutant must prove rollback and recreation actually ran");
  } finally {
    fs.rmSync(symlinkDefense.temporaryRoot, { recursive: true, force: true });
  }

  for (const [name, harness, args, message] of [
    ["nonroot", makeHarness("nonroot", { nonroot: true }), ["--preflight"], "Non-root execution must fail"],
    ["active", makeHarness("active", { active: true }), ["--preflight"], "Preflight must refuse active Nginx"],
    ["lock", makeHarness("lock", { lockBusy: true }), ["--preflight"], "Lock contention must fail nonblockingly"]
  ]) {
    try {
      const result = harness.run(args);
      assert.notEqual(result.status, 0, message);
      if (name === "nonroot") {
        assert.notEqual(result.error?.code, "ETIMEDOUT", "Non-root rejection must not depend on timeout");
        assert.match(result.stderr, /switch-shared-ingress\.sh must run as root/);
        assert.equal(harness.events(), "", "Non-root rejection must precede all external probes and writes");
      }
      if (name === "lock") {
        assert.notEqual(result.error?.code, "ETIMEDOUT", "Lock contention must fail directly, not by timeout");
        assert.match(result.stderr, /another shared-ingress operation is active/);
        assert.equal(harness.events(), "", "Lock contention must fail before preflight and writes");
      }
      if (name === "active") assert.doesNotMatch(harness.events(), /systemctl stop nginx/, "Active-Nginx refusal must not stop it");
    } finally {
      fs.rmSync(harness.temporaryRoot, { recursive: true, force: true });
    }
  }

  for (const failureMode of ["explicit", "automatic"]) {
    const original = makeHarness(`present-${failureMode}`, { presentOverride: true, defaultLink: true });
    try {
      const originalOverride = fs.readFileSync(path.join(original.gitlabRoot, "compose.override.yml"), "utf8");
      const originalDefaultTarget = harnessLinkTarget(path.join(original.nginxRoot, "sites-enabled", "default"));
      const backup = path.join(original.gitlabRoot, "admin-backups", "20260804T120000Z", "shared-ingress");
      let result;
      if (failureMode === "explicit") {
        const appliedResult = original.run(["--apply", "--confirm-gitlab-downtime"]);
        assert.equal(appliedResult.status, 0, `Present-override setup must apply: ${appliedResult.error || appliedResult.stderr}\n${original.events()}`);
        assert.match(original.events(), /docker compose[^\n]*compose\.yml -f [^\n]*files\/compose_override stop gitlab/,
          "Apply must stop GitLab with the backed-up original override bytes");
        fs.writeFileSync(path.join(original.temporaryRoot, "events.log"), "");
        result = original.run(["--rollback", bashPath(backup)]);
      } else {
        result = original.run(["--apply", "--confirm-gitlab-downtime"], { HARNESS_FAIL_CURL: "1" });
      }
      if (failureMode === "explicit") assert.equal(result.status, 0, `Present-override rollback must succeed: ${result.stderr}`);
      else assert.notEqual(result.status, 0, "Automatic failure must remain nonzero");
      assert.equal(fs.readFileSync(path.join(original.gitlabRoot, "compose.override.yml"), "utf8"), originalOverride,
        `${failureMode} rollback must restore the original override bytes`);
      let rollbackEvents = original.events();
      if (failureMode === "automatic") {
        const publicFailure = rollbackEvents.indexOf("curl ");
        const rollbackMarker = rollbackEvents.indexOf("systemctl stop nginx", publicFailure);
        assert(publicFailure !== -1 && rollbackMarker > publicFailure,
          "Automatic rollback assertions must start after the failed public probe");
        rollbackEvents = rollbackEvents.slice(rollbackMarker);
      }
      assert.match(rollbackEvents, /docker compose[^\n]*compose\.yml -f [^\n]*compose\.override\.yml up -d --force-recreate gitlab/,
        `${failureMode} rollback must recreate with the original present override`);
      assert.equal(fs.existsSync(path.join(original.nginxRoot, "sites-enabled", "default")), true,
        "Rollback must restore the recorded Ubuntu default link");
      assert.equal(harnessLinkTarget(path.join(original.nginxRoot, "sites-enabled", "default")), originalDefaultTarget,
        "Rollback must restore the exact Ubuntu default link target");
    } finally {
      fs.rmSync(original.temporaryRoot, { recursive: true, force: true });
    }
  }

  const tamper = makeHarness("tamper");
  try {
    assert.equal(tamper.run(["--apply", "--confirm-gitlab-downtime"]).status, 0);
    const backup = path.join(tamper.gitlabRoot, "admin-backups", "20260804T120000Z", "shared-ingress");
    fs.appendFileSync(path.join(backup, "files", "gitlab_rb"), "tampered\n");
    const result = tamper.run(["--rollback", bashPath(backup)]);
    assert.notEqual(result.status, 0, "Payload checksum tamper must fail");
    assert.doesNotMatch(tamper.events(), /systemctl stop nginx/, "Tamper must fail before downtime");
  } finally {
    fs.rmSync(tamper.temporaryRoot, { recursive: true, force: true });
  }

  const malformed = makeHarness("manifest-state");
  try {
    assert.equal(malformed.run(["--apply", "--confirm-gitlab-downtime"]).status, 0);
    const backup = path.join(malformed.gitlabRoot, "admin-backups", "20260804T120000Z", "shared-ingress");
    const manifest = path.join(backup, "manifest");
    fs.writeFileSync(manifest, fs.readFileSync(manifest, "utf8")
      .replace(/^gitlab_rb\trequired-regular\tpresent\t.*$/m, "gitlab_rb\trequired-regular\tabsent\t-\t-\t-\t-"));
    const result = malformed.run(["--rollback", bashPath(backup)]);
    assert.notEqual(result.status, 0, "Required gitlab.rb cannot be absent in manifest");
    assert.doesNotMatch(malformed.events(), /systemctl stop nginx/, "Malformed manifest must fail before downtime");
  } finally {
    fs.rmSync(malformed.temporaryRoot, { recursive: true, force: true });
  }

  const exactInclude = makeHarness("exact-include", {
    gitlabRb: "external_url 'https://gitlab.heciai.net'\nfrom_file \"/etc/gitlab/gitlab-proxy.rb\"\n"
  });
  try {
    const expected = fs.readFileSync(path.join(exactInclude.gitlabRoot, "config", "gitlab.rb"), "utf8");
    const result = exactInclude.run(["--apply", "--confirm-gitlab-downtime"]);
    assert.equal(result.status, 0, `An exact active proxy include must be idempotent: ${result.error || result.stderr}\n${exactInclude.events()}`);
    assert.equal(fs.readFileSync(path.join(exactInclude.gitlabRoot, "config", "gitlab.rb"), "utf8"), expected,
      "An exact include must not be duplicated or reformatted");
  } finally {
    fs.rmSync(exactInclude.temporaryRoot, { recursive: true, force: true });
  }

  const noNewline = makeHarness("no-newline", { gitlabRb: "external_url 'https://gitlab.heciai.net'" });
  try {
    const result = noNewline.run(["--apply", "--confirm-gitlab-downtime"]);
    assert.equal(result.status, 0, `A missing final newline must be normalized atomically: ${result.error || result.stderr}\n${noNewline.events()}`);
    assert.equal(fs.readFileSync(path.join(noNewline.gitlabRoot, "config", "gitlab.rb"), "utf8"),
      "external_url 'https://gitlab.heciai.net'\nfrom_file \"/etc/gitlab/gitlab-proxy.rb\"\n");
  } finally {
    fs.rmSync(noNewline.temporaryRoot, { recursive: true, force: true });
  }

  const conflict = makeHarness("include-conflict", {
    gitlabRb: "external_url 'https://gitlab.heciai.net'\nfrom_file(\"/etc/gitlab/unreviewed.rb\")\n"
  });
  try {
    const result = conflict.run(["--preflight"]);
    assert.notEqual(result.status, 0, "A conflicting active from_file target must fail preflight");
    assert.equal(fs.existsSync(path.join(conflict.gitlabRoot, "admin-backups")), false,
      "An include conflict must fail before backup or downtime");
  } finally {
    fs.rmSync(conflict.temporaryRoot, { recursive: true, force: true });
  }

  const sourceRace = makeHarness("source-race", { mutateAfterStatus: true });
  try {
    const approvedOverride = read("deploy/gitlab/compose.override.yml");
    const result = sourceRace.run(["--apply", "--confirm-gitlab-downtime"]);
    assert.equal(result.status, 0, `Staging must use approved Git object bytes despite a checkout race: ${result.error || result.stderr}\n${sourceRace.events()}`);
    assert.equal(fs.readFileSync(path.join(sourceRace.gitlabRoot, "compose.override.yml"), "utf8"), approvedOverride,
      "Mutable checkout bytes must never become the root-installed Compose override");
  } finally {
    fs.rmSync(sourceRace.temporaryRoot, { recursive: true, force: true });
  }

  const corruptInstall = makeHarness("corrupt-install", { corruptInstalledCompose: true });
  try {
    const result = corruptInstall.run(["--apply", "--confirm-gitlab-downtime"]);
    assert.notEqual(result.status, 0, "Installed bytes differing from root-only staging must fail apply");
    assert.doesNotMatch(corruptInstall.events(), /docker compose[^\n]* stop gitlab/,
      "Installed-byte revalidation must fail before GitLab downtime");
  } finally {
    fs.rmSync(corruptInstall.temporaryRoot, { recursive: true, force: true });
  }

  const trailing = makeHarness("trailing");
  try {
    assert.equal(trailing.run(["--apply", "--confirm-gitlab-downtime"]).status, 0);
    const backup = path.join(trailing.gitlabRoot, "admin-backups", "20260804T120000Z", "shared-ingress");
    fs.writeFileSync(path.join(trailing.temporaryRoot, "events.log"), "");
    const result = trailing.run(["--rollback", `${bashPath(backup)}/`]);
    assert.notEqual(result.status, 0, "Rollback must reject the canonical directory with a trailing slash");
    assert.doesNotMatch(trailing.events(), /systemctl stop nginx/, "Trailing-slash rejection must precede downtime");
  } finally {
    fs.rmSync(trailing.temporaryRoot, { recursive: true, force: true });
  }

  const internalLink = makeHarness("internal-link");
  try {
    assert.equal(internalLink.run(["--apply", "--confirm-gitlab-downtime"]).status, 0);
    const backup = path.join(internalLink.gitlabRoot, "admin-backups", "20260804T120000Z", "shared-ingress");
    const files = path.join(backup, "files");
    const outsideFiles = path.join(internalLink.temporaryRoot, "outside-files");
    fs.renameSync(files, outsideFiles);
    fs.symlinkSync(outsideFiles, files, process.platform === "win32" ? "junction" : "dir");
    fs.writeFileSync(path.join(internalLink.temporaryRoot, "events.log"), "");
    const result = internalLink.run(["--rollback", bashPath(backup)]);
    assert.notEqual(result.status, 0, "Rollback must reject an internal backup symlink");
    assert.doesNotMatch(internalLink.events(), /systemctl stop nginx/, "Internal symlink rejection must precede downtime");
  } finally {
    fs.rmSync(internalLink.temporaryRoot, { recursive: true, force: true });
  }

  const permissions = makeHarness("permissions");
  try {
    assert.equal(permissions.run(["--apply", "--confirm-gitlab-downtime"]).status, 0);
    const backup = path.join(permissions.gitlabRoot, "admin-backups", "20260804T120000Z", "shared-ingress");
    fs.writeFileSync(path.join(permissions.temporaryRoot, "events.log"), "");
    const result = permissions.run(["--rollback", bashPath(backup)], {
      HARNESS_UNTRUSTED_PATH: bashPath(path.join(backup, "files"))
    });
    assert.notEqual(result.status, 0, "Rollback must reject a non-root-writable backup payload ancestor");
    assert.doesNotMatch(permissions.events(), /systemctl stop nginx/, "Backup permission rejection must precede downtime");
  } finally {
    fs.rmSync(permissions.temporaryRoot, { recursive: true, force: true });
  }

  const destination = makeHarness("destination");
  try {
    assert.equal(destination.run(["--apply", "--confirm-gitlab-downtime"]).status, 0);
    const backup = path.join(destination.gitlabRoot, "admin-backups", "20260804T120000Z", "shared-ingress");
    fs.writeFileSync(path.join(destination.temporaryRoot, "events.log"), "");
    const result = destination.run(["--rollback", bashPath(backup)], {
      HARNESS_UNTRUSTED_PATH: bashPath(path.join(destination.gitlabRoot, "config"))
    });
    assert.notEqual(result.status, 0, "Rollback must reject an untrusted fixed restore destination ancestor");
    assert.doesNotMatch(destination.events(), /systemctl stop nginx/, "Destination ancestry rejection must precede downtime");
  } finally {
    fs.rmSync(destination.temporaryRoot, { recursive: true, force: true });
  }

  const existingBootstrap = makeHarness("existing-bootstrap", { existingBootstrap: true });
  try {
    const previousCertificate = fs.readFileSync(path.join(existingBootstrap.nginxRoot, "bootstrap-tls", "gitlab.heciai.net", "fullchain.pem"), "utf8");
    const previousKey = fs.readFileSync(path.join(existingBootstrap.nginxRoot, "bootstrap-tls", "gitlab.heciai.net", "privkey.pem"), "utf8");
    const appliedResult = existingBootstrap.run(["--apply", "--confirm-gitlab-downtime"]);
    assert.equal(appliedResult.status, 0, `Apply must accept a trusted existing bootstrap directory: ${appliedResult.error || appliedResult.stderr}\n${existingBootstrap.events()}`);
    const backup = path.join(existingBootstrap.gitlabRoot, "admin-backups", "20260804T120000Z", "shared-ingress");
    assert.equal(existingBootstrap.run(["--rollback", bashPath(backup)]).status, 0);
    assert.equal(fs.readFileSync(path.join(existingBootstrap.nginxRoot, "bootstrap-tls", "gitlab.heciai.net", "fullchain.pem"), "utf8"), previousCertificate);
    assert.equal(fs.readFileSync(path.join(existingBootstrap.nginxRoot, "bootstrap-tls", "gitlab.heciai.net", "privkey.pem"), "utf8"), previousKey);
  } finally {
    fs.rmSync(existingBootstrap.temporaryRoot, { recursive: true, force: true });
  }

  const unhealthy = makeHarness("unhealthy", { neverHealthy: true });
  try {
    const result = unhealthy.run(["--apply", "--confirm-gitlab-downtime"]);
    assert.notEqual(result.status, 0, "A GitLab health timeout must fail apply");
    assert.match(result.stderr, /last GitLab health status: starting/,
      "Health timeout diagnostics must report the final observed state");
  } finally {
    fs.rmSync(unhealthy.temporaryRoot, { recursive: true, force: true });
  }
}

verifyRuntime();
console.log(JSON.stringify({ ok: true, checks: 64 }, null, 2));
