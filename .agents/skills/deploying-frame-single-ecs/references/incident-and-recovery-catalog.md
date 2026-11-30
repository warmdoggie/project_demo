# Incident and Recovery Catalog

Use this catalog for diagnosis and recovery only. Perform read-only checks first and obtain the applicable authorization gate before a mutation. Record only non-secret conclusions, exact approved SHAs, trusted digests, and root-only evidence classes.

## Release build exhausts disk and prevents recorded-app recovery

**Symptom:** The image builds, then new and recorded app containers fail startup
with `ENOSPC`; public health returns 502. The release leaves authoritative state
unchanged and the recorded-image app stopped after failed recovery.

**Root cause:** Available space at the preflight did not cover peak release and
activation write demand. Observed usable space reached zero with ample free
inodes; release archive/context occupied about 1.55 GiB while Docker image and
build-cache storage remained allocated. Recreating the original image alone
could not restore service while its startup writes also failed.

**Read-only diagnosis:** Compare authoritative state, both app OCI labels, startup
error code, free blocks/inodes, exact release temporary usage, Docker cache
reclaimability and the launcher's cleanup/recovery markers. Preserve backups,
rollback images, database and root evidence. A completed build does not prove
activation has enough disk headroom.

**Authorized fix:** The user paused the new release and selected original-version
recovery only. Under an explicit exception for the missing maintenance/start
launcher verbs, verify the existing container's original exact SHA, reclaim only
unused build cache with `docker builder prune --force`, then `docker start
frame-app`. Do not retry the candidate while the user pause is active.

**Acceptance:** The before/after health probe changed from 502 to 200 and identified
original SHA `d04dda31c5c5048c2694b6cb1469cf38b028b98f`. Loopback/public health,
runtime SHA and five public asset digests matched; PostgreSQL/GitLab stayed healthy
with unchanged container identities. Available space was 1343 MiB after recovery.
Root evidence: `/srv/frame/logs/conversation-original-restore-d04dda31.json`.
Future release capacity remains unresolved.

**Forbidden:** Do not prune volumes, databases, backups, protected rollback images
or authoritative evidence; bypass the root launcher without an explicit scoped
exception; change disk capacity without its own authorization; or resume a
user-paused release merely because the original service recovered.

### Image-package capacity guard before the 2026-11-26 model release

The package preflight needed 3,220,722,775 bytes while only about 2.06 GiB was
free. The running application was healthy and had not been replaced. Read-only
Docker inventory identified an unused older 35f8e8d4 image with 1.747 GB unique
space, separate from the current and previous release images. Its retained
local OCI package matched the historical SHA-256.

Separate explicit approval named only that exact historical image removal.
The guarded cleanup checked every container reference and retained image ID,
removed the exact tag without force or prune, then rechecked container state
and health. Free space rose to 3,960,270,848 bytes. The approved exact-SHA
release subsequently passed the unchanged capacity guard and full acceptance.
Evidence is `/srv/frame/releases/apimart-models-20261126/approved-image-cleanup.json`.
Do not weaken the capacity guard, delete current/previous images or volumes,
or generalize this one-image approval into recurring cleanup authority.

## Release wrapper corrupts a full base SHA during text substitution

**Symptom:** A temporary release wrapper rejects its base-state assertion before
calling the privileged release launcher; the recorded application remains healthy.

**Root cause:** Replacing a short display prefix across the whole generated wrapper
also rewrote the beginning of its separately inserted full base SHA.

**Read-only diagnosis:** Compare the wrapper's complete target/base constants with
the exact manifest and authoritative release state; check whether the launcher ran.

**Authorized fix:** Replace only the base constant, validate both full immutable
identities, and rerun within the same authorized target/action scope.

**Acceptance:** The corrected wrapper and sole launcher exit zero; state, image
labels, public health, backup and temporary-authentication cleanup all verify.

**Forbidden:** Do not relax the assertion, alter authoritative state, or substitute
short SHAs to force the wrapper past its guard.

## Provider route failure rejects release or removes healthy application availability

### Symptom

Release activation fails after app recreation and Mihomo refresh; recovery may
stop the recorded app even though PostgreSQL and exact-SHA app HTTP health work.

### Root cause

Container APIMart TLS was a single attempt outside the bounded readiness loop.
Recovery reused provider-dependent activation and stopped before independently
checking recorded-app availability. Regression tests demonstrated both defects;
older production logs do not identify their exact historical readiness stage.

### Read-only diagnosis

Compare authoritative state, OCI/runtime identity, loopback/public health,
database health, fixed readiness-stage markers and non-billed host/container
TLS. Use only sanitized counts for protected Mihomo logs. Repeat independent
TLS connections: a successful reused HTTP connection alone cannot prove route
stability.

### Fix

