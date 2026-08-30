# Incident and Recovery Catalog

Use this catalog for diagnosis and recovery only. Perform read-only checks first and obtain the applicable authorization gate before a mutation. Record only non-secret conclusions, exact approved SHAs, trusted digests, and root-only evidence classes.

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

## Docker manifest or proxy-digest mismatch

### Symptom

An image cannot be trusted after a registry proxy returns a manifest or digest that differs from the official registry.

### Root cause

The proxy artifact is not proven identical to the official immutable image.

### Read-only diagnosis

Compare the official manifest digest, proxy manifest digest, and any local image identity for the exact image and platform. Use digest-only registry inspection and local image or container identity fields that do not parse or print protected environment values. Do not use `docker compose config` (including `--no-interpolate`) as evidence: it can parse a protected environment file.

### Fix

Use official retrieval when available; otherwise use an approved proxy artifact only when its immutable digest equals the official digest. Pin the resulting digest.

### Acceptance

The selected image has one recorded trusted digest matching the official source and no mutable tag is used as the release identity.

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

## 固定 launcher 与 operations snapshot 版本错位

### 现象

已成功安装包含新运维命令的 exact-SHA snapshot，`current` 和 manifest 校验也通过，但执行固定入口仍返回 `unknown root operations command: <verb>`。典型情况是 snapshot 已包含 `mihomo-stage-a`，而 `/usr/local/sbin/frame-operations` 仍为 trampoline v2。

### 根因

旧 installer 只发布 snapshot 并切换 `current`，不会升级固定 launcher。旧固定 launcher 在委派给 `current` 前使用自己的 verb 白名单，因此新命令根本没有到达已验证 snapshot。

### 只读诊断

分别核对固定 launcher 的 `FRAME_OPERATIONS_TRAMPOLINE_VERSION`、`current` 解析出的 exact SHA、snapshot manifest，以及固定 launcher 和当前 snapshot launcher 是否为同一受信版本。只记录版本、SHA 和 PASS/FAIL；不要输出环境文件、订阅、provider 凭据或公网地址。

### 修复

不要绕过固定入口。为 trampoline v3 修复生成并完整验证新的 exact SHA：installer 从已经验证的 release snapshot 原子发布固定 launcher，成功后才切换 `current`；固定 v3 对合法未来 verb 只委派给完整校验的 `current`，snapshot 自身仍对未实现 verb fail-closed。随后分别取得新 SHA 的 Git push、root snapshot install 和目标运维动作授权。

### 验收

固定 launcher 为 v3、`root:root 0755`，字节等于当前已验证 snapshot 中的 launcher；`current` 指向获批 SHA且 manifest 通过。新 verb 能到达 snapshot dispatcher，非法 option/路径和 snapshot 未实现的 verb 仍被拒绝。launcher 发布故障不会切换 `current`。

### 禁止操作

不得直接执行 snapshot 内部 `--dispatch`、从 checkout 或 staging 手工复制 launcher、手改 `current`、重跑完整 bootstrap，或把旧 SHA 的授权套用到修复后的新 SHA。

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

## Windows local verification stops on expected stderr or fixture timeout

### Symptom

A local `npm.cmd run verify` wrapper stops at an expected negative-test `API error` even though the test runner has not returned a failing exit code, or a Git Bash artifact/ingress fixture repeatedly reaches its per-probe timeout while creating files below the Windows user temporary directory.

### Root cause

PowerShell error preference can promote stderr from a native `.cmd` process to a terminating wrapper error. Separately, a sandboxed Windows process and Git Bash may not share writable, trusted ancestry for the selected temporary directory.

### Read-only diagnosis

Distinguish wrapper termination from the native process exit code. Check only generic process identity, selected temporary-directory ancestry, and owned fixture residue; do not print environment values or terminate unrelated Node processes.

### Fix

Capture native output with non-terminating PowerShell error handling, then decide success only from `$LASTEXITCODE`. For fixture checks, select a uniquely owned writable temporary directory whose Windows and Git Bash ancestry is trusted. After a timeout, remove only the verified fixture directory and stop only a process whose full command identity proves it belongs to that run.

### Acceptance

The native verifier returns zero, expected negative-test stderr does not abort the wrapper, all owned temporary containers/directories/processes are absent, and no real provider request ran.

### Forbidden actions

Do not treat stderr text alone as a failed test, disable assertions, reuse a protected production environment, delete a broad temporary root, or terminate unrelated Node processes.
