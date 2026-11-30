# Production Configuration Inventory (Non-Secret)

This is the fixed non-secret inventory for the single Ubuntu 24.04 ECS. It is a review aid, not an environment-file template. All values not shown as an explicit non-secret value are **configured root-only** in `/etc/frame/production.env`; never copy their values into this repository, evidence, or shell history.

## Release identity and public names

| Item | Value |
| --- | --- |
| Current production SHA | `d8e3e771b25949565b230cbe2f45695bd67eaa44` (full image; verified 2026-11-27). |
| Active frontend package SHA | None; former 35f overlay removed before full-image release. |
| Approved application rollback SHA | `9dc84c6556b5d2dbf259342ccf14f3ee3220c26d` for failure recovery of the approved 2026-11-27 transparency release. |
| Installed root operations snapshot | `90a9bf845c7b249d38ccb4eba97155bb28c99f68`; image delivery, overlay guard, template persistence and image-specific Mint UI synchronization installed. |
| FRAME domain | `frame.heciai.net` |
| GitLab domain | `gitlab.heciai.net` is retired: HTTP redirects to HTTPS, which returns 410. Container and exclusive image removed on 2026-11-17; data retained. |
| Public ingress | Nginx owns 80/443 for FRAME, LOGO and the retired GitLab notice. Existing security-group policy is unchanged. |
| FRAME app listener | `127.0.0.1:3000` only |
| GitLab listeners | Removed with the GitLab container; former ports 8181 and 2222 are no longer served. |
| PostgreSQL listener | No host port is published. |

## Authorization boundary

The [architecture and authorization gates](architecture-and-authorization-gates.md) reference is authoritative. Each mutation requires its own independent approval: Git push names the remote, branch, and commit range; release/rollback names immutable SHA, target ECS, and action; GitLab downtime names service, window, and recovery owner; restore names target database, backup/snapshot, and procedure; OSS mutation names bucket, object scope, and mutation; and account mutation names the account/administrator change and scope.

Mihomo is deliberately split: **Stage A installation** approval names the Stage A components and target; **Stage B TUN routing** approval names the target and accepts its network impact. Neither approval authorizes the other. A paid-provider request separately names provider, request, cost-bearing action, and cost owner.

## Root-owned filesystem and service boundary

| Path or component | Required owner and mode / state |
| --- | --- |
| `/usr/local/sbin/frame-operations` | `root:root 0755`; sole privileged FRAME operations launcher. |
| `/usr/local/lib/frame-operations/releases/<full-sha>` | Root-owned immutable operations snapshot; `current` resolves only to a validated snapshot with a verified manifest. |
| `/srv/frame` | `root:root 0755`, real directory. |
| `/srv/frame/app` | `frame-deploy:frame-deploy 0750`, clean exact checkout after bootstrap. |
| `/srv/frame/postgres` | `70:70 0700`, PostgreSQL data. |
| `/srv/frame/template-assets` | Persistent application assets, UID/GID `1000:1000`; directories `0755`, files `0644`; writable bind at `/app/assets`. |
| `/srv/frame/releases/template-assets-*`, `/srv/frame/releases/mint-ui-*` | Root-only asset migration and UI recovery snapshots; retain independently of PostgreSQL backups. |
| `/srv/frame/backups`, `/srv/frame/logs`, `/srv/frame/releases` | `root:root 0700`. |
| `/srv/frame/releases/build-evidence` | `root:root 0700`; each exact-SHA evidence file is `root:root 0600`. |
| `/srv/frame/releases/state` | Root-owned `0600`, atomically written only by the release workflow. |
| `/etc/frame` | Real `root:root 0700` directory. |
| `/etc/frame/production.env` | Real, non-link `root:root 0600` file. |
| `/var/www/certbot` | Root-owned webroot for ACME challenge files. |
| `/var/www/frame-frontend/releases/<frontend-sha>` | Historical frontend pilot assets retained for recovery; no active Nginx overlay after 2026-11-17. |
| `/var/www/frame-frontend/state.json`, `/var/www/frame-frontend/backups` | Root-only frontend identity and configuration rollback evidence, separate from backend release state. Before any backend release/rollback, stop until the overlay has been removed through verified frontend rollback and `state.json` is absent. |
| `/srv/gitlab/admin-backups` | `root:root 0700`; shared-ingress backups use the exact printed timestamp directory. |
| `/srv/gitlab/config`, `/srv/gitlab/data`, `/srv/gitlab/logs` | Retained after GitLab service removal; no repository/database/configuration purge was performed. |

