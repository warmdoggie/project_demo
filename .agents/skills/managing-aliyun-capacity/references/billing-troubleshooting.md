# Billing and `Account.Arrearage`

## Understand the quote

Do not compare unmatched products:

- A new ECS bought for one month is a new resource with a one-month instance, disk, and bandwidth price.
- A prepaid existing-instance resize normally charges the specification difference from now through the original expiry.
- A prepaid disk resize normally charges added capacity through the disk's original expiry.

Quotes can change by cents as remaining time decreases. Re-read the live amount immediately before payment.

## Diagnose `Account.Arrearage`

`Account.Arrearage` is an account/settlement billing-state rejection, not the normal RAM permission-denied error. Canceled or paid prepaid orders do not prove there is no arrearage.

1. Record failure time, action, region, resource ID, full error code, and RequestId without recording credentials or finance details.
2. Identify three principals: the RAM user's parent account, the resource-owning account, and the actual settlement account. Enterprise finance or consolidated billing can make them different.
3. In the settlement account, inspect funds/credit, unclosed or overdue bills across all products and periods, and failed or processing orders.
4. Distinguish order status from bills: canceled prepaid orders do not clear postpaid usage, negative balance, exhausted credit, or another product's bill.
5. After settlement, allow billing state to synchronize, then retry once. Do not create repeated paid orders.
6. If the settlement account shows no arrears and adequate credit but the error persists, open a provider ticket with the RequestId and sanitized zero-arrears evidence.

## RAM and local checks

A RAM user may have ECS administration while finance data remains separately restricted. `AdministratorAccess` also cannot bypass a settlement-account arrears flag.

For local verification, first check whether the Alibaba Cloud CLI and a credential profile exist without printing credentials. Use `GetCallerIdentity` and RAM policy-list APIs only when configured and authorized. If no local CLI/profile exists, state that limitation rather than reading repository secrets or browser storage.
