# Lingxing Temu OpenAPI Preflight Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Produce authoritative, sanitized GO/NO-GO evidence that the user's Lingxing enterprise OpenAPI account can supply the Temu semi-managed store, listing, and daily metrics required by FRAME before any production integration code is written.

**Architecture:** This is plan 1 of a five-plan delivery sequence. It is an evidence-first operational spike: obtain official account access, inspect the account-specific OpenAPI catalog, execute read-only probes from an allowed IP, reconcile one SPU/day against the Lingxing UI, and commit a sanitized contract report. Production adapters, database tables, deployment timelines, analytics, dashboards, and competitor features are deliberately deferred until the upstream contract is verified.

**Tech Stack:** Lingxing ERP super-admin console, Lingxing official OpenAPI documentation and online request tester or Postman/Apifox, Temu semi-managed product-performance page, JSON, Markdown, Git.

## Global Constraints

- Do not write FRAME business code during this plan.
- Never paste or commit App Secret, access token, Authorization Header, cookies, document access key, full account ID, personal data, or unredacted upstream responses.
- Run only read-only Lingxing endpoints; do not create, update, publish, or delete Lingxing or Temu data.
- Use the production ECS public egress IP for the final live probe because Lingxing may enforce an IP whitelist.
- Temu semi-managed support is the release gate; Temu full-managed and competitor APIs are recorded but are not required for a GO decision.
- Required first-release metric grain is store + site + platform SPU + business date.
- Required first-release values are exposure count, visitor count, add-to-cart user count, price with currency, and unit sales or an explicitly documented equivalent.
- A plugin-only field or value visible only in the Lingxing ERP page does not count as an enterprise OpenAPI capability.
- If the enterprise OpenAPI does not expose the required semi-managed traffic metrics, stop and return to product design; do not substitute browser scraping.
- Preserve the user's unrelated working-tree changes and commit only the preflight evidence created by this plan.

---

## Delivery Sequence

This specification is intentionally split because each subsystem can be accepted or rejected independently and the later contracts depend on the result of this plan:

1. **This plan:** Lingxing account access, Temu OpenAPI capability, schema, and metric reconciliation evidence.
2. **Plan 2 after GO:** commerce connection, store/listing catalog, encrypted credentials, and normalized Lingxing adapter.
3. **Plan 3 after Plan 2:** generated/external creative assets and non-overlapping main-image deployment timeline.
4. **Plan 4 after Plans 2–3:** daily metric synchronization, attribution, comparison windows, and data-quality rules.
5. **Plan 5 after Plan 4:** approved dashboard UI and manual competitor pool with explicit source status.

Do not write plans 2–5 until this plan records the actual endpoint paths, request parameters, response fields, pagination, rate limits, history range, and metric definitions.

## File Structure

### Files created by this plan

- `docs/integrations/lingxing/temu-openapi-capability-evidence.md`
  - Sanitized account entitlement, endpoint catalog, capability matrix, metric semantics, reconciliation result, and GO/NO-GO decision.
- `docs/integrations/lingxing/fixtures/README.md`
  - Redaction contract for later sanitized JSON fixtures; no fixture is committed until a real response has passed the redaction review in Task 4.
- `docs/integrations/lingxing/fixtures/temu-semi-managed-store-list.sanitized.json`
  - Added only when the live account returns a store-list response and the redaction review passes.
- `docs/integrations/lingxing/fixtures/temu-semi-managed-listing-list.sanitized.json`
  - Added only when the live account returns a listing response and the redaction review passes.
- `docs/integrations/lingxing/fixtures/temu-semi-managed-daily-metrics.sanitized.json`
  - Added only when the live account returns the required daily metrics and the redaction review passes.

### Existing files read but not modified

- `docs/superpowers/specs/2026-08-18-lingxing-temu-main-image-performance-design.md`
  - Approved product and architecture constraints.
- `.env.example`
  - Existing environment naming and secret-handling conventions; this plan must not add unverified Lingxing variables.
- `deploy/env/production.env.example`
  - Existing production configuration conventions; this plan must not add credentials.
- `server/config/env.js`
  - Existing environment parsing conventions for use in plan 2, not this preflight.
- `server/config/validateRuntimeConfig.js`
  - Existing production runtime validation conventions for use in plan 2, not this preflight.
- `server/providers/apimartProvider.js`
  - Existing external-provider error and retry conventions for use in plan 2, not this preflight.

