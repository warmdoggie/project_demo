# Deployment Evidence Ledger

This is a current non-secret state ledger, not a substitute for root-only evidence or an authorization gate. A listed SHA identifies a reviewed deployment state; it does not make an unrun acceptance check pass.

## Release identity

| Item | Current record |
| --- | --- |
| Current deployment SHA | `37355cf516661c4830c1992ba013ba869ba17fc8` |
| Approved application rollback SHA | `6918f33ad3f9e445b70d97a078d7b7c4efdb876e` |
| GitLab `main` at release | `e0d6276d548263b0d3cae25fd415ca8b8c9493af` |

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
