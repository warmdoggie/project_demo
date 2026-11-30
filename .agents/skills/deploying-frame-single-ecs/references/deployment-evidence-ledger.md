# Deployment Evidence Ledger

This is a current non-secret state ledger, not a substitute for root-only evidence or an authorization gate. A listed SHA identifies a reviewed deployment state; it does not make an unrun acceptance check pass.

## Release identity

| Item | Current record |
| --- | --- |
| Current deployment SHA | `d8e3e771b25949565b230cbe2f45695bd67eaa44` |
| Active frontend package SHA | None; frontend files are served from the full application image. |
| Approved application rollback SHA | `9dc84c6556b5d2dbf259342ccf14f3ee3220c26d` for failure recovery of the approved 2026-11-27 transparency release. |
| GitLab `main` at release | Unavailable after service retirement; historical last recorded ref is retained below. |

## Transparent-background selection for every model (2026-11-27)

Explicit approval covered exact application `d8e3e771b25949565b230cbe2f45695bd67eaa44`,
FRAME production ECS, the release backup to the existing private OSS scope,
and the post-recreation Mihomo route refresh. The application is one direct
child of 9dc84c65. All six APIMart image models now allow transparent-background
selection. Follow-default resolves the actual model, switching models preserves
the checkbox, and transparent PNG parameters use the existing alpha processing
and validation. No paid provider request was made.

The unchanged fixed operations launcher `90a9bf845c7b249d38ccb4eba97155bb28c99f68`
exited zero. Public and loopback exact version, OCI identity, PostgreSQL/auth,
all-six-model catalog, deployed regressions, static-file digests, fresh backup,
Mihomo and retained 9dc84c65 recovery image passed. Existing asset digests and
other container identities/images/health were unchanged. Browser checks covered
all six models plus follow-default and retained checked state on selection.
No image cleanup was needed for this release.

Package SHA-256:
`69583a97b047aa59ab4ea52b76f0c52e3eb1f0392cdd23f5fe5d727044fdb10c`.
Runtime image:
`sha256:3284fdd48a52b45bb1681eaa7dfeb78d6af780f4dd6889a94f91abbd3db378c3`.
Source archive SHA-256:
`302d98082a5ef65d76ce74b3670236199d5ab19b34ff1cb8408564e4e6c2fd2c`.
All 14 transport parts and the assembled package passed independent hashes;
18 owned staging files were removed only after acceptance. Root-only evidence:
`/srv/frame/releases/all-models-transparency-20261127`. Sanitized local evidence:
`.local/all-models-transparency-20261127`.

Local main remains `71164dc457e2fd3faeb0929db5563cfd49b76c18`. The fresh GitHub
main query failed at the local network connection; its last verified value is
the same SHA from 2026-11-26, not a fresh synchronization claim. GitLab remains
retired/unavailable. Production was independently verified as the exact SHA
above. No Git push or ref synchronization was performed.

## APIMart model additions and PixAI selection retirement (2026-11-26)

The explicitly approved exact application `9dc84c6556b5d2dbf259342ccf14f3ee3220c26d`
is one direct child of 32b90475. It adds GPT Image 2.6 Flare, GPT Image 2.6
Sunburst and GPT Image 2.5 Sunburst. APIMart is the only selectable provider;
stale PixAI selections fall back to APIMart. Existing historical PixAI adapter
compatibility remains. The default selection stays GPT Image 2.5 Flare.
The 2.6 choices map to upstream `gpt-image-2.6-ext` with the matching `version`;
transparent background is disabled for 2.6. No paid generation was performed.

The fixed launcher from unchanged operations snapshot
`90a9bf845c7b249d38ccb4eba97155bb28c99f68` exited zero. Exact public/loopback
version, PostgreSQL/authentication, OCI identity, public static hashes, deployed
authorization/model regressions, fresh verified OSS backup, Mihomo and retained
32b90475 rollback image passed. The live model API and browser show all three
new choices and APIMart only. Every existing asset digest was preserved; the
online library still contains 229 templates. Other container identities,
images and health were unchanged.

Before upload, read-only preflight found 2,213,261,312 bytes free, below the
3,220,722,775-byte package requirement. Separate explicit user approval covered
only removal of unused `frame-app:35f8e8d41b2f5f5fb5d5d7343012c6d8b7c9a97f`.
Its local recovery package was independently rehashed against the historical
digest. Removal raised free space to 3,960,270,848 bytes; current/previous and
other recovery images, containers, volumes, assets and backups were retained.
This is not standing approval for future image cleanup.

Package SHA-256:
`ced579a718e8336f5615a368093e08e7db88dde34875c1cb4e7250dd59dc7285`.
Runtime image:
`sha256:aa8c3e40d17111bc21fe6f9198ff58dec419adf0bc2fcaf2bc5a6e9c0509dd62`.
Source archive SHA-256:
`ae0db1f10d150043f37eb9ae6433f225cf3959fe53e0e40b16f9db79b763dbe5`.
Root-only evidence: `/srv/frame/releases/apimart-models-20261126`.
Sanitized local evidence: `.local/apimart-models-release-20261126`.
All 14 transport parts and the assembled package passed independent checks.
After acceptance, all 18 files in this release's RAM staging directory and the
empty directory were removed after hash verification. Delivery helpers and
manifests remain with the root-only evidence. Final public exact-version health
passed; 2,206,089,216 bytes remained free on the containerd filesystem.

Local main and freshly queried GitHub main both remain
`71164dc457e2fd3faeb0929db5563cfd49b76c18`; GitLab remains retired/unavailable.
Production is the separate exact application above. No Git push or ref
synchronization was performed.
The refreshed Skill passed validation, the counts-only secret scan was zero,
and all ten candidate-policy cases passed with process-scoped Windows Git
long-path support. No global Git configuration or production code was changed
by that local verification setting.

## Conversation prompt search released (2026-11-26)

The approved exact application `32b904752d4b70ad45ee16974032d5a4018ba4b6`
is a direct child of b1623550. It adds left-side prompt search, a result for each
matching prompt, click-to-scroll highlighting and previous/next keyboard
navigation. The six-file release excludes unrelated local template changes.

The separately approved operations snapshot
`90a9bf845c7b249d38ccb4eba97155bb28c99f68` replaced fa727586 through the fixed
launcher. Its manifest verified; checkout and origin were restored unchanged.
The release completed successfully, with public/loopback exact-version health,
PostgreSQL and authentication checks, five frontend hashes, deployed template
authorization regression, fresh verified OSS backup, active Mihomo and retained
b1623550 recovery image. Other container IDs/images/health were unchanged.

Before recreation, the complete live assets were preserved in a root-only
snapshot and migrated to `/srv/frame/template-assets`, mounted at `/app/assets`.
Acceptance verified every live file against that snapshot except the two
intentionally updated Mint UI files, which matched the exact candidate image.
The public template manifest also matched the snapshot. The online UI displays
the left-side search and the preserved 229-template library.

Package SHA-256:
`49ed59a0f12f56e6248c14d6b74cee8013436d4453dd615136245ea88229f9f0`.
Runtime image:
`sha256:c884349255814e2439149062a5c82263227eb3c5c5857d4972461c9bee5e78b9`.
Source archive SHA-256:
`00a8efee2d8674a2af4f6e5ca9095c9fa1d766c550076d68732560eaaf1ba910`.
Root-only evidence: `/srv/frame/releases/prompt-search-20261125`.
Sanitized local evidence: `.local/prompt-search-release-20261125`.
After checksum verification, all 20 files in this release's RAM staging directory
and the empty directory were removed. Small delivery artifacts were retained in
the root-only evidence directory. Asset snapshots and recovery images remain
retained. Cleanup and final public exact-version health checks passed.

Local main remains `71164dc457e2fd3faeb0929db5563cfd49b76c18`; a fresh GitHub
main comparison timed out, so its last verified matching value from 2026-11-25
is historical only. GitLab remains retired/unavailable. Production is the
separate exact application above; no push or ref synchronization is implied.

## Template-library permissions released (2026-11-23)

The explicitly confirmed release completed with exit 0 through installed fixed
launcher snapshot `fa7275862f52d222ba222849edbd5d1489c9b6c5`, unchanged.
Candidate `b162355045e8675129074bd294f8fb84c4f069cc` is a direct child of
production base `35f8e8d41b2f5f5fb5d5d7343012c6d8b7c9a97f`. Its two-file change
allows admin/operator/designer image upload, deletion and region/category
creation; whole-library import remains admin-only. Reviewer and anonymous
mutations remain denied.

The 873267200-byte package SHA-256 is
`6da36c9547268b867c103b042c6e5707afc161e6b42b683ea54379d1a0a52ed7`;
running image ID is
`sha256:010aeea9099c3d333dc375a66ffa5d38b35577ef3dd7fbfd0f1f3a3beffb8246`.
Source archive SHA-256 is
`8f6a0a858591c6644a83fd90903a943c71415e71b670835ca62d3a9d57804d6a`.
All 14 transport parts and the assembled package passed independent host checks.
Local candidate checks, isolated PostgreSQL startup and authorization regression
passed before activation. The fixed launcher created a fresh verified OSS backup
and refreshed the existing Mihomo route after recreation.