Release `5573a19c2a8bb575f9a43b188cbb5237dab5169e` places container TLS in
the bounded readiness loop. On activation failure, preserve availability only
after original app configuration, recorded OCI/runtime identity, database/app
health and exact-SHA loopback/public responses all pass. A failed provider route
still rejects the candidate and preserves authoritative release state.

### Acceptance

Transient-TLS and degraded-route recovery regressions passed, including negative
identity/HTTP-version cases. The approved production release exited 0; independent
state, image, runtime, manifest, health, backup and credential-cleanup checks
passed. Post-release fresh TLS still failed 3 of 6 attempts with matching Mihomo
APIMart dial deadlines: application deployment succeeded; route stability and
paid-generation acceptance remain unresolved.

### Forbidden actions

Do not publish candidate state after failed provider readiness, retain an app
with mismatched identity/health, restore production PostgreSQL, bypass APIMart
through DIRECT, or replace the protected proxy configuration without its own
authorization. Do not describe successful deployment as permanent network repair.

## Production hotfix candidate policy failure

### Symptom

The local checker reports `hotfix_base_not_current_production`, `hotfix_merge_commit_rejected`, `hotfix_parent_mismatch`, `hotfix_commit_count_invalid`, or another candidate graph failure.

### Root cause

The requested production hotfix is not proven to be exactly one direct non-merge child of the current production SHA recorded consistently by the checker, deployment evidence ledger, and production configuration inventory.

### Read-only diagnosis

Inspect the exact candidate and base SHAs, sole parent, commit count, changed-file count, clean worktree, unchanged `HEAD`, and the three tracked production-SHA records. Do not move a ref or modify the candidate to manufacture passing evidence.

### Fix

Recreate the candidate from the recorded production SHA with one reviewed commit, or use the ordinary `main`-descendant path when the intended release actually includes current `main`. Re-run the checker in the matching mode.

### Acceptance

The checker reports `candidate_mode: production_hotfix`, matching production and hotfix base SHAs, one direct commit, a clean unchanged candidate, successful repository verification, and `local_candidate: ok`. Shared-ingress verification either passes for a sensitive-path change or reports `inherited_unchanged_from_production` when the exact application-only diff leaves every protected ingress/operations path unchanged.

### Forbidden actions

Do not bypass the checker, move `main`, merge or rebase merely to satisfy ancestry, create a merge-and-revert candidate, broaden the release to unrelated changes, or infer push/release authority from a passing check.

## Docker manifest retrieval or proxy-digest mismatch

### Symptom

An image cannot be retrieved, or cannot be trusted after a registry proxy returns a manifest or digest that differs from the official registry.

### Root cause

The required base is absent locally, registry retrieval is unavailable, or the proxy artifact is not proven identical to the official immutable image. On 2026-11-09, `node:22-bookworm-slim` was absent from ECS cache, tag resolution reported not found, the existing mirror returned 500 for its immutable digest, and official retrieval ended with EOF. This was a validation-environment limitation, not an application or candidate defect.

### Read-only diagnosis

Compare the official manifest digest, proxy manifest digest, and any local image identity for the exact image and platform. Use digest-only registry inspection and local image or container identity fields that do not parse or print protected environment values. Do not use `docker compose config` (including `--no-interpolate`) as evidence: it can parse a protected environment file.

### Fix

Use official retrieval when available; otherwise use an approved proxy artifact only when its immutable digest equals the official digest. Pin the resulting digest. An already verified local official image can instead be exported for the target platform and transferred through the approved ECS session: compare its config and every decompressed layer with the official manifest/config, verify the complete transferred archive SHA-256 and safe file boundary before import, then verify the imported image's full identity and platform. Continue the same approved SHA through the standard root launcher; do not skip its exact archive build.

### Acceptance

The selected image has one recorded trusted digest matching the official source and no mutable tag is used as the release identity. The 2026-11-09 recovery imported the locally tested official linux/amd64 manifest `sha256:a17d50af28002a160548bd4225b3cfcb12c5efcb171f79e68758f2885fb1b066`; the standard release and independent application, backup, network and cleanup acceptance then passed. The temporary transfer archive was removed; Docker and proxy configuration remained unchanged.

### Forbidden actions

Do not retry arbitrary mirrors, use `latest`, change the Docker daemon, or restart Docker or GitLab to work around a mismatch.

## PostgreSQL image retrieval failure

### Symptom

The PostgreSQL image is unavailable or cannot be verified before initialization or release.

### Root cause

Image retrieval or identity has not met the same immutable-digest requirement while PostgreSQL state must be preserved.

### Read-only diagnosis

Inspect the intended image identity, existing `frame-postgres` state, and container health without starting, deleting, pulling, or rebuilding containers. Do not use `docker compose config` (including `--no-interpolate`) as evidence: use only digest and image/health fields that do not parse or print protected environment values.

