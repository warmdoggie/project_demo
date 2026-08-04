# Task 5 local candidate verification report

## Scope and candidate

- Worktree: `C:\Users\EDY\Desktop\project_demo-main\.worktrees\single-ecs-public-deployment`
- Base review commit: `7ede855`
- Candidate SHA: `e638c80f80c4f6467949c301f2b6ba5d4670350a`
- Verification scope: local commands only. No ECS, cloud, database, OSS, provider, remote push, or remote-query command was executed.
- Result: **PASS** — every Step 1 command exited 0, the pre-report worktree status was clean, and protected Markdown files were unchanged in the review range.

## Step 1 command evidence

| Command | Exit | Duration | Key output |
| --- | ---: | ---: | --- |
| `npm.cmd run verify:cohost-ingress` | 0 | 174.276 s | `{ "ok": true, "checks": 64 }` |
| `npm.cmd run verify:operations-artifacts` | 0 | 32.954 s | `{ "ok": true, "checks": 101 }` |
| `npm.cmd run verify:production-artifacts` | 0 | 0.387 s | `{ "ok": true, "checks": 59, "contracts": 2 }` |
| `npm.cmd run verify:production` | 0 | 266.950 s | Completed the full aggregate suite, including production artifacts (59 checks, 2 contracts), operations artifacts (101 checks), and cohost ingress (64 checks); all reported `ok: true`. |
| `git diff --check` | 0 | 0.2 s | No output (no whitespace errors). |
| `git status --short` | 0 | 0.2 s | No output (clean). |

`verify:cohost-ingress` was run once with a bounded 240-second timeout and completed successfully. `verify:production` was run once with a bounded 360-second timeout and completed successfully.

## Candidate and repository state checks

| Command | Exit | Duration | Output / result |
| --- | ---: | ---: | --- |
| `git rev-parse HEAD` | 0 | 0.2 s | `e638c80f80c4f6467949c301f2b6ba5d4670350a` |
| `git status --short` | 0 | 0.2 s | No output (clean before this report was written). |
| `git diff --name-only 7ede855..HEAD -- a.md baozhen.md prompt.md` | 0 | 0.2 s | No output: `a.md`, `baozhen.md`, and `prompt.md` are unchanged in the review range. |

The report itself is an untracked task artifact after creation; it is not a product-source change and was not staged, committed, or pushed.

## Warnings / expected noise

