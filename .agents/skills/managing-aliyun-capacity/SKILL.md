---
name: managing-aliyun-capacity
description: Use when planning, pricing, executing, or troubleshooting Alibaba Cloud capacity changes involving ECS instance specifications, system disks, Linux filesystem growth, OSS storage billing, resource plans, reserved capacity, or Account.Arrearage.
---

# Managing Aliyun Capacity

## Overview

Treat provider capacity, guest filesystem capacity, and billing coverage as separate layers. Identify the exact resource and region, obtain action-time approval for every paid or disruptive mutation, then verify each layer independently.

## Route the Request

| Request | Read |
| --- | --- |
| Resize an existing ECS or disk | [ecs-and-disk-expansion.md](references/ecs-and-disk-expansion.md) |
| Grow a Linux partition or filesystem | [linux-filesystem-expansion.md](references/linux-filesystem-expansion.md) |
| Explain dynamic quotes or diagnose `Account.Arrearage` | [billing-troubleshooting.md](references/billing-troubleshooting.md) |
| Plan OSS capacity, resource plans, or reserved capacity | [oss-capacity-billing.md](references/oss-capacity-billing.md) |
| Collect read-only guest capacity evidence | `scripts/check-capacity.sh` |

## Core Workflow

1. Classify the request: existing ECS mutation, new ECS purchase, cloud-disk growth, guest filesystem growth, or OSS billing commitment. Do not conflate them.
2. Verify the instance ID, disk ID, attachment, account, region, current state, target state, billing type, operating system, and fresh recovery point. Never infer region from an ID or reuse a resource from another task.
3. Inspect the exact live quote and effect. A prepaid resize normally charges the remaining-term difference; a new one-month purchase is a different resource and price.
4. Immediately before a purchase, stop/restart, snapshot creation, or irreversible disk/filesystem change, obtain confirmation naming the resource, action, live amount, cost owner, and downtime or irreversibility.
5. Apply one mutation at a time. Verify provider state before guest changes and guest state before the next mutation.
6. Report actual final state, including partial success. Never describe a control-plane disk resize as complete until the mounted filesystem exposes the capacity.

## Safety Boundary

- Keep inspection read-only until the applicable confirmation exists. Browser navigation and form selection are preparation; the final submit remains separately confirmed.
- Never expose credentials, cookies, public IPs, signed URLs, or full finance records.
- Do not assume a generic ECS is the repository's FRAME/GitLab host. Apply project-specific deployment checks only when the target is independently proven to be that host.
- Never promise cloud-disk shrink or immediate prepaid-spec rollback.
- Stop on ambiguous device layout, stale/missing recovery evidence, target drift, quote drift beyond approval, billing rejection, or unknown workload health.

## Quick Example

For “upgrade my existing 4-core/8-GiB ECS to 8-core/32-GiB and grow its 40-GiB system disk to 500 GiB,” resolve a concrete compatible instance type, quote instance and disk changes separately, prefer separate verified mutations, grow the detected guest filesystem after the disk reaches 500 GiB, and verify CPU, memory, mounted capacity, and workload health.

## Common Mistakes

| Mistake | Correction |
| --- | --- |
| Treating an OSS Bucket like a fixed-size disk | OSS capacity is elastic; choose billing coverage, not a Bucket size. |
| Comparing a one-month new-purchase price with an existing annual resize | Compare matching region, resource, billing term, disk, and bandwidth. |
| Treating canceled orders as proof of no arrears | Check the actual settlement account and unclosed postpaid bills. |
| Hard-coding `/dev/vda1` | Detect the root source, partitioning, filesystem, and LVM layout first. |
| Bundling disk and instance changes into one verdict | Track and verify each mutation independently. |