### Fix

Resolve the retrieval issue through a trusted, digest-verified source, then use the reviewed operations path. Before any data-carrying PostgreSQL image replacement or rebuild, collect backup presence and freshness evidence. That evidence does not authorize a write: the OSS mutation approval remains independent for any backup or release operation.

### Acceptance

The approved PostgreSQL image identity is verified and the expected container is healthy without data-loss action.

### Forbidden actions

Do not delete volumes, reinitialize PostgreSQL, substitute an unverified image, or stop GitLab.

## Shared-ingress ancestry or permission failure

### Symptom

Shared-ingress preflight cannot prove the approved candidate, root snapshot, or safe file ancestry and ownership.

### Root cause

The cohost procedure depends on an exact clean SHA, its installed immutable operations snapshot, and root-owned protected paths; a mismatch fails closed.

### Read-only diagnosis

Check the resolved approved SHA, clean checkout, snapshot manifest, `namei` ancestry, ownership/modes, Nginx syntax, and GitLab health.

### Fix

Restore the approved root snapshot and correct only the reviewed path boundary through the operations procedure, then rerun preflight.

### Acceptance

Preflight passes with GitLab healthy, Nginx in the expected pre-cutover state, and the candidate/snapshot identities aligned.

### Forbidden actions

Do not bypass ancestry checks, broadly change ownership, hand-edit the snapshot, or force an ingress cutover.

## GitLab 502 during cutover

### Symptom

GitLab returns 502 or is unhealthy after the shared-ingress apply step.

### Root cause

The post-stop cutover has not completed a healthy loopback GitLab and validated Nginx upstream state.

### Read-only diagnosis

Inspect GitLab health, published ports, Nginx syntax/status, and the exact ingress rollback directory produced by the apply step.

### Fix

Allow the apply failure handler to restore the original ingress. If manual recovery is authorized, use only the exact recorded rollback directory and verify GitLab stabilization.

### Acceptance

GitLab is healthy on its original ingress and Nginx remains stopped after rollback; resume is withheld until a reviewed cutover completes.

### Forbidden actions

Do not restart Docker or GitLab blindly, alter GitLab data, or invent a rollback path.

## Certbot lineage inconsistency

### Symptom

Certificate issuance, finalization, or renewal proof fails because a required lineage is absent, mixed, or inconsistent.

### Root cause

The final sites require each domain's certificate links and renewal configuration to describe one valid webroot-managed lineage.

### Read-only diagnosis

Check both domain lineages, certificate/key correspondence without reading key material, the webroot configuration, Nginx syntax, and renewal dry-run result.

### Fix

Issue separate webroot certificates for the exact domains and finalize only after the reviewed lineage checks pass.

### Acceptance

Each lineage's required links resolve to one numbered generation and integrated renewal with deploy hooks succeeds.

### Forbidden actions

Do not use a Certbot Nginx-rewriting mode, hand-edit certificate links, expose private keys, or finalize a partial lineage.

## First-release resume failure

### Symptom

The first cohost release is prepared but unpublished: `frame-app` is stopped and release state is absent.

### Root cause

The shared-host flow deliberately separates prepare, ingress cutover, and resume; an ordinary first release is not a substitute.

### Read-only diagnosis

Verify the exact prepared SHA on both OCI labels, initialized healthy PostgreSQL, stopped unpublished app, absent release state, and completed ingress finalization.

### Fix

After the first-release-resume and required OSS approvals, resume only that exact prepared SHA through the operations launcher.

### Acceptance

Loopback and public health identify the same SHA, the baseline backup succeeds, and release state is atomically published.

### Forbidden actions

Do not run the ordinary first-release command, publish state manually, fetch or rebuild during recovery, or restore the production database.

## Administrator password and database synchronization

### Symptom

The initial administrator cannot be accepted as secure until the temporary password is rotated and the persisted session/database behavior is verified.

### Root cause

Initial administrator values are protected bootstrap inputs; they do not replace the approved in-application password rotation and persistence checks.

### Read-only diagnosis

Use authorized disposable acceptance access to confirm the initial administrator exists, the old password is rejected after rotation, and the relevant persisted-session evidence is present without recording credentials.

### Fix

Rotate the temporary password through the approved administrator process, remove temporary secret copies, and complete the authorized database/session verification.

### Acceptance

The old password no longer works, the replacement works through the approved path, and the required persistence/invalidation checks pass.

### Forbidden actions

Do not print, commit, or reset passwords from shell history; do not edit database credential records directly.

## Private-object tenant-isolation failure

### Symptom

An ownership probe suggests one workspace could list, read, write, retry, delete, or resolve another workspace's private object.

### Root cause

Object access or workspace-root authorization is not being enforced end-to-end for the requested operation.

