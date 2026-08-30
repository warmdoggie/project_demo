# Deployment Evidence Ledger

This is a current non-secret state ledger, not a substitute for root-only evidence or an authorization gate. A listed SHA identifies a reviewed deployment state; it does not make an unrun acceptance check pass.

## Release identity

| Item | Current record |
| --- | --- |
| Current deployment SHA | `0068f3de29d5fa8870ae6aab50df6f2d67d41822` |
| Approved application rollback SHA | `469908fea8a76d1335e5ff9fe0b5b42474928458` |

## Authorization context

- The user approved the corrected Stage A repository plan and local TDD implementation. This is local implementation context only: no Git push, Mihomo installation, provider request, or route change is authorized by it.
- An exact-SHA release or rollback still requires its own approval naming the immutable SHA, target environment, and action.
- Stage B TUN routing retains a separate explicit gate immediately before the route change. The design/execution context does not authorize that change now.

## Accepted and unresolved results

| Area | Status | Non-secret conclusion |
| --- | --- | --- |
| Qwen Prompt Agents | Accepted | Visual Analyzer, Creative Planner, and Copy Agent load `qwen3.7-plus`; DashScope model authentication succeeded; the release SHA did not change; no inference was run. |
| APIMart transport | Failed / unresolved | The authorized one-shot smoke timed out before an APIMart IPv4 TLS connection completed. Host and `frame-app` DNS resolution succeeded; IPv6 had no route; npm TLS control succeeded; no automatic paid retry occurred. |
| Mihomo Stage A | Implemented locally / not installed | Repository-owned Stage A artifacts and immutable launcher integration exist only on the local candidate branch. They have not been pushed, installed, executed, or accepted on production; no Mihomo installation or routing is active. |
| Mihomo Stage B | Not enabled | No Mihomo TUN routing or route change is active. |
| Operations alert webhook | Deferred | Configure and test only as a root-owned ECS integration; this repository holds neither endpoint nor installed-hook content. |
| Local PostgreSQL integration verification | Accepted locally | Full `npm.cmd run verify` exited zero against a one-shot `postgres:16-alpine` instance with process-only randomized database and session values, non-credential test provider configuration, and mock AI providers. No real provider request ran; the container and environment values were removed afterward. This is not production acceptance. |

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

- Keep the current deployment SHA synchronized with the local candidate checker and production configuration inventory in the same reviewed release-identity update; any mismatch fails closed.
- Non-billed DNS/TLS transport checks may validate APIMart connectivity without a provider credential or billed request. A billed provider smoke still requires its own paid-provider authorization.
- Stage B TUN routing requires its separate explicit gate immediately before any route change; transport evidence does not authorize that change.
- Record any later first-release, backup, restore, ingress, or acceptance result against its exact SHA and a sanitized root-only evidence class.
- Keep the webhook marked deferred until it has actual authorized evidence. Re-run the local PostgreSQL integration check after any application change that affects runtime, storage, sessions, providers, or the verification chain; never treat the local result as production acceptance.
- Add new symptoms and recovery patterns to `incident-and-recovery-catalog.md`; update this ledger only with current SHA, result, follow-up, and evidence-class changes.