Live acceptance passed public/loopback exact version, PostgreSQL/auth health,
OCI image/labels, deployed route/test/template hashes, three public static-file
hashes, anonymous tasks 401, authorization regression inside the actual deployed
image, fresh backup, active Mihomo and retained rollback image. Other running
container identities/images/health were unchanged. Release state is `[b1623550,
35f8e8d4]`. No paid generation, account mutation or database restore occurred.
Only this release's verified RAM staging files were removed after acceptance;
root evidence and prior application images were retained.

Root-only evidence: `/srv/frame/releases/template-permissions-20261123`.
Sanitized local evidence: `.local/template-permissions-release-20261123`.
Independent ref comparison: local main and GitHub main both
`71164dc457e2fd3faeb0929db5563cfd49b76c18`; GitLab is retired/unavailable;
production is the separate exact b1623550 application above. No push or branch
synchronization is implied.

## Local-image backend delivery completed (2026-11-17)

### Subsequent GitLab retirement at 03:27:35 UTC

The user's explicit request to delete GitLab authorized service removal. The
exact GitLab container `a0bc1730bd6ef5b222ef29ed194368d049e34853e67a995c1a39fe36644bf6da`
and its exclusive image
`sha256:560f58f46dce1470c7ac8acd1777d68e3ac8d631d27206587bf0d2a32eb4af1d`
were removed without forced removal, volume deletion or global pruning.
GitLab's HTTPS proxy location now returns 410; TLS/ACME, shared Nginx and
FRAME/LOGO sites remain available. Repository data, configuration, logs and all
admin/shared-ingress backups under `/srv/gitlab` were retained.

All four FRAME/LOGO containers retain their exact IDs/images and are healthy;
FRAME remains 35f, root operations remain fa727586 and Mihomo remains active.
The GitLab rollback watchdog was already inactive and disabled; it was not
changed. Legacy manual Mihomo cohost procedures still require a future approved
adaptation before use without GitLab; current release/backup/health paths work
without it. Do not restore GitLab merely to satisfy a historical cohost guide.

After removal, disk available was 8033546240 bytes and MemAvailable was
12068900864 bytes. Protected recovery evidence is
`/srv/gitlab/admin-backups/decommission-20261117-attempt2`; sanitized local
evidence is `.local/gitlab-decommission-20261117`. The first attempt restored the
original site before stopping GitLab because an immediate post-reload check
still saw the old 302/200 response. A bounded readiness check on the verified
restored baseline observed `[200, 410]` before the successful removal.

### Earlier image-release evidence

The explicitly confirmed production trial completed at 02:04:25 UTC with exit 0.
Fixed launcher operations snapshot `fa7275862f52d222ba222849edbd5d1489c9b6c5`
replaced d8; its root manifest verified. The approved cd255 helper first removed
the frontend overlay and restored the original FRAME Nginx site. The temporary
operations checkout was restored to clean 35f; origin was unchanged.

The 873267200-byte local OCI package SHA-256 is
`d87450c318934b03fc0aa0ff0e7490c4c1e66f3e7279607d023a62f4f072d96d`;
running image ID is
`sha256:c32b179a2c53c2f8bc95904e6261b2e08e5f74b3e982736a33b5e9bd92011897`.
Source archive SHA-256 is
`2de04e1b4639d431db06f7974a0430bfca875267b5f40e396048203c17bcf890`.
The fixed launcher verified an OSS backup before import and refreshed the active
Mihomo route after recreation. Production did not fetch from GitLab or build an
image. GitLab was not stopped or removed.

At 02:04:54 UTC all 22 acceptance checks passed: public/loopback version, OCI
identity/labels, three frontend hashes, security headers, anonymous tasks 401,
fresh backup, build evidence, operations manifest, clean checkout, route service,
release state and capacity. The authoritative state is `[35f, d04]`; d04 and dca
images remain available. PostgreSQL, GitLab and both LOGO container IDs and images
are unchanged and healthy. No paid generation, account mutation or database
restore was performed. Only verified trial RAM staging files/directories were
removed; after cleanup disk available was 2407256064 bytes and MemAvailable was
5932736512 bytes.

Root evidence: `/srv/frame/releases/image-delivery-20261117`.
Sanitized local evidence: `.local/backend-gitlab-independent-20261116/production-trial`.
Independent ref comparison: local main and GitHub main both
`71164dc457e2fd3faeb0929db5563cfd49b76c18`; GitLab main remains
`f70e75aed9b4b6153e5e17fd2f8f7d8f1f60f153`; production is the separate exact
35f application above. No synchronization or remote push is implied.

## Historical frontend package pilot (2026-11-16; removed 2026-11-17)

After the full-image release failed for disk exhaustion and the original backend
was recovered, the user approved a scoped frontend-package pilot outside the
installed `frame-operations` launcher. Reviewed helper commit
`cd255c87f6a161a4271aa1ac6000d9cba2bfc404` (branch
`codex/frontend-file-release`) publishes the existing reviewed UI commit
`35f8e8d41b2f5f5fb5d5d7343012c6d8b7c9a97f` over unchanged backend
`d04dda31c5c5048c2694b6cb1469cf38b028b98f`. This approval is a one-time
bounded exception, not permission to bypass the launcher for later operations.

The 112874-byte archive contains only `index.html`, `styles.css`, and
`singleConversationWorkspace.js`; its SHA-256 is
`89ebf2dfef417a9338d6ebeb68547a8c1bb45f461f41ff023db1c6874497189f`.
The helper SHA-256 is
`2b953298dc8ec7d557314afeef8168d1c691a75be2d69dd4cd9908186c9438fa`.
Seven package tests and seven real Nginx activation/recovery tests on each of
Nginx 1.24 Ubuntu and 1.26 passed, along with independent review. Exact package
bytes over production-base dependencies passed desktop/mobile reading, stop,
parallel-controller and context tests.

Activation exited zero at 2026-11-16 09:07:36 UTC. Immutable public files are in
`/var/www/frame-frontend/releases/35f8e8d41b2f5f5fb5d5d7343012c6d8b7c9a97f`.
The only ingress-site change is one frontend include in FRAME's HTTPS site;
Nginx validation and graceful reload passed. The three public file digests,
frontend revision response headers, security headers and anonymous authorization
checks passed. An independent workstation download matched all three digests;
those downloaded bytes passed desktop/mobile, stop and parallel browser/controller
regressions. All five container identities, start times, mounts and health,
volume names, retained images, protected environment, backend release state,
root operations snapshot/manifest and other ingress files stayed unchanged.
Available space was 4239425536 bytes. GitLab remained healthy. No billed provider
request or new GitLab push/fetch was used for this pilot.

Frontend state is separate at `/var/www/frame-frontend/state.json` and the
rollback backup is `/var/www/frame-frontend/backups/35f8e8d4-cjifo7dx`.
Root-only evidence is `/srv/frame/logs/frontend-pilot-35f8e8d4-20261116`;
sanitized local evidence is `.local/frontend-file-release-20261116`.
Local main remains `c411393f92a10e3c4a258de3eb6bc6bbeb069579`.
GitLab main was not re-queried by this independent-file pilot; the last separate
verified ref remains `f70e75aed9b4b6153e5e17fd2f8f7d8f1f60f153`, not a fresh
synchronization claim. GitHub is not configured. Backend production identity
remains independently verified as the original SHA above.

**Before any backend release or rollback, stop if frontend state is present.**
Under applicable authorization, repeat the verified frontend rollback until
`state.json` is absent and backend static files are public again. The installed
backend launcher does not enforce overlay removal. A reviewed frontend verb and
enforced backend-launcher guard are required before this pilot becomes the
general default release workflow.

## Earlier full-image attempt paused after disk exhaustion (2026-11-16)

Reviewed candidate `35f8e8d41b2f5f5fb5d5d7343012c6d8b7c9a97f`, branch
`codex/conversation-concurrent-release`, is one direct child of production
`d04dda31c5c5048c2694b6cb1469cf38b028b98f`. Its seven-file UI/test range passed
13 focused checks, independent review and the clean exact candidate checker.
The user confirmed the exact push, release, backup and route-refresh scope;
GitLab resolves the release branch to the candidate. The sole root launcher
completed fetch and image build, but activation failed with `ENOSPC`.
Usable disk reached zero while inodes remained available. The recorded app's
automatic recovery also failed to start; public health returned HTTP 502.
Release and wrapper exited 1; temporary credentials were removed. Authoritative
release state stayed at the original production SHA.

