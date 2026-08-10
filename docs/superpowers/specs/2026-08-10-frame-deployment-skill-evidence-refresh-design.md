# FRAME deployment skill evidence refresh design

## Goal

Refresh `deploying-frame-single-ecs` so a new operator can reproduce the current single-ECS deployment, understand every deployment incident already encountered, diagnose the same failure safely, and recover without exposing credentials or disrupting the cohosted GitLab service.

## Source of truth

Use repository evidence in this order:

1. Exact production acceptance from SHA `51b4609ae52c48d49cc59e8f4b8891db7955c2b7`.
2. Existing deployment skill references, production runbooks, verification scripts, and immutable release evidence classes.
3. Relevant Git history for deployment, launcher, Mihomo, APIMart, Qwen, Undici, backup, ingress, and health fixes.
4. Sanitized conclusions from the current deployment session.

Never copy terminal transcripts, public addresses, credentials, subscription content, signed URLs, database contents, or private object keys into the skill.

## Scope

Update only the existing skill and its directly routed references. Preserve the concise routing structure in `SKILL.md` and put detailed material in reference files.

### Current state refresh

- Record production SHA `51b4609ae52c48d49cc59e8f4b8891db7955c2b7`.
- Record that exact-SHA build, PostgreSQL backup, root snapshot, loopback health, public HTTPS health, and release-state publication passed.
- Record GitLab `main` at the deployed SHA without implying that local `main` or GitHub `main` is synchronized.
- Add the non-secret visual artifact authority key ID and classify its secret as root-only.

### Incident catalog refresh

Retain every existing incident and add or normalize the earlier production problems:

- Docker official/proxy digest mismatch and PostgreSQL image retrieval safety.
- Shared-ingress ancestry/permission failures, GitLab 502 rollback, and certificate lineage inconsistency.
- First-release resume, backup/restore, administrator synchronization, and tenant-isolation failures.
- APIMart IPv4 TLS timeout and APIMart-only Mihomo routing.
- Mihomo subscription-format negotiation, staging ancestry, ELF metadata, provider data-root validation, outbound UDP classification, IPv4 probes, sniffed-domain routing, DNS fake-IP takeover, and fail-closed rollback.
- Fixed launcher versus operations snapshot version skew.
- Node/Undici disconnect incompatibility.
- Qwen configuration failure caused by the `awk` variable `index`.
- Windows verification wrappers misclassifying stderr and fixture timeout behavior.
- Prompt workspace `apiRequest is not defined` caused by missing request-client injection or incorrect script order.
- Candidate release health failure caused by missing `VISUAL_PILOT_APPROVAL_KEY_ID` and `VISUAL_PILOT_APPROVAL_SECRET`.
- Diagnostic probe failure caused by assuming `postgres:16-alpine` has a Docker healthcheck.
- Workbench disconnect caused by running `set -Eeuo pipefail` in the interactive parent shell instead of a bounded child shell.
- Interactive Git credential prompts and reconnection checkpoints, without recording identities or tokens.

Each incident uses one structure: symptom, root cause, read-only diagnosis, authorized fix, acceptance, and forbidden actions. Duplicate symptoms are merged rather than repeated.

### Reproducible diagnosis pattern

Document a low-risk candidate-startup probe:

- use the already built exact-SHA image;
- create a uniquely named temporary Docker network, PostgreSQL container, and application container;
- generate a process-only random database password;
- override `DATABASE_URL` so the candidate never touches production PostgreSQL;
- use `pg_isready` for PostgreSQL readiness;
- validate only the expected health contract and exact SHA;
- make no provider request;
- remove the temporary containers, network, and process secret through a trap;
- run strict mode inside a child `bash`, never in the interactive Workbench shell.

The reference describes the pattern and safety assertions, not a copy-paste command containing production values.

### Protected configuration recovery

Document the approved pattern for newly required secret settings:

- require the independent protected-environment authorization gate;
- validate real path, ownership, and mode before mutation;
- retain a root-only pre-apply copy;
- generate or enter the value without echoing it;
- replace keys through a root-owned mode-0600 temporary file and atomic rename;
- verify presence and format only;
- run an isolated candidate probe before retrying release;
- restore the pre-apply copy on failure.

## Files

- `references/deployment-evidence-ledger.md`: current SHA and sanitized acceptance state.
- `references/production-configuration-inventory.md`: current SHA, visual artifact authority settings, and synchronization caveat.
- `references/incident-and-recovery-catalog.md`: consolidated historical incidents and the new protected-config/startup incidents.
- `references/reproducible-deployment-workflow.md`: pre-release required-key check and isolated candidate diagnostic checkpoint.
- `references/skill-maintenance-and-evidence-refresh.md`: require incident capture and stale-SHA checks after every deployment.
- `SKILL.md`: routing clarification only if a new reference route is necessary.

## Validation

- Scan the entire skill for secret values, public addresses, credentials, signed URLs, subscription content, private object keys, and database records.
- Confirm every routed reference exists and `SKILL.md` remains concise.
- Confirm current SHA statements agree across the ledger, inventory, and workflow.
- Confirm each new incident contains all six required sections.
- Run the repository's existing reproducible deployment skill verification.
- Review the final diff to ensure unrelated files and the user's untracked directories are untouched.

## Non-goals

- No ECS, GitLab, GitHub, OSS, network, account, or provider mutation.
- No new deployment mechanism or broad automation framework.
- No replacement of authoritative production runbooks.
- No claim that undeployed local commits are live.
