# Reproducible Single-ECS Deployment Workflow

Use this workflow only for the approved Ubuntu 24.04 ECS. GitLab formerly shared this host and was retired on 2026-11-17; historical coexistence stages below are not instructions to recreate it. Use the verified image-package path for subsequent delivery without GitLab. The production authority is an exact full lowercase Git SHA, never a branch name, tag alone, or `latest`. Current production is `d8e3e771b25949565b230cbe2f45695bd67eaa44`; the failure recovery target for the approved 2026-11-27 transparency release is `9dc84c6556b5d2dbf259342ccf14f3ee3220c26d`. Future releases or rollbacks still consume their own gates.

Every privileged FRAME deployment action after bootstrap is dispatched through `sudo /usr/local/sbin/frame-operations`; do not run a checkout `deploy/scripts/*`, Compose release command, backup, restore, or ingress-switch script directly. Use the authoritative [production runbook](../../../../docs/operations/frame-production-runbook.md) and [shared-ingress runbook](../../../../docs/operations/frame-gitlab-cohost-runbook.md) for their full, reviewed command blocks.

## Frontend overlay prerequisite

The 2026-11-16 explicitly approved frontend-package exception was removed before
the successful 2026-11-17 full-image trial. After the 2026-11-27 transparency release, both frontend and backend are served by
`d8e3e771b25949565b230cbe2f45695bd67eaa44`; frontend state is absent.
Historical recovery evidence remains under `/var/www/frame-frontend`.
Installed operations 90a9bf84 enforce an overlay guard and a shared release lock.

Before any ordinary full-image release, rollback, ingress finalization or
operations-snapshot replacement, inspect `/var/www/frame-frontend/state.json`.
If it exists, stop and review the frontend ledger/backup. Under applicable
authorization, repeat the verified frontend rollback until state is absent and
the backend's static files are public again; then repeat the ordinary preflight.
Do not publish a new backend beneath an old frontend or silently overwrite the
approved frontend Nginx include. A frontend verb and enforced backend-launcher
guard must be reviewed and installed before this becomes a default workflow.
The pilot approval does not grant standing exceptions to the root launcher.

The confirmed image-package delivery uses `frame-operations release
--confirm-mihomo-route-refresh --image-package <root-owned-package>
<approved-package-sha256> <approved-full-source-sha>` from the installed 90a9bf84
snapshot. It validates package/OCI identity and capacity, performs the existing
verified backup, imports without a production build or GitLab fetch, and reuses
the existing activation, route-readiness and failure-recovery gates. Live assets
are preserved in `/srv/frame/template-assets`; activation and recovery copy only
Mint `boot.js` and `theme.css` from the selected image. Retain root-only template
and UI snapshots, and verify all other asset digests remain unchanged. See the
ledger for the exact trial artifacts and evidence; this record is not a standing
approval for a different package or application.

## Independent approvals

The [architecture and authorization gates](architecture-and-authorization-gates.md) reference is the authoritative matrix. Passing one gate never authorizes another. Never record secrets, certificate keys, GitLab credentials, public IP addresses, database content, signed URLs, or private object contents.

| Gate | Required approval fields when consumed below |
| --- | --- |
| Git push | Exact remote, branch, and commit range. |
| Exact-SHA release or rollback | Immutable commit SHA, target environment, and release or rollback action. |
| GitLab downtime | Affected GitLab service, downtime window, and recovery owner. |
| First-release resume | Resume the paused first release only after its recorded checkpoint and evidence are reviewed. |
| Database restore | Target database, approved backup or snapshot, and restore procedure. |
| OSS mutation | Bucket, object scope, and mutation. |
| Administrator or account mutation | Account or administrator change and intended scope. |
| Paid provider request | Provider, request, cost-bearing action, and cost owner. |
| Mihomo Stage A installation | Install the Stage A components on the named target. |
| Mihomo Stage B TUN routing | Enable Stage B TUN routing on the named target and accept its network impact. |
| Mihomo Stage B configuration update | Name the target ECS, immutable operations snapshot SHA, `mihomo-stage-b-update` action, and accepted brief Mihomo/TUN/DNS restart. Also consume the timer/service gate for the transaction's temporary `enable` then `disable` lifecycle of `frame-mihomo-rollback.timer`. |
| Mihomo Stage B route refresh | Restart `mihomo.service` after FRAME app recreation on the named target and accept the brief TUN/DNS rebuild; approve each affected release, rollback, or first-release resume separately. |