The user then selected restoring the original version only and pausing this
release. After exact original-image/state checks, the authorized exception ran
`docker builder prune --force` for unused build cache and started the existing
original-image `frame-app`. Recovery passed at 2026-11-16 06:47:47 UTC:
loopback/public health, runtime identity and all five public asset digests matched
`d04dda31c5c5048c2694b6cb1469cf38b028b98f`; PostgreSQL and GitLab were healthy
with unchanged container identities, and Mihomo was active. Available disk was
1343 MiB. The candidate was not retried. Resolve disk headroom before considering
resumption; the user's pause remains in effect.

The pre-release and release backups were verified. Root-only evidence:
`/srv/frame/logs/conversation-concurrent-backup-35f8e8d4.log`,
`/srv/frame/logs/conversation-concurrent-preflight-35f8e8d4.json`,
`/srv/frame/logs/conversation-concurrent-release-35f8e8d4.log`, and
`/srv/frame/logs/conversation-original-restore-d04dda31.json`.
Sanitized local evidence: `.local/conversation-concurrent-release-20261116`.
Local main remains `c411393f92a10e3c4a258de3eb6bc6bbeb069579`; independently
queried GitLab main remains `f70e75aed9b4b6153e5e17fd2f8f7d8f1f60f153`.
GitHub is not configured. Current production identity remains unchanged.

## Conversation prompt copying release (2026-11-12)

The user authorized publishing the reviewed prompt-copy control. Exact SHA
`d04dda31c5c5048c2694b6cb1469cf38b028b98f`, branch `codex/conversation-copy-release`,
is one direct child of production `dca20613446573c61b32458353a832028a75e08b`.
The five-file range contains only user-prompt copying below each message bubble,
12 px styling shared with image-save controls, and frontend cache version URLs.
The clean candidate returned `local_candidate: ok`; encoding and production/operations
artifacts passed, with unchanged ingress evidence inherited from the base.
Browser verification passed for per-turn clipboard contents, multiline text,
fallback/failure feedback, reopened tasks and 1440/768/390 layouts. Stop controller,
stop browser and prompt regressions also passed. The same browser checks passed
again against the downloaded public assets, and all five public resource digests
matched the exact commit. No paid Provider request ran.

The sole root release launcher and temporary authentication wrapper exited zero.
Both OCI labels, clean checkout, runtime and loopback/public health matched the
new SHA; state is `[d04dda31c5c5048c2694b6cb1469cf38b028b98f, dca20613446573c61b32458353a832028a75e08b]`.
The exact archive SHA-256 is
`b6aaa4a9da0059c8fa2a6529591de443e2e506afe6e891fa149533b0495a9fe9`.
Running stop/server/workspace/generation-state regressions passed. FRAME,
PostgreSQL and GitLab were healthy; the release backup digest matched, the
PostgreSQL container identity was unchanged, and the installed operations snapshot
`d8deafbca0d5db30ecd700e4d05c2d86dd51e07e` and manifest were preserved.
The required route refresh completed, retained network configuration/rule hashes
matched, and all temporary authentication resources were removed.

Root-only evidence: `/srv/frame/logs/conversation-release-d04dda31-1794468485.log`,
`/srv/frame/logs/conversation-copy-preflight-d04dda31.json`, and
`/srv/frame/logs/conversation-postverify-d04dda31-1794468970.json`.
Sanitized workstation evidence: `.local/conversation-copy-release-20261112`.
Independently queried GitLab main remains
`f70e75aed9b4b6153e5e17fd2f8f7d8f1f60f153`; local main remains
`c411393f92a10e3c4a258de3eb6bc6bbeb069579`. GitHub is not configured.
No main synchronization is claimed.

## Immediate conversation stopping and discarded-result release (2026-11-12)

The user's follow-up to the authorized conversation release required immediate
local stopping and no continued task-ID retrieval/storage of stopped images.
The correction is exact SHA `dca20613446573c61b32458353a832028a75e08b`, branch
`codex/conversation-stop-immediate`, one direct child of production
`1166381a16e23581560b2acf3ebb89efb62834ed`. Its five-file range changes the
conversation controller/restoration, runner cancellation, focused regressions,
and the conversation script cache URL only. Pending suite/upload repairs remain
excluded; no schema, package, operations, account or protected-setting change
was included.

The clean exact candidate returned `local_candidate: ok`, with encoding,
production/operations artifact checks passed and unchanged ingress inherited
from the production base. RED/GREEN proved immediate stopped state before a slow
cancel response and cancellation of an already-running Provider request.
Browser tests cover stale stored results, reopen/resume suppression, cancellation
of task-detail reads, prior completed results, and late acknowledgement isolation.
The actual Provider parser/download path used controlled HTTP substitutes:
no additional task-ID query, image download or version write followed stopping.
Controller/server/runner/browser, draft lifecycle, coordinator (105), scheduler
(21), async generation (100), Provider contracts (102) and local PostgreSQL
storage (21, disposable database) passed. Port 3000 was updated and restarted.

The sole root launcher completed release and wrapper cleanup with exit zero.
Post-release acceptance matched both OCI labels, clean checkout, state
`[dca20613446573c61b32458353a832028a75e08b,
1166381a16e23581560b2acf3ebb89efb62834ed]`, all thirteen relevant running-file
digests, and archive SHA-256
`1bda32e8c7cb903f471389926cbf962d2b86ec2237f89d94f0ce73ef5f1d6ec1`.
The running image passed stop controller/server/runner, coordinator and generation
state regressions with isolated fixtures. FRAME loopback/public health and GitLab
loopback/public checks passed. The fresh release backup digest matched, PostgreSQL
container identity was unchanged, operations snapshot
`d8deafbca0d5db30ecd700e4d05c2d86dd51e07e`/manifest and retained network settings
were preserved, Mihomo was active after the required release route refresh,
and all temporary authentication mechanisms were removed. No paid Provider call ran.

Root-only evidence: `/srv/frame/logs/conversation-release-dca20613-1794450594.log`,
`/srv/frame/logs/conversation-preflight-dca20613.json`, and
`/srv/frame/logs/conversation-postverify-dca20613.json`. Independent workstation
checks matched public health, HTML and conversation script digests plus the new
cache URL. Local sanitized evidence: `.local/conversation-stop-immediate-20261112`.
Local main remains `c411393f92a10e3c4a258de3eb6bc6bbeb069579`; independently queried
GitLab main remains `f70e75aed9b4b6153e5e17fd2f8f7d8f1f60f153`. No main sync is claimed.

## Conversation stopping and centered composer release (2026-11-12)

The user requested production release with “右侧打开了终端，可以上线了”. The
candidate was restricted to this chat's conversation stopping and icon centering
changes: exact SHA `1166381a16e23581560b2acf3ebb89efb62834ed`, GitLab branch
`codex/conversation-stop-release`, a single direct child of production base
`275b72ddfa9b30467e5a3c2af3a1379bf0db0541`. The thirteen-file application/test
range excludes the local preview workspace's unshipped suite and upload repairs.
No package descriptor, database schema, operations script, or protected setting
was added to the candidate.

The clean exact candidate checker returned `local_candidate: ok`; encoding,
production artifacts, and operations artifacts passed, with unchanged cohost
ingress inherited from the exact production base. Independent review found no
release blocker. Local controller/server/browser stopping checks, coordinator
and draft lifecycle checks, PostgreSQL storage (21 cases), and asynchronous
generation (100 cases) passed using isolated fixtures.

The existing root launcher and release wrapper both exited zero. Final acceptance
verified both OCI labels, clean exact checkout, authoritative state
`[1166381a16e23581560b2acf3ebb89efb62834ed,
275b72ddfa9b30467e5a3c2af3a1379bf0db0541]`, exact archive SHA-256
`58dfcf0031c3ce23563be0b40f27b4b63d5544959d0c9d6ef556e56f7dccb3f7`, and
all thirteen running file digests. The running image passed controller/server
stopping, workspace coordinator, and generation state checks. Those checks use
mocked requests and isolated storage; no billed model or image request ran.

FRAME, PostgreSQL and GitLab were healthy; loopback and public health matched the
new SHA. The fresh release backup matched its verified local digest, and the
PostgreSQL container identity remained unchanged. Operations snapshot
`d8deafbca0d5db30ecd700e4d05c2d86dd51e07e` and its manifest were preserved.
The launcher's per-release Mihomo route refresh completed, retained network rule
and provider/configuration hashes matched the baseline, and Mihomo remained
active. The one-time credential transport key, temporary Git helper, credential
cache and directory cleanup were verified removed.

Root-only evidence: `/srv/frame/logs/conversation-release-1166381a-1794445987.log`
and `/srv/frame/logs/conversation-postverify-1166381a.json`. Workstation verification
independently matched public health and all seven public frontend resource
digests to the exact commit. Sanitized local evidence is under
`.local/conversation-release-20261112`. Local main remains
`c411393f92a10e3c4a258de3eb6bc6bbeb069579`; GitLab main remains the independently
queried `f70e75aed9b4b6153e5e17fd2f8f7d8f1f60f153`. The release branch and production
match; no main synchronization is claimed.

