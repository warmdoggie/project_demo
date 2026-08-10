# ECS and Cloud-Disk Expansion

## Required inputs

- Account or settlement owner, region, instance ID, and disk ID.
- Current and target instance types, CPU, memory, disk size, and billing type.
- Workload owner, health check, recovery point, cost owner, and maintenance window.

Treat an instance ID and a disk ID as different resource classes. Confirm the disk is attached to the named instance and whether it is the system disk. Do not infer the region from either ID.

## Read-only preflight

1. Locate the instance across regions and verify its exact ID, state, zone, billing type, expiry, operating system, instance type, CPU, memory, health, and attached-disk count.
2. Open the disk record and verify its exact ID, attachment, system/data role, type, performance level, capacity, state, expiry, mount hint, and snapshot state.
3. Require a recent usable recovery point before partition or filesystem mutation. A snapshot does not replace an application-consistent database backup when the workload needs one.
4. Inspect target instance types available through the existing-instance resize path. A shape such as “8 vCPU / 32 GiB” is not a concrete instance type.
5. Determine whether resize requires stop, immediate reboot, or scheduled reboot. Record a workload-specific health baseline; do not inject FRAME checks into an unrelated server.

## Quote and confirmation

Prepare forms and selections without submitting. Present separate live amounts for:

- Existing-instance specification difference through its current expiry.
- Cloud-disk capacity difference through its current expiry.
- Any snapshot or other separately billed action.

Prices can fall by small increments as the remaining term shortens. Confirmation must use the live amount shown immediately before submit and name the resource, target, cost owner, restart behavior, and irreversible effects. Any amount change requires reconfirmation unless the user explicitly approved a maximum amount or numeric tolerance that still covers the live quote. Any target or effect change always invalidates the earlier confirmation.

## Execution order

Prefer isolated mutations. If the disk supports online expansion and the workload is healthy:

1. Submit only the approved disk resize.
2. Poll until the provider reports the target capacity.
3. Follow [linux-filesystem-expansion.md](linux-filesystem-expansion.md) and verify mounted capacity.
4. Recheck workload health.
5. Separately prepare and confirm the instance-type change.
6. Submit it with the approved restart option, wait for `Running` and healthy status, then verify CPU, memory, and workload health.

If the disk requires offline expansion, stop before mutation until the user confirms the exact disk, live amount, maintenance window, stop/reboot behavior, and workload interruption. Quiesce the workload using its own runbook, stop the instance normally, verify provider state is `Stopped`, submit only the approved disk resize, and wait for the target capacity. Start the same instance, wait for `Running` and healthy status, then grow and verify the detected guest filesystem before restoring normal workload traffic.

Do not continue automatically after an order failure, billing rejection, inventory change, or partial success.

## Completion and recovery

- Provider disk capacity reached but guest filesystem did not: report partial completion; the old filesystem can often keep operating while unused space remains.
- Expanded disks cannot be shrunk in place. Snapshot restore or replacement is a separate destructive recovery procedure.
- Prepaid instance downgrades can have eligibility, timing, inventory, and refund constraints. Do not promise immediate rollback.
- Verify the original instance and disk identities, billing type, target CPU/memory, target mounted capacity, restart persistence, and workload health.