GitLab retirement evidence is under
`/srv/gitlab/admin-backups/decommission-20261117-attempt2`. Its private container
inspection and Compose copies may contain secrets and must stay root-only.
Original shared-ingress backups remain required recovery evidence for FRAME.
The retired GitLab site's TLS/ACME handling remains present; only its backend
proxy location was changed to a 410 notice. FRAME and LOGO sites were unchanged.

Current FRAME health, backup, image delivery and Mihomo route refresh do not
require GitLab. The four legacy cohost maintenance procedures
`mihomo-stage-a`, `mihomo-stage-b`, `mihomo-stage-b-update` and
`frame-mihomo-rollback` still contain mandatory GitLab health checks in the
installed 90a9bf84 snapshot. Their watchdog timer is inactive/disabled. Review
and install a separately approved adaptation before using those procedures on
this retired-GitLab topology; do not bypass their guards or edit the snapshot.

## Compose topology

The former 2026-11-16 frontend pilot was an explicitly approved one-time exception using
helper `cd255c87f6a161a4271aa1ac6000d9cba2bfc404`, not an installed
`frame-operations` action. It adds one include to the FRAME HTTPS site and uses
a graceful Nginx reload. It was removed through the approved helper before the
2026-11-17 full-image trial. The installed launcher rejects an active
frontend state before backend release/rollback; future frontend exceptions still
need their own approval. See the deployment ledger for exact image, helper,
backup and verification evidence.

| Aspect | Value |
| --- | --- |
| Compose services / containers | `app` / `frame-app`; `postgres` / `frame-postgres`. No other long-lived FRAME production container. |
| Application image | `frame-app:<immutable SHA>`; both OCI revision and version labels must match release identity. |
| Application assets | `/srv/frame/template-assets` binds `/app/assets`; the fixed activation helper syncs only Mint `boot.js`/`theme.css` from the selected image and preserves the library. |
| PostgreSQL image | `postgres:16-alpine`. |
| Private Docker network | `frame`, `internal: true`; app and PostgreSQL attach. |
| Egress Docker network | `egress`, `internal: false`; app attaches, PostgreSQL does not. |
| App restart / database dependency | `unless-stopped`; waits for healthy PostgreSQL. |
| Container logs | `json-file`, 10 MiB per file, five files retained. |
| Nginx logs | FRAME access/error logs rotate daily, keep 14 compressed rotations. |

## Non-secret application settings

| Key or setting | Production value |
| --- | --- |
| `NODE_ENV`, `PORT`, `STORAGE_DRIVER`, `AUTH_REQUIRED` | `production`, `3000`, `postgres`, `true`. |
| PostgreSQL identity | `POSTGRES_USER=frame`; `POSTGRES_DB=frame`; `DATABASE_URL` has the fixed PostgreSQL host/database shape with password **configured root-only**. |
| Session / proxy | Protected `SESSION_TTL_MS=28800000` remains for old-image recovery compatibility; the current application always issues production cookies with `maxAge=32400000` (nine hours), verified 2026-11-09. `SESSION_TABLE_NAME=user_sessions`; `TRUST_PROXY_HOPS=1`; `ALLOWED_ORIGINS=https://frame.heciai.net`. |
| Object storage | `OBJECT_STORAGE_DRIVER=oss`; region `oss-cn-heyuan`; internal endpoint `https://oss-cn-heyuan-internal.aliyuncs.com`; public endpoint `https://oss-cn-heyuan.aliyuncs.com`; bucket `heci-002`; prefix `frame/`; signed URL TTL 300 seconds. |
| Upload limits | Per-file `10485760` bytes, at most 8 files, `40000000` pixels; aggregate `26214400` bytes, `40000000` pixels, and 100 pages. |
| APIMart provider | `AI_PROVIDER=apimart`; `APIMART_BASE_URL=https://api.apimart.ai/v1`; running default `APIMART_IMAGE_MODEL=gemini-3-pro-image-preview-official` (read-only runtime reconciliation 2026-10-23); `APIMART_IMAGE_SIZE_PARAMETER=size`; `APIMART_DOWNLOAD_IMAGES=true`. A per-job model selection may override the default. |
| Selectable image models | APIMart only; default GPT Image 2.5 Flare. Includes GPT Image 2.5 Sunburst, GPT Image 2.6 Flare and GPT Image 2.6 Sunburst. Both 2.6 choices use upstream `gpt-image-2.6-ext` plus `version`; all six models allow transparent-background selection with existing PNG alpha processing and validation. PixAI is absent from new-job selection, with historical adapter compatibility retained. |
| Qwen transport | `PROMPT_PROVIDER_QWEN_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1`; direct routing, not proxy routing. |
| Qwen role mapping | `VISUAL_ANALYZER_PROVIDER=qwen`, `VISUAL_ANALYZER_MODEL=qwen3.7-plus`; `CREATIVE_PLANNER_PROVIDER=qwen`, `CREATIVE_PLANNER_MODEL=qwen3.7-plus`; `COPY_AGENT_PROVIDER=qwen`, `COPY_AGENT_MODEL=qwen3.7-plus`. |
| Visual artifact authority | `VISUAL_PILOT_APPROVAL_KEY_ID=frame-prod-visual-approval-v1`; `VISUAL_PILOT_APPROVAL_SECRET` is configured root-only and is never recorded or displayed. |
| Disabled features | `APIMART_EXACT_EDIT_ENABLED=false`; `FIDELITY_VERIFICATION_ENABLED=false`; `FIDELITY_PROVIDER=mock`; `PRECISION_FIDELITY_PROVIDER=mock`; `BACKGROUND_REMOVAL_ENABLED=false`. |