## Evidence Contract

The evidence document must use only the following capability statuses:

```text
verified
absent
forbidden
inconclusive
not_applicable
```

The overall decision must be exactly one of:

```text
GO
GO_SPLIT_ENDPOINTS
NO_GO
BLOCKED_ACCOUNT_ACCESS
```

Decision rules:

- `GO`: one or more documented enterprise OpenAPI endpoints provide stable store/listing identity and all five required daily values at the required grain.
- `GO_SPLIT_ENDPOINTS`: several documented endpoints provide the values, and they share stable store/site/SPU/date keys that can be joined without fuzzy matching.
- `NO_GO`: the required traffic values are absent, plugin-only, UI-only, non-daily, or cannot be joined to a stable Temu SPU.
- `BLOCKED_ACCOUNT_ACCESS`: the account lacks OpenAPI entitlement, credentials, documentation access, IP whitelist capability, or permission to run read-only probes.

Full-managed and competitor capability cannot change `GO` to `NO_GO`; they are recorded for later planning.

---

### Task 1: Establish Lingxing Enterprise OpenAPI Access

**Files:**
- Create: `docs/integrations/lingxing/temu-openapi-capability-evidence.md`
- Read: `docs/superpowers/specs/2026-08-18-lingxing-temu-main-image-performance-design.md`

**Interfaces:**
- Consumes: approved requirement that semi-managed traffic data is the release gate.
- Produces: a sanitized access-state section with account entitlement, documentation access, credential availability, whitelist state, and a precise blocker or permission to continue.

- [ ] **Step 1: Open the Lingxing OpenAPI settings with a super-admin account**

In Lingxing ERP, use the super-admin account and navigate to the enterprise OpenAPI configuration under the global/business settings. Verify the page itself rather than relying on a search result or third-party guide.

Record only these booleans in working notes:

```text
openapi_settings_visible
app_id_available
app_secret_available
ip_whitelist_available
official_documentation_available
temu_store_authorized_in_lingxing
```

Do not copy the values of App ID, App Secret, document key, account ID, or store ID into the repository.

- [ ] **Step 2: Determine the production ECS public egress IP**

Run from the production ECS host, not the local workstation:

```bash
curl --fail --silent --show-error https://api.ipify.org
```

Expected: one public IPv4 or IPv6 address and exit code 0. Confirm it is the fixed outbound address used by the FRAME process. Do not commit the address; the evidence document records only `production_egress_ip_whitelisted: yes|no`.

- [ ] **Step 3: Add the exact production egress IP to the Lingxing whitelist**

Use the Lingxing settings UI to add only the verified ECS egress address. Do not add `0.0.0.0/0`, a broad CIDR range, a home IP, or a temporary local IP.

Expected: Lingxing shows the exact address as active or saved.

- [ ] **Step 4: Confirm official API documentation access**

Open <https://apidoc.lingxing.com/> through the account-approved documentation flow. The public shell is not sufficient; verify that the protected sidebar and endpoint pages load.

Search the official catalog for all of these concepts:

```text
Temu
多平台
店铺列表
在线商品
产品表现
曝光量
商品访客数
商品加购人数
销量
活动价
申报价
```

Expected: either authoritative matching endpoints are visible, or their absence is recorded. Do not infer availability from the Lingxing help-center product page.

- [ ] **Step 5: Write the access-state section**

Create `docs/integrations/lingxing/temu-openapi-capability-evidence.md` with the following top-level structure. Under `Audit Metadata`, write the execution date in ISO format, the official documentation revision/date or the literal value `not displayed`, the redacted probe environment, and the approved FRAME design path. Under `Access State`, choose one allowed evidence status for each row.

```markdown
# Lingxing Temu OpenAPI Capability Evidence

## Audit Metadata

## Access State

| Check | Status | Sanitized evidence |
|---|---|---|
| Enterprise OpenAPI settings | verified/absent/forbidden/inconclusive | No identifiers |
| App credentials | verified/absent/forbidden/inconclusive | Availability only |
| Production IP whitelist | verified/absent/forbidden/inconclusive | Address redacted |
| Protected official docs | verified/absent/forbidden/inconclusive | Documentation revision only |
| Temu store authorization | verified/absent/forbidden/inconclusive | Store count only |

## Endpoint Catalog

## Capability Matrix

## Request and Response Contracts

## Metric Semantics

## UI Reconciliation

## Security Review

## Decision
```

