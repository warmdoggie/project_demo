const assert = require("assert/strict");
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
const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value);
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
  /docker inspect gitlab --format '\{\{\.State\.Health\.Status\}\}' \| grep -qx healthy/,
  /docker compose[^\n]*config --quiet/,
  /openssl x509/,
  /openssl pkey/,
  /nginx -t/,
  /127\.0\.0\.1:8181/
]) assert.match(switchScript, contract);
assert.doesNotMatch(switchScript, /rm\s+-rf|gitlab-backup\s+restore/);
assert.doesNotMatch(switchScript, /\/srv\/gitlab\/(?:data|logs)|repositories|gitlab[_ -]?backup|postgres|database/i);

function makeHarness(name) {
  const temporaryRoot = fs.mkdtempSync(path.join(root, `.frame-cohost-${name}-`));
  const gitlabRoot = path.join(temporaryRoot, "srv", "gitlab");
  const frameRoot = path.join(temporaryRoot, "srv", "frame", "app");
  const nginxRoot = path.join(temporaryRoot, "etc", "nginx");
  const lockFile = path.join(temporaryRoot, "run", "lock", "switch.lock");
  const logFile = path.join(temporaryRoot, "events.log");
  const healthFile = path.join(temporaryRoot, "health");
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
  write(path.join(gitlabRoot, "config", "gitlab.rb"), "external_url 'https://gitlab.heciai.net'\n");
  write(path.join(gitlabRoot, "config", "ssl", "gitlab.heciai.net.crt"), "certificate-material\n");
  write(path.join(gitlabRoot, "config", "ssl", "gitlab.heciai.net.key"), "private-key-material\n");
  for (const [protectedName, value] of [
    ["data/sentinel", "data-preserved\n"],
    ["logs/sentinel", "logs-preserved\n"],
    ["repositories/sentinel", "repositories-preserved\n"]
  ]) write(path.join(gitlabRoot, protectedName), value);
  write(healthFile, "healthy\n");

  const assignment = (name, value) => new RegExp(`^${name}=.*$`, "m");
  const rewritten = switchScript
    .replace(assignment("GITLAB_ROOT"), `GITLAB_ROOT="${bashPath(gitlabRoot)}"`)
    .replace(assignment("FRAME_ROOT"), `FRAME_ROOT="${bashPath(frameRoot)}"`)
    .replace(assignment("NGINX_ROOT"), `NGINX_ROOT="${bashPath(nginxRoot)}"`)
    .replace(assignment("LOCK_FILE"), `LOCK_FILE="${bashPath(lockFile)}"`)
    .replace(assignment("HEALTH_ATTEMPTS"), "HEALTH_ATTEMPTS=2")
    .replace(assignment("HEALTH_DELAY_SECONDS"), "HEALTH_DELAY_SECONDS=0");

  const mocks = `
HARNESS_LOG='${bashPath(logFile)}'
HARNESS_HEALTH='${bashPath(healthFile)}'
HARNESS_PROJECT='${bashPath(root)}'
id() { [[ "\${1:-}" == "-u" ]] && printf '0\\n'; }
test() { return 0; }
date() { printf '20260804T120000Z\\n'; }
flock() { printf 'flock %s\\n' "$*" >> "$HARNESS_LOG"; return 0; }
sleep() { :; }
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
}
docker() {
  printf 'docker %s\\n' "$*" >> "$HARNESS_LOG"
  if [[ "\${1:-}" == "inspect" ]]; then cat "$HARNESS_HEALTH"; return 0; fi
  if [[ "\${1:-}" == "compose" && " $* " == *" stop gitlab "* ]]; then printf 'stopped\\n' > "$HARNESS_HEALTH"; return 0; fi
  if [[ "\${1:-}" == "compose" && " $* " == *" up -d --force-recreate gitlab "* ]]; then
    if [[ "\${HARNESS_FAIL_RECREATE:-}" == "1" && " $* " == *" compose.override.yml "* ]]; then return 1; fi
    printf 'healthy\\n' > "$HARNESS_HEALTH"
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
systemctl() { printf 'systemctl %s\\n' "$*" >> "$HARNESS_LOG"; return 0; }
curl() {
  printf 'curl %s\\n' "$*" >> "$HARNESS_LOG"
  [[ "\${HARNESS_FAIL_CURL:-}" != "1" ]]
}
`;

  const run = (args, environment = {}) => spawnSync(bashCommand(), ["-s", "--", ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ...environment },
    timeout: 5000,
    input: `${mocks}\n${rewritten}\n`
  });
  const events = () => fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8") : "";
  const protectedSnapshot = () => snapshot(gitlabRoot).filter(([entry]) => /^(?:data|logs|repositories)\//.test(entry));
  return { temporaryRoot, gitlabRoot, frameRoot, nginxRoot, run, events, protectedSnapshot };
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

  const applied = makeHarness("apply");
  try {
    const protectedBefore = applied.protectedSnapshot();
    const result = applied.run(["--apply", "--confirm-gitlab-downtime"]);
    assert.equal(result.status, 0, `Confirmed apply must succeed: ${result.stderr}`);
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

  const containment = makeHarness("containment");
  try {
    const outside = path.join(containment.temporaryRoot, "outside", "20260804T120000Z", "shared-ingress");
    fs.mkdirSync(outside, { recursive: true });
    write(path.join(outside, "sentinel"), "outside-preserved\n");
    const traversal = path.join(containment.gitlabRoot, "admin-backups", "..", "..", "..", "outside", "20260804T120000Z", "shared-ingress");
    const result = containment.run(["--rollback", bashPath(traversal)]);
    assert.notEqual(result.status, 0, "Rollback must reject lexical traversal outside admin-backups");
    assert.equal(fs.readFileSync(path.join(outside, "sentinel"), "utf8"), "outside-preserved\n");
    assert.doesNotMatch(containment.events(), /systemctl|docker compose[^\n]*stop/,
      "Rejected rollback paths must fail before downtime");

    const linkParent = path.join(containment.gitlabRoot, "admin-backups", "20260804T120000Z");
    fs.mkdirSync(linkParent, { recursive: true });
    const link = path.join(linkParent, "shared-ingress");
    fs.symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
    const linked = containment.run(["--rollback", bashPath(link)]);
    assert.notEqual(linked.status, 0, "Rollback must reject a symlinked backup directory");
    assert.equal(fs.readFileSync(path.join(outside, "sentinel"), "utf8"), "outside-preserved\n");
  } finally {
    fs.rmSync(containment.temporaryRoot, { recursive: true, force: true });
  }
}

verifyRuntime();
console.log(JSON.stringify({ ok: true, checks: 31 }, null, 2));