`npm.cmd run verify:production` emitted expected negative-case API-error log lines with statuses 400, 401, 403, 404, and 409 (for example `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, and validation/capability failures). The aggregate verification command still exited 0.

It also emitted two configuration advisories: the default in-memory session store is unsuitable for multi-instance deployment, and local uploads require shared storage/backup/object storage for multi-instance deployment. These are informational for the suite's configuration check and do not contradict the single-ECS candidate scope.

## Concerns

No blocking local-verification concern found. This report does not perform the brief's formal independent review gate or any remote publication/remote-SHA verification; those remain for the controller's separately assigned review and authorized push workflow.

---

## Task 5 root-operations and shared-ingress remediation

### Scope and result

- Remediation base: `e638c80f80c4f6467949c301f2b6ba5d4670350a`.
- Worktree: `C:\Users\EDY\Desktop\project_demo-main\.worktrees\single-ecs-public-deployment`.
- Branch: `codex/single-ecs-public-deployment`.
- Result: **PASS**. The bounded whole-diff review closed with no remaining Critical, Important, or Minor findings, and every required final verification command exited 0.
- This was a local artifact and harness exercise only. No real ECS, Docker daemon, Nginx, GitLab, Certbot, PostgreSQL, OSS, cloud/provider, DNS, remote Git, remote push, or remote-query operation was executed.

### Implemented trust boundaries

- Added the fixed `/usr/local/sbin/frame-operations` launcher and immutable exact-SHA snapshots under `/usr/local/lib/frame-operations/releases/<sha>`, with manifest validation, atomic `current` publication, a closed dispatch list, `git --no-replace-objects`, and launcher installation before checkout ownership transfer.
- Moved production secrets to `/etc/frame/production.env`. Bootstrap validates unsafe pre-existing `/etc/frame` state before mutation, uses a strict migration matrix, and enforces root-only ancestry and file modes. Post-bootstrap runbook commands verify these properties without `chown` or `chmod` repair.
- Pinned release, backup, restore, health, and systemd execution to immutable snapshot siblings. `--prepare-first` performs no fetch or checkout; ordinary releases retain their credentialed fetch boundary.
- Added root-frozen shared-ingress staging, an initial default-reject site, approved Git-object reads, final vhosts, shared TLS policy, a Certbot deploy hook, and `--finalize <exact-backup>`.
- Finalization validates standard live links, exact numbered archive PEMs, trusted archive/live/renewal ancestry, consistent renewal metadata, expiry, hostnames, private keys, and certificate/key pairs. Late failures restore the original GitLab ingress.
- `gitlab.rb`, the GitLab private key, and resolved Certbot archive private keys must be root-owned regular files with no group/other permission bits. Public certificates and Compose remain allowed at root-owned non-writable `0644`.
- The English and Chinese cohost runbooks retain eight byte-identical fenced command blocks and use only the immutable launcher for root operations.

### Review findings resolved

1. Backup and restore no longer parse Compose from the mutable checkout; each derives it from its immutable sibling snapshot.
2. Bootstrap validates an existing unsafe `/etc/frame` before any `install -d` repair can follow a link or normalize hostile state.
3. Systemd services no longer enter `/srv/frame/app`; they dispatch through the immutable launcher with `/etc/frame/production.env`.
4. Cohost parity now compares fenced blocks literally, without CRLF normalization.
5. The one-time production bootstrap probe and execution run in one strict root shell with exact-SHA and root-owned source checks.
6. The stale notification-hook example now installs `/usr/local/sbin/frame-notify-ops`, outside the checkout.
7. The July plan no longer claims `--prepare-first` fetches or checks out.
8. Production permission instructions are verification-only and reject linked, missing, or incorrectly owned/mode paths.
9. Image and workspace-ownership migrations validate application SHA and `FRAME_OPERATIONS_SHA` independently, and each independently validates its snapshot manifest before privileged Compose use.
10. The cohost preflight block no longer requires an inaccessible `cd /srv/frame/app`.
11. Confidential GitLab and Certbot inputs reject root-owned `0644` files before backup, downtime, final writes, rollback, or reload.
12. Production prose no longer invites copying systemd/logrotate bytes from the checkout and keeps both timers disabled until the later release plus backup/restore acceptance gate.
13. Newly orphaned `NGINX_SITES_DIRECTORY`, `FRAME_OPERATIONS_SNAPSHOT_ROOT`, checkout-source validators, and their dead verifier plumbing were removed.
14. The operations verifier now checks absent `WorkingDirectory` without using its required-key accessor and parses only the notification block it owns, so unrelated multi-line strict-shell quoting is accepted.

### TDD and mutation evidence

- Permission verifier RED: `Runbook must reject a linked or non-directory secret root without mutating it`; GREEN after both runbooks received the verification-only strict shell.
- Migration verifier RED: `Image migration must independently validate its approved operations SHA`; GREEN after independent image/operations approvals were documented in both migration sections.
- Cohost verifier RED: `Cohost commands must not require operator access to the deploy-owned checkout`; GREEN after removing the `cd` line; literal parity remained eight blocks.
- Confidential-mode RED→GREEN was run independently for root-owned `0644` `gitlab.rb`, GitLab TLS key, and resolved Certbot `archive/.../privkey1.pem`. The combined focused runtime completed exit 0 in 21.9 seconds.
- The raw-path/symlink mutation slice reported `raw_symlink_slice=ok`.
- Full operations verification exposed two stale-test failures and drove minimal fixes: required-key `iniValue()` could not assert an absent `WorkingDirectory`, and the notification verifier parsed an unrelated multi-line quoted shell. After correcting those verifier boundaries, all 101 operations checks passed.
- Earlier stabilization evidence included a focused finalization run `{ "ok": true, "checks": 82 }` in 163.9 seconds and a full cohost run with 82 checks in 624.4 seconds. Three new confidential-mode regressions raised the final cohost count to 85.

### Fresh final verification

| Command / check | Exit | Duration | Result |
| --- | ---: | ---: | --- |
| `npm.cmd run verify:cohost-ingress` | 0 | 660.2 s | `{ "ok": true, "checks": 85 }` |
| `npm.cmd run verify:operations-artifacts` | 0 | 45.924 s | `{ "ok": true, "checks": 101 }` |
| `npm.cmd run verify:production-artifacts` | 0 | 0.405 s | `{ "ok": true, "checks": 61, "contracts": 2 }` |
| `npm.cmd run verify:production` | 0 | 755.544 s | Full aggregate suite; production artifacts 61/2, operations 101, cohost 85 |
| Bash `-n` for every changed/new `.sh` | 0 | 0.457 s static matrix | Seven scripts accepted |
| Node `--check` for all three changed verifiers | 0 | included above | No syntax errors |
| EN/ZH cohost fenced parity | 0 | included above | Eight byte-identical blocks |
| `git diff --check` | 0 | 0.3 s | No whitespace errors |
| Protected-file diff | 0 | 0.2 s | No output for `a.md`, `baozhen.md`, or `prompt.md` |
| Leaked `.frame-*` directory check | 0 | 0.3 s | No output |

The aggregate suite emitted expected negative-case API logs for 400, 401, 403, 404, and 409 responses and the existing two multi-instance configuration advisories. Its exit status was 0.

### Credential and secret boundary

- No credential, webhook value, certificate key material, production environment value, public IP, database content, or cloud key was added to source, logs, or this report.
- The non-login `frame-deploy` account owns only the checkout and performs approved Git object reads/fetches; it has no sudo, Docker-group, production-secret, or cloud-key access.
- Root-owned snapshots contain reviewed deployment artifacts, never checkout credentials. Root dispatch pins one validated snapshot before executing a script.
- `/etc/frame` and `/etc/frame/production.env` remain outside the checkout at `0700` and `0600`; runbooks verify rather than repair them.
- `--prepare-first` has no network/fetch boundary. The ordinary release path preserves the explicitly credentialed `frame-deploy` fetch needed for normal releases.

### Commits

- `e2509cf` — `ops: pin root deployment operations`
- `ec7081e` — `ops: harden shared ingress finalization`
- Report-only commit to follow: `docs: record task 5 remediation`

Protected files `a.md`, `baozhen.md`, and `prompt.md` were not modified. The worktree contained no leaked verifier directories before the report append.

### Residual status

The previously accepted `docker build /srv/frame/app` checkout-context TOCTOU residual is superseded and closed by **Fix round2** below. Normal and `--prepare-first` releases now build only from a validated replacement-disabled exact-SHA Git archive context.

---

## Fix round2

### Scope and result

- Remediation base: `8d3f4e6`.
- Worktree: `C:\Users\EDY\Desktop\project_demo-main\.worktrees\single-ecs-public-deployment`.
- Branch: `codex/single-ecs-public-deployment`.
- Result: **PASS**. All round-2 Critical/Important findings are closed, the previously accepted build-context residual is closed, all required focused regressions passed, and every required final verification command exited 0.
- This was a local source, Git-fixture, and isolated harness exercise only. No real ECS, Docker daemon, Nginx, GitLab, Certbot, PostgreSQL, OSS, cloud/provider, DNS, remote Git, remote push, or remote-query operation was executed.

### Findings closed

1. The fixed root launcher is now a backwards-compatible version-2 trampoline. It exports and executes the approved candidate's own installer, so a candidate may introduce a new root-owned asset without the old launcher interpreting its asset list. Candidate publication never replaces the trampoline and atomically publishes only `current` after all snapshot/static-host assets succeed.
2. Bootstrap requires an explicit approved full SHA equal to exact clean replacement-disabled `HEAD`, retains root ownership of `/srv/frame/app` until the final handoff, continues only from the root-owned snapshot, and ends with a terminal `exec find ... chown`; no checkout script command can execute after ownership transfer. Launcher bootstrap dispatch is `bootstrap <full-sha>`.
3. Active `gitlab.rb` include counts now capture and validate producer status/output before either preflight or frozen publication. Partial output followed by a nonzero `awk` exit cannot be mistaken for valid counts.
4. Every operational GitLab Compose invocation preserves the original `/srv/gitlab` project directory and `gitlab` project name, including apply, recovery, and explicit rollback. Relative bind paths and Compose resource identity no longer drift.
5. Frozen `gitlab.rb` is canonicalized before manifesting, always republished from frozen bytes, and installed with owner/group/mode read from the frozen backup manifest. Live post-staging mutation or live `stat` failure cannot influence publication. Manifest lookup, temp creation, install, temp comparison, rename, and live comparison failures all preserve the original file before GitLab downtime.
6. Finalization requires trusted `cert.pem`, `chain.pem`, `fullchain.pem`, and `privkey.pem` live links for each domain, all resolving to one identical numbered archive generation. Renewal metadata must contain all four consistent paths and one `[renewalparams]` section using the `webroot` authenticator, exact `/var/www/certbot` webroot (with standard trailing-comma normalization), and no installer other than absent/`None`.
7. `certbot renew --dry-run --run-deploy-hooks` is integrated after final Nginx install/test/reload but before success output and rollback disarm. Renewal failure automatically restores the original GitLab ingress; the EN/ZH cohost runbooks no longer instruct a second dry run.
8. Normal and `--prepare-first` images are built from a root-only temporary archive produced by `git --no-replace-objects archive --format=tar <approved-sha>`, never from `/srv/frame/app`. Archive entries and extracted symlinks are validated, producer failure propagates, temporary archive/context files are cleaned, and root-only evidence atomically retains the commit plus archive SHA-256 under `/srv/frame/releases/build-evidence/<sha>`.
9. The production and cohost EN/ZH runbooks and the July/August plans now document the explicit SHA bootstrap boundary, same-shell one-time cohost bootstrap trust checks, exact archive evidence, four-link webroot renewal contract, and integrated finalization gate. The eight EN/ZH cohost fenced blocks remain byte-identical.
10. The first full cohost matrix exposed one missing-final-newline regression in frozen `gitlab.rb` canonicalization. The staging copy now normalizes its terminal newline before include counting/appending, without changing any live input or adjacent flow.

### RED to GREEN evidence

| Finding / regression | RED evidence | GREEN evidence |
| --- | --- | --- |
| Candidate-owned installer and terminal bootstrap handoff | Artifact verifier failed with `The fixed launcher must export the candidate's own installer...` | Root launcher runtime exited 0 in 19.0 s; bootstrap ownership and shared/dedicated bootstrap focused slices exited 0; Bash syntax exited 0. |
| Active-include producer status | Preflight incorrectly exited 0 after partial `0 0` output and producer exit 97 | Preflight and publish failure gates exited 0 in 18.2 s, both before backup/GitLab downtime. |
| Compose project identity | Relative-bind apply failed because project-directory/name arguments were absent | Apply/rollback identity plus exact-include frozen publication exited 0 in 32.8 s. |
| Frozen publication failure boundaries | Obsolete live `awk`/append/`stat`/`chown`/`chmod` injections no longer exercised the publisher | Manifest, `mktemp`, install, temp `cmp`, `mv`, and live `cmp` failure matrix exited 0 in 107.7 s. |
| Four-link renewal contract | Missing `cert.pem` still allowed finalization to exit 0 in the 19.0 s RED run | Missing link, mixed generation, path mismatch, Nginx installer, wrong authenticator/webroot, missing renewal params, renewal success, and renewal rollback matrix exited 0 in 90.9 s; prior finalization compatibility slice exited 0 in 171.2 s. |
| Exact-SHA build context | Release artifact check failed because `BUILD_EVIDENCE_DIR` was absent; the old runtime then failed because its Git stub emitted no archive | Release artifact check exited 0 in 0.2 s; prior release runtime exited 0 in 33.4 s; real-Git checkout-race/`refs/replace`, producer-failure, escaping-symlink, evidence, and cleanup matrix exited 0 in 1.7 s. |
| Missing final newline | First final cohost run exited 1 in 365.516 s with `cannot publish canonical gitlab.rb include` | Focused no-final-newline regression exited 0 in 12.7 s; full cohost rerun exited 0 in 828.950 s. |
| Documentation contracts | Cohost verifier rejected the old separate renewal command; operations verifier rejected missing explicit launcher/evidence prose | Cohost source contracts, production runbook/release contracts, August/July plan checks, and literal eight-block parity exited 0. |

### Fresh final verification

| Command / check | Exit | Duration | Result |
| --- | ---: | ---: | --- |
| `npm.cmd run verify:cohost-ingress` | 0 | 828.950 s | Full isolated cohost matrix, including producer, Compose identity, frozen publication, four-link renewal, automatic rollback, and prior finalization regressions. |
| `npm.cmd run verify:operations-artifacts` | 0 | 59.771 s | `{ "ok": true, "checks": 101 }`, including real-Git exact archive context regressions. |
| `npm.cmd run verify:production-artifacts` | 0 | 0.404 s | `{ "ok": true, "checks": 61, "contracts": 2 }`. |
| `npm.cmd run verify:production` | 0 | 950.102 s | Full aggregate suite; expected negative-case API logs and the existing two multi-instance advisories only. |
| Bash `-n` for every changed `.sh` | 0 | 0.4 s static matrix | `bootstrap-ubuntu.sh`, `frame-operations.sh`, `release.sh`, and `switch-shared-ingress.sh` accepted. |
| Node `--check` for changed verifiers | 0 | 0.3 s static matrix | `verifyCoHostedIngress.js` and `verifyOperationsArtifacts.js` accepted. |
| EN/ZH cohost fenced parity | 0 | 0.3 s | Eight byte-identical blocks. |
| `git diff --check` | 0 | 0.3 s | No whitespace errors. |
| Protected-file diff | 0 | included above | No output for `a.md`, `baozhen.md`, or `prompt.md`. |
| Leaked `.frame-*` directory check | 0 | 0.3 s | `frame_temp_leaks=0`. |

The aggregate suite emitted expected negative-case API logs for 400, 401, 403, 404, and 409 responses plus the existing advisories that the in-memory session store and local uploads are unsuitable for multi-instance deployment. The aggregate exit status was 0.

### Credential and secret boundary

- No credential, webhook value, certificate/private-key material, production environment value, public IP, database content, cloud key, or deploy-token value was added to source, logs, fixtures, or this report.
- `/etc/frame/production.env` remains outside the checkout under root-only ancestry. No release archive, build context, snapshot, evidence file, runbook, or verifier reads or records its values.
- The non-login `frame-deploy` identity performs only replacement-disabled approved Git operations. Root owns temporary build archives/contexts, immutable operations snapshots, build evidence, and production secrets.
- `--prepare-first` remains no-network/no-fetch. Ordinary releases retain the explicit command-scoped private-Git credential boundary for fetch, then build from the approved fetched commit object rather than checkout bytes.

### Commits

- `f2dddfe` - `ops: close deployment publication races`
- `717f34e` - `docs: align immutable deployment operations`
- Report-only commit to follow: `docs: record task 5 fix round2`

Protected files `a.md`, `baozhen.md`, and `prompt.md` were not modified. The final live ECS/cloud acceptance steps remain intentionally unexecuted and must not be marked PASS from this local evidence.

---

## Fix round3

### Finding closed

The August cohost plan's one-time strict root shell verified the approved SHA and checkout/bootstrap metadata but then directly executed `/srv/frame/app/deploy/scripts/bootstrap-ubuntu.sh`. The cohost verifier covered only the paired runbooks, so it did not protect the plan's root execution boundary.

The plan now documents a chicken-egg-safe bridge inside that same strict root shell. It verifies both checkout scripts and the exact clean replacement-disabled SHA, creates/locks only the non-login `frame-deploy` identity needed by the launcher's Git boundary, proves that identity sees the same clean SHA, atomically publishes the verified fixed launcher as root, installs the candidate snapshot through `frame-operations install <sha>`, and dispatches `FRAME_SHARED_INGRESS=true frame-operations bootstrap <sha>`. It never directly executes checkout bootstrap bytes.

### TDD evidence

- RED command: focused compilation of `server/scripts/verifyCoHostedIngress.js` through the static plan contracts.
- Exact focused invocation for that static plan-contract scope appears below.

```powershell
@'
const fs = require("fs");
const path = require("path");
const file = path.resolve("server/scripts/verifyCoHostedIngress.js");
const source = fs.readFileSync(file, "utf8");
const end = source.indexOf("\nfunction makeHarness");
if (end < 0) throw new Error("focus marker missing");
new Function("require", "__dirname", source.slice(0, end))(require, path.dirname(file));
console.log(JSON.stringify({ ok: true, scope: "august-plan-contract" }));
'@ | node
```

- RED result: exit 1 in 0.2 s with `The cohost plan bootstrap bridge must install the approved root-owned snapshot through the launcher`; the failure output showed the direct `/usr/bin/bash /srv/frame/app/deploy/scripts/bootstrap-ubuntu.sh` command.
- Minimal implementation: added one August-plan bootstrap-block contract and changed only the August cohost plan's Step 2 chicken-egg wording, Step 3 strict shell, and its matching expected-result paragraph.
- GREEN: the same focused plan contract exited 0 in 0.2 s.
- Static checks: `node --check server/scripts/verifyCoHostedIngress.js` exited 0; the extracted Step 3 fenced block passed Bash `-n`; `git diff --check` exited 0; direct checkout-bootstrap search reported `direct_checkout_bootstrap=0`; protected-file diff was empty.
- No full suite was rerun because this round changes only one human plan plus its focused static contract and the task report.

No real ECS, cloud, Docker, Nginx, GitLab, Certbot, database, remote Git, push, or remote-query operation was executed. No credential, production value, public IP, or private-key material was read or recorded.

### Commit

- Focused Fix round3 commit to follow: `docs: dispatch cohost bootstrap through launcher`.

---

## Fix round4

### Findings closed

1. The first-bootstrap bridge now reads the fixed launcher directly from the approved replacement-disabled exact Git object with `cat-file blob "$CANDIDATE_SHA:deploy/scripts/frame-operations.sh"`. Root stages those bytes in `/usr/local/sbin`, enforces `root:root 0755`, checks Bash syntax, and atomically renames the same-directory temporary into `/usr/local/sbin/frame-operations`. It never installs or compares launcher bytes through the checkout pathname.
2. The root-owned checkout remains `root:frame-deploy 0750` until the snapshot bootstrap's terminal ownership handoff. Both explicit deploy-identity probes and the launcher's unified `run_trusted_git` wrapper use only command-scoped `-c safe.directory=/srv/frame/app`, while retaining `sudo -u frame-deploy`, `--no-replace-objects`, and `--no-optional-locks` on status calls. No global or system Git configuration is written.
3. The Fix round3 section now records the exact focused plan-contract invocation instead of only describing it.

### Exact RED/GREEN evidence

The August-plan contract was run with:

```powershell
@'
const fs = require("fs");
const path = require("path");
const file = path.resolve("server/scripts/verifyCoHostedIngress.js");
const source = fs.readFileSync(file, "utf8");
const end = source.indexOf("\nfunction makeHarness");
if (end < 0) throw new Error("focus marker missing");
new Function("require", "__dirname", source.slice(0, end))(require, path.dirname(file));
console.log(JSON.stringify({ ok: true, scope: "august-plan-contract" }));
'@ | node
```

RED output, before changing the plan or launcher, was exit 1 in 0.2 seconds:

```text
AssertionError [ERR_ASSERTION]: Cohost plan bootstrap trust boundary failed:
launcher bytes must come directly from the approved exact Git object, never the checkout path
root-owned checkout probes must use a command-scoped safe.directory override under frame-deploy
actual: [
  'launcher bytes must come directly from the approved exact Git object, never the checkout path',
  'root-owned checkout probes must use a command-scoped safe.directory override under frame-deploy'
]
expected: []
```

GREEN output from the identical command was exit 0 in 0.2 seconds:

```text
{"ok":true,"scope":"august-plan-contract"}
```

The real-Git ownership regression was run with:

```powershell
@'
const fs = require("fs");
const path = require("path");
const file = path.resolve("server/scripts/verifyOperationsArtifacts.js");
const source = fs.readFileSync(file, "utf8");
const end = source.indexOf("\nfunction verifyCertbotDeployHookRuntime");
if (end < 0) throw new Error("focus marker missing");
const focused = source.slice(0, end) + `
const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "frame-root-operations-focus-"));
try {
  verifyRootOperationsRuntime(temporaryRoot);
} finally {
  fs.rmSync(temporaryRoot, { recursive: true, force: true });
}
`;
new Function("require", "__dirname", focused)(require, path.dirname(file));
console.log(JSON.stringify({ ok: true, scope: "root-operations-runtime" }));
'@ | node
```