## Comparison state-label contract release (2026-11-10)

The user approved the prepared release sheet with “上线吧”: immutable SHA
`275b72ddfa9b30467e5a3c2af3a1379bf0db0541`, branch
`codex/suite-comparison-copy`, its single-commit range from production base
`e84c3e58e740a83854e6755122e2da1979486c0f`, the release OSS backup and
per-release Mihomo route refresh. The five-file hotfix fixes comparison labels
as BEFORE/AFTER in the role contract and propagates exclusions to the copy task.
The exact clean candidate checker returned `local_candidate: ok`; shared-ingress
paths were unchanged. Independent code review reported no blocking findings.

The approved root launcher and wrapper both exited zero. Independent acceptance
at 13:43 CST verified both OCI labels, clean exact checkout, authoritative state
`[275b72ddfa9b30467e5a3c2af3a1379bf0db0541,
e84c3e58e740a83854e6755122e2da1979486c0f]`, exact archive SHA-256
`4708dcef8519984a5cb798db2c1cb07e52c9efc06395cf277e7845bd4b74d3e6`,
and all five running file digests. The running container passed quality, pipeline
and full-flow checks, with an explicit `sixSlotComparisonCopy=true` assertion:
all six supported slots ran, incorrect model finish labels were replaced by the
role's fixed states before layout/compile, and six mock-provider jobs persisted.
These checks use isolated temporary JSON storage, not production business data.
They do not establish real-model review stability or generated-image quality.

Public and loopback health matched the new SHA; FRAME, PostgreSQL and GitLab were
healthy. The fresh backup digest matched its verified local artifact, PostgreSQL
container identity stayed unchanged, and the nine-hour Cookie policy passed.
Operations snapshot `d8deafbca0d5db30ecd700e4d05c2d86dd51e07e` and its
manifest were preserved. Retained MSS 1360 rule, provider and configuration hashes
matched the baseline, with effective MSS 1348; Mihomo remained active. Temporary
Git helper, credential cache and directory cleanup passed. No paid model or image
request ran during this release.

Root-only evidence: `/srv/frame/logs/compare-release-275b72dd-1794288781.log`
and `/srv/frame/logs/compare-postverify-275b72dd-1794289412.json`.
Workstation public health independently matched the target. Local main remains
`c411393f92a10e3c4a258de3eb6bc6bbeb069579`; freshly queried GitLab main remains
`f70e75aed9b4b6153e5e17fd2f8f7d8f1f60f153`; GitHub is not configured. Only
the release branch and production match; no main synchronization is claimed.
Sanitized local evidence: `.local/suite-comparison-source-20261110`.

## Suite fact-source and requested-model release (2026-11-10)

The user approved the concrete release sheet with “上线”: exact SHA
`e84c3e58e740a83854e6755122e2da1979486c0f`, GitLab branch
`codex/suite-fact-scopes`, single-commit range from production base
`eb318cc2b9e2ab5d8e8519f46323972adeb04ab1`, the release OSS backup and
this release's Mihomo route refresh. The seven-file candidate passed the exact
hotfix checker and independent review. A separately authorized plan-only
APIMart/Qwen check already passed all four supported slots in 119.9 seconds,
without automatic repair, image requests or business writes; it is not image
quality acceptance and was not repeated during deployment.

The approved root launcher and wrapper returned zero. Independent acceptance at
12:48 CST confirmed both OCI labels, clean exact checkout, authoritative state
`[e84c3e58e740a83854e6755122e2da1979486c0f,
eb318cc2b9e2ab5d8e8519f46323972adeb04ab1]`, local-vs-built archive SHA-256
`eb0cbb9f70c2631c694d9c9f2a288857f2366c2a1ca7ecb513cdc9d16141b420`,
and all seven running source digests. Suite quality and mocked full-flow
regressions passed inside the running image. Public/loopback health matched the
new SHA; FRAME, PostgreSQL and GitLab were healthy. The verified fresh backup
matched its digest, PostgreSQL's container identity was unchanged, and the
nine-hour Cookie policy remained valid.

Operations snapshot `d8deafbca0d5db30ecd700e4d05c2d86dd51e07e` and its
manifest were preserved. Mihomo stayed active; retained MSS 1360 rule, provider
and proxy configuration hashes matched the baseline, with effective MSS 1348.
Temporary Git helper, credential cache and directory cleanup all passed. No paid
model or image-generation request ran during deployment.

Root-only evidence: `/srv/frame/logs/scope-release-e84c3e58-1794285538.log`
and `/srv/frame/logs/scope-postverify-e84c3e58-1794286083.json`.
The workstation independently verified public health with the same SHA.
Local main remains `c411393f92a10e3c4a258de3eb6bc6bbeb069579`; freshly queried
GitLab main remains `f70e75aed9b4b6153e5e17fd2f8f7d8f1f60f153`; GitHub is not
configured. Release branch and production match; this does not assert main
synchronization. Sanitized local evidence: `.local/suite-fact-scopes-20261110`.

## Suite staging and comparison evidence release (2026-11-10)

The user approved the prepared release sheet with “上线吧”, covering exact SHA
`eb318cc2b9e2ab5d8e8519f46323972adeb04ab1`, GitLab branch
`codex/suite-evidence-repair`, its single-commit range from production base
`78104f433196d930611f4708aa6cc1c1d2443a20`, the pre-release OSS backup and
this release's Mihomo route refresh. The five-file hotfix aligns independent
product staging with structural fidelity and explicitly requires an untreated
comparison baseline. The clean candidate checker returned `local_candidate: ok`;
unchanged shared-ingress paths inherited the exact production base's evidence.

The standard root launcher and its wrapper returned zero. Independent acceptance
at 12:09 CST verified both OCI labels, clean exact checkout, authoritative state,
local-vs-built archive digest, all five running source digests, and loopback/public
health against the new SHA. The previous state is
`78104f433196d930611f4708aa6cc1c1d2443a20`. FRAME, PostgreSQL and GitLab were
healthy; the PostgreSQL container identity was unchanged and the new backup's
local digest matched its success marker. The installed operations snapshot
`d8deafbca0d5db30ecd700e4d05c2d86dd51e07e` and manifest remained valid.

The running image passed suite design quality and mocked full-flow checks,
including bounded automatic repair and failed-review queues-no-images behavior.
Its nine-hour Cookie policy remained verified. Mihomo stayed active; retained
MSS 1360 rule, provider and proxy configuration hashes matched the pre-release
baseline, with effective MSS 1348. Temporary Git helper, credential-cache process
and directory removal passed. No paid model or image-generation request ran;
runtime contract verification is not a new generated-image acceptance.

Evidence: `/srv/frame/logs/suite-release-eb318cc2-1794283373.log` and
`/srv/frame/logs/suite-postverify-eb318cc2-1794283798.json`.
The local workstation independently read public health as the same SHA.
Local main remains `c411393f92a10e3c4a258de3eb6bc6bbeb069579`; freshly queried
GitLab main remains `f70e75aed9b4b6153e5e17fd2f8f7d8f1f60f153`; GitHub is not
configured. The release branch and production match without asserting main
synchronization. Sanitized local evidence is under
`.local/suite-evidence-repair-20261110`.

## Nine-hour login and stale-response release (2026-11-09)

The user approved the exact application release
`78104f433196d930611f4708aa6cc1c1d2443a20`, GitLab branch
`codex/auth-session-nine-hours`, range from production base
`1a825d2bb9b6896fe940c35fb8ebde0af1cac60b`, the release OSS backup and
per-release Mihomo refresh. The existing manifest-validated operations snapshot
`d8deafbca0d5db30ecd700e4d05c2d86dd51e07e` was preserved.

The first attempt stopped before app recreation because the Node base tag was
absent locally, the existing registry mirror returned errors, and official
retrieval failed. The original healthy app and authoritative state remained.
The completed backup and successful credential cleanup are preserved in
`/srv/frame/logs/auth-release-78104f43-1794217656.log`.

The locally tested base was independently verified against its immutable official
index digest `sha256:d649c27dae7ba0137b3cef5dd75baa422c08dc3d9e3fc0c23dfb172dc3cc6436`.
Its linux/amd64 manifest is
`sha256:a17d50af28002a160548bd4225b3cfcb12c5efcb171f79e68758f2885fb1b066`.
The exported archive's config and every decompressed layer matched that official
config's digests. Workbench transferred the archive; the ECS verified its full
SHA-256 before importing and verified the loaded platform image identity.
Docker, proxy and candidate configuration were unchanged; the standard root
launcher rebuilt the exact Git archive. The transfer archive was then removed.