## Secret-valued settings

`POSTGRES_PASSWORD`, the password component of `DATABASE_URL`, `DEFAULT_ADMIN_EMAIL`, `DEFAULT_ADMIN_NAME`, `DEFAULT_ADMIN_PASSWORD`, `SESSION_SECRET`, `APIMART_API_KEY`, `PROMPT_PROVIDER_QWEN_API_KEY`, and `VISUAL_PILOT_APPROVAL_SECRET` are **configured root-only**. Any other provider credential, notification destination, certificate private key, GitLab credential, RAM credential, webhook, subscription URL, public IP address, or signed URL is also **configured root-only** or external to this repository.

## Backup, restore, evidence, and timers

| Class | Destination / rule |
| --- | --- |
| PostgreSQL staging | `/srv/frame/backups/staging`, root-only temporary files. |
| Verified local backup | `/srv/frame/backups/verified`, root-only; current seven-day boundary retained. |
| Backup success marker | `/srv/frame/backups/last-success.json`, root-only non-link marker. |
| OSS database backup | `frame/backups/postgres/YYYY/MM/YYYY-MM-DD-HHMMSS.sql.gz`; private OSS; lifecycle expires current backup objects after 30 days. |
| Restore drill | `/srv/frame/backups/restore` and its `last-success.json`; isolated database is `frame_restore_drill`, never the production database. |
| Migration checkpoints | `/srv/frame/backups/migrations`, administrator-controlled real directory. |
| Release evidence | `/srv/frame/releases/build-evidence/<sha>` and root-only `/srv/frame/releases/state`. |
| Shared-ingress rollback | `/srv/gitlab/admin-backups/<UTC-stamp>/shared-ingress`; use only the exact absolute path printed by apply. |
| `frame-backup.timer` | Daily at 02:30 `Asia/Shanghai`; `frame-backup.service` runs as root with `ExecStart=/usr/local/sbin/frame-operations backup`. |
| `frame-health.timer` | Every five minutes; `frame-health.service` runs as root with `ExecStart=/usr/local/sbin/frame-operations check`. |
| Health thresholds | Backup marker no older than 36 hours and no more than five minutes in the future; certificate has more than 14 days; disk warning at 70%, critical at 85%. |

## Review invariants

- Compare local `main`, GitLab `main`, GitHub `main`, and `/srv/frame/releases/state` independently. A match between any two does not imply that all four are synchronized.
- The current production SHA matches the local candidate checker and deployment evidence ledger; release-identity updates change all three in one reviewed commit.
- Only `frame-app` and `frame-postgres` are the long-lived FRAME production containers; background-removal and Python containers are absent.
- OSS bucket `heci-002` is private with Block Public Access, AES256 default encryption, versioning, and `frame/` prefix-scoped RAM access.
- The shared-ingress path requires the two-phase `--prepare-first` -> ingress cutover -> `--resume-first` release sequence.
- Mihomo Stage A installation, Mihomo Stage B TUN routing, a paid-provider smoke, database restore, and webhook enablement each require separate approval and are not implied by this inventory.