The angle-bracket text above describes evidence to record and must not remain in the completed evidence document.

- [ ] **Step 6: Apply the access gate**

Continue to Task 2 only when all are `verified`:

```text
Enterprise OpenAPI settings
App credentials
Production IP whitelist
Protected official docs
Temu store authorization
```

If any item is not verified, set the document decision to `BLOCKED_ACCOUNT_ACCESS`, state the exact missing entitlement without secrets, commit the evidence using Task 5, and stop. Do not create integration code.

---

### Task 2: Build the Authoritative Temu Endpoint Catalog

**Files:**
- Modify: `docs/integrations/lingxing/temu-openapi-capability-evidence.md`

**Interfaces:**
- Consumes: verified protected documentation access from Task 1.
- Produces: exact official endpoint records for authentication, store discovery, listing discovery, daily traffic, daily price, and daily sales, or explicit proof that a capability is absent.

- [ ] **Step 1: Record the authentication contract**

From the official documentation, record these non-secret fields in `## Endpoint Catalog`:

```text
token_endpoint_path
token_http_method
token_content_type
token_required_parameter_names
token_ttl_seconds_or_documented_policy
token_refresh_policy
request_base_url
business_request_signature_algorithm
business_request_timestamp_unit
business_request_signature_validity_window
```

Do not record actual parameter values. If the docs present multiple API generations, record the generation that owns the Temu endpoints and explain why.

- [ ] **Step 2: Search and record store discovery**

Record one row using this schema:

```markdown
| Capability | Endpoint path | Method | Required scopes | Request keys | Response identity keys | Pagination | Rate limit | History range | Status |
|---|---|---|---|---|---|---|---|---|---|
| Temu store list | exact official path or `none documented` | official method | official scopes or `not documented` | comma-separated names | stable store ID, platform, mode fields | exact mechanism | exact limit or `not documented` | not applicable | verified/absent/forbidden/inconclusive |
```

The store response must distinguish Temu from other platforms. Record whether it exposes semi-managed versus full-managed mode. If mode is not returned, record the documented alternative used to determine it; do not propose title matching.

- [ ] **Step 3: Search and record listing discovery**

Add the `Temu listing list` row with the same schema. The required identity evidence is:

```text
provider store ID
platform SPU
platform SKC if available
merchant SKU if available
listing status
listing URL or a documented way to construct it
current main image URL if available
source update timestamp if available
```

Stable store ID and platform SPU are mandatory. If only title or merchant-entered free text is available, mark listing discovery `inconclusive`.

- [ ] **Step 4: Search and record daily traffic**

Add a row for every documented endpoint that can provide any of:

```text
exposure count
click count
visitor count
add-to-cart user count
paid order count
paid unit count
```

For each field, record the exact upstream name, documented Chinese label, data type, metric definition, query grain, response grain, timezone/date semantics, maximum date span, pagination, and availability source (`OpenAPI`, not `plugin` or `ERP page`).

- [ ] **Step 5: Search and record daily price and sales**

Record the exact upstream fields and definitions for:

```text
activity price
declared price
currency
unit sales or paid units
order count if available
```

If price and sales come from different endpoints, record the join keys. Fuzzy joins by title, displayed product name, or image URL are not acceptable.

- [ ] **Step 6: Record non-gating capabilities**

Search the official catalog for full-managed and competitor/market data. Record each as `verified`, `absent`, `forbidden`, or `inconclusive`, including exact endpoint paths when verified.

Do not delay the semi-managed decision because these optional capabilities are missing.

- [ ] **Step 7: Review the endpoint catalog for evidence quality**

For every `verified` row, confirm all of the following are present:

```text
exact path
HTTP method
request keys
stable response identity keys
pagination rule
rate limit or explicit not-documented statement
date/history rule where applicable
official documentation revision/date or access date
```

Downgrade any incomplete row to `inconclusive`. Never mark an endpoint verified from its name alone.

---

### Task 3: Execute Read-Only Live Probes

**Files:**
- Modify: `docs/integrations/lingxing/temu-openapi-capability-evidence.md`
- Create conditionally: `docs/integrations/lingxing/fixtures/temu-semi-managed-store-list.sanitized.json`
- Create conditionally: `docs/integrations/lingxing/fixtures/temu-semi-managed-listing-list.sanitized.json`
- Create conditionally: `docs/integrations/lingxing/fixtures/temu-semi-managed-daily-metrics.sanitized.json`