## Candidate modes

Run the reviewed `scripts/check-local-candidate.ps1` from the current authoritative repository. Ordinary mode defaults to that repository and accepts only a clean exact candidate for which local `main` is an ancestor. Production hotfix mode points the reviewed checker at the isolated candidate worktree explicitly because a production-based candidate does not yet contain the new checker:

```powershell
./scripts/check-local-candidate.ps1 -RepositoryRoot <candidate-worktree> -CandidateSha <candidate-sha> -HotfixBaseSha <current-production-sha>
```

The checker code remains outside and read-only against the candidate; it must not copy itself into or modify the hotfix worktree. The hotfix base must equal the current production SHA recorded by the checker, deployment evidence ledger, and production configuration inventory. The candidate must be its single direct non-merge child and the range must contain exactly one commit. Both modes preserve the clean/unchanged candidate checks and run encoding, production-artifact, and operations-artifact verification.

Shared-ingress evidence is path-sensitive in hotfix mode. When the exact diff leaves `.agents/`, `deploy/`, `docs/operations/`, the cohost and operations verifiers, and root build/package descriptors unchanged, the checker records `verification: cohost_ingress: inherited_unchanged_from_production`; this reuses only the accepted ingress evidence of the exact production base. If any sensitive path changes, the reviewed verifier reads artifacts from `-RepositoryRoot`, uses one uniquely owned system temporary fixture directory, and must pass. A passing or inherited result is still not a push or release approval.

## Linear gates

