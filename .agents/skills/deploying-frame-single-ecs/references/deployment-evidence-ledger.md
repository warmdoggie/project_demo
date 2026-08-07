# Deployment Evidence Ledger

This is a current non-secret state ledger, not a substitute for root-only evidence or an authorization gate. A listed SHA identifies a reviewed deployment state; it does not make an unrun acceptance check pass.

## Release identity

| Item | Current record |
| --- | --- |
| Current deployment SHA | `1bf028dbd81efc70eed6c61ce42034e55989b412` |
| Approved application rollback SHA | `469908fea8a76d1335e5ff9fe0b5b42474928458` |
| Release/rollback authority | Exact-SHA approval must separately name the immutable SHA, target environment, and action. |

## Accepted and unresolved results

| Area | Status | Non-secret conclusion |
| --- | --- | --- |
| Qwen Prompt Agents | Accepted | Visual Analyzer, Creative Planner, and Copy Agent load `qwen3.7-plus`; DashScope model authentication succeeded; the release SHA did not change; no inference was run. |
| APIMart transport | Failed / unresolved | The authorized one-shot smoke timed out before an APIMart IPv4 TLS connection completed. Host and `frame-app` DNS resolution succeeded; IPv6 had no route; npm TLS control succeeded; no automatic paid retry occurred. |
| Mihomo Stage A | Not enabled | Installation and non-routing validation await the distinct Stage A authorization. |
| Mihomo Stage B | Not enabled | TUN routing awaits its distinct authorization and accepted network impact; it is not implied by Stage A. |
| Operations alert webhook | Deferred | Configure and test only as a root-owned ECS integration; this repository holds neither endpoint nor installed-hook content. |
| Local PostgreSQL integration verification | Deferred | The local verification baseline stopped at the PostgreSQL integration stage because `DATABASE_URL` was unavailable. This is not production acceptance. |

## Root-only evidence location classes

Keep these classes on the approved ECS. Store sanitized conclusions in operator evidence; do not copy raw logs, configuration values, credential-bearing filenames, object keys, URLs, or private contents into this ledger.

| Evidence class | Permitted ledger reference |
| --- | --- |
| Exact-SHA build and release evidence | Root-only release evidence under `/srv/frame/releases/` |
| Protected configuration and pre-apply rollback copies | Root-only protected configuration area |
| APIMart failed-smoke, network, and cleanup reports | Root-only provider-diagnostic evidence area |
| Backup checksum and restore-drill evidence | Root-owned backup and restore evidence area |
| Shared-ingress manifest and rollback proof | Root-owned GitLab administrative backup area |
| Certificate issuance and renewal proof | Root-only certificate and renewal evidence area |
| Mihomo baseline, routing, watchdog, and rollback evidence | Root-only Mihomo-routing evidence under `/srv/frame/releases/` |

## Open follow-up rules

- Reattempt APIMart only after the applicable Mihomo and paid-provider approvals; a successful transport check is not authority for a billed request.
- Record any later first-release, backup, restore, ingress, or acceptance result against its exact SHA and a sanitized root-only evidence class.
- Keep webhook and local PostgreSQL integration verification marked deferred until each has actual authorized evidence.
- Add new symptoms and recovery patterns to `incident-and-recovery-catalog.md`; update this ledger only with current SHA, result, follow-up, and evidence-class changes.