**Interfaces:**
- Consumes: exact authenticated read-only contracts from Task 2.
- Produces: live response-shape evidence, actual permissions, pagination behavior, history behavior, and sanitized fixtures suitable for plan 2 contract tests.

- [ ] **Step 1: Create a temporary probe workspace outside Git**

On the production ECS:

```bash
probe_dir="$(mktemp -d)"
chmod 700 "$probe_dir"
printf '%s\n' "$probe_dir"
```

Expected: an absolute temporary directory owned by the current operator. Use it for request bodies and raw responses. Do not place raw responses under the FRAME repository.

- [ ] **Step 2: Obtain a token through the official tester or documented request**

Prefer the official Lingxing online token tester when it can run from the whitelisted production IP. Otherwise use Postman/Apifox or a local command constructed exactly from the Task 2 official contract.

Expected checks:

```text
HTTP success
token field present
expiry/TTL consistent with documentation
no credential or token written to shell history
no credential or token written to repository files
```

Do not paste the token into the evidence document.

- [ ] **Step 3: Probe the store endpoint**

Request the smallest supported page. Confirm:

```text
Temu stores are returned
provider store ID is stable and non-empty
semi-managed store can be identified
pagination metadata matches documentation
unauthorized stores are not exposed
```

Record response key names and value types, not real identifiers.

- [ ] **Step 4: Probe the listing endpoint for one authorized semi-managed store**

Request the smallest supported page and confirm:

```text
platform SPU is stable and non-empty
store ID matches the store response
SKC/SKU/link/image fields match the official definitions
status and pagination behave as documented
```

Choose one active SPU for Task 4. Refer to it only as `sample_spu_a` in committed evidence.

- [ ] **Step 5: Probe daily metrics for three complete business days**

Use the smallest official date range that includes three completed days for `sample_spu_a`. If metrics are split across endpoints, use the identical store, site, SPU, and date range for each request.

Confirm the response contains or definitively lacks:

```text
business date
timezone or documented business-day timezone
site/region
platform SPU
exposure count
visitor count
add-to-cart user count
price and currency
unit sales or documented equivalent
source update timestamp if available
```

Record numeric types, nullability, zero behavior, and whether missing records mean zero or unavailable according to the official documentation.

- [ ] **Step 6: Probe history and pagination boundaries safely**

Do not download the full account. Use one store and one sample SPU to test:

```text
14 complete days
30 complete days if accepted by the endpoint
one request beyond the documented maximum range
one second page when pagination exists
```

Expected: the endpoint either returns the documented range or a safe validation error. Record the error code and safe message template without request IDs or account details.

- [ ] **Step 7: Classify real permission and rate-limit behavior**

Do not intentionally flood the API. Record documented limits and any naturally observed `401`, `403`, or `429`. For each, capture only:

```text
HTTP status
Lingxing error code
sanitized message pattern
Retry-After presence
whether token refresh changes the result
```

- [ ] **Step 8: Remove the temporary probe workspace after redaction**

Before deletion, resolve the path and require the standard `/tmp/tmp.*` shape created by `mktemp -d`. Then remove only that resolved directory:

```bash
test -n "$probe_dir"
test -d "$probe_dir"
probe_real="$(realpath -- "$probe_dir")"
case "$probe_real" in
  /tmp/tmp.*) ;;
  *) printf 'Refusing unsafe probe cleanup target: %s\n' "$probe_real" >&2; exit 1 ;;
esac
rm -rf -- "$probe_real"
```

Expected: the raw credentials and responses are no longer present on disk.

---

### Task 4: Redact Fixtures and Reconcile One SPU/Day

**Files:**
- Create: `docs/integrations/lingxing/fixtures/README.md`
- Create conditionally: `docs/integrations/lingxing/fixtures/temu-semi-managed-store-list.sanitized.json`
- Create conditionally: `docs/integrations/lingxing/fixtures/temu-semi-managed-listing-list.sanitized.json`
- Create conditionally: `docs/integrations/lingxing/fixtures/temu-semi-managed-daily-metrics.sanitized.json`
- Modify: `docs/integrations/lingxing/temu-openapi-capability-evidence.md`

**Interfaces:**
- Consumes: successful live responses from Task 3.
- Produces: sanitized schemas for future automated adapter tests and a UI reconciliation proving that metric labels and values have the intended meaning.

- [ ] **Step 1: Write the redaction contract**