| Stage | Required input and action | Expected marker | Rollback marker | Stop condition |
| --- | --- | --- | --- | --- |
| 1. Protect the local tree | Candidate worktree; run a non-mutating status check including untracked files. | Clean status. | No rollback; leave the tree unchanged. | Any tracked or untracked path is reported. |
| 2. Prove candidate graph | Run the local checker in ordinary mode for a `main` descendant, or explicit production hotfix mode for one direct non-merge child of the recorded current production SHA. | The checker reports `candidate_mode`, clean/unchanged exact SHA evidence, and successful repository verification. | No rollback. | The selected graph mode fails; do not move refs, merge, rebase, broaden the release, or bypass the checker to make it fit. |
| 3. Approve the exact SHA | Exact-SHA release/rollback approval naming the immutable 40-character lowercase commit SHA, target ECS environment, and release or rollback action; operations candidate equals that SHA. | Approval record equals the local resolved commit; current/rollback references remain the SHAs above. | Retain the prior approved SHA. | A short SHA, tag without independent full-SHA evidence, branch, `latest`, or disagreement. |
| 4. Push gate | Git-push approval naming the exact remote, branch, and commit range; push only that reviewed range. | Remote ref resolves to the approved full SHA. | No force push or remote-history rewrite. | Remote/branch/range differs, push is rejected, or a credential would be persisted. |
| 5. ECS checkout/fetch | Approved ECS session and command-scoped credential process; Git runs as `frame-deploy`. Fetch/check out only the approved SHA without storing a token in URL, config, environment file, script, or history. | `HEAD^{commit}` equals the approved SHA and `status --porcelain` is empty. | Remove only the transient credential mechanism; preserve checkout and evidence. | Dirty checkout, unresolved SHA, persistent credential, unsafe ownership, or unapproved fetch source. |
| 6. Diagnose image retrieval | Exact image name/tag and a trusted official digest. Diagnose official registry retrieval first; use an approved proxy only when its immutable digest matches the trusted official digest. | Recorded non-secret digest matches the selected image; no `latest`. | Retain known-good local image/digest. | Unknown, mismatched, mutable, or proxy-only-unverified digest. |
| 7. Install root snapshot | Root snapshot/bootstrap gate naming the target ECS, immutable commit SHA, `install` action, and intended host scope; the gate must match the exact clean checkout. **Existing host:** run `sudo /usr/local/sbin/frame-operations install <sha>`. **Fresh host:** when the launcher is absent, use only the production runbook's one-time audited bootstrap bridge: it validates the root-owned checkout/interpreter and exact SHA, then installs the exact root snapshot and launcher. This is the sole initial bridge, not a second deployment mechanism. | `root operations installed: <sha>`; `/usr/local/lib/frame-operations/current` resolves to that snapshot and `manifest.sha256` verifies. | Previous validated snapshot remains recoverable; do not hand-edit `current`. | The Root snapshot/bootstrap gate is absent or mismatched, or the snapshot SHA, manifest, ownership, or resolved path differs. |
| 8. Bootstrap | Exact approved SHA, approved ECS, root-owned clean initial checkout, and the Root snapshot/bootstrap gate from the authorization matrix. **Fresh host:** do not rerun bootstrap; verify the Stage 7 audited bridge completed, including launcher/snapshot, Nginx, and timer markers. **Existing host:** run `sudo /usr/local/sbin/frame-operations bootstrap <sha>`. | Root launcher exists; bootstrap is complete; shared ingress leaves Nginx stopped; FRAME timers remain disabled. | Bootstrap fails closed; preserve host state and evidence. | Fresh-host Stage 7 completion cannot be verified, or any host/check-out/path/approval condition differs. |
| 9. Configure the protected environment | Protected-environment modification gate naming the target ECS, protected configuration change, approved value-entry procedure, and intended scope; the gate must match this change. Supply all keys from `deploy/env/production.env.example`; values are entered only in the approved protected root session. | `/etc/frame` is real `root:root 0700`; `/etc/frame/production.env` is real `root:root 0600`; `namei` ancestry is safe. | Preserve the last verified root-only file; never copy values into evidence. | The Protected-environment modification gate is absent or mismatched, a key is missing, the path is unsafe/linked, owner/mode is wrong, or any secret leaks to shell history or record. |
| 10. Prepare first release | Exact-SHA release approval naming the immutable first-release SHA, target ECS, and `release` action; bootstrap and ingress preflight are complete. Run `sudo /usr/local/sbin/frame-operations release --prepare-first <sha>`. | `frame-app` is stopped with both OCI labels equal `<sha>`; PostgreSQL is initialized/healthy; `/srv/frame/releases/state` is absent. | Preserve stopped prepared app and database for resume; do not use ordinary first release. | Any state file exists, labels/containers differ, PostgreSQL is unhealthy, or the release gate is absent. |
| 11. Cut over shared ingress | Successful preflight, healthy GitLab, stopped Nginx, approved candidate SHA, and GitLab-downtime approval naming the affected GitLab service, downtime window, and recovery owner. Run `sudo /usr/local/sbin/frame-operations switch --preflight`, then `sudo /usr/local/sbin/frame-operations switch --apply --confirm-gitlab-downtime`. | `shared ingress preflight passed`; successful apply prints one exact `/srv/gitlab/admin-backups/<UTC-stamp>/shared-ingress` directory and GitLab is healthy on loopback. | The printed directory is the rollback marker; post-stop failure triggers automatic restoration. | Any preflight mismatch, missing deterministic directory, unhealthy GitLab, or incomplete downtime gate. |
| 12. Issue certificates | Certificate issuance/shared-ingress finalization gate naming the target ECS, exact domain set, approved candidate SHA, `issue` action, and intended scope; the gate must match both exact domains and candidate. Require functioning webroot bootstrap sites, DNS approved to the ECS, and configured root-only operations email. Follow the certificate block in the shared-ingress runbook without an Nginx-rewriting Certbot mode. Any GitLab interruption also requires the matching GitLab-downtime gate. | Both certificate lineages exist and are valid. | Use the exact ingress backup directory if the cutover must be reversed. | The Certificate issuance/shared-ingress finalization gate is absent or mismatched, any required GitLab-downtime gate is absent or mismatched, or issuance, DNS, webroot, lineage, or certificate/key consistency fails. |
| 13. Finalize ingress | Certificate issuance/shared-ingress finalization gate naming the target ECS, exact domain set, approved candidate SHA, `finalize` action, and intended scope; the gate must match the exact ingress backup directory and candidate snapshot. Require both validated certificate lineages and the validated staging manifest. Run `sudo /usr/local/sbin/frame-operations switch --finalize <exact-directory>`. Any GitLab interruption also requires the matching GitLab-downtime gate. | Final sites and TLS policy are byte-verified, Nginx reloads, and the integrated renewal dry-run/deploy-hook proof passes. | Automatic ingress rollback remains the failure behavior until finalization succeeds. | The Certificate issuance/shared-ingress finalization gate is absent or mismatched, any required GitLab-downtime gate is absent or mismatched, the backup directory is noncanonical/linked, or any lineage, renewal, manifest, Nginx, or final-success check fails. |
| 14. Resume the prepared release | The same SHA from stage 10, stopped unpublished app, initialized PostgreSQL, completed ingress finalization, and explicit first-release-resume approval after checkpoint/evidence review. The baseline backup also consumes an OSS-mutation approval: bucket `heci-002`, object scope `frame/backups/postgres/...`, mutation `PutObject`. If Mihomo Stage B is already active, also consume the route-refresh gate and run `sudo /usr/local/sbin/frame-operations release --confirm-mihomo-route-refresh --resume-first <sha>`; otherwise run the command without the confirmation option. | Loopback and public health identify `<sha>`, baseline backup succeeds, and release state is atomically published. With active Stage B, Mihomo restarts after every app recreation and host/container non-billed APIMart TLS passes before health/state publication. | On failure the app stops, state remains absent, and the same exact recovery remains eligible. | Any missing resume/OSS/required route-refresh gate or prepared-state, TLS, health, backup, or publication mismatch. |
| 15. Functional acceptance | The running exact SHA and separately authorized disposable acceptance data/users. Account mutation approval names the account/administrator change and intended scope. Before any application upload/delete, obtain OSS-mutation approval for bucket `heci-002`, exact `frame/` object scope, and `PutObject` or `DeleteObject` mutation. Complete the release acceptance checklist without recording sensitive values. | Required records are `PASS` with non-secret evidence tied to the same SHA. | Block traffic/rollout and retain evidence; do not alter state to claim success. | Any absent account/OSS gate, authentication, private-object, tenant-isolation, health, or acceptance failure. |
| 16. Verify backup | Running exact release and backup authorization. Obtain OSS-mutation approval naming bucket `heci-002`, object scope `frame/backups/postgres/...`, and `PutObject`; run `sudo /usr/local/sbin/frame-operations backup`. | Non-secret success marker records an approved `frame/backups/postgres/...` key and independently checked SHA-256. | Verified local artifact and OSS object are retained under policy; no automatic database restore. | Missing OSS gate, backup, checksum, immutable image tag, or upload verification fails. |
| 17. Run isolated restore drill | Explicit database-restore approval naming target database `frame_restore_drill`, approved backup key/snapshot, and `sudo /usr/local/sbin/frame-operations restore` drill procedure; optional explicit cleanup confirmation. Run `sudo /usr/local/sbin/frame-operations restore <key> <sha256> [--confirm-drop]`. | `frame_restore_drill` restores with nonzero record and active-admin counts; restore success marker is written. | The drill database/role is preserved for review unless explicit confirmed cleanup is used; production database is never restored. | Invalid key/checksum, unsafe dump, failed isolation, missing records/admin, or absent restore gate. |
| 18. Enable timers | Successful first-release acceptance, backup, and restore evidence; Timer/service enablement or disablement gate naming the target ECS, each unit (`frame-backup.timer` and `frame-health.timer`), `enable` action, schedule or service effect, and intended scope. The recurring backup timer separately consumes the OSS mutation gate naming bucket `heci-002`, object scope `frame/backups/postgres/...`, and `PutObject`. Enable and inspect only those units per the production runbook. | Both timers are enabled and show next runs. | Disable only the affected timer under operations approval; preserve its logs and markers. | The Timer/service enablement or disablement gate is absent or mismatched, the recurring OSS mutation gate is absent or mismatched, any prior acceptance/backup/restore gate is incomplete, or either timer is invalid. |
| 19. Observe | Active timers, Nginx log rotation, notification hook, and health baseline. Use `sudo /usr/local/sbin/frame-operations check` and non-secret service status. | `frame-health` reports `status: ok`; backup freshness is at most 36 hours; certificate has more than 14 days; disk is below warning threshold. | Keep the service baseline and investigate; do not restart unrelated services. | Unhealthy container set, public/loopback health failure, stale/future backup marker, certificate warning, disk warning/critical, or failed notification. |
| 20. Update release | Exact-SHA release approval naming a new immutable SHA, target ECS environment, and `release` action; clean fetched checkout, validated root snapshot, and verified pre-update backup. The release backup also requires OSS-mutation approval naming bucket `heci-002`, object scope `frame/backups/postgres/...`, and `PutObject`. If Mihomo Stage B is active, separately approve its route refresh and run `sudo /usr/local/sbin/frame-operations release --confirm-mihomo-route-refresh <sha>`; otherwise run without the option. | Exact archive build evidence, healthy matching labels/health, verified backup, and atomically updated release state. With active Stage B, Mihomo restarts after each candidate or recovery app recreation and host/container non-billed APIMart TLS passes before FRAME health. | Release recovers the recorded app/state or stops explicitly; recovery also refreshes the active route; database restore is not part of update rollback. | Missing release/OSS/required route-refresh gate, SHA/archive/label/TLS/health/backup/state mismatch, or destructive schema requirement. |
| 21. Roll back application | Exact-SHA rollback approval naming immutable SHA `d04dda31c5c5048c2694b6cb1469cf38b028b98f`, target ECS environment, and `rollback` action; the approved local rollback image exists. If Mihomo Stage B is active, separately approve its route refresh and run `sudo /usr/local/sbin/frame-operations release --confirm-mihomo-route-refresh --rollback d04dda31c5c5048c2694b6cb1469cf38b028b98f`; otherwise omit the confirmation option. | Both OCI labels, health, and atomically published state identify the rollback SHA; active Stage B also passes host/container non-billed APIMart TLS. | The release script restores original app version/state on activation failure or stops the app if recovery cannot be proven. | Missing rollback/required route-refresh gate, image absent/unverified, a database restore is implied, or TLS/state/health recovery fails. |
| 22. Clean evidence safely | Completed or stopped stage with a non-secret evidence record. Remove only transient credential helpers, temporary build/restore files, and operator-session secret copies through their owning procedure. | Required root-only evidence, release state, checksums, backups, manifests, logs, and exact ingress rollback directory remain available. | No rollback for deleted transients; never delete authoritative evidence as cleanup. | Cleanup would remove a backup, manifest, release state, rollback directory, root-only evidence, or could expose a secret. |