### Read-only diagnosis

Review only existing sanitized evidence and the recorded authorization state for the candidate SHA. Active probes are outside read-only diagnosis.

### Fix

Keep object keys scoped to the authorized workspace root and serve private reads through authenticated application access. Before A/B/admin upload, read, or delete probes, require disposable users and data, the Administrator or account mutation gate naming the account change and intended scope, and the OSS mutation gate naming the bucket, exact object scope, and mutation.

### Acceptance

With disposable users and data plus the same exact Administrator or account mutation and OSS mutation gates (bucket, object scope, and mutation), run A/B/admin upload, read, and delete probes on the same candidate SHA. A and B cannot cross-read or cross-write; unauthorized private-image access is denied; administrator visibility remains read-only for foreign business data.

### Forbidden actions

Do not make OSS public, record object keys or signed URLs, bypass the application authorization path, or test against business records.

## Isolated restore-drill failure

### Symptom

A restore drill lacks an approved backup identity/checksum, isolation evidence, record evidence, or active-administrator evidence.

### Root cause

The drill is a separately authorized recovery test and must not share the production database or trust a checksum calculated from a newly downloaded object.

### Read-only diagnosis

Verify the approved backup evidence, independently recorded checksum, target name, restore-role restrictions, and prior drill marker before restoration.

### Fix

With the database-restore approval, restore only the explicit backup into `frame_restore_drill` through the operations launcher and retain failed-drill evidence for review.

### Acceptance

The isolated drill has a positive record count and at least one active administrator, with a success marker written only after those checks.

### Forbidden actions

Do not restore into `frame`, derive the expected checksum from the download, drop any nonliteral target, or treat application rollback as restore approval.

## APIMart IPv4 TLS timeout

### Symptom

The authorized single-image smoke attempt timed out: the ECS host and `frame-app` resolved APIMart, but neither completed IPv4 TLS; IPv6 had no route while the npm TLS control succeeded.

### Root cause

The production transport path to APIMart cannot complete IPv4 TLS; no application-level proxy was configured.

### Read-only diagnosis

Use non-billed host/container DNS and TLS checks plus the root-only sanitized network report. Do not repeat a paid request.

### Fix

Keep APIMart unresolved until the approved two-stage Mihomo design/execution context is enacted. Before any Stage B TUN route change, obtain its separate explicit gate; retain APIMart-only, fail-closed routing and non-billed TLS checks.

### Acceptance

After the explicit Stage B route-change gate, host and `frame-app` TLS succeed, rule evidence selects only the APIMart group, and required direct services retain their baseline.

### Forbidden actions

Do not retry paid smoke automatically, disclose a subscription URL, configure `APIMART_PROXY_URL`, enable global routing, or restart Docker or GitLab.

## systemd-resolved stub bypasses Mihomo DNS hijack

### Symptom

The loopback proxy completes APIMart TLS, but the ECS host or `frame-app` container still fails APIMart TLS after Stage B is enabled.

### Root cause

`systemd-resolved` sends DNS queries through its loopback stub, which does not enter Mihomo's TUN path and therefore bypasses the Stage B DNS hijack.

### Read-only diagnosis

Compare the loopback proxy TLS result with the host and `frame-app` TLS results. Inspect the resolved stub and the installed Stage B configuration without editing resolver state, then confirm whether the affected DNS path reaches Mihomo.

### Fix

With the separate explicit Stage B TUN-routing gate, apply the reviewed `systemd-resolved` Stage B drop-in through the immutable operations snapshot and rerun the non-billed DNS, TLS, rule-selection, direct-service, watchdog, and rollback checks.

### Acceptance

The host and `frame-app` complete the approved non-billed APIMart TLS checks through the intended Mihomo rule, required direct services retain their baseline, and the watchdog rollback restores the recorded resolver, route, and DNS baseline.

### Forbidden actions

Do not hand-edit `/etc/resolv.conf`, enable a global proxy, restart Docker or GitLab blindly, or use a paid APIMart probe to diagnose or accept the change.

## Fixed launcher and operations snapshot version skew

### Symptom

An exact-SHA snapshot containing a new operations verb is installed and its `current` link and manifest pass, but the fixed entry point returns `unknown root operations command: <verb>`. The observed case had `mihomo-stage-a` in the snapshot while `/usr/local/sbin/frame-operations` was still trampoline v2.

### Root cause

The older installer published the snapshot and switched `current` without upgrading the fixed launcher. The v2 launcher applied its own verb allowlist before delegating, so a new verb never reached the verified snapshot.

### Read-only diagnosis

Compare the fixed launcher's `FRAME_OPERATIONS_TRAMPOLINE_VERSION`, the exact SHA resolved by `current`, the snapshot manifest, and byte identity between the fixed launcher and the launcher in the current snapshot. Record only version, SHA, and PASS/FAIL.