Create `docs/integrations/lingxing/fixtures/README.md` with these mandatory rules:

```markdown
# Lingxing Contract Fixture Redaction

Fixtures in this directory are sanitized schema evidence for offline contract tests.

Remove entirely:

- App ID, App Secret, access token, refresh token, signature, cookies, headers.
- Account/company/user names and IDs.
- Real store IDs and names.
- Real SPU, SKC, SKU, product titles, links, images, brands, and categories.
- Request IDs, trace IDs, IP addresses, phone numbers, email addresses, and addresses.

Replace deterministically:

- Store identity with `store_semi_a`.
- Site identity with `site_a`.
- Product identity with `sample_spu_a`, `sample_skc_a`, and `sample_sku_a`.
- URLs with `https://example.invalid/...`.
- Dates with a consecutive three-day synthetic range that preserves ordering.
- Numeric metrics with small synthetic values that preserve JSON types, nullability, zero behavior, and cross-field arithmetic relationships.

Keep unchanged:

- JSON property names.
- Object/array structure.
- Enum strings that are part of the API contract.
- Numeric versus string representation.
- Pagination shape.
- Error-code shape when present.
```

- [ ] **Step 2: Build the sanitized store fixture**

Only when Task 3 returned a valid store response, create the store fixture with the complete response envelope and one synthetic Temu semi-managed store. Preserve actual upstream key names and types. Do not invent optional keys that were absent.

- [ ] **Step 3: Build the sanitized listing fixture**

Only when Task 3 returned a valid listing response, create the listing fixture with one synthetic active listing tied to `store_semi_a`. Preserve the upstream SPU/SKC/SKU/status/link/image key names and actual nullability.

- [ ] **Step 4: Build the sanitized daily-metrics fixture**

Only when Task 3 returned valid metric responses, include three consecutive synthetic dates for `sample_spu_a`. Preserve the actual upstream response envelope, split-endpoint boundaries, field types, pagination shape, and zero/null behavior.

Synthetic values must satisfy the documented relationships. For example, if the fields are counts:

```json
{
  "exposure": 1000,
  "visitors": 200,
  "add_to_cart_users": 20,
  "unit_sales": 8
}
```

Use the real upstream property names instead of the illustrative names above.

- [ ] **Step 5: Scan fixtures for forbidden content**

Run from the repository root:

```powershell
rg -n -i "access[_-]?token|refresh[_-]?token|app[_-]?secret|authorization|cookie|signature|trace[_-]?id|request[_-]?id|@" docs/integrations/lingxing/fixtures
rg --pcre2 -n -i "https?://(?!example\.invalid)" docs/integrations/lingxing/fixtures
```

Expected: no matches. Review all remaining long numeric or alphanumeric values manually and replace any real identifier.

- [ ] **Step 6: Reconcile one complete business day with the Lingxing UI**

In Lingxing ERP, open Temu Product Performance for the same real store, site, SPU, timezone, and complete date used by the probe. Compare:

```text
exposure count
visitor count
add-to-cart user count
price and currency
unit sales or the selected documented equivalent
```

Record only whether each value is `exact_match`, `documented_difference`, or `mismatch`. Do not commit the real values.

For `documented_difference`, record the official explanation, such as settlement-only filtering, site aggregation, date timezone, refund exclusion, or price selection rule. An unexplained mismatch blocks GO.

- [ ] **Step 7: Validate add-to-cart-rate arithmetic locally**

Using the real values without writing them to disk, calculate:

```text
add_to_cart_rate = add_to_cart_user_count / visitor_count
```

Confirm the denominator is the documented商品访客数 and that a zero denominator is represented as unavailable, not `0%`. Record `verified` or `inconclusive` in `## Metric Semantics`.

- [ ] **Step 8: Check JSON syntax**

Run for each fixture that exists:

```powershell
Get-ChildItem 'docs/integrations/lingxing/fixtures/*.json' | ForEach-Object {
  Get-Content -Raw $_.FullName | ConvertFrom-Json | Out-Null
}
```

Expected: exit code 0 and no parser error.

---

### Task 5: Apply the GO/NO-GO Gate and Commit Evidence

**Files:**
- Modify: `docs/integrations/lingxing/temu-openapi-capability-evidence.md`
- Modify: `docs/integrations/lingxing/fixtures/README.md`
- Include conditionally: `docs/integrations/lingxing/fixtures/*.sanitized.json`

