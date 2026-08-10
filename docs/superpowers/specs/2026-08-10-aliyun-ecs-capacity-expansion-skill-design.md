# Aliyun ECS Capacity Expansion Skill Design

## Scope

Create one reusable repository Skill for safely expanding an existing Alibaba Cloud ECS instance in place. The current execution targets 8 vCPU, 32 GiB memory, and a 500 GiB attached disk, but the Skill must accept the instance ID, disk ID, target specification, and target disk size as inputs.

Do not change application code, deployment topology, networking, accounts, or unrelated repository files.

## Workflow

1. Collect read-only evidence that the named disk is attached to the named instance, record the region, operating system, current specification, disk size, partition layout, filesystem type, service health, and backup or snapshot readiness.
2. Present the exact price, billing action, downtime or reboot requirement, target resources, and rollback boundary. Require explicit approval before submitting a paid order or stopping/restarting the instance.
3. Resize the existing instance to the approved CPU and memory specification and expand only the approved disk to the approved capacity.
4. After the provider-side operation succeeds, inspect the guest layout and extend the correct partition and filesystem using the method appropriate to the detected filesystem. Never guess a device or partition.
5. Verify CPU count, memory, block-device capacity, mounted filesystem capacity, and application/service health. Report partial completion if provider-side expansion succeeds but guest filesystem expansion or health verification does not.

## Skill Structure

- `SKILL.md`: routing, authorization gates, stop conditions, and the end-to-end workflow.
- `references/aliyun-console-workflow.md`: console-specific read-only checks and mutation sequence.
- `references/linux-filesystem-expansion.md`: ext4/XFS partition and filesystem decision table.
- `scripts/check-capacity.sh`: read-only preflight/postflight collection with no secrets or public addresses.
- `agents/openai.yaml`: discoverable UI metadata generated from the finished Skill.

The Skill will live under `.agents/skills` so it is reviewable and reusable with this repository. A personal runtime copy is outside the current scope.

## Safety and Recovery

- Treat instance resize, disk resize, paid orders, stop, restart, snapshot creation, and guest filesystem changes as separate mutations.
- Never submit a paid order without exact-price approval and a named cost owner.
- Require a usable backup or snapshot before guest partition/filesystem mutation.
- Do not shrink disks, change disk type, migrate regions, or create a replacement ECS.
- If any identity, attachment, billing, backup, device, partition, or filesystem check is ambiguous, stop and report the missing evidence.
- Preserve unrelated working-tree changes and never record credentials, public IPs, cookies, or console session data.

## Verification

Success requires evidence that the approved instance exposes the target CPU and memory, the approved mounted filesystem exposes the target capacity, and the original workload is healthy. Validate the Skill structure, run its read-only script locally where possible, and forward-test the Skill with scenarios covering normal ext4 expansion, XFS expansion, mismatched disk attachment, missing price approval, and ambiguous partition layout.
