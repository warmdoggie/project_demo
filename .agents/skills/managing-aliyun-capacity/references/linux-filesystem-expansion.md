# Linux Partition and Filesystem Expansion

## Detect before changing

Run the read-only collector or equivalent commands:

```bash
sudo ./scripts/check-capacity.sh
findmnt -no SOURCE,FSTYPE,TARGET /
lsblk -o NAME,PATH,TYPE,SIZE,FSTYPE,MOUNTPOINTS,PKNAME
sudo pvs 2>/dev/null || true
sudo vgs 2>/dev/null || true
sudo lvs 2>/dev/null || true
```

Confirm the provider already reports the new disk capacity. Derive the root disk, partition number, filesystem, and any LVM layers from observed output. NVMe, Xen, VirtIO, and LVM names differ; never guess a device.

## Choose one observed branch

| Observed layout | Action sequence |
| --- | --- |
| Partition already fills disk and filesystem already fills partition | Verify only; do not rerun grow commands. |
| Normal partition with ext4 | Grow the observed partition with `growpart <disk> <partition-number>`, then run `resize2fs <root-device>`. |
| Normal partition with XFS | Grow the observed partition, then run `xfs_growfs /`. |
| LVM on a partition | Grow the partition, run `pvresize <pv>`, extend the observed root LV, then grow ext4 or XFS using its supported command. |
| LVM directly on the whole disk | Do not run `growpart`; run `pvresize <whole-disk-pv>`, extend only the observed root LV, then grow ext4 or XFS using its supported command. |
| Whole-disk filesystem | Do not run `growpart`; grow only the observed filesystem. |
| RAID, encrypted mapping, multiple candidate roots, unsupported filesystem, or inconsistent sizes | Stop and obtain a reviewed procedure for that layout. |

Use the exact detected devices in the command presented for approval. Ensure the recovery point is usable before mutation. Do not run repair tools repeatedly after a failure.

## Verify

```bash
findmnt -no SOURCE,FSTYPE,TARGET /
lsblk -o NAME,PATH,TYPE,SIZE,FSTYPE,MOUNTPOINTS,PKNAME
df -hT /
sudo dmesg --level=err,crit,alert,emerg
```

Verify that the block device, partition or LV, and mounted filesystem all expose the intended capacity. Recheck after any required reboot and run the workload-specific health check.