**Interfaces:**
- Consumes: access evidence, endpoint catalog, live probes, sanitized fixtures, and UI reconciliation from Tasks 1–4.
- Produces: a single auditable decision that either authorizes plan 2 or returns to product design with an exact external blocker.

- [ ] **Step 1: Complete the capability matrix**

The matrix must contain these rows:

```text
temu_store_list
temu_listing_list
temu_semimanaged_traffic_daily
temu_semimanaged_price_daily
temu_semimanaged_sales_daily
temu_fullmanaged_traffic_daily
temu_fullmanaged_price_daily
temu_fullmanaged_sales_daily
temu_competitor_metrics
```

For every row record status, exact official endpoint path or `none documented`, response grain, verified field names, and sanitized evidence location.

- [ ] **Step 2: Evaluate the mandatory GO checklist**

All of the following must be true for `GO` or `GO_SPLIT_ENDPOINTS`:

```text
enterprise OpenAPI entitlement verified
production ECS IP whitelist verified
Temu semi-managed store discovery verified
stable store ID verified
stable platform SPU verified
business date and timezone semantics verified
site/region key verified
exposure count verified
visitor count verified
add-to-cart user count verified
price and currency verified
unit sales or documented equivalent verified
at least 14 complete days queryable
pagination behavior verified
read-only live probe succeeded
one SPU/day reconciled with no unexplained mismatch
fixture redaction review passed
```

If price, traffic, and sales use split endpoints, stable exact join keys must also be verified.

- [ ] **Step 3: Write the decision**

Write the following fields under `## Decision`:

```markdown
## Decision

- Result
- Gate date
- Required next action
- Authorized next plan

### Decision Basis

- Five required metric capabilities: pass/fail summary
- Stable identity and grain: pass/fail summary
- History, pagination, and rate limit: pass/fail summary
- UI reconciliation: pass/fail summary
- Security/redaction: pass/fail summary
- Non-gating full-managed result: status
- Non-gating competitor result: status
```

Set `Result` to exactly one value allowed by the Evidence Contract, write the real gate date in ISO format, give one concrete next action, and set `Authorized next plan` to `commerce connection and normalized Lingxing adapter` only for a GO result; otherwise set it to `none`. Do not list multiple candidate results in the completed document.

- [ ] **Step 4: Run the self-review checks**

```powershell
$evidence = 'docs/integrations/lingxing/temu-openapi-capability-evidence.md'
$redFlags = @('T' + 'BD', 'T' + 'ODO', 'F' + 'IXME', '<' + 'ISO', '<' + 'official', '<' + 'actual', 'GO' + '\|' + 'GO_SPLIT')
rg -n ($redFlags -join '|') $evidence
git diff --check -- $evidence 'docs/integrations/lingxing/fixtures'
git status --short -- $evidence 'docs/integrations/lingxing/fixtures'
```

Expected:

- Placeholder search returns no matches.
- `git diff --check` returns no whitespace errors.
- Status lists only the evidence and sanitized fixture files created by this plan.

- [ ] **Step 5: Commit only the sanitized preflight evidence**

For GO or GO_SPLIT_ENDPOINTS:

```powershell
git add -- 'docs/integrations/lingxing/temu-openapi-capability-evidence.md' 'docs/integrations/lingxing/fixtures/README.md' 'docs/integrations/lingxing/fixtures/*.sanitized.json'
git diff --cached --check
git commit -m "docs: verify Lingxing Temu OpenAPI capability"
```

For NO_GO or BLOCKED_ACCOUNT_ACCESS, omit fixture paths that do not exist:

```powershell
git add -- 'docs/integrations/lingxing/temu-openapi-capability-evidence.md'
git diff --cached --check
git commit -m "docs: record Lingxing Temu OpenAPI blocker"
```

Expected: one commit containing no secret and no unrelated working-tree change.

- [ ] **Step 6: Choose the next action from the recorded result**

- `GO` or `GO_SPLIT_ENDPOINTS`: write plan 2 using the exact verified fixture property names and endpoint paths.
- `NO_GO`: return to the user with the missing OpenAPI capabilities and reconsider Excel import, a Temu-authorized API, or another licensed data provider.
- `BLOCKED_ACCOUNT_ACCESS`: ask the account super-admin or Lingxing support for the exact missing entitlement, then rerun this plan from Task 1.

Do not begin production implementation until the committed decision authorizes plan 2.