The retry returned 0. Independent acceptance at 18:22 CST verified public and
loopback health, both OCI labels, clean exact checkout, exact archive digest,
running source digests and release state against the new SHA, with prior state
`1a825d2bb9b6896fe940c35fb8ebde0af1cac60b`. FRAME, PostgreSQL and GitLab were
healthy, PostgreSQL's container identity was unchanged, the verified backup was
3.4 minutes old, and the operations manifest remained valid. Mihomo remained
active; the retained MSS 1360 rule and provider/proxy hashes matched the baseline,
with effective MSS 1348. Temporary Git helper, cache process and directory
cleanup all passed, and the wrapper returned 0. Evidence:
`/srv/frame/logs/auth-release-78104f43-1794219535.log` and
`/srv/frame/logs/auth-postverify-78104f43-1794219740.json`.

The running image's production Cookie options were verified as nine hours with
HttpOnly, Secure and Strict SameSite. Six stale-response UI regressions passed
inside that image. Prior isolated HTTP/PostgreSQL acceptance verified actual
Cookie issuance, legacy eight-hour setting compatibility, SID rotation, old SID
rejection and logout. Protected TTL configuration remains unchanged so the old
image can recover; users refresh and log in again to obtain a new nine-hour
Cookie. Nine elapsed hours of production observation have not been claimed.
No paid provider request or account mutation occurred.

Local main was independently read as
`c411393f92a10e3c4a258de3eb6bc6bbeb069579`, GitLab main as
`f70e75aed9b4b6153e5e17fd2f8f7d8f1f60f153`; GitHub is not configured. The release
branch and production identify the new SHA without implying main synchronization.
Sanitized local evidence is under `.local/auth-session-release-20261109`.

## Mint workspace and save-all release (2026-10-29)

The user approved the exact application release and its GitLab branch
`codex/mint-save-all-release`, pre-release OSS backup, per-release Mihomo route
refresh, and preservation of the manifest-validated operations snapshot
`d8deafbca0d5db30ecd700e4d05c2d86dd51e07e`. The user additionally required the
retained MSS 1360 network mitigation to remain intact.

The root release command returned 0. Independent acceptance verified public
and loopback health, both OCI labels, the clean ECS checkout, exact archive and
eight running source digests against
`1a825d2bb9b6896fe940c35fb8ebde0af1cac60b`. The previous release state is
`9a5c85a3f404d65b3770f6b20119a060f056929c`. The new backup was verified;
PostgreSQL's container identity was unchanged; FRAME, PostgreSQL, GitLab and
Mihomo were healthy. Temporary Git credentials, cache directory and helper
configuration were removed and independently checked. No paid request occurred.

The retained exact TCPMSS rule, provider and proxy configuration hashes matched
their pre-release values. Its MSS 1360 setting still covered the current node;
a new physical-interface connection still reported effective MSS 1348. Provider
upload and deployment source files are byte-identical to the production base,
and all 102 Provider regression checks passed again.

The auxiliary wrapper encountered a post-release `socket` variable-shadowing
AttributeError and returned 1 after the root release command had succeeded. Its
original log is preserved; no repeat release or network mutation was performed.
The independent acceptance script rechecked the rule/configuration hashes and
effective MSS and reported PASS with all application, backup and cleanup checks.
The local auxiliary script was corrected. Protected evidence remains at
`/srv/frame/logs/mint-release-1a825d2b-1793244209.log` and
`/srv/frame/logs/mint-postverify-1a825d2b-1793244743.json`.

Local main remains `c411393f92a10e3c4a258de3eb6bc6bbeb069579`; GitLab main
was independently read as `f70e75aed9b4b6153e5e17fd2f8f7d8f1f60f153`.
GitHub is not a configured remote. The pushed release branch and production
identify the new SHA; those identities do not imply main synchronization.
Sanitized local evidence is under `.local/release-ui-save-all-20261029`.

## Generation error persistence release (2026-10-28)

The user approved the exact `9a5c85a3f404d65b3770f6b20119a060f056929c`
application hotfix, GitLab branch `codex/failure-evidence-logging`, pre-release
OSS backup and the per-release Mihomo route refresh. The approved plan explicitly
preserved the existing manifest-validated operations snapshot
`d8deafbca0d5db30ecd700e4d05c2d86dd51e07e` instead of replacing its operational
repairs with the application's older production-base operations files.

The root launcher release completed with exit 0. At 10:23 CST, public and
loopback health, both OCI labels, clean ECS checkout, exact archive digest,
running source digests and authoritative state matched the hotfix SHA; the
previous state is `5573a19c2a8bb575f9a43b188cbb5237dab5169e`. The new backup was
verified, PostgreSQL's container identity was unchanged, and FRAME, PostgreSQL,
GitLab and Mihomo were healthy. Temporary Git authentication used an in-memory
cache delivered through non-echoing input; the cache, socket directory and
temporary helper configuration were removed and independently checked.

Generation failures now use the dedicated error archive writer, preserve a
bounded sanitized cause chain and retain configured archive limits. Local
PostgreSQL tests demonstrated persistence and fresh-process reads; the exact
image and running code passed cause/redaction checks. No paid request or
fabricated production failure was made. There were zero natural generation
failures after activation at acceptance time, so real next-failure correlation
remains a follow-up; the cause of the earlier Mihomo immediate disconnect is
still unproven and no continuous proxy-selection tracing was enabled.

Independent Git identities remain separate: local main is
`c411393f92a10e3c4a258de3eb6bc6bbeb069579`, GitLab main is
`f70e75aed9b4b6153e5e17fd2f8f7d8f1f60f153`, and the pushed release branch and
production identify the hotfix SHA. GitHub is not a configured remote. Sanitized
local evidence is under `.local/logging-hotfix-20261028`; protected ECS release
output remains `/srv/frame/logs/logging-release-9a5c85a3-1793153108.log`.

## Upload network recovery release (2026-10-23)

The explicitly approved `5573a19c2a8bb575f9a43b188cbb5237dab5169e` was pushed
to GitLab `codex/apimart-network-recovery-release`, fetched as `frame-deploy`,
installed through the root launcher, and released with the approved pre-release
backup and Mihomo route refresh. The release returned exit 0. At 13:46 CST,
the authoritative release state, both app OCI labels, runtime `APP_VERSION`,
clean ECS checkout, manifest-verified root snapshot, loopback health and public
health independently matched that SHA. The state records previous release
`f70e75aed9b4b6153e5e17fd2f8f7d8f1f60f153`; the separate rollback policy is
unchanged. App/PostgreSQL were healthy; Nginx and Mihomo were active. The backup
marker reports `status=ok`, timestamp `2026-10-23-054259` UTC. Temporary GitLab
helper and cache absence were independently verified. Private release evidence
remains `/srv/frame/releases/upload-network-5573a19c.log`.

Post-release network evidence still shows intermittency: host TLS and the first
container TLS/HTTP attempt reset after about five seconds, followed by five
successful non-billed HTTP GET responses across `/v1` and `/v1/uploads/images`.
Those 404 responses establish HTTP reachability only. No paid generation or
actual reference upload was submitted; permanent APIMart recovery is not claimed.
An additional six independent container TLS connections produced three PASS
and three approximately five-second `ECONNRESET` failures. Mihomo logs since
the route refresh contained seven matching APIMart dial deadline failures;
GitLab remained healthy. The configured single-node route has no second
healthy proxy to fail over to. This evidence does not locate the historical
fault more narrowly than the proxy/APIMart connection path.

Independent Git identities: local `main` is
`2fb97d42b128b17a0795c84cf9fa78de6e2a2edc`, freshly queried GitLab `main` is
`f70e75aed9b4b6153e5e17fd2f8f7d8f1f60f153`, and the release branch is the
deployed `5573a19c`. GitHub is not a configured remote; no synchronization is
inferred. The validation-platform limitation recorded below was disclosed in
the approval for this exact SHA.

## Prepared APIMart 30 second dial candidate (2026-10-23)

Local isolated branch `codex/apimart-connect-timeout` contains one direct child
of production: `a1361bfca9ceaf01b0b174ae428465e5157a2673`. It has not been pushed
or installed. This application and operations candidate packages a controlled v1.19.29
derivative, with the TCP tunnel context extended to 30 seconds only when the
selected group is `APIMart Stable`; Stage B health budgets also become 30000 ms.
The official-only artifact policy needs an explicit, exact-candidate exception.
Application runtime and production release state remain `5573a19c`.

The earlier operations-only candidate was superseded after identifying the
independent Undici HTTP connection deadline of 10 seconds (including TLS).
The final candidate also gives APIMart submission, polling and reference upload
a shared 30000 ms Agent via the public `Dispatcher1Wrapper` for Node 22 native
fetch compatibility. APIMart generated-image download retains its separate
DNS-pinned Agent and all address/redirect/size checks, with a 30000 ms connect
budget. Other providers, global proxy inheritance, request deadlines and retry
policy are unchanged. Production explicit APIMart/OpenAI proxy presence count
was zero; no protected value was displayed or modified.

