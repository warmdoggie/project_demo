# Architecture and Authorization Gates

## Authority Boundary

The repository copy is authoritative. Treat GitLab ingress as shared. Never disclose secrets or a public ECS IP. A production mutation requires the exact independent gate below; an approval for one gate does not authorize another. If the applicable gate is absent, stop after collecting and reporting read-only evidence.

## Independent Gates

| Operation | Required gate |
| --- | --- |
| Git push | Explicit approval of the exact remote, branch, and commit range to push. |
| Exact-SHA release or rollback | Explicit approval naming the immutable commit SHA, target environment, and release or rollback action. |
| GitLab downtime | Explicit approval of the affected GitLab service, downtime window, and recovery owner. |
| First-release resume | Explicit approval to resume the paused first release after its recorded checkpoint and evidence are reviewed. |
| Database restore | Explicit approval naming the target database, approved backup or snapshot, and restore procedure. |
| OSS mutation | Explicit approval naming the bucket, object scope, and mutation. |
| Administrator or account mutation | Explicit approval naming the account or administrator change and intended scope. |
| Paid provider request | Explicit approval for the provider, request, cost-bearing action, and cost owner. |
| Mihomo Stage A installation | Explicit approval to install the Stage A components on the named target. |
| Mihomo Stage B TUN routing | Explicit approval to enable Stage B TUN routing on the named target and accept its network impact. |
| Mihomo Stage B configuration update | Explicit approval naming the target ECS, immutable operations snapshot SHA, `mihomo-stage-b-update` action, and accepted brief Mihomo/TUN/DNS restart. Because the transaction persistently arms and later disarms `frame-mihomo-rollback.timer`, it also consumes the timer/service gate naming that unit and its temporary `enable` then `disable` lifecycle. It does not authorize first-time TUN enablement, an application release, or a paid request. |
| Mihomo Stage B route refresh | Explicit approval to restart `mihomo.service` on the named target after FRAME app recreation and accept the brief TUN/DNS route rebuild. This approval is required for each release, rollback, or first-release resume while Stage B is active. |
| Root snapshot/bootstrap | Explicit approval naming the target ECS, immutable commit SHA, `install` or `bootstrap` action, and intended host scope. |
| Protected-environment modification | Explicit approval naming the target ECS, protected configuration change, approved value-entry procedure, and intended scope; do not record values in the approval or evidence. |
| Certificate issuance/shared-ingress finalization | Explicit approval naming the target ECS, exact domain set, approved candidate SHA, `issue` or `finalize` action, and intended scope. Any GitLab interruption also consumes the existing GitLab-downtime gate with its affected service, window, and recovery owner. |
| Timer/service enablement or disablement | Explicit approval naming the target ECS, each unit, enable or disable action, schedule or service effect, and intended scope. A recurring backup timer also consumes the OSS-mutation gate for its approved object scope and write action. |

## Read-Only Evidence

Without an applicable gate, limit work to repository inspection, local candidate checks, or approved read-only ECS state checks. Record the missing gate, requested mutation, target, and evidence needed for a decision. Do not push, deploy, restart, restore, upload, reconfigure accounts, request paid services, install Mihomo, or enable TUN routing.

An ordinary or production hotfix candidate check does not authorize any mutation. Its result cannot substitute for the independent Git-push, exact-SHA release, OSS, root-snapshot, protected-environment, provider, account, restore, timer, or routing gates.