### Fix

Create and fully verify a new exact SHA with trampoline v3. Its installer atomically publishes the fixed launcher from the verified release snapshot before switching `current`; v3 delegates valid future verbs only to the fully verified snapshot, whose dispatcher still rejects unimplemented verbs. Obtain separate push, root-snapshot install, and target-operation gates for the new SHA.

### Acceptance

The fixed launcher is v3, `root:root 0755`, byte-identical to the launcher in the current verified snapshot, and `current` resolves to the approved SHA with a valid manifest. New verbs reach the dispatcher, invalid options and paths remain rejected, and launcher publication failure leaves `current` unchanged.

### Forbidden actions

Do not execute an internal snapshot `--dispatch` directly, copy a launcher manually from checkout or staging, hand-edit `current`, rerun full bootstrap, or reuse an older SHA's authorization for the repaired SHA.

## Undici and Node runtime incompatibility

### Symptom

The provider or Prompt Agent path cannot use the expected direct `fetch` or proxy dispatcher behavior.

### Root cause

The deployment runtime does not meet the supported Node.js and bundled Undici behavior required by the repository's direct/proxy transport contract.

### Read-only diagnosis

Inspect the Node.js version and run the repository transport-contract verification with fixture endpoints only; do not supply a provider credential.

### Fix

Use the supported Node.js runtime (the production integration baseline is Node.js 20.15.0 or later) and keep direct traffic on native `fetch` while proxy mode uses Undici's dispatcher contract.

### Acceptance

The contract verifier confirms direct mode retains global `fetch`, proxy mode uses the Undici dispatcher, and no live provider request is made.

### Forbidden actions

Do not globally patch fetch, add an unreviewed runtime dependency, downgrade Node.js, or use a paid request as a compatibility test.

## Qwen configuration rejected by `awk index()`

### Symptom

The ECS rejected the generated Qwen configuration because the `awk` loop variable `index` conflicted with built-in `index()`.

### Root cause

The configuration generator used an `awk` identifier reserved by the runtime.

### Read-only diagnosis

Review the sanitized failure classification and confirm the protected production environment and its pre-apply root-only copy remain byte-identical, temporary files are absent, and services are healthy.

### Fix

Rename the loop variable to `i`, apply the configuration atomically, and rebuild only `frame-app` through the reviewed operations procedure.

### Acceptance

All three Prompt Agent roles load `qwen3.7-plus`, DashScope model authentication succeeds, the exact release SHA is unchanged, and no model inference is run.

### Forbidden actions

Do not expose the Qwen key, edit protected configuration in place, rebuild unrelated services, or run model inference to prove configuration acceptance.

## Windows local verification stops on expected stderr, fixture timeout or long paths

### Symptom

A local `npm.cmd run verify` wrapper stops at an expected negative-test `API error` even though the test runner has not returned a failing exit code, or a Git Bash artifact/ingress fixture repeatedly reaches its per-probe timeout while creating files below the Windows user temporary directory.

### Root cause

PowerShell error preference can promote stderr from a native `.cmd` process to a terminating wrapper error. Separately, a sandboxed Windows process and Git Bash may not share writable, trusted ancestry for the selected temporary directory.

### Read-only diagnosis

Distinguish wrapper termination from the native process exit code. Check only generic process identity, selected temporary-directory ancestry, and owned fixture residue; do not print environment values or terminate unrelated Node processes.

On 2026-11-23, the candidate-policy harness passed nine graph cases but its
temporary checkout failed with `Filename too long` on an existing deeply nested
tracked storage fixture. This was a local Windows checkout limitation, after
production acceptance had already passed.
The same limitation recurred on 2026-11-26: the main repository enabled long
paths locally, but its temporary clone did not inherit that setting. A focused
diagnostic reproduced the filename-length errors; the diagnostic fixture was
retained under the local model-release evidence directory.

### Fix

Capture native output with non-terminating PowerShell error handling, then decide success only from `$LASTEXITCODE`. For fixture checks, select a uniquely owned writable temporary directory whose Windows and Git Bash ancestry is trusted. After a timeout, remove only the verified fixture directory and stop only a process whose full command identity proves it belongs to that run.

### Acceptance

The native verifier returns zero, expected negative-test stderr does not abort the wrapper, all owned temporary containers/directories/processes are absent, and no real provider request ran.

For the long-path case, rerunning with process-scoped Git configuration
`core.longpaths=true` passed all ten candidate-policy cases and exited zero.
The 2026-11-26 record refresh also passed all ten cases with that process-only setting.
No global Git setting, tracked fixture or production service was changed.

### Forbidden actions

Do not treat stderr text alone as a failed test, disable assertions, reuse a protected production environment, delete a broad temporary root, or terminate unrelated Node processes.

