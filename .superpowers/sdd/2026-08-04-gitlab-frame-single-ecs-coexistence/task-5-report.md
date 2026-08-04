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

### Accepted non-blocking residual

`docker build /srv/frame/app` still has a checkout-context TOCTOU window after status validation. Closing it requires building from an exact-SHA archive rather than the checkout directory; that broader build-pipeline redesign remains outside the ruled minimal scope and is recorded as the accepted residual.
