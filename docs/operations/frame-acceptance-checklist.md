# Frame release acceptance checklist

This file is an executable acceptance-record template plus the current local record. This record does not claim that staging, public rollout, or pilot acceptance is complete.

- Acceptance authority: `NOT GRANTED`
- Candidate release SHA: `UNASSIGNED`
- Closure status: `OPEN`
- Record scope: local artifact preparation only; no cloud, Docker, live provider, public endpoint, real OSS object, real image, or real user was accessed
- Local database incident: `frame_image_migration_38520_1785576972576` cleanup completed; `frame_image_http_<process-id>_<timestamp>` finally cleanup completed. Both were temporary loopback PostgreSQL verification databases, not business-data or acceptance evidence.
- Allowed status values: `NOT RUN`, `PASS`, `FAIL`, `BLOCKED`

Keep an item `NOT RUN` until its prerequisite is available and the check is actually executed against the named release SHA. Use `BLOCKED` only after an authorized attempt cannot proceed. A `PASS` requires the tester identity, an ISO UTC timestamp, and a non-secret evidence reference produced by the real check. Never paste credentials, tokens, signed URLs, private image data, or personal user data into this record.

| ID | Acceptance criterion | Status | Release SHA | Tester | Timestamp (UTC) | Evidence / prerequisite |
| --- | --- | --- | --- | --- | --- | --- |
| FG-01 | Running container label and `/api/health` identify the same immutable Git SHA. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | Requires authorization to select, build, and deploy an exact SHA, then inspect the running target. |
| FG-02 | `frame.heciai.net` serves valid HTTPS and HTTP redirects to HTTPS. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | Requires authorized public DNS, certificate, Nginx, and endpoint access. |
| FG-03 | Ports 3000 and 5432 are unreachable publicly through both the ECS security group and host listeners. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | Requires authorized ECS security-group inspection and an external network probe. |
| FG-04 | Every accepted formal source/generated image record has `storageType=oss`, `bucket=heci-002`, and an immutable `frame/` ObjectKey. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | Requires an authorized staging database, private OSS bucket, and acceptance-owned test images. |
| FG-05 | Browser image URLs are authenticated application URLs and OSS signed URLs expire within 300 seconds. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | Requires an authorized deployed application and private OSS access without recording URL secrets. |
| FG-06 | PostgreSQL stores sessions; app/ECS restart persistence and password-reset invalidation pass. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | Requires an authorized PostgreSQL target, disposable acceptance accounts, and controlled restart access. |
| FG-07 | A verified database backup exists in OSS and one isolated restore drill passes. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | Requires explicit backup/restore authorization, isolated PostgreSQL, and private OSS access. |
| FG-08 | Docker and Nginx log rotation, disk alerts, certificate checks, and backup-failure notification are active. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | Requires authorized ECS/systemd/logrotate/Nginx inspection and a notification test destination. |
| FG-09 | No `background-removal` or Python container runs, and the product-standardization action is unavailable in the production UI. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | Requires authorized container inspection and production UI access. |
| FG-10 | The administrator, one designer, and one reviewer complete the pilot before remaining users are created. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | Requires approval to create disposable pilot accounts and begin the 2–3 day pilot. |
| WS-01 | A cannot list or read B tasks, history, assets, references, jobs, versions, or private images. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | UNASSIGNED |
| WS-02 | B cannot list or read A workspace data. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | UNASSIGNED |
| WS-03 | A/B cross-owner writes, retries, deletes, and guessed IDs fail with no side effects. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | UNASSIGNED |
| WS-04 | Admin reads A/B and legacy-unowned data, but all foreign business writes fail with READ_ONLY_ADMIN_ACCESS. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | UNASSIGNED |
| WS-05 | Ownership migration counts and checkpoint reconcile to the exact candidate SHA. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | UNASSIGNED |
| WS-06 | Simultaneous A/B generation produces distinct task/job/slot/version ObjectKeys with no cross-overwrite. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | UNASSIGNED |
| TA-01 | A source upload lands in private OSS. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | Requires an authorized acceptance image and private OSS write/read access. |
| TA-02 | One suite creates distinct job/slot/version keys. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | Requires an authorized staging suite run with database and private OSS access. |
| TA-03 | Generated result, history, prompt analysis, and fidelity image reads work. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | Requires an authorized completed staging workflow and acceptance-owned records. |
| TA-04 | An unauthorized private image request returns 401. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | Requires an authorized deployed endpoint and private acceptance object. |
| TA-05 | An expired signed URL fails. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | Requires authorized private OSS access; evidence must omit the signed URL. |
| PL-01 | The 2–3 day pilot begins with the administrator completing one task first. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | Requires pilot authorization, schedule, administrator, and acceptance task. |
| PL-02 | One designer uploads sources, creates a multi-slot suite, revises one result, and reopens history. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | Requires pilot authorization and a disposable designer account. |
| PL-03 | One reviewer completes review. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | Requires pilot authorization, a disposable reviewer account, and reviewable output. |
| PL-04 | Record `docker stats`, disk, and Nginx 5xx resource peaks during the pilot. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | Requires the authorized 2–3 day pilot and ECS/Nginx observability access. |
| PL-05 | Record duplicate billing/job incidents and blocking defects. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | Requires the authorized pilot; provider-billed activity needs separate explicit approval. |
| PL-06 | Open remaining accounts only when no data-loss/security blocker exists and backup/restore evidence is present. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | Requires completed pilot evidence, security/data-loss review, and FG-07 PASS. |
| MW-01 | Two local drafts survive A→B→A switching without field or Blob crossover. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | Requires authorized browser acceptance with two distinct local images and fields. |
| MW-02 | A queued task continues after browser close and is visible on another device. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | Requires two authorized browser profiles/devices and a deployed background worker process. |
| MW-03 | Eighteen queued slots observe global concurrency 12, per-task concurrency 6, queued overflow, and fair progress. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | Repository scheduler verification is not live Provider throughput evidence; requires authorized staging load and Provider metrics. |
| MW-04 | Repeated `clientSubmissionId` produces one task and one billed generation job. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | Requires authorized staging database inspection and separately approved billed Provider activity. |
| MW-05 | Generated bytes persist in OSS and no ECS image-cache directory is introduced. | NOT RUN | UNASSIGNED | UNASSIGNED | NOT RUN | Requires authorized OSS/database inspection plus ECS filesystem evidence. |

## Closure rule

Task 15 may close only after every row above is backed by evidence from the same immutable release SHA, every required item is `PASS`, and the release owner explicitly approves rollout. Local artifact checks alone cannot satisfy this gate.