## Prompt workspace request client injection

### Symptom

The suite-prompt workspace fails in the browser with `apiRequest is not defined`, even though other application requests work.

### Root cause

The workspace referenced a request helper as an implicit global. The workspace script could also load after the main application script, so initialization ran before a supported request client was available.

### Read-only diagnosis

Inspect the exact deployed SHA's script order and workspace factory arguments. Confirm whether the workspace consumes an explicit `request` function and whether its script loads before the main application entry. Use local fixture requests only; do not call a live provider.

### Fix

Inject the request client explicitly, load the workspace before the main application script, and add a runtime regression that exercises the real initialization boundary. Produce and approve a new exact SHA before release.

### Acceptance

The workspace initializes through the explicit client, the regression runs against the actual script order, the full local verification exits zero, and no real provider call occurs.

### Forbidden actions

Do not add another mutable global, hide the exception, reorder unrelated scripts, or use a paid generation request as the regression test.

## Visual artifact authority configuration missing

### Symptom

The candidate image builds and starts, but its container never becomes healthy and the release recovers the recorded application. An isolated startup reports `Artifact approval secret is required`.

### Root cause

The visual-annotation services construct their HMAC artifact authority during application initialization. The protected production environment lacked `VISUAL_PILOT_APPROVAL_KEY_ID` and `VISUAL_PILOT_APPROVAL_SECRET`, although the local verification fixtures supplied them.

### Read-only diagnosis

Confirm the failed release preserved the authoritative state, the recorded app recovered, and the candidate image labels identify the approved SHA. Check only whether both protected keys exist and whether the secret matches the approved format; never print either value. Reproduce candidate startup only with disposable PostgreSQL and an overridden diagnostic `DATABASE_URL`.

### Fix

Obtain the protected-environment gate. Validate `/etc/frame` and `production.env` ancestry, owner, and mode; retain a root-only pre-apply copy; generate or enter the secret without echo; replace keys through a root-owned mode-0600 temporary file and atomic rename; verify presence and format only; then run the isolated candidate probe before retrying the same exact SHA. Restore the pre-apply copy if any configuration check fails.

### Acceptance

The isolated exact-SHA candidate returns the SHA-bound PostgreSQL health contract, all disposable resources are absent afterward, the release completes, release state and both OCI labels identify the SHA, and loopback plus public HTTPS health pass.

### Forbidden actions

Do not print or persist the secret outside the protected file, edit the file in place, infer a protected-configuration gate from release approval, connect a diagnostic candidate to production PostgreSQL, or publish release state manually.

## Diagnostic PostgreSQL readiness assumption

### Symptom

An isolated candidate probe exits with a Docker template error such as `map has no entry for key "Health"` before the application starts.

### Root cause

The probe assumed the `postgres:16-alpine` image exposed `.State.Health`, but a plain `docker run` of that image has no Docker healthcheck unless the caller defines one.

### Read-only diagnosis

Inspect only whether the disposable PostgreSQL container has a healthcheck definition. Distinguish a missing healthcheck from a PostgreSQL readiness failure and verify that no production container or network is selected.

### Fix

Poll `pg_isready -U <diagnostic-user> -d <diagnostic-database>` inside the uniquely named disposable container with a bounded loop. Keep its password process-only and remove the container and network through the probe's EXIT trap.

### Acceptance

`pg_isready` succeeds before candidate startup, the candidate health check is SHA-bound, the probe reports its own exit status, and every uniquely named disposable resource is absent afterward.

### Forbidden actions

Do not treat a missing Docker health object as database failure, add a permanent production health override for a disposable probe, expose port 5432, or inspect protected database credentials.

## Workbench strict-shell disconnect

### Symptom

An Aliyun Workbench terminal closes after a diagnostic command fails, forcing the operator to reconnect even though the ECS and production application remain healthy.

### Root cause

`set -Eeuo pipefail` was applied to the interactive parent shell. A probe assertion failed, so strict mode terminated the Workbench shell instead of only the diagnostic process.

### Read-only diagnosis

Confirm public and loopback health still identify the recorded SHA, then check for only the probe's exact container and network names. Do not assume a terminal disconnect means ECS or application downtime.

### Fix

Run strict diagnostics inside a bounded child `bash` supplied through a reviewed script body. Keep cleanup in the child EXIT trap and print one sanitized return marker after the child exits. Reconnect Workbench through its normal password or approved credential flow if the parent session is already gone.

### Acceptance

A deliberately failing child probe returns nonzero without closing the interactive shell, cleanup markers are emitted, disposable resources are absent, and the production health baseline remains unchanged.

### Forbidden actions

Do not disable strict mode inside the diagnostic child, run broad cleanup after reconnecting, expose login credentials, or interpret Workbench reconnection as authorization for a production mutation.

