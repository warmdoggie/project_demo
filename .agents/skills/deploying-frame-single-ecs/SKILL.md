---
name: deploying-frame-single-ecs
description: Use when planning, checking, deploying, updating, releasing, rolling back, recovering, or documenting FRAME on one ECS, including shared GitLab ingress, exact-SHA releases or rollbacks, PostgreSQL backup or restore drills, private OSS, APIMart, Qwen Prompt Agent, or Mihomo operations.
---

# Deploying FRAME on a Single ECS

## Overview

Use the repository copy as the authoritative source. Keep production access read-only until the applicable independent authorization gate is present; never expose secrets or a public ECS IP.

## Route the Request

| Request | Read or run |
| --- | --- |
| Architecture, ownership, or authorization | [architecture-and-authorization-gates.md](references/architecture-and-authorization-gates.md) |
| Deployment, update, release, or rollback | [reproducible-deployment-workflow.md](references/reproducible-deployment-workflow.md) |
| Current non-secret settings | [production-configuration-inventory.md](references/production-configuration-inventory.md) |
| Incident diagnosis or recovery | [incident-and-recovery-catalog.md](references/incident-and-recovery-catalog.md) |
| Current or rollback SHA, or open follow-up | [deployment-evidence-ledger.md](references/deployment-evidence-ledger.md) |
| Production hotfix candidate | [reproducible-deployment-workflow.md](references/reproducible-deployment-workflow.md), then run the reviewed checker with `-RepositoryRoot <candidate-worktree> -CandidateSha <sha> -HotfixBaseSha <production-sha>` |
| APIMart or Mihomo routing | [mihomo-apimart-routing.md](references/mihomo-apimart-routing.md) |
| Skill maintenance or evidence refresh | [skill-maintenance-and-evidence-refresh.md](references/skill-maintenance-and-evidence-refresh.md) |
| Local candidate check | `scripts/check-local-candidate.ps1` |
| ECS state check | `scripts/check-ecs-readonly.sh` |

## Safety Boundary

Read the routing reference before any request that could change Git, GitLab, ECS, PostgreSQL, OSS, provider, account, or network-routing state. Stop after read-only evidence when the applicable gate is absent. For any data-bearing PostgreSQL image replacement or rebuild, stop unless read-only evidence confirms backup presence and freshness. That evidence does not authorize a backup write; the OSS mutation gate remains independent. Keep production mutations separately gated; do not infer authorization from urgency, prior work, or another gate.

A successful ordinary or production hotfix candidate check is read-only evidence only. It never authorizes a push, release, backup, OSS write, provider request, account change, restore, or routing change.
