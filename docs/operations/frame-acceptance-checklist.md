# Frame release acceptance checklist

This file is an executable acceptance-record template plus the current local record. This record does not claim that staging, public rollout, or pilot acceptance is complete.

- Acceptance authority: `NOT GRANTED`
- Record scope: local artifact preparation only; no cloud, database, OSS, image, account, or public endpoint was accessed
- Candidate source SHA: `4c66a14612531ddf561d4f504ab23a314763740a`
- Allowed status values: `NOT RUN`, `PASS`, `FAIL`, `BLOCKED`

Keep an item `NOT RUN` until its prerequisite is available and the check is actually executed against the named release SHA. Use `BLOCKED` only after an authorized attempt cannot proceed. A `PASS` requires the tester identity, an ISO UTC timestamp, and a non-secret evidence reference produced by the real check. Never paste credentials, tokens, signed URLs, private image data, or personal user data into this record.

| ID | Acceptance criterion | Status | Release SHA | Tester | Timestamp (UTC) | Evidence / prerequisite |
| --- | --- | --- | --- | --- | --- | --- |
| FG-01 | Running container label and `/api/health` identify the same immutable Git SHA. | NOT RUN | 4c66a14612531ddf561d4f504ab23a314763740a | UNASSIGNED | NOT RUN | Requires authorization to build and deploy this exact SHA, then inspect the running target. |
| FG-02 | `frame.heciai.net` serves valid HTTPS and HTTP redirects to HTTPS. | NOT RUN | 4c66a14612531ddf561d4f504ab23a314763740a | UNASSIGNED | NOT RUN | Requires authorized public DNS, certificate, Nginx, and endpoint access. |
| FG-03 | Ports 3000 and 5432 are unreachable publicly through both the ECS security group and host listeners. | NOT RUN | 4c66a14612531ddf561d4f504ab23a314763740a | UNASSIGNED | NOT RUN | Requires authorized ECS security-group inspection and an external network probe. |
| FG-04 | Every accepted formal source/generated image record has `storageType=oss`, `bucket=heci-002`, and an immutable `frame/` ObjectKey. | NOT RUN | 4c66a14612531ddf561d4f504ab23a314763740a | UNASSIGNED | NOT RUN | Requires an authorized staging database, private OSS bucket, and acceptance-owned test images. |
| FG-05 | Browser image URLs are authenticated application URLs and OSS signed URLs expire within 300 seconds. | NOT RUN | 4c66a14612531ddf561d4f504ab23a314763740a | UNASSIGNED | NOT RUN | Requires an authorized deployed application and private OSS access without recording URL secrets. |
| FG-06 | PostgreSQL stores sessions; app/ECS restart persistence and password-reset invalidation pass. | NOT RUN | 4c66a14612531ddf561d4f504ab23a314763740a | UNASSIGNED | NOT RUN | Requires an authorized PostgreSQL target, disposable acceptance accounts, and controlled restart access. |
| FG-07 | A verified database backup exists in OSS and one isolated restore drill passes. | NOT RUN | 4c66a14612531ddf561d4f504ab23a314763740a | UNASSIGNED | NOT RUN | Requires explicit backup/restore authorization, isolated PostgreSQL, and private OSS access. |
| FG-08 | Docker and Nginx log rotation, disk alerts, certificate checks, and backup-failure notification are active. | NOT RUN | 4c66a14612531ddf561d4f504ab23a314763740a | UNASSIGNED | NOT RUN | Requires authorized ECS/systemd/logrotate/Nginx inspection and a notification test destination. |
| FG-09 | No `background-removal` or Python container runs, and the product-standardization action is unavailable in the production UI. | NOT RUN | 4c66a14612531ddf561d4f504ab23a314763740a | UNASSIGNED | NOT RUN | Requires authorized container inspection and production UI access. |
| FG-10 | The administrator, one designer, and one reviewer complete the pilot before remaining users are created. | NOT RUN | 4c66a14612531ddf561d4f504ab23a314763740a | UNASSIGNED | NOT RUN | Requires approval to create disposable pilot accounts and begin the 2–3 day pilot. |
| TA-01 | A source upload lands in private OSS. | NOT RUN | 4c66a14612531ddf561d4f504ab23a314763740a | UNASSIGNED | NOT RUN | Requires an authorized acceptance image and private OSS write/read access. |
| TA-02 | One suite creates distinct job/slot/version keys. | NOT RUN | 4c66a14612531ddf561d4f504ab23a314763740a | UNASSIGNED | NOT RUN | Requires an authorized staging suite run with database and private OSS access. |
| TA-03 | Generated result, history, prompt analysis, and fidelity image reads work. | NOT RUN | 4c66a14612531ddf561d4f504ab23a314763740a | UNASSIGNED | NOT RUN | Requires an authorized completed staging workflow and acceptance-owned records. |
| TA-04 | An unauthorized private image request returns 401. | NOT RUN | 4c66a14612531ddf561d4f504ab23a314763740a | UNASSIGNED | NOT RUN | Requires an authorized deployed endpoint and private acceptance object. |
| TA-05 | An expired signed URL fails. | NOT RUN | 4c66a14612531ddf561d4f504ab23a314763740a | UNASSIGNED | NOT RUN | Requires authorized private OSS access; evidence must omit the signed URL. |
| PL-01 | The 2–3 day pilot begins with the administrator completing one task first. | NOT RUN | 4c66a14612531ddf561d4f504ab23a314763740a | UNASSIGNED | NOT RUN | Requires pilot authorization, schedule, administrator, and acceptance task. |
| PL-02 | One designer uploads sources, creates a multi-slot suite, revises one result, and reopens history. | NOT RUN | 4c66a14612531ddf561d4f504ab23a314763740a | UNASSIGNED | NOT RUN | Requires pilot authorization and a disposable designer account. |
| PL-03 | One reviewer completes review. | NOT RUN | 4c66a14612531ddf561d4f504ab23a314763740a | UNASSIGNED | NOT RUN | Requires pilot authorization, a disposable reviewer account, and reviewable output. |
| PL-04 | Record `docker stats`, disk, and Nginx 5xx resource peaks during the pilot. | NOT RUN | 4c66a14612531ddf561d4f504ab23a314763740a | UNASSIGNED | NOT RUN | Requires the authorized 2–3 day pilot and ECS/Nginx observability access. |
| PL-05 | Record duplicate billing/job incidents and blocking defects. | NOT RUN | 4c66a14612531ddf561d4f504ab23a314763740a | UNASSIGNED | NOT RUN | Requires the authorized pilot; provider-billed activity needs separate explicit approval. |
| PL-06 | Open remaining accounts only when no data-loss/security blocker exists and backup/restore evidence is present. | NOT RUN | 4c66a14612531ddf561d4f504ab23a314763740a | UNASSIGNED | NOT RUN | Requires completed pilot evidence, security/data-loss review, and FG-07 PASS. |

## Closure rule

Task 15 may close only after every row above is backed by evidence from the same immutable release SHA, every required item is `PASS`, and the release owner explicitly approves rollout. Local artifact checks alone cannot satisfy this gate.
