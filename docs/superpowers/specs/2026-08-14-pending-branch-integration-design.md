# Pending Branch Integration Design

## Goal

Integrate the still-required behavior from three unmerged local branches into the current `main` without reverting newer prompt, workspace, sidebar, or production-state changes. Preserve every existing local branch and worktree until the integrated result is verified and merged.

## Scope

The integration has three independent deliverables:

1. Bring the accepted Mihomo `systemd-resolved` DNS handoff and rollback safety into the repository-owned Stage B operations path.
2. Repair invalid Creative IR `claimRefs` without changing valid claims, slot identity, fact references, or unrelated Creative IR fields.
3. Add durable generation-result read markers and close remaining workspace activation, draft handoff, and single-output state races while preserving the current grouped sidebar and parallel SKU workspace behavior.

The obsolete `codex/mihomo-stage-b` deployment record and the unimplemented `codex/production-hotfix-workflow` plan are not integrated. No local branch or worktree is deleted in this phase.

## Integration Strategy

Work on `codex/integrate-pending-branch-updates` in a dedicated worktree based on current `main`. Reimplement or selectively port behavior against the current files instead of merging or cherry-picking the old branches wholesale. Each deliverable receives its own test-first cycle and commit so it can be reviewed or reverted independently.

The integration must not copy older deployment SHAs or replace newer production evidence. It must not access ECS, alter network routing, call a live provider, or perform a paid request.

## Mihomo Resolved DNS Handoff

Stage B adds a loopback DNS listener at `127.0.0.1:1053` and a repository-owned `systemd-resolved` drop-in that routes DNS through Mihomo. Before any resolver mutation, the operation captures whether the drop-in existed, an exact protected copy when present, and the resolved target digest of `/etc/resolv.conf`.

The operation order is fail-closed:

1. Validate the immutable snapshot and accepted Stage A evidence.
2. Capture route and resolver baselines.
3. Install and validate Stage B artifacts.
4. Arm the rollback watchdog.
5. Apply Stage B and verify that Mihomo is the sole UDP and TCP owner of `127.0.0.1:1053`.
6. Install and activate the resolver handoff.
7. Verify APIMart fake-IP resolution and all existing Stage B acceptance checks.
8. Disarm the watchdog only after acceptance passes.

Rollback stops Mihomo, restores the exact prior resolver drop-in state, restarts `systemd-resolved`, verifies the original `/etc/resolv.conf` target digest, removes Mihomo-owned routing state, and restores the Stage A configuration. An untrusted baseline, listener conflict, digest mismatch, or failed watchdog arm stops the operation without guessing.

Repository evidence records the accepted operations snapshot and resolver handoff without changing the current application release SHA. Tests use shell fixtures only and cover present and absent resolver baselines, unsafe metadata, digest mismatch, listener exclusivity, ordered calls, and watchdog-arm failure before resolver mutation.

## Creative Claim Reference Repair

Planner input exposes only claims whose status is `verified` or `approved`, plus an explicit `allowedClaimIds` list. The planner policy states that claim IDs and fact IDs are separate namespaces.

The Creative IR validator reports unknown or unapproved claim IDs as repairable `claim_reference` issues. When such an issue occurs, the repair request receives the planner context and dynamic output contract, and is instructed to change only invalid `claimRefs`.

After repair, the agent aligns items by slot identity and reconstructs claim references from the original response:

- every valid original claim remains in its original position;
- invalid entries may be replaced only by allowed claim IDs returned by the repair;
- missing replacements remove only the invalid entry;
- a malformed or identity-mismatched repair falls back to ordinary validation and cannot silently rewrite unrelated fields.

The current `restoreMissingSlotIdentity` normalization remains in the validation chain for initial and repaired responses. Tests prove invalid-reference recovery, valid-reference preservation, isolation from unrelated fields, exact allowed-ID instructions, identity restoration, and rejection of unauthorized claims.

## Generation Workspace Isolation

Task summaries expose a monotonic `resultUpdatedAt` marker derived from usable generated results. The browser stores the last seen marker in IndexedDB under `userId + taskId`. Unread state is derived by comparing the current result marker with the stored marker, so it survives refreshes and does not depend on observing a live state transition.

An active task is marked seen only after activation and rendering succeed. Failed or aborted activation does not clear unread state. The existing task grouping, deletion, pause behavior, sidebar click handling, and parallel SKU workspace switching remain authoritative.

The workspace coordinator keeps the prior active reference until the next workspace has loaded and rendered. Token and abort checks guard every asynchronous boundary. When a local draft is promoted to a server task, the coordinator atomically updates the active reference and reports whether promotion occurred, preventing later saves from targeting the deleted draft.

Single-image output uses an explicit `empty`, `loading`, or `result` state derived from the job and non-deleted versions. A terminal failed job with no usable version shows its slot error or a stable fallback message and never enters the success UI. A usable version remains visible even if the job later reports failure.

Tests cover persistent read cursors, marker ordering, activation failure, active-task marking, grouped task rendering, stale responses, draft promotion, concurrent activation, single-output terminal failures, and preservation of existing sidebar and SKU behavior.

## Verification

Every behavioral change follows red-green TDD: add the smallest regression assertion, run it and confirm the expected failure, implement the minimum current-architecture change, then rerun the focused verifier.

Required focused verification includes:

- `npm run verify:mihomo-stage-b-artifacts`
- `npm run verify:operations-artifacts`
- `npm run verify:prompt-agent-provider`
- `npm run verify:prompt-visual-ir`
- `npm run verify:workspace-coordinator`
- `npm run verify:task-workspace-summaries`
- `npm run verify:multi-task-workspace-ui`
- `npm run verify:generation-ui`
- `npm run verify:single-prompt-draft`

Final verification runs `npm run verify` with the main workspace `.env` loaded only into the verifier process. The ignored `.env` is not copied or committed. Production artifact checks run locally; no ECS, live provider, network-routing, account, OSS, or paid mutation is authorized by this work.

## Completion and Cleanup Boundary

Completion requires focused and full verification, review of the final diff against this design, and an explicit integration choice from the user. The five pre-existing local branches and their worktrees remain untouched until the integrated branch has been merged. Their later deletion is a separate confirmed cleanup operation.