Source commit is `e26714a181ac0e2fa803453c0a8e9a9ce94e31cb`. Two initial builds
and the committed recipe on a clean Linux checkout reproduced decoded SHA-256
`819ed67a1179e7648853a19beff21b451af3d78fcde64eb18fbed25d0d5b5306`;
archive SHA-256 is `dc0b6b3ff1103bc3044f1eb3c9c5834690dc3a1e76f1ea17f265934d97c88518`.
At 16:25 CST, the production symlink still selected the retained official
`v1.19.29/mihomo`, digest `bd2a08ae155b7dffc12a1bdf610ff5f17c45058414a1d2c562e28eb9309abff6`.
Mihomo was active; app, PostgreSQL and GitLab were healthy.

At 16:34 CST, four fresh direct-node diagnostics used a 30 second client budget.
Two certificate-verified HTTP 404 responses completed in 5.521 and 6.837 s;
two failed at upstream CONNECT with SOCKS reply 3 (network unreachable), at
10.812 and 10.816 s. Node authentication had already succeeded. This supersedes
the earlier 8/8 round as current stability evidence: reachability is intermittent,
and extending a client deadline cannot suppress an explicit upstream failure.

Authenticated mock SOCKS regression demonstrated baseline failure near 5.01 s,
derivative APIMart success at 6.01 s, other-group rejection near 5.01 s, and
APIMart rejection near 30.02 s for a 32 s CONNECT delay. Eight Linux root-file
fixtures verified binary/config recovery and watchdog restoration, corruption
rejection and immutable original preservation. Expanded Stage B transaction,
subscription and fixed-node checks passed, including interruption after binary
selection and config publication, and rejection of unrecorded manifest assets.
Non-root Linux artifact verification passed without attempting root fixtures.
Read-only review found no P0/P1; its non-root CI P2 was fixed. Shared ingress
passed all 85 Linux checks. Application RED reproduced a 10.734 s early timeout;
Node 22 GREEN proved certificate-verified HTTPS, waiting through an 11 s delayed
TLS response, timeout near 30.440 s, another provider still near 10.493 s, and
preserved global proxy inheritance. Provider contracts passed 102 cases on both
Windows and Node 22. Isolated Node 22/PostgreSQL integration passed 39 cases,
and deadline regression passed five; disposable database/network cleanup was
confirmed. Fixture-only signing variables were process-local, not production
configuration. The final exact-SHA local checker passed graph, clean tree,
encoding, production artifacts and operations artifacts, then failed its Windows
shared-ingress fixture. The identical reviewed verifier passed all 85 checks
against this final exact candidate in isolated Linux; this platform limitation
must remain explicit in any future approval. A full local Node 22 candidate
image built successfully and both OCI identity labels matched the final SHA.
The user then requested trying another node first; no final push/install/release
approval was requested or consumed, and production remains unchanged.
These local proofs do not establish production transport or generation
recovery and authorize no paid request.

The proposed operation needs exact GitLab branch/range, root `install`,
`mihomo-stage-b-update`, brief Mihomo/TUN/DNS restart, and transaction-scoped
`frame-mihomo-rollback.timer` enable/disable approval, plus the same-SHA
application `release`, its pre-release `heci-002/frame/backups/postgres/`
PutObject backup and post-app-recreation Mihomo route refresh. The artifact
exception is the reviewed derivative identified above, not a mutable latest
release or an unverified official binary.

## Logo and FRAME route comparison (2026-10-23 17:18 CST)

Read-only comparison used the live Logo service process and FRAME container,
not just local source or protected files. Logo runs as `s7-logo` in the host
network namespace (Node 24.17.0); FRAME runs in Docker (Node 22.23.2), still
release `5573a19c`. Both use APIMart, have no application explicit proxy, and
construct the same `/v1/images/generations` endpoint. Logo config stores the
origin without `/v1`; its code appends `/v1`. FRAME stores the `/v1` base and
appends `/images/generations`; this is not a path mismatch.

Running Logo default and logo model are `gpt-image-2.5-flare`, with 300000 ms
overall budget. FRAME running default is `gemini-3-pro-image-preview-official`,
with 360000 ms overall budget; individual jobs may override this model. Update
the inventory's stale `gpt-image-2` default without changing production config.
Logo's deployed request builders inline image data and do not call the separate
upload endpoint. FRAME also inlines for Gemini; only its GPT image path uploads
references separately. Do not attribute every FRAME failure to reference upload.

The production Logo source differs from local AI_LOGO source; in particular the
new local `apimart-transport.mjs` is absent on the ECS. Local retry/proxy behavior
must not be represented as deployed behavior.

At 17:18:21, three fresh certificate-verified TLS probes per environment ran
concurrently: Logo's host service user and FRAME's container each returned
three pre-TLS ECONNRESET errors (2–16 ms). This round does not establish a
host-success/container-failure distinction or identify the exact REJECT cause.
The user subsequently clarified that the apparent successful Logo action did
not invoke an external model; it is not evidence of APIMart connectivity.
No inference request, node replacement, route change, or release occurred.

## Current node recheck (2026-10-23 17:35 CST)

Six fresh authenticated SOCKS probes bypassed FRAME and Mihomo's client,
using the current protected fixed node and a 30 second total client budget.
Five completed certificate-verified TLS and a non-billed `/v1` GET (HTTP 404),
with TTFB 6.681, 6.454, 2.543, 7.721 and 6.654 s. One failed during SOCKS
authentication with EOF at 3.065 s, before contacting APIMart. TCP to the node
was 1–4 ms. Four of the five successful upstream CONNECT stages required
5.808–6.856 s cumulatively; the other completed in 1.879 s. The same node
completed two concurrent HTTPS control GETs to the NPM registry (HTTP 200)
in 1.418 and 3.246 s. These small samples do not establish a long-run failure
rate or image generation success, but reproduce node-path intermittency
independently of application code. They do not uniquely distinguish supplier
egress routing from APIMart's edge for the slow upstream CONNECT cases.

A follow-up host/container TLS and journal-category probe was submitted, but
Workbench disconnected before any result was observed. Returning to login
showed that the cloud account session had expired. No fresh actual-route
result or REJECT classification is claimed from that interrupted probe.
Production configuration, node, routing and application release were unchanged;
no inference request was submitted.

## Prepared fastest-subscription operations candidate (2026-10-23)

After the user restored Workbench access, hidden, memory-only subscription
inspection classified a 30745-byte Clash YAML with 28 Trojan/Hysteria2 nodes.
The URL, provider entries and response were not printed or persisted. Format
recognition does not establish node acceptance. Actual rotation will need the
URL entered again through the reviewed operation's hidden input.

Local branch `codex/apimart-subscription-fastest` contains exact candidate
`a09c13d3ce6a72c5d204dffadb06dfbe369779af`, one direct child of running `5573a19c`.
It changes the APIMart group to official Mihomo url-test with zero tolerance,
retaining APIMart-only domain routing, REJECT first and empty-provider REJECT,
5 second health budgets and 300 second cadence. It adds bounded 45 second
post-restart proxy TLS acceptance to subscription rotation and Stage B update,
including rollback acceptance, so initial provider probes and the 10 second
url-test selection cache do not cause a false immediate rollback. Per-attempt
timeouts are capped to the remaining budget and pipefail rejects partial
timed-out output. No application code, binary artifact or provider timeout
change from the separate unapproved `a1361bfc` candidate is included.

Official binary runtime tests reproduced the original fallback selecting the
slower first node (RED); the candidate passed faster-second-node selection,
loss of the fast node, all-down REJECT and empty REJECT (four GREEN checks).
The pinned official gzip's expected byte count and SHA-256 were reverified.
Windows and Linux warm-up acceptance fixtures passed six cases, including
transient, permanent and partially timed-out TLS. Linux Stage B passed ten,
update three, rotation four, fixed-node eight, production artifacts 63 and
shared ingress 85 checks. Windows operations artifacts passed 123 checks;
Stage A artifacts passed six on Windows.
Independent final exact-commit review reported no blocking P0/P1/P2.

Linux first-install fixture retry failed identically on the unmodified
production base; that Stage A operation is outside this update scope. Linux
operations fixtures reported the same shared-ingress policy-file mode assertion
on the unmodified production base; Windows operations passed. The final exact-SHA
checker passed production-hotfix graph/clean-tree checks, encoding, production
artifacts and operations artifacts. Its Windows shared-ingress child again made
no progress under the established platform limitation; the owned child tree was
stopped, causing `verification_cohost_ingress_failed`. One taskkill descendant
was already absent on follow-up identity check. The same verifier bytes (SHA-256
`c0a631a5cd035c502e7838b71a188ed08eca6be1e62496859c9b376b763dbdc3`)
passed all 85 checks in Linux against the final candidate contents. Do not claim
the Windows aggregate checker passed; disclose the Linux substitution in this
candidate's own approval. The candidate worktree remains clean.