## Mihomo subscription format and routing failures

### Symptom

Stage A or Stage B fails while accepting a subscription, validating provider data, starting Mihomo, proving APIMart routing, or preserving direct service traffic. Observed boundaries included YAML content supplied where a URL was expected, noncanonical provider paths, rejected ELF metadata, outbound UDP ambiguity, IPv6-only probe behavior, missed sniffed domains, and DNS fake-IP interception requirements.

### Root cause

Subscription acquisition, immutable binary validation, provider data ancestry, protocol classification, DNS capture, and APIMart-only policy are separate trust boundaries. Treating any one success as proof of the whole route caused later stages to fail closed.

### Read-only diagnosis

Use [mihomo-apimart-routing.md](mihomo-apimart-routing.md) to inspect the installed snapshot, launcher version, provider path ancestry, service state, listener and route baselines, current DNS mode, and sanitized rule evidence. Use non-billed DNS/TLS probes only. Never display subscription content, provider credentials, public addresses, or signed URLs.

### Fix

Negotiate URL versus YAML input explicitly; keep subscription bytes in the approved data root; validate the canonical Mihomo ELF and snapshot manifest; classify TCP, UDP, IPv4, and sniffed-domain behavior separately; force IPv4 only where the approved probe requires it; and use DNS fake-IP capture only under the Stage B gate that accepts ECS DNS impact. Keep non-APIMart traffic DIRECT and preserve the watchdog's exact rollback baseline.

### Acceptance

Stage A proves installation, provider validation, listeners, non-billed APIMart TLS, health, and cleanup. Stage B separately proves TUN and DNS interception, APIMart rule selection, required download-host routing, Qwen/direct-service baselines, watchdog evidence, and rollback. Each accepted record is tied to the installed exact SHA and contains no secret values.

### Forbidden actions

Do not accept raw subscription material in logs, use a provider path outside the approved root, enable global proxying, infer Stage B from Stage A, retry a paid request, restart Docker or GitLab, or leave TUN/DNS changes active after failed acceptance.

## FRAME app recreation leaves Mihomo container routing stale

### Symptom

Host APIMart TLS succeeds while a newly recreated `frame-app` fails before TLS with no Provider request ID and zero billed attempts. Earlier Stage B evidence may still show PASS.

### Root cause

Mihomo Stage B transparent forwarding rules are bound to live container networking state. Recreating `frame-app` during release can leave those rules stale even though Mihomo, TUN, DNS fake-IP, and host routing remain active; historical Stage B acceptance does not prove the new container path.

### Read-only diagnosis

Compare the app container creation time with the latest Stage B evidence, then run non-billed host and container APIMart TLS checks. Confirm the failure is `pre_tls_network`, has `attemptCount=0`, and has no Provider request ID before excluding billing or model behavior.

### Fix

For immediate recovery, obtain explicit authorization to restart only `mihomo.service` and accept the brief TUN/DNS rebuild. For future releases with active Stage B, require the per-operation route-refresh gate and pass `--confirm-mihomo-route-refresh`; the release refreshes Mihomo after every app recreation, including recovery, and fails closed on TUN or host/container TLS verification.

### Acceptance

Mihomo is active with exactly one TUN, host and `frame-app` non-billed APIMart TLS pass, FRAME health is `ok`, and no paid Provider request or unrelated service restart occurred.

### Forbidden actions

Do not retry a paid generation to diagnose transport, add `APIMART_PROXY_URL`, restart Docker/GitLab/PostgreSQL, reuse stale Stage B evidence, or silently restart Mihomo without the route-impact gate.

## Error-event persistence waits behind unrelated mutations

### Symptom

An API failure is followed by `ERROR_EVENT_WRITE_TIMEOUT` even though the original failure is already known and the diagnostic row may appear later.

### Root cause

PostgreSQL error-event writes shared both the process-wide mutation promise and the broad database advisory lock with unrelated application mutations. Contention could consume the bounded 250ms diagnostic wait without proving that persistence failed.

### Fix

Keep the caller wait bounded and let an already-started slow write finish, but route PostgreSQL error-event append/list operations outside the unrelated in-process queue and serialize that collection with its own advisory lock.

### Acceptance

A blocked unrelated mutation does not delay an error-event insert; a deliberately slow valid write continues after the caller timeout; failures remain handled without an unhandled rejection; retention and cap behavior remain unchanged.

### Forbidden actions

Do not raise the API blocking timeout, abandon an in-flight diagnostic write, remove retention/cap enforcement, or serialize error events behind full-database mutations again.

## Interactive credential and reconnection checkpoint

### Symptom

An exact-SHA fetch pauses at a GitLab username/password prompt, or a Workbench session ends between deployment stages.

### Root cause

