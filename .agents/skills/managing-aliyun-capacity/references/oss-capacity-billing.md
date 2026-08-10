# OSS Capacity and Billing

## Start with the correct model

OSS is object storage accessed through APIs, SDKs, or the console. A Bucket is not an ECS filesystem and normally does not need a fixed “1 TB capacity expansion.” Stored objects consume elastic capacity and generate charges for applicable billing dimensions.

## Resource plan versus reserved capacity

| Choice | Meaning | Best fit |
| --- | --- | --- |
| Pay-as-you-go | Pay actual metered usage | New, low, or unpredictable usage |
| Resource plan | Prepay deduction quota for a specified billing item, region/scope, storage class, and redundancy type | Variable usage where prepaid coverage is still useful |
| Reserved capacity | Commit to a fixed baseline storage capacity for a subscription term | Stable, long-lived storage close to the committed baseline |

Neither choice caps Bucket growth. Usage outside the purchased scope or above covered capacity remains pay-as-you-go. Unused prepaid coverage is generally not equivalent to refundable cash; verify the checkout terms.

## Decision checklist

Before purchase, collect:

- Bucket region and ownership.
- Standard, infrequent-access, archive, or other storage class.
- Local-redundant or zone-redundant storage.
- Current stored bytes and at least several months of growth/retention history.
- Internet/CDN/acceleration traffic, request counts, retrieval, lifecycle, replication, and data-transfer charges.

Use reserved capacity when the stable monthly baseline justifies the commitment. Use a resource plan or pay-as-you-go when usage is seasonal, uncertain, or expected to fall. A “1 TB storage” purchase normally covers only the matching storage-capacity billing item, not every request, retrieval, or outbound-transfer charge.

Do not treat OSS as a drop-in replacement for an application filesystem. If software requires POSIX mounts, databases, or low-latency block I/O, evaluate ECS cloud disks or a suitable file-storage service instead.