Read-only production preflight confirmed `5573a19c` app and root snapshot,
manifest validity, official binary digest, active manifest-matching fallback
config and a protected one-node SOCKS provider. FRAME, PostgreSQL and GitLab
were healthy. The installed five-minute rollback timer matches the immutable
snapshot and remains disabled; refresh remains enabled. No push, snapshot
installation, subscription publication or route mutation has occurred.

The user subsequently explicitly approved execution of this exact candidate,
including the named GitLab branch/range, root install, subscription rotation,
Stage B update, two Mihomo restarts and the named timer lifecycles, accepting
the Linux shared-ingress substitution. GitLab push succeeded and a fresh
`ls-remote` matched full SHA `a09c13d3ce6a72c5d204dffadb06dfbe369779af`.
ECS preflight passed current manifest, protected provider/curl-file ownership
and modes, clean checkout, app identity and unchanged historical Stage B
configuration. The single fetch/install child is now waiting for GitLab
username/password input in Workbench. It runs Git as `frame-deploy`, clears
the environment and disables credential helpers/askpass, storing no new
credential. After authentication it will verify FETCH_HEAD, check out the
approved exact SHA, install via the immutable root launcher, and validate the
installed manifest. No installation completion or subscription publication
is claimed yet. This is a credential-input handoff, not a request to renew
the already-granted operation approval.

After the user completed GitLab authentication, Workbench showed exact checkout
`a09c13d3ce6a72c5d204dffadb06dfbe369779af`, `root operations installed`, and
`FASTEST_OPERATIONS_INSTALLED`; installed manifest validation passed. Running
application remained `5573a19c`, provider remained one SOCKS5 node and the active
group remained fallback. Thus installation alone did not connect the new nodes.

A first Python-child invocation of the approved rotation returned
`MIHOMO_SUBSCRIPTION_ROTATION_FAILED` before any subscription input; the policy
update was not invoked. Subsequent read-only checks found safe directory/file
ownership and modes, a free mutation lock, matching valid historical Stage B
snapshots, active Mihomo, restored active refresh timer, inactive refresh
service and inactive rollback timer. The immutable rotation's read-only
candidate and active-config validators both passed. The failed stage was not
conclusively identified; do not attribute it to the provider or a new URL.

The same approved launcher was then invoked directly from the interactive shell
and remains at hidden subscription input after its readiness banner, with no
failure marker or shell prompt. The user was asked to enter the URL again.
Rotation pauses refresh and holds its mutation lock during this handoff; the
shell command will run the already-approved Stage B update only after a
successful rotation. Do not type diagnostic commands into this waiting input.
Real 28-node connectivity and fastest-policy activation remain unverified.

## Proxy stage isolation and bounded throughput (2026-10-23 15:29–15:40 CST)

Later at 15:48 CST, eight direct SOCKS5 APIMart diagnostics with a 30-second
total per-attempt deadline all completed certificate-verified TLS and received
HTTP 404. Whole-request first-byte times ranged from 1.694 to 9.968 seconds;
four exceeded five seconds. The slowest upstream CONNECT completed at 9.126
seconds cumulative, showing that an earlier eight-second diagnostic deadline
can truncate a connection that would eventually succeed. This result establishes
long-budget non-billed reachability only, not stable generation acceptance.

