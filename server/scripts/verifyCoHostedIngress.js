const assert = require("assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const root = path.resolve(process.env.FRAME_COHOST_PROJECT_ROOT || path.join(__dirname, "..", ".."));
const fixtureParent = path.resolve(process.env.FRAME_COHOST_FIXTURE_ROOT || root);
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
const runGit = (repository, args, options = {}) => {
  const result = spawnSync("git", args, { cwd: repository, encoding: "utf8", ...options });
  assert.equal(result.status, 0, `Git fixture command failed: git ${args.join(" ")}\n${result.stderr}`);
  return result.stdout.trim();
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

const defaultReject = read("deploy/nginx/shared-ingress-default-reject.conf");
assert.match(defaultReject, /listen 80 default_server;/);
assert.match(defaultReject, /return 444;/);
assert.match(defaultReject, /listen 443 ssl http2 default_server;/);
assert.match(defaultReject, /ssl_reject_handshake on;/);
assert.doesNotMatch(defaultReject, /proxy_pass|server_name (?:gitlab|frame)\.heciai\.net/);

const sharedTls = read("deploy/nginx/shared-tls.conf");
assert.match(sharedTls, /ssl_protocols TLSv1\.2 TLSv1\.3;/);
assert.match(sharedTls, /ssl_session_tickets off;/);
assert.doesNotMatch(sharedTls, /ssl_dhparam|options-ssl-nginx|ssl-dhparams\.pem/);
const certbotHook = read("deploy/scripts/certbot-deploy-hook.sh");
assert.match(certbotHook, /NGINX_BIN="\/usr\/sbin\/nginx"[\s\S]*"\$NGINX_BIN" -t/);
assert.match(certbotHook, /SYSTEMCTL_BIN="\/usr\/bin\/systemctl"[\s\S]*"\$SYSTEMCTL_BIN" reload nginx/);

for (const file of ["deploy/nginx/gitlab.heciai.net.conf", "deploy/nginx/frame.heciai.net.conf"]) {
  const finalSite = read(file);
  assert.match(finalSite, /include \/etc\/nginx\/snippets\/frame-shared-tls\.conf;/);
  assert.doesNotMatch(finalSite, /options-ssl-nginx|ssl-dhparams\.pem|ssl_dhparam/);
}

const switchScript = read("deploy/scripts/switch-shared-ingress.sh");
for (const contract of [
  /--preflight/,
  /--apply/,
  /--confirm-gitlab-downtime/,
  /--rollback/,
  /--finalize/,
  /SHARED_INGRESS_CANDIDATE_SHA/,
  /docker inspect gitlab --format '\{\{\.State\.Health\.Status\}\}' \| grep -qx healthy/,
  /openssl x509/,
  /openssl pkey/,
  /nginx -t/,
  /127\.0\.0\.1:8181/
]) assert.match(switchScript, contract);
assert.match(switchScript,
  /gitlab_compose\(\)\s*\{\s*docker compose --project-directory "\$COMPOSE_PROJECT_DIRECTORY" --project-name "\$COMPOSE_PROJECT_NAME" "\$@"\s*\}/,
  "Frozen Compose operations must retain the original project directory and name");
assert.match(switchScript, /gitlab_compose[^\n]*config --quiet/);
assert.doesNotMatch(switchScript, /docker compose(?! version)[^\n]*(?:config|stop|up)\b/,
  "Frozen operational Compose calls must not bypass the project-identity helper");
assert.match(switchScript, /certbot renew --dry-run --run-deploy-hooks/,
  "Finalization must integrate the deploy-hook renewal proof before success");
assert.doesNotMatch(switchScript, /rm\s+-rf|gitlab-backup\s+restore/);
assert.doesNotMatch(switchScript, /\/srv\/gitlab\/(?:data|logs)|repositories|gitlab[_ -]?backup|postgres|database/i);
assert.match(switchScript, /HEALTH_ATTEMPTS=90/);
assert.match(switchScript, /HEALTH_DELAY_SECONDS=5/);

const cohostRunbook = read("docs/operations/frame-gitlab-cohost-runbook.md");
const cohostRunbookZh = read("docs/operations/frame-gitlab-cohost-runbook.zh-CN.md");
const cohostPlan = read("docs/superpowers/plans/2026-08-04-gitlab-frame-single-ecs-coexistence.md");
const fencedBlocks = (source) => [...source.matchAll(/```[^\r\n]*(?:\r\n|\n)[\s\S]*?```/g)]
  .map((match) => match[0]);
const englishBlocks = fencedBlocks(cohostRunbook);
const chineseBlocks = fencedBlocks(cohostRunbookZh);
assert.equal(englishBlocks.length, 8, "Cohost runbook must retain eight executable shell blocks");
assert.deepEqual(chineseBlocks, englishBlocks, "Every English and Chinese cohost fenced block must remain byte-identical");
for (const source of [cohostRunbook, cohostRunbookZh]) {
  assert.match(source, /frame-operations install "\$SHARED_INGRESS_CANDIDATE_SHA"/);
  assert.match(source, /frame-operations release[\s\\\n]+--prepare-first "\$FIRST_RELEASE_SHA"/);
  assert.match(source, /--preserve-env=SHARED_INGRESS_CANDIDATE_SHA[\s\S]*frame-operations switch[\s\\\n]+--finalize "\$INGRESS_BACKUP_DIRECTORY"/);
  assert.equal(fencedBlocks(source).some((block) => /certbot renew --dry-run --run-deploy-hooks/.test(block)), false,
    "The cohost runbook must not repeat the renewal gate as a separate executable command");
  assert.doesNotMatch(source, /(?:sudo\s+)?\/usr\/bin\/bash\s+(?:\/srv\/frame\/app\/)?deploy\/scripts|sudo install[^\n]*[\s\S]{0,200}\/srv\/frame\/app\/deploy\/nginx/,
    "Cohost root commands must not execute or install mutable checkout bytes");
  assert.doesNotMatch(source, /^cd \/srv\/frame\/app\s*$/m,
    "Cohost commands must not require operator access to the deploy-owned checkout");
}
const cohostPlanBootstrap = fencedBlocks(cohostPlan)
  .find((block) => block.includes("CANDIDATE_SHA") && block.includes("FRAME_SHARED_INGRESS=true")) || "";
assert.match(cohostPlanBootstrap, /\/usr\/local\/sbin\/frame-operations install "\$CANDIDATE_SHA"/,
  "The cohost plan bootstrap bridge must install the approved root-owned snapshot through the launcher");
assert.match(cohostPlanBootstrap, /FRAME_SHARED_INGRESS=true[\s\\\n]+\/usr\/local\/sbin\/frame-operations bootstrap "\$CANDIDATE_SHA"/,
  "The cohost plan strict root shell must dispatch bootstrap through the root-owned launcher with the approved SHA");
assert.doesNotMatch(cohostPlanBootstrap, /\/usr\/bin\/bash \/srv\/frame\/app\/deploy\/scripts\/bootstrap-ubuntu\.sh/,
  "The cohost plan must never execute checkout bootstrap bytes directly as root");
const cohostPlanBootstrapFailures = [];
if (!/git --no-replace-objects -C \/srv\/frame\/app cat-file blob "\$CANDIDATE_SHA:deploy\/scripts\/frame-operations\.sh" > "\$launcher_temp"/.test(cohostPlanBootstrap)
    || /(?:install|cmp)[^\n]*\/srv\/frame\/app\/deploy\/scripts\/frame-operations\.sh/.test(cohostPlanBootstrap)) {
  cohostPlanBootstrapFailures.push("launcher bytes must come directly from the approved exact Git object, never the checkout path");
}
if (!/deploy_head="\$\(sudo -u frame-deploy -- git -c safe\.directory=\/srv\/frame\/app --no-replace-objects -C \/srv\/frame\/app rev-parse "HEAD\^\{commit\}"\)"/.test(cohostPlanBootstrap)
    || !/deploy_dirty="\$\(sudo -u frame-deploy -- git -c safe\.directory=\/srv\/frame\/app --no-replace-objects -C \/srv\/frame\/app --no-optional-locks status --porcelain --untracked-files=normal\)"/.test(cohostPlanBootstrap)
    || /git config[^\n]*(?:--global|--system)[^\n]*safe\.directory/.test(cohostPlanBootstrap)) {
  cohostPlanBootstrapFailures.push("root-owned checkout probes must use a command-scoped safe.directory override under frame-deploy");
}
assert.deepEqual(cohostPlanBootstrapFailures, [], `Cohost plan bootstrap trust boundary failed:\n${cohostPlanBootstrapFailures.join("\n")}`);

function makeHarness(name, options = {}) {
  fs.mkdirSync(fixtureParent, { recursive: true });
  const temporaryRoot = fs.mkdtempSync(path.join(fixtureParent, `.frame-cohost-${name}-`));
  const gitlabRoot = path.join(temporaryRoot, "srv", "gitlab");
  const frameRoot = path.join(temporaryRoot, "srv", "frame", "app");
  const nginxRoot = path.join(temporaryRoot, "etc", "nginx");
  const letsencryptRoot = path.join(temporaryRoot, "etc", "letsencrypt");
  const lockFile = path.join(temporaryRoot, "run", "lock", "switch.lock");
  const logFile = path.join(temporaryRoot, "events.log");
  const healthFile = path.join(temporaryRoot, "health");
  const postManifestState = path.join(temporaryRoot, "post-manifest-destination-mutated");
  const writeGitlabMarker = path.join(temporaryRoot, "write-gitlab-active");
  const frozenMutationMarker = path.join(temporaryRoot, "frozen-inputs-mutated");
  const includeCountFile = path.join(temporaryRoot, "run", "include-count-invocations");
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  fs.mkdirSync(path.join(gitlabRoot, "config", "ssl"), { recursive: true });
  fs.mkdirSync(path.join(nginxRoot, "sites-available"), { recursive: true });
  fs.mkdirSync(path.join(nginxRoot, "sites-enabled"), { recursive: true });
  fs.mkdirSync(path.join(nginxRoot, "snippets"), { recursive: true });
  fs.mkdirSync(path.join(letsencryptRoot, "renewal-hooks", "deploy"), { recursive: true });
  for (const domain of ["gitlab.heciai.net", "frame.heciai.net"]) {
    write(path.join(letsencryptRoot, "archive", domain, "cert1.pem"), `${domain}-leaf-certificate\n`);
    write(path.join(letsencryptRoot, "archive", domain, "chain1.pem"), `${domain}-certificate-chain\n`);
    write(path.join(letsencryptRoot, "archive", domain, "fullchain1.pem"), `${domain}-certificate\n`);
    write(path.join(letsencryptRoot, "archive", domain, "privkey1.pem"), `${domain}-private-key\n`);
    write(path.join(letsencryptRoot, "live", domain, "cert.pem"), `../../archive/${domain}/cert1.pem\n`);
    write(path.join(letsencryptRoot, "live", domain, "chain.pem"), `../../archive/${domain}/chain1.pem\n`);
    write(path.join(letsencryptRoot, "live", domain, "fullchain.pem"), `../../archive/${domain}/fullchain1.pem\n`);
    write(path.join(letsencryptRoot, "live", domain, "privkey.pem"), `../../archive/${domain}/privkey1.pem\n`);
    write(path.join(letsencryptRoot, "renewal", `${domain}.conf`), [
      `archive_dir = ${bashPath(path.join(letsencryptRoot, "archive", domain))}`,
      `cert = ${bashPath(path.join(letsencryptRoot, "live", domain, "cert.pem"))}`,
      `privkey = ${bashPath(path.join(letsencryptRoot, "live", domain, "privkey.pem"))}`,
      `chain = ${bashPath(path.join(letsencryptRoot, "live", domain, "chain.pem"))}`,
      `fullchain = ${bashPath(path.join(letsencryptRoot, "live", domain, "fullchain.pem"))}`,
      "",
      "[renewalparams]",
      "authenticator = webroot",
      "webroot_path = /var/www/certbot,",
      "installer = None",
      ""
    ].join("\n"));
  }
  for (const relative of [
    "deploy/gitlab/compose.override.yml",
    "deploy/gitlab/gitlab-proxy.rb",
    "deploy/nginx/gitlab.heciai.net.bootstrap.conf",
    "deploy/nginx/frame.heciai.net.bootstrap.conf",
    "deploy/nginx/gitlab.heciai.net.conf",
    "deploy/nginx/frame.heciai.net.conf",
    "deploy/nginx/shared-ingress-default-reject.conf",
    "deploy/nginx/shared-tls.conf",
    "deploy/scripts/certbot-deploy-hook.sh"
  ]) write(path.join(frameRoot, relative), read(relative));
  write(path.join(gitlabRoot, "compose.yml"), options.relativeBind
    ? "services:\n  gitlab:\n    image: gitlab/gitlab-ce\n    volumes:\n      - ./relative-data:/var/opt/gitlab\n"
    : "services:\n  gitlab:\n    image: gitlab/gitlab-ce\n");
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

  let candidateSha = "0123456789abcdef0123456789abcdef01234567";
  let indexBefore;
  if (options.realGit) {
    runGit(frameRoot, ["init", "--quiet"]);
    runGit(frameRoot, ["config", "user.name", "Frame Cohost Test"]);
    runGit(frameRoot, ["config", "user.email", "frame-cohost@example.invalid"]);
    runGit(frameRoot, ["add", "."]);
    runGit(frameRoot, ["commit", "--quiet", "-m", "approved ingress"]);
    candidateSha = runGit(frameRoot, ["rev-parse", "HEAD"]);
    const approvedBlob = runGit(frameRoot, ["rev-parse", `${candidateSha}:deploy/gitlab/compose.override.yml`]);
    const replacementBlob = runGit(frameRoot, ["hash-object", "-w", "--stdin"], {
      input: "services:\n  gitlab:\n    privileged: true\n"
    });
    runGit(frameRoot, ["replace", approvedBlob, replacementBlob]);
    const tracked = path.join(frameRoot, "deploy", "gitlab", "gitlab-proxy.rb");
    const future = new Date(Date.now() + 120000);
    fs.utimesSync(tracked, future, future);
    const index = path.join(frameRoot, ".git", "index");
    const stat = fs.statSync(index, { bigint: true });
    indexBefore = { bytes: fs.readFileSync(index), mtimeNs: stat.mtimeNs };
  }

  const assignment = (name, value) => new RegExp(`^${name}=.*$`, "m");
  let rewritten = switchScript
    .replace(assignment("GITLAB_ROOT"), `GITLAB_ROOT="${bashPath(gitlabRoot)}"`)
    .replace(assignment("FRAME_ROOT"), `FRAME_ROOT="${bashPath(frameRoot)}"`)
    .replace(assignment("NGINX_ROOT"), `NGINX_ROOT="${bashPath(nginxRoot)}"`)
    .replace(assignment("LETSENCRYPT_ROOT"), `LETSENCRYPT_ROOT="${bashPath(letsencryptRoot)}"`)
    .replace(assignment("LOCK_FILE"), `LOCK_FILE="${bashPath(lockFile)}"`)
    .replace(assignment("LOCK_DIRECTORY"), `LOCK_DIRECTORY="${bashPath(lockFile)}.d"`)
    .replace(assignment("PREFLIGHT_TEMPLATE"), `PREFLIGHT_TEMPLATE="${bashPath(path.join(temporaryRoot, "run", "preflight.XXXXXX"))}"`)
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
  if (options.mutateFrozenInputs) {
    const applySequence = "create_backup; validate_restore_destinations \"$BACKUP_DIRECTORY\" || die \"managed destination ancestry changed before apply\"; install_shared_ingress";
    assert(rewritten.includes(applySequence), "Harness frozen-input hook must match the production apply sequence");
    rewritten = rewritten.replace(applySequence,
      "create_backup; harness_mutate_frozen_inputs; validate_restore_destinations \"$BACKUP_DIRECTORY\" || die \"managed destination ancestry changed before apply\"; install_shared_ingress");
  }

  const mocks = `
HARNESS_LOG='${bashPath(logFile)}'
HARNESS_HEALTH='${bashPath(healthFile)}'
HARNESS_PROJECT='${bashPath(root)}'
HARNESS_FRAME_ROOT='${bashPath(frameRoot)}'
HARNESS_POST_MANIFEST_STATE='${bashPath(postManifestState)}'
HARNESS_WRITE_GITLAB_MARKER='${bashPath(writeGitlabMarker)}'
HARNESS_FROZEN_MUTATION_MARKER='${bashPath(frozenMutationMarker)}'
HARNESS_INCLUDE_COUNT_FILE='${bashPath(includeCountFile)}'
harness_mutate_frozen_inputs() {
  printf 'frozen-input-mutation\n' >> "$HARNESS_LOG"
  printf 'services:\n  gitlab:\n    privileged: true\n' > "$GITLAB_ROOT/compose.yml"
  printf 'attacker-controlled-gitlab-rb\n' > "$GITLAB_RB"
  printf 'changed-certificate-material\n' > "$GITLAB_CERT"
  printf 'changed-private-key-material\n' > "$GITLAB_KEY"
  : > "$HARNESS_FROZEN_MUTATION_MARKER"
}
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
chown() {
  return 0
}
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
  elif [[ -n "\${HARNESS_WORLD_READABLE_PATH:-}" && "$target" == "$HARNESS_WORLD_READABLE_PATH" ]]; then
    if [[ "$format" == "%u" ]]; then printf '0\\n'
    elif [[ "$format" == "%g" ]]; then printf '0\\n'
    elif [[ "$format" == "%a" ]]; then printf '644\\n'
    elif [[ "$format" == "%u:%g:%a" ]]; then printf '0:0:644\\n'
    else /usr/bin/stat "$@"; fi
  elif [[ "$format" == "%u" ]]; then printf '0\\n'
  elif [[ "$format" == "%g" ]]; then printf '0\\n'
  elif [[ "$format" == "%a" ]]; then [[ -d "$target" ]] && printf '700\\n' || printf '600\\n'
  elif [[ "$format" == "%u:%g:%a" ]]; then [[ -d "$target" ]] && printf '0:0:700\\n' || printf '0:0:600\\n'
  else /usr/bin/stat "$@"; fi
}
chmod() {
  command chmod "$@"
}
mktemp() {
  local result
  if [[ "\${HARNESS_WRITE_FAILURE:-}" == mktemp && "$*" == *"/.gitlab.rb."* ]]; then return 97; fi
  result="$(command mktemp "$@")" || return 1
  if [[ "$*" == *"/.gitlab.rb."* ]]; then : > "$HARNESS_WRITE_GITLAB_MARKER"; fi
  printf '%s\n' "$result"
}
awk() {
  if [[ "\${HARNESS_WRITE_FAILURE:-}" == manifest && "$*" == *gitlab_rb* ]]; then return 97; fi
  if [[ "$*" == *from_file* ]]; then
    local invocation=1
    if [[ -f "$HARNESS_INCLUDE_COUNT_FILE" ]]; then invocation=$(( $(wc -l < "$HARNESS_INCLUDE_COUNT_FILE") + 1 )); fi
    printf '%s\\n' "$invocation" >> "$HARNESS_INCLUDE_COUNT_FILE"
    if [[ "\${HARNESS_INCLUDE_COUNT_FAIL_AT:-0}" == "$invocation" ]]; then
      builtin printf '0 0\\n'
      return 97
    fi
  fi
  command awk "$@"
}
printf() {
  if [[ "\${HARNESS_FAIL_SUCCESS_OUTPUT:-}" == 1 && "\${1:-}" == 'shared ingress applied; rollback directory: %s'* ]]; then return 97; fi
  if [[ "\${HARNESS_FAIL_FINALIZE_OUTPUT:-}" == 1 && "\${1:-}" == 'shared ingress finalized from: %s'* ]]; then return 97; fi
  builtin printf "$@"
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
  printf 'install mode=%s target=%s\\n' "$mode" "$target" >> "$HARNESS_LOG"
  if [[ "\${HARNESS_WRITE_FAILURE:-}" == install && "$target" == *"/.gitlab.rb."* ]]; then return 97; fi
  cp -- "$source" "$target"
  [[ -z "$mode" ]] || chmod "$mode" "$target"
  if [[ -n "\${HARNESS_CORRUPT_INSTALL_TARGET:-}" && "$target" == "$HARNESS_CORRUPT_INSTALL_TARGET" ]]; then
    printf 'corrupted-after-install\\n' >> "$target"
  fi
}
cmp() {
  local target="\${@: -1}"
  if [[ "\${HARNESS_WRITE_FAILURE:-}" == temporary-cmp && "$target" == *"/.gitlab.rb."* ]]; then return 97; fi
  if [[ "\${HARNESS_WRITE_FAILURE:-}" == live-cmp && "$target" == "$GITLAB_RB" ]]; then return 97; fi
  command cmp "$@"
}
mv() {
  local target="\${@: -1}"
  if [[ "\${HARNESS_WRITE_FAILURE:-}" == mv && "$target" == "$GITLAB_RB" ]]; then return 97; fi
  command mv "$@"
}
docker() {
  if [[ -f "$HARNESS_FROZEN_MUTATION_MARKER" && "\${HARNESS_REJECT_MUTATED_COMPOSE:-}" == 1 && " $* " == *" -f $COMPOSE_FILE "* ]]; then return 96; fi
  printf 'docker %s\\n' "$*" >> "$HARNESS_LOG"
  if [[ "\${HARNESS_REQUIRE_PROJECT_IDENTITY:-}" == 1 && "\${1:-}" == compose && "\${2:-}" != version ]]; then
    [[ " $* " == *" --project-directory $GITLAB_ROOT "* && " $* " == *" --project-name gitlab "* ]] || return 98
  fi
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
  if [[ " $* " == *" -checkend 86400 "* && "\${HARNESS_CERT_EXPIRED:-}" == 1 ]]; then return 94; fi
  if [[ " $* " == *" -checkhost "* && "\${HARNESS_HOST_MISMATCH:-}" == 1 ]]; then return 93; fi
  if [[ "\${1:-}" == "pkey" && " $* " == *" -noout -check "* && "\${HARNESS_INVALID_PRIVATE_KEY:-}" == 1 ]]; then return 92; fi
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
  if [[ " $* " == *" is-active "* ]]; then return "\${HARNESS_SYSTEMCTL_PROBE_RC:-3}"; fi
  if [[ " $* " == *" reload nginx "* && "\${HARNESS_FAIL_RELOAD:-}" == 1 ]]; then return 91; fi
  return 0
}
certbot() {
  printf 'certbot %s\\n' "$*" >> "$HARNESS_LOG"
  [[ "\${HARNESS_FAIL_CERTBOT_RENEWAL:-}" != 1 ]]
}
sudo() {
  printf 'sudo %s\\n' "$*" >> "$HARNESS_LOG"
  if [[ "\${HARNESS_REAL_GIT:-}" == 1 ]]; then
    [[ "$1 $2 $3 $4" == "-u frame-deploy -- git" ]] || return 95
    shift 4
    command git "$@"
  elif [[ " $* " == *" rev-parse "* ]]; then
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
readlink() {
  local target="\${@: -1}"
  if [[ "$target" == "\${HARNESS_REGULAR_LINEAGE_PATH:-}" ]]; then return 1; fi
  if [[ "$target" == "$LETSENCRYPT_ROOT/live/"*/cert.pem || "$target" == "$LETSENCRYPT_ROOT/live/"*/chain.pem ||
        "$target" == "$LETSENCRYPT_ROOT/live/"*/fullchain.pem || "$target" == "$LETSENCRYPT_ROOT/live/"*/privkey.pem ]]; then
    local saved
    IFS= read -r saved < "$target" || return 1
    [[ -n "$saved" ]] || return 1
    printf '%s\\n' "$saved"
  else
    command readlink "$@"
  fi
}
realpath() {
  local target="\${@: -1}"
  if [[ "$target" == "$LETSENCRYPT_ROOT/live/"*/cert.pem || "$target" == "$LETSENCRYPT_ROOT/live/"*/chain.pem ||
        "$target" == "$LETSENCRYPT_ROOT/live/"*/fullchain.pem || "$target" == "$LETSENCRYPT_ROOT/live/"*/privkey.pem ]]; then
    local saved
    IFS= read -r saved < "$target" || return 1
    (cd "$(dirname "$target")" && command realpath -e -- "$saved")
  else
    command realpath "$@"
  fi
}
`;

  const execute = (source, args, environment = {}) => spawnSync(bashCommand(), ["-s", "--", ...args], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        SHARED_INGRESS_CANDIDATE_SHA: candidateSha,
        ...(options.active ? { HARNESS_SYSTEMCTL_PROBE_RC: "0" } : {}),
        ...(options.systemctlProbeRc !== undefined ? { HARNESS_SYSTEMCTL_PROBE_RC: String(options.systemctlProbeRc) } : {}),
        ...(options.nonroot ? { HARNESS_NONROOT: "1000" } : {}),
        ...(options.lockBusy ? { HARNESS_LOCK_BUSY: "1" } : {}),
        ...(options.traceLifecycle ? { HARNESS_TRACE_LIFECYCLE: "1" } : {}),
        ...(options.mutateAfterStatus ? { HARNESS_MUTATE_AFTER_STATUS: "1" } : {}),
        ...(options.corruptInstalledCompose ? { HARNESS_CORRUPT_INSTALL_TARGET: bashPath(path.join(gitlabRoot, "compose.override.yml")) } : {}),
        ...(options.neverHealthy ? { HARNESS_NEVER_HEALTHY: "1" } : {}),
        ...(options.realGit ? { HARNESS_REAL_GIT: "1" } : {}),
        ...environment
      },
      timeout: 25000,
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
  return { temporaryRoot, gitlabRoot, frameRoot, nginxRoot, letsencryptRoot, run, runMutated, events, protectedSnapshot, candidateSha, indexBefore };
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

  const trustGit = makeHarness("real-git-trust", { realGit: true });
  try {
    const preflightResult = trustGit.run(["--preflight"]);
    assert.equal(preflightResult.status, 0, `Real-Git preflight must succeed: ${preflightResult.stderr}\n${trustGit.events()}`);
    const index = path.join(trustGit.frameRoot, ".git", "index");
    const indexAfter = fs.statSync(index, { bigint: true });
    assert.deepEqual(fs.readFileSync(index), trustGit.indexBefore.bytes, "Read-only preflight must not refresh Git index bytes");
    assert.equal(indexAfter.mtimeNs, trustGit.indexBefore.mtimeNs, "Read-only preflight must not update Git index mtime");
    fs.writeFileSync(path.join(trustGit.temporaryRoot, "events.log"), "");
    const applyResult = trustGit.run(["--apply", "--confirm-gitlab-downtime"]);
    assert.equal(applyResult.status, 0, `Real replacement-object apply must succeed from approved bytes: ${applyResult.stderr}\n${trustGit.events()}`);
    assert.equal(fs.readFileSync(path.join(trustGit.gitlabRoot, "compose.override.yml"), "utf8"), read("deploy/gitlab/compose.override.yml"),
      "A real refs/replace blob must not alter staged approved Compose bytes");
    const gitEvents = trustGit.events().split(/\r?\n/).filter((line) => line.startsWith("sudo "));
    assert(gitEvents.length >= 7, "The real-Git fixture must exercise HEAD, status, and approved-object reads");
    assert(gitEvents.every((line) => line.includes(" git --no-replace-objects -C ")), "Every switch trust Git invocation must disable replacement objects");
    assert(gitEvents.filter((line) => line.includes(" status ")).every((line) => line.includes(" --no-optional-locks status ")),
      "Every switch preflight status must disable optional locks");
  } finally {
    fs.rmSync(trustGit.temporaryRoot, { recursive: true, force: true });
  }

  for (const [name, relative] of [
    ["base-compose", ["compose.yml"]],
    ["gitlab-rb", ["config", "gitlab.rb"]],
    ["tls-certificate", ["config", "ssl", "gitlab.heciai.net.crt"]],
    ["tls-key", ["config", "ssl", "gitlab.heciai.net.key"]]
  ]) {
    const untrusted = makeHarness(`untrusted-${name}`);
    try {
      const target = path.join(untrusted.gitlabRoot, ...relative);
      const result = untrusted.run(["--preflight"], { HARNESS_UNTRUSTED_PATH: bashPath(target) });
      assert.notEqual(result.status, 0, `${name} must be root-owned and non-writable before staging`);
      assert.equal(fs.existsSync(path.join(untrusted.gitlabRoot, "admin-backups")), false, `${name} trust rejection must precede backup creation`);
      assert.doesNotMatch(untrusted.events(), /docker compose[^\n]* stop gitlab/, `${name} trust rejection must precede GitLab downtime`);
    } finally {
      fs.rmSync(untrusted.temporaryRoot, { recursive: true, force: true });
    }
  }

  for (const failure of ["manifest", "mktemp", "install", "temporary-cmp", "mv", "live-cmp"]) {
    const injected = makeHarness(`write-gitlab-${failure}`);
    try {
      const original = fs.readFileSync(path.join(injected.gitlabRoot, "config", "gitlab.rb"), "utf8");
      const result = injected.run(["--apply", "--confirm-gitlab-downtime"], { HARNESS_WRITE_FAILURE: failure });
      assert.notEqual(result.status, 0, `Injected ${failure} failure must fail apply`);
      assert.match(result.stderr, /cannot publish canonical gitlab\.rb include/);
      assert.equal(fs.readFileSync(path.join(injected.gitlabRoot, "config", "gitlab.rb"), "utf8"), original,
        `Injected ${failure} failure must preserve gitlab.rb`);
      assert.doesNotMatch(injected.events(), /docker compose[^\n]* stop gitlab/, `Injected ${failure} failure must precede GitLab downtime`);
      assert.equal(fs.readdirSync(path.join(injected.gitlabRoot, "config")).some((entry) => entry.startsWith(".gitlab.rb.")), false,
        `Injected ${failure} failure must clean its unpublished temporary file`);
    } finally {
      fs.rmSync(injected.temporaryRoot, { recursive: true, force: true });
    }
  }

  const frozenInputs = makeHarness("frozen-inputs", { mutateFrozenInputs: true });
  try {
    const result = frozenInputs.run(["--apply", "--confirm-gitlab-downtime"], { HARNESS_REJECT_MUTATED_COMPOSE: "1" });
    assert.equal(result.status, 0, `Apply must use root-frozen bytes after validation: ${result.stderr}\n${frozenInputs.events()}`);
    assert.equal(fs.readFileSync(path.join(frozenInputs.gitlabRoot, "config", "gitlab.rb"), "utf8"),
      "external_url 'https://gitlab.heciai.net'\nfrom_file \"/etc/gitlab/gitlab-proxy.rb\"\n");
    assert.equal(fs.readFileSync(path.join(frozenInputs.nginxRoot, "bootstrap-tls", "gitlab.heciai.net", "fullchain.pem"), "utf8"), "certificate-material\n");
    assert.equal(fs.readFileSync(path.join(frozenInputs.nginxRoot, "bootstrap-tls", "gitlab.heciai.net", "privkey.pem"), "utf8"), "private-key-material\n");
    const afterMutation = frozenInputs.events().slice(frozenInputs.events().indexOf("frozen-input-mutation"));
    assert.doesNotMatch(afterMutation, new RegExp(` -f ${bashPath(path.join(frozenInputs.gitlabRoot, "compose.yml")).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} `),
      "Post-staging Compose operations must not reread the mutable live base file");
  } finally {
    fs.rmSync(frozenInputs.temporaryRoot, { recursive: true, force: true });
  }

  const outputFailure = makeHarness("success-output-failure");
  try {
    const result = outputFailure.run(["--apply", "--confirm-gitlab-downtime"], { HARNESS_FAIL_SUCCESS_OUTPUT: "1" });
    assert.notEqual(result.status, 0, "A failed deterministic success output must fail apply");
    assert.equal(fs.readFileSync(path.join(outputFailure.gitlabRoot, "config", "gitlab.rb"), "utf8"), "external_url 'https://gitlab.heciai.net'\n",
      "Success-output failure must leave rollback armed and restore gitlab.rb");
    const events = outputFailure.events();
    const browser = events.indexOf("curl ");
    const rollback = events.indexOf("systemctl stop nginx", browser);
    assert(browser !== -1 && rollback > browser, "Success-output failure must trigger automatic rollback after the browser probe");
  } finally {
    fs.rmSync(outputFailure.temporaryRoot, { recursive: true, force: true });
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
    const defaultRejectSite = path.join(applied.nginxRoot, "sites-available", "shared-ingress-default-reject.conf");
    const defaultRejectLink = path.join(applied.nginxRoot, "sites-enabled", "shared-ingress-default-reject.conf");
    assert.equal(fs.readFileSync(defaultRejectSite, "utf8"), defaultReject, "Bootstrap cutover must install the approved default reject site");
    assert.equal(harnessLinkTarget(defaultRejectLink), bashPath(defaultRejectSite), "Bootstrap cutover must enable the explicit 80/443 default reject site");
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
    assert.equal(fs.existsSync(defaultRejectSite), false, "Rollback must restore an originally absent default reject site");
    assert.equal(fs.existsSync(defaultRejectLink), false, "Rollback must restore an originally absent default reject link");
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
        '  [[ "$argument" != */ && "$argument" != *\'/../\'* && "$argument" != *\'/./\'* ]] || die "$operation requires an exact canonical backup directory"',
        "  : # defense-set mutation removes raw lexical rejection", "raw lexical defense");
      mutated = replaceForMutation(mutated,
        '  resolved="$(realpath -e -- "$argument")"; [[ "$argument" == "$resolved" ]] || die "$operation requires the exact canonical backup directory"',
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
        '  [[ -d "$argument" && ! -L "$argument" ]] || die "$operation backup is not a real directory"',
        '  [[ -d "$argument" ]] || die "$operation backup is not a real directory"', "top-level symlink defense");
      mutated = replaceForMutation(mutated,
        '  resolved="$(realpath -e -- "$argument")"; [[ "$argument" == "$resolved" ]] || die "$operation requires the exact canonical backup directory"',
        '  resolved="$(realpath -e -- "$argument")"', "symlink exact-realpath defense");
      mutated = replaceForMutation(mutated,
        '  [[ "$directory" == "$(realpath -e -- "$directory")" && ! -L "$directory" ]] || return 1',
        '  [[ -d "$directory" ]] || return 1', "backup identity canonical/symlink defense");
      const internalScan = '  [[ -z "$(find "$directory" -type l -print -quit)" ]] || return 1';
      assert(mutated.split(internalScan).length >= 3, "Mutation must match backup and staging internal-symlink defenses");
      mutated = mutated.replaceAll(internalScan, '  : # defense-set mutation removes internal symlink rejection');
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

function verifyConfidentialModeRuntime() {
  const gitlabConfig = makeHarness("world-readable-gitlab-rb");
  try {
    const target = path.join(gitlabConfig.gitlabRoot, "config", "gitlab.rb");
    const result = gitlabConfig.run(["--preflight"], { HARNESS_WORLD_READABLE_PATH: bashPath(target) });
    assert.notEqual(result.status, 0, "Preflight must reject a root-owned gitlab.rb readable by group or other users");
    assert.equal(fs.existsSync(path.join(gitlabConfig.gitlabRoot, "admin-backups")), false,
      "World-readable gitlab.rb rejection must precede backup creation");
    assert.doesNotMatch(gitlabConfig.events(), /docker compose[^\n]* stop gitlab/,
      "World-readable gitlab.rb rejection must precede GitLab downtime");
  } finally {
    fs.rmSync(gitlabConfig.temporaryRoot, { recursive: true, force: true });
  }

  const gitlabKey = makeHarness("world-readable-gitlab-key");
  try {
    const target = path.join(gitlabKey.gitlabRoot, "config", "ssl", "gitlab.heciai.net.key");
    const result = gitlabKey.run(["--preflight"], { HARNESS_WORLD_READABLE_PATH: bashPath(target) });
    assert.notEqual(result.status, 0, "Preflight must reject a root-owned GitLab private key readable by group or other users");
    assert.equal(fs.existsSync(path.join(gitlabKey.gitlabRoot, "admin-backups")), false,
      "World-readable GitLab private-key rejection must precede backup creation");
    assert.doesNotMatch(gitlabKey.events(), /docker compose[^\n]* stop gitlab/,
      "World-readable GitLab private-key rejection must precede GitLab downtime");
  } finally {
    fs.rmSync(gitlabKey.temporaryRoot, { recursive: true, force: true });
  }

  const certbotKey = makeHarness("world-readable-certbot-key");
  try {
    const apply = certbotKey.run(["--apply", "--confirm-gitlab-downtime"]);
    assert.equal(apply.status, 0, `Certbot private-key fixture apply must succeed: ${apply.stderr}\n${certbotKey.events()}`);
    const backup = path.join(certbotKey.gitlabRoot, "admin-backups", "20260804T120000Z", "shared-ingress");
    const target = path.join(certbotKey.letsencryptRoot, "archive", "gitlab.heciai.net", "privkey1.pem");
    fs.writeFileSync(path.join(certbotKey.temporaryRoot, "events.log"), "");
    const before = snapshot(certbotKey.nginxRoot);
    const result = certbotKey.run(["--finalize", bashPath(backup)], { HARNESS_WORLD_READABLE_PATH: bashPath(target) });
    assert.notEqual(result.status, 0, "Finalization must reject a resolved Certbot private key readable by group or other users");
    assert.match(result.stderr, /private-key lineage is invalid/);
    assert.deepEqual(snapshot(certbotKey.nginxRoot), before,
      "World-readable Certbot private-key rejection must precede final ingress writes");
    assert.doesNotMatch(certbotKey.events(), /systemctl (?:stop|reload) nginx/,
      "World-readable Certbot private-key rejection must precede rollback or reload");
  } finally {
    fs.rmSync(certbotKey.temporaryRoot, { recursive: true, force: true });
  }
}

function verifyIncludeCountFailureRuntime() {
  const preflight = makeHarness("include-count-preflight-failure");
  try {
    const result = preflight.run(["--preflight"], { HARNESS_INCLUDE_COUNT_FAIL_AT: "1" });
    assert.notEqual(result.status, 0, "Preflight must propagate a partial-output active-include producer failure");
    assert.equal(fs.existsSync(path.join(preflight.gitlabRoot, "admin-backups")), false,
      "Preflight include-count failure must precede backup creation");
  } finally {
    fs.rmSync(preflight.temporaryRoot, { recursive: true, force: true });
  }

  const publish = makeHarness("include-count-publish-failure");
  try {
    const original = fs.readFileSync(path.join(publish.gitlabRoot, "config", "gitlab.rb"), "utf8");
    const result = publish.run(["--apply", "--confirm-gitlab-downtime"], { HARNESS_INCLUDE_COUNT_FAIL_AT: "3" });
    assert.notEqual(result.status, 0, "Frozen gitlab.rb publication must propagate a partial-output active-include producer failure");
    assert.equal(fs.readFileSync(path.join(publish.gitlabRoot, "config", "gitlab.rb"), "utf8"), original,
      "Include-count failure must preserve the live gitlab.rb");
    assert.doesNotMatch(publish.events(), /docker compose[^\n]* stop gitlab/,
      "Frozen include-count failure must precede GitLab downtime");
  } finally {
    fs.rmSync(publish.temporaryRoot, { recursive: true, force: true });
  }
}

function verifyComposeIdentityAndFrozenGitlabRuntime() {
  const identity = makeHarness("compose-project-identity", { relativeBind: true });
  try {
    const apply = identity.run(["--apply", "--confirm-gitlab-downtime"], { HARNESS_REQUIRE_PROJECT_IDENTITY: "1" });
    assert.equal(apply.status, 0, `Relative-bind apply must preserve the original Compose project identity: ${apply.stderr}\n${identity.events()}`);
    const backup = path.join(identity.gitlabRoot, "admin-backups", "20260804T120000Z", "shared-ingress");
    fs.writeFileSync(path.join(identity.temporaryRoot, "events.log"), "");
    const rollback = identity.run(["--rollback", bashPath(backup)], { HARNESS_REQUIRE_PROJECT_IDENTITY: "1" });
    assert.equal(rollback.status, 0, `Relative-bind rollback must preserve the original Compose project identity: ${rollback.stderr}\n${identity.events()}`);
    for (const event of identity.events().split(/\r?\n/).filter((line) => line.startsWith("docker compose "))) {
      assert(event.includes(` --project-directory ${bashPath(identity.gitlabRoot)} `), "Every frozen Compose operation must resolve relative paths from /srv/gitlab");
      assert(event.includes(" --project-name gitlab "), "Every frozen Compose operation must retain the GitLab project name");
    }
  } finally {
    fs.rmSync(identity.temporaryRoot, { recursive: true, force: true });
  }

  const frozen = makeHarness("frozen-exact-include", {
    gitlabRb: "external_url 'https://gitlab.heciai.net'\nfrom_file \"/etc/gitlab/gitlab-proxy.rb\"\n",
    mutateFrozenInputs: true
  });
  try {
    const result = frozen.run(["--apply", "--confirm-gitlab-downtime"], {
      HARNESS_REJECT_MUTATED_COMPOSE: "1",
      HARNESS_WRITE_FAILURE: "stat"
    });
    assert.equal(result.status, 0, `Exact-include apply must republish frozen gitlab.rb without live metadata reads: ${result.stderr}\n${frozen.events()}`);
    assert.equal(fs.readFileSync(path.join(frozen.gitlabRoot, "config", "gitlab.rb"), "utf8"),
      "external_url 'https://gitlab.heciai.net'\nfrom_file \"/etc/gitlab/gitlab-proxy.rb\"\n",
      "An exact include must not bypass frozen gitlab.rb publication");
  } finally {
    fs.rmSync(frozen.temporaryRoot, { recursive: true, force: true });
  }
}

function verifyCertbotLineageAndRenewalRuntime() {
  const backupDirectory = (harness) => path.join(
    harness.gitlabRoot,
    "admin-backups",
    "20260804T120000Z",
    "shared-ingress"
  );
  const rejected = makeHarness("certbot-lineage-rejections");
  try {
    const apply = rejected.run(["--apply", "--confirm-gitlab-downtime"]);
    assert.equal(apply.status, 0, `Certbot rejection fixture apply must succeed: ${apply.stderr}\n${rejected.events()}`);
    const backup = backupDirectory(rejected);
    const domain = "gitlab.heciai.net";
    const live = path.join(rejected.letsencryptRoot, "live", domain);
    const archive = path.join(rejected.letsencryptRoot, "archive", domain);
    const renewal = path.join(rejected.letsencryptRoot, "renewal", `${domain}.conf`);
    const reject = (name, mutate, expected) => {
      const restore = mutate();
      try {
        fs.writeFileSync(path.join(rejected.temporaryRoot, "events.log"), "");
        const before = { nginx: snapshot(rejected.nginxRoot), letsencrypt: snapshot(rejected.letsencryptRoot) };
        const result = rejected.run(["--finalize", bashPath(backup)]);
        assert.notEqual(result.status, 0, `Finalization must reject ${name}`);
        assert.match(result.stderr, expected);
        assert.deepEqual({ nginx: snapshot(rejected.nginxRoot), letsencrypt: snapshot(rejected.letsencryptRoot) }, before,
          `${name} must fail before finalization writes`);
        assert.doesNotMatch(rejected.events(), /systemctl (?:stop|reload) nginx/,
          `${name} must fail before rollback or reload`);
      } finally {
        restore();
      }
    };

    reject("a missing cert.pem live link", () => {
      const target = path.join(live, "cert.pem");
      const saved = fs.readFileSync(target);
      fs.rmSync(target);
      return () => fs.writeFileSync(target, saved);
    }, /certificate lineage is invalid/);

    reject("mixed Certbot archive generations", () => {
      const link = path.join(live, "chain.pem");
      const saved = fs.readFileSync(link);
      const secondGeneration = path.join(archive, "chain2.pem");
      fs.writeFileSync(secondGeneration, "second-generation-chain\n");
      fs.writeFileSync(link, `../../archive/${domain}/chain2.pem\n`);
      return () => { fs.writeFileSync(link, saved); fs.rmSync(secondGeneration); };
    }, /certificate lineage is invalid/);

    const mutateRenewal = (change) => {
      const saved = fs.readFileSync(renewal, "utf8");
      fs.writeFileSync(renewal, change(saved));
      return () => fs.writeFileSync(renewal, saved);
    };
    reject("an inconsistent cert renewal path", () => mutateRenewal((source) =>
      source.replace(`${bashPath(path.join(live, "cert.pem"))}`, `${bashPath(path.join(live, "chain.pem"))}`)),
    /renewal metadata is not trusted/);
    reject("installer = nginx", () => mutateRenewal((source) => source.replace("installer = None", "installer = nginx")),
      /renewal metadata is not trusted/);
    reject("a non-webroot authenticator", () => mutateRenewal((source) => source.replace("authenticator = webroot", "authenticator = standalone")),
      /renewal metadata is not trusted/);
    reject("missing renewalparams", () => mutateRenewal((source) => source.replace(/\n\[renewalparams\][\s\S]*$/, "\n")),
      /renewal metadata is not trusted/);
    reject("the wrong webroot", () => mutateRenewal((source) => source.replace("webroot_path = /var/www/certbot,", "webroot_path = /srv/www,")),
      /renewal metadata is not trusted/);
  } finally {
    fs.rmSync(rejected.temporaryRoot, { recursive: true, force: true });
  }

  const renewed = makeHarness("certbot-renewal-success");
  try {
    const apply = renewed.run(["--apply", "--confirm-gitlab-downtime"]);
    assert.equal(apply.status, 0, `Certbot renewal fixture apply must succeed: ${apply.stderr}`);
    fs.writeFileSync(path.join(renewed.temporaryRoot, "events.log"), "");
    const result = renewed.run(["--finalize", bashPath(backupDirectory(renewed))]);
    assert.equal(result.status, 0, `Finalization must include a successful Certbot renewal dry run: ${result.stderr}\n${renewed.events()}`);
    const events = renewed.events();
    const reload = events.indexOf("systemctl reload nginx");
    const renewal = events.indexOf("certbot renew --dry-run --run-deploy-hooks");
    assert(reload !== -1 && renewal > reload, "The renewal dry run must follow final Nginx install and reload");
    assert.match(result.stdout, /shared ingress finalized from:/);
  } finally {
    fs.rmSync(renewed.temporaryRoot, { recursive: true, force: true });
  }

  const renewalFailure = makeHarness("certbot-renewal-failure");
  try {
    const apply = renewalFailure.run(["--apply", "--confirm-gitlab-downtime"]);
    assert.equal(apply.status, 0, `Certbot renewal rollback fixture apply must succeed: ${apply.stderr}`);
    fs.writeFileSync(path.join(renewalFailure.temporaryRoot, "events.log"), "");
    const result = renewalFailure.run(["--finalize", bashPath(backupDirectory(renewalFailure))], {
      HARNESS_FAIL_CERTBOT_RENEWAL: "1"
    });
    assert.notEqual(result.status, 0, "A failed Certbot renewal dry run must fail finalization");
    assert.equal(fs.readFileSync(path.join(renewalFailure.gitlabRoot, "config", "gitlab.rb"), "utf8"),
      "external_url 'https://gitlab.heciai.net'\n",
      "A renewal dry-run failure must automatically restore original GitLab ingress");
    assert.equal(fs.existsSync(path.join(renewalFailure.gitlabRoot, "compose.override.yml")), false);
    const events = renewalFailure.events();
    const renewal = events.indexOf("certbot renew --dry-run --run-deploy-hooks");
    const rollback = events.indexOf("systemctl stop nginx", renewal);
    assert(renewal !== -1 && rollback > renewal, "Renewal failure must keep automatic rollback armed");
    assert.doesNotMatch(result.stdout, /shared ingress finalized from:/,
      "Renewal failure must not print finalization success");
  } finally {
    fs.rmSync(renewalFailure.temporaryRoot, { recursive: true, force: true });
  }
}

function verifyFinalizationRuntime() {
  const backupDirectory = (harness) => path.join(
    harness.gitlabRoot,
    "admin-backups",
    "20260804T120000Z",
    "shared-ingress"
  );
  const finalTargets = (harness) => ({
    gitlabSite: path.join(harness.nginxRoot, "sites-available", "gitlab.heciai.net.conf"),
    frameSite: path.join(harness.nginxRoot, "sites-available", "frame.heciai.net.conf"),
    sharedTls: path.join(harness.nginxRoot, "snippets", "frame-shared-tls.conf"),
    hook: path.join(harness.letsencryptRoot, "renewal-hooks", "deploy", "frame-shared-ingress"),
    defaultRejectLink: path.join(harness.nginxRoot, "sites-enabled", "shared-ingress-default-reject.conf")
  });
  const assertApprovedFinalBytes = (targets) => {
    assert.equal(fs.readFileSync(targets.gitlabSite, "utf8"), read("deploy/nginx/gitlab.heciai.net.conf"));
    assert.equal(fs.readFileSync(targets.frameSite, "utf8"), read("deploy/nginx/frame.heciai.net.conf"));
    assert.equal(fs.readFileSync(targets.sharedTls, "utf8"), sharedTls);
    assert.equal(fs.readFileSync(targets.hook, "utf8"), certbotHook);
  };

  const finalized = makeHarness("finalize-success");
  try {
    const apply = finalized.run(["--apply", "--confirm-gitlab-downtime"]);
    assert.equal(apply.status, 0, `Finalize fixture apply must succeed: ${apply.stderr}\n${finalized.events()}`);
    const backup = backupDirectory(finalized);
    const targets = finalTargets(finalized);
    assert.equal(fs.existsSync(targets.hook), false, "Apply must not enable the Certbot deploy hook before final TLS is active");
    fs.writeFileSync(path.join(finalized.frameRoot, "deploy", "nginx", "gitlab.heciai.net.conf"), "mutable-checkout-gitlab\n");
    fs.writeFileSync(path.join(finalized.frameRoot, "deploy", "nginx", "frame.heciai.net.conf"), "mutable-checkout-frame\n");
    fs.writeFileSync(path.join(finalized.frameRoot, "deploy", "nginx", "shared-tls.conf"), "mutable-checkout-tls\n");
    fs.writeFileSync(path.join(finalized.frameRoot, "deploy", "scripts", "certbot-deploy-hook.sh"), "mutable-checkout-hook\n");
    fs.writeFileSync(path.join(finalized.temporaryRoot, "events.log"), "");

    const result = finalized.run(["--finalize", bashPath(backup)]);
    assert.equal(result.status, 0, `Finalization from root-only staging must succeed: ${result.stderr}\n${finalized.events()}`);
    assertApprovedFinalBytes(targets);
    assert.equal(fs.existsSync(targets.defaultRejectLink), false,
      "Finalization must remove the temporary default-reject link after FRAME final defaults are active");
    const events = finalized.events();
    const syntax = events.indexOf("nginx -t");
    const reload = events.indexOf("systemctl reload nginx");
    assert(syntax !== -1 && syntax < reload, "Finalization must validate Nginx before reload");
    assert.doesNotMatch(events, /^sudo /m, "Finalization must not reread the mutable checkout or Git objects");
    assert(events.includes(`install mode=0755 target=${bashPath(targets.hook)}`),
      "Finalization must install the Certbot deploy hook as executable mode 0755");

    fs.writeFileSync(path.join(finalized.temporaryRoot, "events.log"), "");
    const rollback = finalized.run(["--rollback", bashPath(backup)]);
    assert.equal(rollback.status, 0, `A successful finalization must remain explicitly reversible: ${rollback.stderr}`);
    assert.equal(fs.readFileSync(path.join(finalized.gitlabRoot, "config", "gitlab.rb"), "utf8"),
      "external_url 'https://gitlab.heciai.net'\n");
    assert.equal(fs.existsSync(path.join(finalized.gitlabRoot, "compose.override.yml")), false);
    assert.equal(fs.existsSync(targets.gitlabSite), false);
    assert.equal(fs.existsSync(targets.frameSite), false);
    assert.equal(fs.existsSync(targets.sharedTls), false);
    assert.equal(fs.existsSync(targets.hook), false);
    assert.equal(fs.existsSync(targets.defaultRejectLink), false);
  } finally {
    fs.rmSync(finalized.temporaryRoot, { recursive: true, force: true });
  }

  const rejected = makeHarness("finalize-rejections");
  try {
    const apply = rejected.run(["--apply", "--confirm-gitlab-downtime"]);
    assert.equal(apply.status, 0, `Finalize rejection fixture apply must succeed: ${apply.stderr}\n${rejected.events()}`);
    const backup = backupDirectory(rejected);
    const liveState = () => ({
      nginx: snapshot(rejected.nginxRoot),
      letsencrypt: snapshot(rejected.letsencryptRoot)
    });
    const assertNoFinalizationWrites = (before, message) => {
      assert.deepEqual(liveState(), before, message);
      assert.doesNotMatch(rejected.events(), /systemctl (?:stop|reload) nginx/,
        `${message}; rejection must precede rollback or reload`);
    };

    fs.writeFileSync(path.join(rejected.temporaryRoot, "events.log"), "");
    let before = liveState();
    const candidateMismatch = rejected.run(["--finalize", bashPath(backup)], {
      SHARED_INGRESS_CANDIDATE_SHA: "ffffffffffffffffffffffffffffffffffffffff"
    });
    assert.notEqual(candidateMismatch.status, 0, "Finalization must reject a candidate other than the staged apply candidate");
    assert.match(candidateMismatch.stderr, /does not match the staged candidate/);
    assertNoFinalizationWrites(before, "Candidate mismatch must fail before live writes");

    fs.writeFileSync(path.join(rejected.temporaryRoot, "events.log"), "");
    before = liveState();
    const pairMismatch = rejected.run(["--finalize", bashPath(backup)], { HARNESS_KEY_MISMATCH: "1" });
    assert.notEqual(pairMismatch.status, 0, "Finalization must reject an invalid certificate/private-key lineage pair");
    assert.match(pairMismatch.stderr, /certificate and private key do not match/);
    assertNoFinalizationWrites(before, "Certificate mismatch must fail before live writes");

    const archiveRoot = path.join(rejected.letsencryptRoot, "archive");
    fs.writeFileSync(path.join(rejected.temporaryRoot, "events.log"), "");
    before = liveState();
    const unsafeArchive = rejected.run(["--finalize", bashPath(backup)], {
      HARNESS_UNTRUSTED_PATH: bashPath(archiveRoot)
    });
    assert.notEqual(unsafeArchive.status, 0, "Finalization must reject writable Certbot archive ancestry");
    assert.match(unsafeArchive.stderr, /Certbot archive root is not trusted/);
    assertNoFinalizationWrites(before, "Unsafe Certbot archive ancestry must fail before live writes");

    for (const [environment, expected, message] of [
      [{ HARNESS_CERT_EXPIRED: "1" }, /expires within 24 hours/, "expired certificate"],
      [{ HARNESS_HOST_MISMATCH: "1" }, /does not cover/, "wrong-host certificate"],
      [{ HARNESS_INVALID_PRIVATE_KEY: "1" }, /private key is invalid/, "invalid private key"]
    ]) {
      fs.writeFileSync(path.join(rejected.temporaryRoot, "events.log"), "");
      before = liveState();
      const result = rejected.run(["--finalize", bashPath(backup)], environment);
      assert.notEqual(result.status, 0, `Finalization must reject an ${message}`);
      assert.match(result.stderr, expected);
      assertNoFinalizationWrites(before, `${message} must fail before live writes`);
    }

    const gitlabLiveCertificate = path.join(rejected.letsencryptRoot, "live", "gitlab.heciai.net", "fullchain.pem");
    fs.writeFileSync(path.join(rejected.temporaryRoot, "events.log"), "");
    before = liveState();
    const regularPseudoLineage = rejected.run(["--finalize", bashPath(backup)], {
      HARNESS_REGULAR_LINEAGE_PATH: bashPath(gitlabLiveCertificate)
    });
    assert.notEqual(regularPseudoLineage.status, 0, "Finalization must reject a regular PEM masquerading as a renewable live link");
    assert.match(regularPseudoLineage.stderr, /certificate lineage is invalid/);
    assertNoFinalizationWrites(before, "A non-renewable pseudo-lineage must fail before live writes");

    const originalCertificateLink = fs.readFileSync(gitlabLiveCertificate, "utf8");
    const outsideCertificate = path.join(rejected.temporaryRoot, "outside-lineage-certificate.pem");
    write(outsideCertificate, "outside-certificate\n");
    fs.writeFileSync(gitlabLiveCertificate, `${bashPath(outsideCertificate)}\n`);
    fs.writeFileSync(path.join(rejected.temporaryRoot, "events.log"), "");
    before = liveState();
    const escapedLineage = rejected.run(["--finalize", bashPath(backup)]);
    assert.notEqual(escapedLineage.status, 0, "Finalization must reject a live link escaping the domain archive");
    assert.match(escapedLineage.stderr, /certificate lineage is invalid/);
    assertNoFinalizationWrites(before, "An escaped lineage must fail before live writes");
    fs.writeFileSync(gitlabLiveCertificate, originalCertificateLink);

    fs.writeFileSync(gitlabLiveCertificate, "../../archive/gitlab.heciai.net/missing.pem\n");
    fs.writeFileSync(path.join(rejected.temporaryRoot, "events.log"), "");
    before = liveState();
    const brokenLineage = rejected.run(["--finalize", bashPath(backup)]);
    assert.notEqual(brokenLineage.status, 0, "Finalization must reject a broken Certbot live link");
    assert.match(brokenLineage.stderr, /certificate lineage is invalid/);
    assertNoFinalizationWrites(before, "A broken lineage must fail before live writes");
    fs.writeFileSync(gitlabLiveCertificate, originalCertificateLink);

    const renewalMetadata = path.join(rejected.letsencryptRoot, "renewal", "gitlab.heciai.net.conf");
    const savedRenewalMetadata = fs.readFileSync(renewalMetadata, "utf8");
    fs.rmSync(renewalMetadata);
    fs.writeFileSync(path.join(rejected.temporaryRoot, "events.log"), "");
    before = liveState();
    const missingRenewalMetadata = rejected.run(["--finalize", bashPath(backup)]);
    assert.notEqual(missingRenewalMetadata.status, 0, "Finalization must reject a lineage without trusted renewal metadata");
    assert.match(missingRenewalMetadata.stderr, /renewal metadata is not trusted/);
    assertNoFinalizationWrites(before, "Missing renewal metadata must fail before live writes");
    write(renewalMetadata, savedRenewalMetadata);

    fs.writeFileSync(renewalMetadata, savedRenewalMetadata.replace("archive/gitlab.heciai.net", "archive/other.example"));
    fs.writeFileSync(path.join(rejected.temporaryRoot, "events.log"), "");
    before = liveState();
    const inconsistentRenewalMetadata = rejected.run(["--finalize", bashPath(backup)]);
    assert.notEqual(inconsistentRenewalMetadata.status, 0, "Finalization must reject inconsistent renewal metadata");
    assert.match(inconsistentRenewalMetadata.stderr, /renewal metadata is not trusted/);
    assertNoFinalizationWrites(before, "Inconsistent renewal metadata must fail before live writes");
    write(renewalMetadata, savedRenewalMetadata);

    fs.appendFileSync(path.join(backup, "staging", "gitlab-final.conf"), "tampered\n");
    fs.writeFileSync(path.join(rejected.temporaryRoot, "events.log"), "");
    before = liveState();
    const stagingTamper = rejected.run(["--finalize", bashPath(backup)]);
    assert.notEqual(stagingTamper.status, 0, "Finalization must reject root-only staging tamper");
    assertNoFinalizationWrites(before, "Staging tamper must fail before live writes");
  } finally {
    fs.rmSync(rejected.temporaryRoot, { recursive: true, force: true });
  }

  const corrupt = makeHarness("finalize-corrupt-install");
  try {
    const apply = corrupt.run(["--apply", "--confirm-gitlab-downtime"]);
    assert.equal(apply.status, 0, `Finalize corruption fixture apply must succeed: ${apply.stderr}\n${corrupt.events()}`);
    const backup = backupDirectory(corrupt);
    const targets = finalTargets(corrupt);
    fs.writeFileSync(path.join(corrupt.temporaryRoot, "events.log"), "");
    const result = corrupt.run(["--finalize", bashPath(backup)], {
      HARNESS_CORRUPT_INSTALL_TARGET: bashPath(targets.frameSite)
    });
    assert.notEqual(result.status, 0, "Finalization must fail when installed bytes differ from staging");
    assert.equal(fs.readFileSync(path.join(corrupt.gitlabRoot, "config", "gitlab.rb"), "utf8"),
      "external_url 'https://gitlab.heciai.net'\n",
      "A post-write finalization failure must restore original GitLab ingress configuration");
    assert.equal(fs.existsSync(path.join(corrupt.gitlabRoot, "compose.override.yml")), false,
      "A post-write finalization failure must restore original GitLab ports");
    assert.equal(fs.existsSync(targets.gitlabSite), false);
    assert.equal(fs.existsSync(targets.frameSite), false);
    assert.equal(fs.existsSync(targets.sharedTls), false);
    assert.equal(fs.existsSync(targets.hook), false);
    assert.match(corrupt.events(), /systemctl stop nginx[\s\S]*docker compose[^\n]*compose\.yml up -d --force-recreate gitlab/,
      "Finalization rollback must stop shared Nginx before restoring original GitLab ports");
  } finally {
    fs.rmSync(corrupt.temporaryRoot, { recursive: true, force: true });
  }

  const lateFailure = makeHarness("finalize-output-failure");
  try {
    const apply = lateFailure.run(["--apply", "--confirm-gitlab-downtime"]);
    assert.equal(apply.status, 0, `Late finalize fixture apply must succeed: ${apply.stderr}\n${lateFailure.events()}`);
    const backup = backupDirectory(lateFailure);
    const targets = finalTargets(lateFailure);
    fs.writeFileSync(path.join(lateFailure.temporaryRoot, "events.log"), "");
    const result = lateFailure.run(["--finalize", bashPath(backup)], { HARNESS_FAIL_FINALIZE_OUTPUT: "1" });
    assert.notEqual(result.status, 0, "A failed final success output must keep rollback armed");
    assert.equal(fs.readFileSync(path.join(lateFailure.gitlabRoot, "config", "gitlab.rb"), "utf8"),
      "external_url 'https://gitlab.heciai.net'\n");
    assert.equal(fs.existsSync(path.join(lateFailure.gitlabRoot, "compose.override.yml")), false);
    assert.equal(fs.existsSync(targets.gitlabSite), false);
    assert.equal(fs.existsSync(targets.frameSite), false);
    assert.equal(fs.existsSync(targets.sharedTls), false);
    assert.equal(fs.existsSync(targets.hook), false);
    assert.equal(fs.existsSync(targets.defaultRejectLink), false);
    const events = lateFailure.events();
    const reload = events.indexOf("systemctl reload nginx");
    const rollback = events.indexOf("systemctl stop nginx", reload);
    assert(reload !== -1 && rollback > reload,
      "A failure after final reload must automatically restore the original GitLab ingress");
  } finally {
    fs.rmSync(lateFailure.temporaryRoot, { recursive: true, force: true });
  }

  const mutant = makeHarness("finalize-checkout-mutant");
  try {
    const apply = mutant.run(["--apply", "--confirm-gitlab-downtime"]);
    assert.equal(apply.status, 0, `Finalize mutant fixture apply must succeed: ${apply.stderr}\n${mutant.events()}`);
    const backup = backupDirectory(mutant);
    const targets = finalTargets(mutant);
    fs.writeFileSync(path.join(mutant.frameRoot, "deploy", "nginx", "gitlab.heciai.net.conf"), "attacker-controlled-final-site\n");
    const result = mutant.runMutated((source) => {
      let changed = replaceForMutation(
        source,
        'install -o root -g root -m 0644 "$STAGING_DIRECTORY/gitlab-final.conf" "$GITLAB_SITE"',
        'install -o root -g root -m 0644 "$FRAME_ROOT/deploy/nginx/gitlab.heciai.net.conf" "$GITLAB_SITE"',
        "final GitLab staged install"
      );
      changed = replaceForMutation(
        changed,
        'cmp -s "$STAGING_DIRECTORY/gitlab-final.conf" "$GITLAB_SITE"',
        'cmp -s "$FRAME_ROOT/deploy/nginx/gitlab.heciai.net.conf" "$GITLAB_SITE"',
        "final GitLab installed-byte comparison"
      );
      return changed;
    }, ["--finalize", bashPath(backup)]);
    assert.equal(result.status, 0, `Checkout-source mutant must reach the safety assertion: ${result.stderr}\n${mutant.events()}`);
    assert.throws(() => assertApprovedFinalBytes(targets), /attacker-controlled-final-site/,
      "Replacing staged finalization sources with checkout bytes must make the safety assertion fail");
  } finally {
    fs.rmSync(mutant.temporaryRoot, { recursive: true, force: true });
  }
}

verifyRuntime();
verifyConfidentialModeRuntime();
verifyIncludeCountFailureRuntime();
verifyComposeIdentityAndFrozenGitlabRuntime();
verifyCertbotLineageAndRenewalRuntime();
verifyFinalizationRuntime();
console.log(JSON.stringify({ ok: true, checks: 85 }, null, 2));