The deployment intentionally uses command-scoped credentials and does not persist a token. Browser-hosted terminal sessions are also independent of Git authorization and may expire or close. File Management can separately report an expired session while its SSH terminal still works; the 2026-11-27 release recovered by reloading its dedicated Workbench tab and using the existing authorized password-free login, then reopening the file tree. Recheck the approved staging directory and production state before resuming uploads.

### Read-only diagnosis

Identify the exact prompt or connection state without reading browser password storage, shell history, credential helpers, URLs with embedded credentials, or token values. After input or reconnection, verify the fetched commit object, clean checkout, installed snapshot, and current release state independently.

### Fix

Stop at the prompt and let the user enter the credential in the intended terminal. Resume only after a non-secret completion signal. If Workbench disconnects, reconnect through the approved login flow, rerun read-only health and cleanup checks, and continue from the recorded checkpoint rather than repeating completed mutations.

### Acceptance

The exact approved commit resolves locally, the checkout is clean, no credential is embedded in remote configuration or evidence, production health is known after reconnection, and only the unfinished authorized stage runs.

### Forbidden actions

Do not type, copy, inspect, store, or echo the user's credential; do not add a token to a remote URL or environment file; do not treat successful authentication as a push, release, OSS, provider, or network authorization.

## Workbench large-file transfer stalls before image import

- **Symptom:** an 873267200-byte image transfer stalled; an old chunk queue also stopped making progress. Running production containers were unchanged.
- **Root cause:** the browser-hosted transfer/session stalled. The old terminal-tab switch correlated with the stall; causation was not established.
- **Read-only diagnosis:** inspect visible upload progress and exact RAM staging filenames/sizes; independently verify production health. Never treat a browser progress bar as a package-integrity check.
- **Authorized fix:** cancel the stale transfer, use a fresh connection to the same approved ECS, and upload 14 fixed parts (64 MiB except the final part) while keeping the file view active. Validate each part and the original complete-package digest in the approved root-only RAM directory before import; remove parts only after the full digest passes.
- **Acceptance:** all 14 transfers succeeded; per-part hashes and whole-package SHA-256 matched. The fixed launcher subsequently completed the production trial; verified trial staging was removed after acceptance.
- **Forbidden actions:** do not disable integrity/capacity checks, load an incomplete package, use an unapproved destination, prune retained images, or rerun a partially completed production mutation without checking its actual state.

## Runtime template changes would be replaced by an application image

- **Symptom:** the 2026-11-25 search release stopped before activation because the running template manifest differed from the image baseline. Production had 229 templates and 458 image files; the candidate baseline had 230 templates and 460 files.
- **Root cause:** template maintenance writes to `/app/assets/templates.json` and `/app/assets/templates` in the container layer. Installed operations fa727586 do not preserve this layer when replacing the application.
- **Read-only diagnosis:** compare manifest and image-set digests and inspect the container's mounts. PostgreSQL backup alone does not contain these filesystem assets. Do not print template contents.
- **Authorized fix:** operations snapshot `90a9bf845c7b249d38ccb4eba97155bb28c99f68` was installed on 2026-11-26 after separate approval. It preserves the stopped application's complete assets in a verified root-only snapshot, publishes `/srv/frame/template-assets`, and mounts it for replacements. Only `mint-ui/boot.js` and `mint-ui/theme.css` are synchronized from each activated or recovered image so persistence does not hide UI updates.
- **Acceptance:** real isolated Docker migration, UI update/rollback and retention of both original and later uploads passed. The production search release then verified every preserved file against the migration snapshot except the two intentional UI updates; these matched the exact application image. The public template manifest matched the snapshot, the writable bind was present, and all 229 templates remained available. Root-only evidence is `/srv/frame/releases/prompt-search-20261125`.
- **Forbidden actions:** do not ignore the manifest mismatch, replace the live library with image defaults, or reuse an old static UI beneath a new application. Do not install an unapproved operations snapshot.

## Post-reload retirement-page check sees the previous Nginx response

- **Symptom:** the first GitLab retirement-page check returned the old redirect/login response immediately after a successful Nginx reload. The operation restored the original site before stopping GitLab.
- **Diagnosis and cause:** original site hash, healthy GitLab and successful Nginx configuration/recovery were verified. Access logs showed 302/200 at the failed check; the subsequent bounded readiness probe observed `[200, 410]`. Reload completion alone did not prove that a new request was served by the new configuration.
- **Fix and acceptance:** wait for the expected public retirement response with a bounded probe before stopping the service; fail closed and restore the site if it never converges. The subsequent authorized uninstall passed all 18 independent checks, with FRAME/LOGO container identities unchanged and GitLab data retained.
- **Forbidden actions:** do not suppress the response gate, stop unrelated services, or blindly rerun a partially completed uninstall. Confirm actual container/site state and retain each attempt's protected recovery evidence.