The pinned v1.19.29 upstream source was independently checked: normal tunnel
TCP handling supplies `constant.DefaultTCPTimeout`, an alias of the compile-time
`dialer.DefaultTCPTimeout = 5 * time.Second`, and that context also bounds the
SOCKS handshake. YAML provider/group `timeout` controls health probes instead.
Changing only health timeout to 30000 would not extend normal business dialing.
A local proposed verifier change was removed rather than representing that
partial change as a business-timeout fix. No production timeout was changed.
Source: [tunnel TCP handler](https://github.com/MetaCubeX/mihomo/blob/v1.19.29/tunnel/tunnel.go),
[timeout constant](https://github.com/MetaCubeX/mihomo/blob/v1.19.29/component/dialer/dialer.go).
At 15:54, a separate production-container test with a 30-second client timeout
still produced zero of three TLS successes and zero of three HTTP responses,
all immediate resets. It did not observe a five-second deadline in that round
or prove that REJECT caused those resets; extending the outer client alone did
not restore the route. Public app health independently remained `ok` at `5573a19c`.

Read-only diagnostics opened the configured SOCKS5 node directly, reading
credentials only in child-process memory and emitting no endpoint or secret.
Six APIMart probes completed node TCP in 1–4 ms and all passed authentication
(572–693 ms cumulative). Failure was reproduced before TLS: one CONNECT waited
past its 8-second read deadline, one returned SOCKS reply 3, and another successful
CONNECT took about 5.24 seconds after authentication. Reply 3 means Network
unreachable under RFC 1928. Successful upstream TLS added about 214–234 ms.
A second comparison used a real APIMart IPv4 from HTTPS DNS resolution; both
literal-address CONNECT attempts also timed out. Thus DNS alone does not explain
the fault, and the failure reproduces independently of FRAME and the local
Mihomo SOCKS client. The proven boundary is the configured node's handling of
upstream CONNECT, not a specific internal carrier, route, or provider backend.

Three bounded 1 MiB direct downloads from an official public package registry
returned HTTP 206, averaging 296501–483159 bytes/s including setup. The same
read-only sample through the configured node passed three times, but two CONNECT
phases took about 5.23 seconds after authentication. Body throughput was
941808–1053202 bytes/s; setup reduced whole-request averages to
123589–434697 bytes/s. These short samples are observations, not provisioned
bandwidth or sustained capacity measurements. No package was executed or saved.
An earlier generic homepage returned only a 311-byte 403 and is explicitly
excluded from throughput evidence. APIMart homepage probes through the local
proxy failed before payload transfer and supplied no valid throughput result.

The observed CONNECT delays explain why a 5000-ms health-probe deadline can fail even
when a longer diagnostic eventually succeeds. The single-node/REJECT policy
amplifies loss of that upstream path. No route, protected configuration, service,
release, account or paid provider mutation was performed during these diagnostics.
Live read-only configuration checks at 15:40 confirmed both health-probe timeouts
are 5000 ms, both probe intervals are 300 seconds, exactly one SOCKS5 entry is
configured, and empty fallback is REJECT. Container DNS returned one fake IPv4,
as expected for the active TUN policy. The release remains `5573a19c`; Nginx and
Mihomo are active and public application health is `ok`. These checks do not
prove that REJECT was selected for every earlier immediate reset, nor identify
the node's internal carrier or backend. Reply-code semantics were checked against
[RFC 1928](https://www.rfc-editor.org/rfc/rfc1928).

## Read-only identity reconciliation before release (2026-10-23)

The production release state identifies `f70e75aed9b4b6153e5e17fd2f8f7d8f1f60f153`,
with previous release `37355cf516661c4830c1992ba013ba869ba17fc8`. Public health
independently reports the current SHA. Local `main` is `2fb97d42` (short display)
and contains unrelated changes. GitLab `main` and running OCI labels have not
been freshly reconciled in this investigation; no synchronization is inferred.
The recorded application rollback policy remains separately approved.
This refresh corrects the stale candidate-check baseline only; it does not
authorize or claim acceptance of the pending upload-network hotfix.

## Failed upload hotfix activation and recovered availability (2026-10-23)

The separately approved `333ed4ac01ba75d2e573e99d04c0c8760387b431` was pushed
to GitLab branch `codex/apimart-upload-network-hotfix`, fetched on the ECS,
installed as the root operations snapshot, and built after a successful verified
backup. Activation and automatic recorded-image recovery both failed health
verification; the authoritative state remained `f70e75ae`. The release stopped
the app and public health returned 502. Starting the existing container only
after verifying its OCI revision equaled the recorded state restored public
health to `ok` at `f70e75ae`; PostgreSQL stayed healthy and was not restored or
replaced. Container APIMart TLS subsequently passed in about one second. The
temporary GitLab helper and cache were verified absent. Old logs do not identify
the exact failing readiness stage, so transient container TLS remains a tested
failure mode rather than a proven historical stage.

Combined candidate `5573a19c2a8bb575f9a43b188cbb5237dab5169e` retains the upload
fix and adds bounded container TLS readiness plus recorded-app availability
recovery with exact runtime identity and loopback/public health checks. At that
checkpoint it was pending a separate exact-SHA approval; the later authorized
release and its independent checks are recorded above.

The already-built `333ed4ac` application subsequently passed an isolated
startup check with its exact `APP_VERSION`, a new disposable PostgreSQL database,
and internal container health reporting `storage.type=postgres`. No provider
request ran. Disposal of the exact temporary containers, anonymous database
volume, and network was verified. Earlier host-loopback probes did not pass;
container-internal startup PASS does not establish that temporary published-port
path. The recorded production app remained healthy.

For `5573a19c`, candidate graph, clean tree, encoding, production artifacts and
operations checks passed. The Windows checker returned
`verification_cohost_ingress_failed`; the byte-identical shared-ingress verifier
passed 85 checks in an isolated Linux environment. Focused Linux release-runtime
checks include transient container TLS and degraded-route identity/health
negative cases. This records the platform-specific checker limitation explicitly,
not a `local_candidate: ok` result or a new production acceptance.

## Read-only identity reconciliation (2026-10-16)

Before preparing the image-download retry release, the production state file,
both running application OCI labels, the clean ECS checkout, and freshly queried
GitLab `main` independently identified
`37355cf516661c4830c1992ba013ba869ba17fc8`. The state file's previous release was
`5707f41a8365007d7b03f47d9f418dfbc9a6b814`; this observation does not replace the
separately approved rollback policy. The installed root operations snapshot was
`289ce0487c9f4afd563c27907e9f6a6c17673b89`. Local `main` independently identified
`82a9f5cc` (short display only) and contains unrelated newer changes; it is not
the release baseline. GitHub is not a configured remote in this checkout.
This reconciliation updates stale current-production records only; no release
or acceptance of the pending retry candidate is claimed.

## Authorization context

- An exact-SHA release or rollback still requires its own approval naming the immutable SHA, target environment, and action.
- Historical approvals and completed operations do not authorize a later release, provider request, protected-configuration change, account mutation, OSS mutation, or network change.
- GitLab, GitHub, local `main`, and production are independent identities. The recorded GitLab and production SHA does not assert that local `main` or GitHub `main` is synchronized.

## Identity reconciliation (2026-09-11)

Four identities were compared independently on 2026-09-11 during a read-only diagnostic session:

| Identity | Observed value | How it was observed |
| --- | --- | --- |
| Production | `e0d6276d548263b0d3cae25fd415ca8b8c9493af` | Read-only: `docker exec frame-app printenv APP_VERSION` on the approved ECS |
| GitLab `main` | `e0d6276d548263b0d3cae25fd415ca8b8c9493af` | Last local remote-tracking ref; **not** freshly fetched (the fetch needs credentials this workstation does not have) |
| GitHub `main` | `a5e228a54404d3afdf711ac49ecef2ae1fa4bc88` | Last local remote-tracking ref; **not** freshly fetched, and older than both of the above |
| Local `main` | Advanced past production by four commits | Local checkout only |

Production and GitLab `main` matched; that agreement alone is not treated as proof that the other two identities are synchronized. The authoritative state file, build evidence, and health records for `e0d6276d…` were not re-verified in that session, so this reconciliation supersedes the stale `d4b70ce0…` identity in this ledger and in the production configuration inventory without asserting the release-time evidence that belongs to `e0d6276d…`.

## Accepted and unresolved results

| Area | Status | Non-secret conclusion |
| --- | --- | --- |
| Exact-SHA production release | Superseded | A release identified `d4b70ce088005cf515e66680b08b7f4f784a4271` by root operations snapshot, clean checkout, image labels, runtime `APP_VERSION`, release state, loopback health, and public HTTPS health; the previous release recorded by the atomic state file was `2f8ef906f10e0648e40fde8301e68656ea661a37`. Production has since advanced to `e0d6276d…`, whose own release evidence is not recorded here. |
| Identity reconciliation for `e0d6276d…` | Requires result-specific evidence | The running `frame-app` reported `APP_VERSION=e0d6276d…` and served the same-SHA frontend assets in a read-only session, but the root operations snapshot, build archive and its SHA-256, verified pre-release backup, loopback and public health, and the atomic release state for this SHA were not re-checked. Treat it as reconciled, not accepted; re-verify before relying on it as release evidence. |
| PostgreSQL pre-release backup | Accepted | The release completed a verified PostgreSQL backup to the approved private OSS backup scope before activation. Checksums and object identity remain root-only evidence. |
| Visual artifact authority | Accepted | The non-secret key ID is configured and the approval secret is present in the protected root environment. Presence and format were verified without displaying the secret. An isolated candidate probe passed before the successful same-SHA retry. |
| Prompt workspace request injection | Accepted | The suite prompt workspace uses an explicitly injected request client and loads before the main application script; the exact release includes the regression coverage. |
| Qwen Prompt Agents | Accepted | Visual Analyzer, Creative Planner, and Copy Agent load `qwen3.7-plus`; DashScope model authentication succeeded; the release SHA did not change; no inference was run. |
| APIMart paid generation | Requires result-specific evidence | Earlier paid-request authorization and transport work do not make a later paid generation pass. Use the paid-provider gate and current root-only evidence before claiming acceptance. |
| Mihomo Stage B operations snapshot | Accepted operations/network evidence | Accepted root-only Mihomo evidence for operations snapshot `282d4c9365052edb204b17a9676024e249e545bb` records `MIHOMO_STAGE_B_PASS`: APIMart DNS fake-IP, host and `frame-app` APIMart TLS, and Qwen TLS passed; Mihomo and systemd-resolved were active; the rollback watchdog was inactive; and `frame-operations` check status was `ok`. This is operations/network evidence only and does not change the application release identity. |
| Operations alert webhook | Deferred | Configure and test only as a root-owned ECS integration; this repository holds neither endpoint nor installed-hook content. |
| Local PostgreSQL integration verification | Accepted locally | Full `npm.cmd run verify` exited zero against a one-shot `postgres:16-alpine` instance with process-only randomized database and session values, non-credential test provider configuration, and mock AI providers. No real provider request ran; the container and environment values were removed afterward. This is not production acceptance. |
| Generic ECS listener-boundary check | Requires baseline reconciliation | The post-release read-only check accepted protected-environment presence, exact release identity, container health, FRAME and GitLab ingress health, timer state, and backup freshness, but its generic listener allowlist rejected the already-enabled Mihomo Stage B/TUN and host DHCP listener baseline. No routing, firewall, or service mutation was made to force this check to pass; reconcile the generic checker with the separately accepted root-only Stage B listener evidence. |

## Validation-environment limitations

- On Windows, `verify:cohost-ingress` reached the outer ten-minute timeout in three isolated fixture runs, including runs with workspace-local temporary directories and a unified Windows/Git Bash temporary directory. Owned Bash processes and fixture directories were identity-checked and cleaned after each run. No production system was accessed.
- This is an approved local validation-environment waiver only. It does not establish cohost-ingress acceptance, replace Linux or production evidence, or authorize a GitLab, ingress, ECS, or network mutation. Re-run the fixture in a compatible environment before using it as acceptance evidence.

## Root-only evidence location classes

Keep these classes on the approved ECS. Store sanitized conclusions in operator evidence; do not copy raw logs, configuration values, credential-bearing filenames, object keys, URLs, or private contents into this ledger.

| Evidence class | Permitted ledger reference |
| --- | --- |
| Exact-SHA build and release evidence | Root-only release evidence under `/srv/frame/releases/` |
| Protected configuration and pre-apply rollback copies | Root-only protected configuration area |
| Isolated candidate-startup diagnosis | Sanitized PASS/FAIL classification only; temporary database credentials, container logs, and environment values are not copied from the ECS |
| APIMart failed-smoke, network, and cleanup reports | Root-only provider-diagnostic evidence area |
| Backup checksum and restore-drill evidence | Root-owned backup and restore evidence area |
| Shared-ingress manifest and rollback proof | Root-owned GitLab administrative backup area |
| Certificate issuance and renewal proof | Root-only certificate and renewal evidence area |
| Mihomo baseline, routing, systemd-resolved DNS handoff, watchdog, and rollback evidence | Root-only Mihomo-routing evidence under `/srv/frame/releases/`; the accepted operations snapshot is recorded by SHA only in this ledger. |

## Open follow-up rules

- Keep the current deployment SHA synchronized with the local candidate checker and production configuration inventory in the same reviewed release-identity update; any mismatch fails closed.
- Non-billed DNS/TLS transport checks may validate APIMart connectivity without a provider credential or billed request. A billed provider smoke still requires its own paid-provider authorization.
- Stage B TUN routing requires its separate explicit gate immediately before any route change; transport evidence does not authorize that change.
- A failed release that recovers the recorded app does not change the current deployment SHA. Record the failure in the incident catalog and retry only after the root cause, applicable mutation gate, isolated proof, and exact SHA are established.
- Record any later first-release, backup, restore, ingress, or acceptance result against its exact SHA and a sanitized root-only evidence class.
- Keep the webhook marked deferred until it has actual authorized evidence. Re-run the local PostgreSQL integration check after any application change that affects runtime, storage, sessions, providers, or the verification chain; never treat the local result as production acceptance.
- Add new symptoms and recovery patterns to `incident-and-recovery-catalog.md`; update this ledger only with current SHA, result, follow-up, and evidence-class changes.