## Pre-activation protected-key preflight

Before any image build or activation, derive the required protected key names from the exact candidate's runtime initialization paths and the reviewed production inventory. Validate only these facts:

- `/etc/frame` and `/etc/frame/production.env` retain their required real-path, owner, and mode boundary;
- every required key occurs exactly once;
- non-secret identifiers equal their approved values;
- secret-valued entries are nonempty and match only their approved length or character-class contract;
- the candidate SHA, installed operations snapshot, and clean checkout still agree.

Never print an environment value, run `env`, source the file into an evidence-producing shell, or use `docker compose config` as proof. A missing key stops before build and activation. Adding or replacing a key consumes the protected-environment modification gate and uses a root-only pre-apply copy, a root-owned mode-0600 temporary file, atomic rename, presence/format-only verification, and rollback on failure.

## Isolated candidate-startup probe

Use this checkpoint after a candidate startup or health failure and before any production retry:

1. Require the exact already-built image and confirm the recorded production app is healthy. Do not stop or replace it.
2. Create uniquely named disposable Docker network, PostgreSQL, and candidate containers. Generate the database password in the child process only.
3. Override the candidate's diagnostic `DATABASE_URL` so it can never reach production PostgreSQL. Preserve the rest of the protected environment without printing it.
4. Use bounded `pg_isready` inside the disposable PostgreSQL container. Do not assume a plain `postgres:16-alpine` container has a Docker healthcheck.
5. Bind the disposable candidate only to a different loopback port. Validate the complete health JSON, PostgreSQL storage identity, and the expected exact SHA. Make zero provider requests.
6. Run strict mode inside a bounded child shell, not the interactive Workbench parent. An EXIT trap removes only the exact disposable containers and network and unsets the process secret.
7. Require an explicit cleanup marker and independent absence checks. Preserve only a sanitized classification such as missing required key, storage initialization failure, health mismatch, or PASS.

An isolated PASS narrows the failure boundary; it is not release authorization. Before retrying production, obtain every applicable mutation gate again or confirm that the existing gate explicitly remains valid for the same target, action, and exact SHA. A failed release must keep the authoritative release state unchanged and recover the recorded app without a database restore.

## Invariants

- Do not make security-group, DNS, OSS/RAM, paid-model, or network-routing changes under this workflow without their own approval.
- Never use a production database restore as part of application rollback. A restore is an isolated, separately authorized drill or change.
- Do not manually edit `/srv/frame/releases/state`, the root operations snapshot, Nginx ingress backup, or certificate lineage.
- Record only exact SHA, digest, health, timer, certificate, checksum, and root-only evidence-location markers.
- Mihomo authorization is not a generic routing gate: Stage A installation, first-time Stage B TUN routing, an in-place Stage B configuration update, and each post-recreation Stage B route refresh are distinct approvals with their own named target and accepted network impact.
