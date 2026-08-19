# Lingxing Temu OpenAPI Capability Evidence

## Audit Metadata

- Execution date: 2026-08-18
- Official documentation revision/date: not displayed
- Probe environment: local read-only browser session; no credentials, tokens, cookies, identifiers, or raw responses retained
- Approved FRAME design: `docs/superpowers/specs/2026-08-18-lingxing-temu-main-image-performance-design.md`

## Access State

| Check | Status | Sanitized evidence |
|---|---|---|
| Enterprise OpenAPI settings | forbidden | The active ERP account is a sub-administrator. The official documentation requires a super-administrator, and the current Business Configuration page does not expose Global or Open Interface settings. |
| App credentials | inconclusive | Credential availability cannot be checked without the super-administrator-only Open Interface page. No credential values were viewed or retained. |
| Production IP whitelist | inconclusive | Whitelist capability is documented, but the account-specific configuration cannot be checked with the active sub-administrator account. No IP address was retained. |
| Protected official docs | verified | The access-key prompt was completed by the account holder and the protected official endpoint search became available. No document key was viewed or retained. |
| Temu store authorization | verified | At least one authorized Temu store is visible in the ERP. No store identifiers or names were retained. |

## Endpoint Catalog

Not evaluated because the account-access gate did not pass.

## Capability Matrix

Not evaluated because the account-access gate did not pass.

## Request and Response Contracts

Not evaluated because the account-access gate did not pass.

## Metric Semantics

Not evaluated because the account-access gate did not pass.

## UI Reconciliation

Not performed because no authenticated OpenAPI probe is authorized yet.

## Security Review

- No App ID, App Secret, access token, document key, cookie, account identifier, store identifier, product identifier, personal data, public IP, or raw upstream response was copied into this repository.
- No Lingxing or Temu data was created, updated, published, or deleted.
- No IP whitelist change was attempted.

## Decision

- Result: BLOCKED_ACCOUNT_ACCESS
- Gate date: 2026-08-18
- Required next action: Sign in with the Lingxing ERP super-administrator account and verify the Open Interface entitlement, credential availability, IP whitelist capability, and protected documentation access.
- Authorized next plan: none

### Decision Basis

- Five required metric capabilities: fail; endpoint catalog access not established
- Stable identity and grain: fail; not probed
- History, pagination, and rate limit: fail; not probed
- UI reconciliation: fail; not performed
- Security/redaction: pass
- Non-gating full-managed result: inconclusive
- Non-gating competitor result: inconclusive