RED output, before adding the unified command-scoped override, was exit 1 in 0.5 seconds. The fixture uses real Git with `GIT_TEST_ASSUME_DIFFERENT_OWNER=1` and exposed the standard ownership rejection:

```text
AssertionError [ERR_ASSERTION]: The frame-deploy Git wrapper must narrowly allow the root-owned checkout: fatal: detected dubious ownership in repository at 'C:/Users/EDY/AppData/Local/Temp/frame-root-operations-focus-5Zzlly/root-operations/repo'
To add an exception for this directory, call:

        git config --global --add safe.directory C:/Users/EDY/AppData/Local/Temp/frame-root-operations-focus-5Zzlly/root-operations/repo

128 !== 0
```

The test deliberately did not follow Git's suggested persistent-global command. GREEN output from the identical command after the one-line wrapper change was exit 0 in 18.8 seconds:

```text
{"ok":true,"scope":"root-operations-runtime"}
```

### Focused verification

| Command / check | Exit | Duration | Result |
| --- | ---: | ---: | --- |
| August-plan focused command above | 0 | 0.2 s | `{"ok":true,"scope":"august-plan-contract"}` |
| Root-operations artifact plus real-Git runtime focus (same extraction, calling both `verifyRootOperationsArtifact()` and `verifyRootOperationsRuntime()`) | 0 | 19.0 s | `{"ok":true,"scope":"root-operations-artifact-and-runtime"}` |
| `npm.cmd run verify:operations-artifacts` | 0 | 61.9 s | `{"ok":true,"checks":101}` |
| `node --check server/scripts/verifyCoHostedIngress.js` | 0 | included in 0.3 s syntax pair | No output |
| `node --check server/scripts/verifyOperationsArtifacts.js` | 0 | included in 0.3 s syntax pair | No output |
| `bash -n deploy/scripts/frame-operations.sh` | 0 | included in 0.4 s Bash pair | No output |
| Extracted August-plan Step 3 fenced block piped to `bash -n` | 0 | included in 0.4 s Bash pair | No output |
| `git diff --check` | 0 | included in 0.3 s repository pair | No output |
| `git diff --name-only 7ede855 -- a.md baozhen.md prompt.md` | 0 | included in 0.3 s repository pair | No output; all protected files remain unchanged |

No aggregate, full cohost, ECS, Docker daemon, Nginx, GitLab, Certbot, PostgreSQL, OSS, cloud/provider, DNS, credential, remote Git, push, or remote-query operation was run. No secret, private-key material, production value, or public IP was read or recorded.

### Commit

- Focused Fix round4 commit to follow: `ops: harden first bootstrap Git boundary`.
