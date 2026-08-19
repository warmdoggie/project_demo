# Lingxing Temu Public OpenAPI Phase One Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a production-safe Temu commerce data module that can run end to end with official-contract fixtures now and later switch to Lingxing live OpenAPI for stores, listings, supply-price intervals, daily sales, order count, sales amount, main-image deployments, and a read-only trend dashboard.

**Architecture:** Keep existing product cards, product images, generated versions, auth, and audit collections unchanged. Add a dedicated Lingxing provider/adapter boundary, PostgreSQL relational commerce tables with incremental UPSERTs, services for synchronization and main-image deployment, a guarded scheduler, HTTP routes, and one isolated frontend module. `disabled`, `fixture`, and `live` modes are explicit; production rejects fixture mode and live mode fails closed without credentials.

**Tech Stack:** Node.js CommonJS, Express, native `fetch`, Node `crypto`, PostgreSQL via `pg`, vanilla JavaScript, existing assertion-based verification scripts.

## Global Constraints

- Only these public Lingxing endpoints are in scope: `POST /pb/mp/shop/v2/getSellerList`, `POST /basicOpen/multiplatform/temu/list`, and `POST /basicOpen/platformStatisticsV2/saleStat/pageList`.
- Label `supplyPriceList` as “供货价”; never call it consumer price, sale price, or activity price.
- Query sales statistics three times with `result_type=1`, `2`, and `3`; never substitute one metric for another.
- Use `data_type=5` (SPU), `date_unit=4` (day), and windows no longer than 90 days.
- Do not implement exposure, clicks, visitors, add-to-cart, CTR, add-to-cart rate, conversion, or competitor automation.
- Do not scrape Lingxing ERP pages, plugin internals, or Temu pages.
- `fixture` is allowed only outside production and must stay visibly labeled as test data.
- `live` reads credentials only from server environment variables; secrets and tokens never enter browser responses, ordinary business rows, logs, or repository fixtures.
- A failed sync preserves the last successful data and never overwrites missing metrics with zero.
- New production behavior follows strict TDD: write the verification first, run it and observe the expected failure, implement minimally, then rerun.

---

### Task 1: Runtime Mode, Signing, and Live Transport

**Files:**
- Create: `server/providers/lingxingSignature.js`
- Create: `server/providers/lingxingOpenApiProvider.js`
- Create: `server/services/commerceProviderFactory.js`
- Create: `server/scripts/verifyLingxingProvider.js`
- Modify: `server/config/validateRuntimeConfig.js`
- Modify: `.env.example`
- Modify: `package.json`

**Interfaces:**
- Produces: `signLingxingParams({ appId, params }): string`.
- Produces: `createLingxingOpenApiProvider({ env, fetchImpl, now }): { listStores, listTemuProducts, listSalesStats }`.
- Produces: `createCommerceProvider({ env, fetchImpl, now })`, returning mode metadata plus the provider implementation.
- Consumes later: adapter and sync service call provider methods; no other layer builds Lingxing signatures.

- [ ] **Step 1: Write the failing provider verification**

Add assertions that:

```js
assert.equal(validateRuntimeConfig({
  NODE_ENV: "production",
  STORAGE_DRIVER: "postgres",
  DATABASE_URL: "postgres://fixture",
  COMMERCE_LINGXING_MODE: "fixture"
}).errors.includes("COMMERCE_LINGXING_MODE=fixture is not allowed in production"), true);

assert.throws(() => createCommerceProvider({
  env: { COMMERCE_LINGXING_MODE: "live" }
}), /LINGXING_APP_ID and LINGXING_APP_SECRET are required/);

assert.equal(signLingxingParams({
  appId: "1234567890abcdef",
  params: { app_key: "1234567890abcdef", access_token: "token", timestamp: "1720408272", empty: "" }
}), "Xk3wSwSgYbo61qVwQEiS8qHHJ4sE9/KMyq/K8QwPZ64C3sVlLAIV+Tr2nwCfD21Y");
```

The verification must also use a fake `fetchImpl` to assert token requests use `multipart/form-data`, business requests use `https://openapi.lingxing.com`, query parameters contain `access_token`, `app_key`, `timestamp`, and URL-encoded `sign`, and response previews do not contain supplied secrets.

- [ ] **Step 2: Run the verification and confirm RED**

Run: `node server/scripts/verifyLingxingProvider.js`

Expected: FAIL because `lingxingSignature.js`, `lingxingOpenApiProvider.js`, and the factory do not exist.

- [ ] **Step 3: Implement the minimal runtime contract**

Implement official signing exactly:

```js
function signLingxingParams({ appId, params }) {
  const serialized = Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== "")
    .map(([key, value]) => [key, value === null ? "null" : stableValue(value)])
    .sort(([left], [right]) => left.localeCompare(right, "en"))
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
  const md5 = crypto.createHash("md5").update(serialized, "utf8").digest("hex").toUpperCase();
  const key = Buffer.from(appId, "utf8");
  const cipher = crypto.createCipheriv(`aes-${key.length * 8}-ecb`, key, null);
  cipher.setAutoPadding(true);
  return Buffer.concat([cipher.update(md5, "utf8"), cipher.final()]).toString("base64");
}
```

The live provider must:

- obtain tokens from `POST /api/auth-server/oauth/access-token` using `FormData`;
- cache the token only in process memory until shortly before `expires_in`;
- create a new signature per request because signatures expire after two minutes;
- use the official paths and POST JSON bodies;
- treat Lingxing `code !== 0` (or token `code !== 200`) as a structured safe error;
- expose request IDs but never raw secrets or full upstream responses.

Add `COMMERCE_LINGXING_MODE=disabled|fixture|live`, `LINGXING_APP_ID`, `LINGXING_APP_SECRET`, `LINGXING_BASE_URL=https://openapi.lingxing.com`, and scheduler settings to `.env.example`. Validation allows `disabled` everywhere, allows `fixture` only outside production, and requires credentials for `live`.

- [ ] **Step 4: Run provider and runtime configuration checks**

Run: `node server/scripts/verifyLingxingProvider.js && node server/scripts/verifyRuntimeConfig.js`

Expected: PASS, including the deterministic sign vector and secret-redaction cases.

- [ ] **Step 5: Commit**

```bash
git add server/providers/lingxingSignature.js server/providers/lingxingOpenApiProvider.js server/services/commerceProviderFactory.js server/scripts/verifyLingxingProvider.js server/config/validateRuntimeConfig.js .env.example package.json
git commit -m "feat: add guarded Lingxing provider"
```

---

### Task 2: Official-Contract Fixture and Normalized Adapter

**Files:**
- Create: `server/fixtures/lingxing-temu-public-openapi-v1.json`
- Create: `server/providers/lingxingFixtureProvider.js`
- Create: `server/services/lingxingCommerceAdapter.js`
- Create: `server/scripts/verifyLingxingCommerceAdapter.js`
- Modify: `server/services/commerceProviderFactory.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `normalizeStore(row)`, `normalizeTemuListing(row)`, `normalizeSalesRows({ rowsByResultType })`.
- Produces: fixture provider methods matching the live provider.
- Normalized Temu row identity: `{ sourceProductId, providerStoreId, platformSpu, platformSkcId, platformSkc, merchantSku, sellerSku }`.
- The Temu online-product response has no site field. Catalog SPUs are keyed by store + SPU; only daily sales facts use the documented `site_code`.
- Normalized daily metric: `{ providerStoreId, siteCode, platformSpu, sourceDate, unitSales, orderCount, salesAmount, currency }`.

- [ ] **Step 1: Write failing field-contract tests**

Use sanitized synthetic IDs and assert:

```js
assert.deepEqual(normalizeTemuListing(fixture.temuProducts.data.list[0]), {
  sourceProductId: "temu-row-1001",
  providerStoreId: "store-semi-1",
  platformCode: "10024",
  platformSpu: "spu-1001",
  platformSkcId: "skc-id-1001",
  platformSkc: "skc-1001",
  merchantSku: "LIP-MSKU-03",
  sellerSku: "LIP-024-03",
  title: "雾感丝绒唇釉 Rose 03",
  sourceImageUrl: "https://example.invalid/temu/spu-1001.jpg",
  status: "active",
  supplyPrices: [{ price: "77", currency: "¥", effectiveFrom: "2026-08-01", effectiveTo: null }]
});

assert.deepEqual(normalizeSalesRows({ rowsByResultType }).find(row => row.sourceDate === "2026-08-18"), {
  providerStoreId: "store-semi-1",
  siteCode: "US",
  platformSpu: "spu-1001",
  sourceDate: "2026-08-18",
  unitSales: 12,
  orderCount: 10,
  salesAmount: "155.88",
  currency: "USD"
});
```

Also assert platform code `10024` maps to `semi_managed`, `date_collect` JSON strings are parsed, duplicate rows merge deterministically, absent result types remain `null`, and a missing result type produces a `partial` diagnostic rather than zero.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyLingxingCommerceAdapter.js`

Expected: FAIL because fixture and adapter modules do not exist.

- [ ] **Step 3: Add sanitized official-shape fixtures and minimal normalizers**

The JSON fixture must mirror documented field names only: store `store_id` / `store_name` / `platform_code`; Temu `id` / `storeId` / `platformCode` / `spuId` / `skcId` / `skc` / `msku` / `sku` / `imgUrl` / `supplyPriceList`; supply-price `price` / `currency` / `beginStr` / `endStr`; and sales-stat array fields `sid` / `spu` / `site_code` plus `currency_code` and `date_collect`. Do not copy real account or store identifiers.

The fixture provider paginates in the same shape as live responses. The adapter validates identities, converts numeric values without floating-point money arithmetic, and returns diagnostics alongside normalized rows.

- [ ] **Step 4: Run adapter checks**

Run: `node server/scripts/verifyLingxingCommerceAdapter.js && node server/scripts/verifyLingxingProvider.js`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/fixtures/lingxing-temu-public-openapi-v1.json server/providers/lingxingFixtureProvider.js server/services/lingxingCommerceAdapter.js server/scripts/verifyLingxingCommerceAdapter.js server/services/commerceProviderFactory.js package.json
git commit -m "feat: normalize Lingxing Temu commerce data"
```

---

### Task 3: Relational Commerce Schema and Repository

**Files:**
- Create: `server/repositories/commerceSchema.js`
- Create: `server/repositories/commerceRepository.js`
- Create: `server/scripts/verifyCommercePostgres.js`
- Modify: `server/repositories/postgresRepository.js`
- Modify: `package.json`

**Interfaces:**
- Produces repository methods: `createSyncRun`, `finishSyncRun`, `appendSyncError`, `upsertStores`, `upsertListings`, `upsertSupplyPrices`, `upsertDailySnapshots`, `listStores`, `listListings`, `mapListing`, `getListing`, `createMainImageDeployment`, `getDashboard`.
- Consumes normalized adapter rows only; repository code never accepts raw Lingxing payloads.

- [ ] **Step 1: Write failing PostgreSQL verification**

Create an isolated database using `createTemporaryPostgresDatabase`. Assert all tables and unique constraints exist, then assert:

```js
await repository.upsertDailySnapshots([snapshot], "sync-1");
await repository.upsertDailySnapshots([{ ...snapshot, unitSales: 15 }], "sync-2");
assert.equal((await repository.getDashboard({ listingId, from, to })).daily.length, 1);
assert.equal((await repository.getDashboard({ listingId, from, to })).daily[0].unitSales, 15);
```

Add cases for supply-price intervals, `null` versus zero, idempotent sync task keys, partial sync errors, mapping one listing to an existing product card/SKU, non-overlapping main-image intervals, and transactional closing of the previous active deployment.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyCommercePostgres.js`

Expected: FAIL because commerce schema and repository do not exist.

- [ ] **Step 3: Add commerce schema**

Create relational tables matching the spec:

```sql
CREATE TABLE IF NOT EXISTS commerce_stores (
  id TEXT PRIMARY KEY, provider TEXT NOT NULL, provider_store_id TEXT NOT NULL,
  platform TEXT NOT NULL, name TEXT NOT NULL, region TEXT, timezone TEXT,
  fulfillment_mode TEXT NOT NULL, status TEXT NOT NULL, source_updated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL,
  UNIQUE(provider, provider_store_id)
);
CREATE TABLE IF NOT EXISTS commerce_listings (
  id TEXT PRIMARY KEY, store_id TEXT NOT NULL REFERENCES commerce_stores(id),
  platform_spu TEXT NOT NULL, title TEXT NOT NULL,
  source_image_url TEXT, status TEXT NOT NULL, product_card_id TEXT, product_sku_id TEXT,
  source_updated_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL,
  UNIQUE(store_id, platform_spu)
);
CREATE TABLE IF NOT EXISTS commerce_listing_variants (
  id TEXT PRIMARY KEY, listing_id TEXT NOT NULL REFERENCES commerce_listings(id),
  source_product_id TEXT NOT NULL, platform_skc_id TEXT, platform_skc TEXT,
  merchant_sku TEXT, seller_sku TEXT, title TEXT NOT NULL, source_image_url TEXT,
  status TEXT NOT NULL, source_updated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL,
  UNIQUE(listing_id, source_product_id)
);
CREATE TABLE IF NOT EXISTS commerce_sync_runs (
  id TEXT PRIMARY KEY, provider TEXT NOT NULL, provider_mode TEXT NOT NULL, trigger_type TEXT NOT NULL,
  scope TEXT NOT NULL, requested_from DATE, requested_to DATE, status TEXT NOT NULL,
  active_key TEXT UNIQUE, store_count INTEGER NOT NULL DEFAULT 0, success_count INTEGER NOT NULL DEFAULT 0,
  failure_count INTEGER NOT NULL DEFAULT 0, started_by TEXT, started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS listing_supply_prices (
  id TEXT PRIMARY KEY, variant_id TEXT NOT NULL REFERENCES commerce_listing_variants(id), price NUMERIC(20,6) NOT NULL,
  currency TEXT NOT NULL, effective_from DATE NOT NULL, effective_to DATE,
  source_record_hash TEXT NOT NULL, sync_run_id TEXT NOT NULL REFERENCES commerce_sync_runs(id),
  created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL,
  UNIQUE(variant_id, currency, effective_from)
);
CREATE TABLE IF NOT EXISTS listing_daily_snapshots (
  id TEXT PRIMARY KEY, store_id TEXT NOT NULL REFERENCES commerce_stores(id),
  listing_id TEXT NOT NULL REFERENCES commerce_listings(id), source_date DATE NOT NULL,
  source_timezone TEXT, site_code TEXT NOT NULL, unit_sales INTEGER, order_count INTEGER,
  sales_amount NUMERIC(20,6), currency TEXT, sales_metric_definition TEXT NOT NULL,
  order_metric_definition TEXT NOT NULL, source_record_hash TEXT NOT NULL,
  source_updated_at TIMESTAMPTZ, sync_run_id TEXT NOT NULL REFERENCES commerce_sync_runs(id),
  created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL,
  UNIQUE(store_id, listing_id, source_date, site_code)
);
CREATE TABLE IF NOT EXISTS commerce_sync_run_errors (
  id TEXT PRIMARY KEY, sync_run_id TEXT NOT NULL REFERENCES commerce_sync_runs(id), store_id TEXT,
  listing_id TEXT, error_class TEXT NOT NULL, error_code TEXT NOT NULL, safe_summary TEXT NOT NULL,
  retryable BOOLEAN NOT NULL, attempt INTEGER NOT NULL, occurred_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS main_image_deployments (
  id TEXT PRIMARY KEY, listing_id TEXT NOT NULL REFERENCES commerce_listings(id), source_type TEXT NOT NULL,
  generated_version_id TEXT, product_image_id TEXT, effective_from TIMESTAMPTZ NOT NULL,
  effective_to TIMESTAMPTZ, confirmed_live BOOLEAN NOT NULL, operator_note TEXT,
  created_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL,
  CHECK ((generated_version_id IS NOT NULL)::int + (product_image_id IS NOT NULL)::int = 1)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_main_image_one_current
  ON main_image_deployments(listing_id) WHERE effective_to IS NULL;
```

Use `NUMERIC`, not floating point, for money. Add indexes for listing/date dashboard queries and store/SPU lookup. Invoke commerce schema creation from the existing `ensureDatabase()` path.

- [ ] **Step 4: Implement repository methods with parameterized SQL**

All UPSERTs update source fields and `sync_run_id`; they do not add counts. Main-image deployment uses `BEGIN`, `SELECT id FROM commerce_listings WHERE id = $1 FOR UPDATE`, overlap validation, close-old/update-new, and `COMMIT`.

- [ ] **Step 5: Run database checks**

Run: `node server/scripts/verifyCommercePostgres.js && node server/scripts/verifyPostgresStorage.js`

Expected: PASS with temporary database cleanup.

- [ ] **Step 6: Commit**

```bash
git add server/repositories/commerceSchema.js server/repositories/commerceRepository.js server/repositories/postgresRepository.js server/scripts/verifyCommercePostgres.js package.json
git commit -m "feat: persist commerce snapshots in postgres"
```

---

### Task 4: Catalog and Daily Synchronization Services

**Files:**
- Create: `server/services/commerceSyncWindow.js`
- Create: `server/services/commerceSyncService.js`
- Create: `server/services/commerceSyncScheduler.js`
- Create: `server/scripts/verifyCommerceSyncService.js`
- Modify: `server/index.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `syncCatalog({ actorId, triggerType })`, `syncSales({ from, to, actorId, triggerType })`, `syncAll({ from, to, actorId, triggerType })`.
- Produces: `initialBackfillWindow(today)` capped at 90 days and `rollingWindow(today)` covering the last three complete business days.
- Scheduler consumes the same service methods as manual HTTP routes.

- [ ] **Step 1: Write failing sync behavior tests**

Use an in-memory fake repository and fixture provider. Assert:

```js
assert.deepEqual(initialBackfillWindow("2026-08-19"), { from: "2026-05-22", to: "2026-08-18" });
assert.deepEqual(rollingWindow("2026-08-19"), { from: "2026-08-16", to: "2026-08-18" });
```

Test catalog pagination, three sales-stat calls per page/window, merge by store/site/SPU/date, identical-window idempotency, one-store failure yielding `partial`, auth failure stopping the batch, retryable throttling metadata, and preserved previous facts when a result type is absent.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyCommerceSyncService.js`

Expected: FAIL because synchronization modules do not exist.

- [ ] **Step 3: Implement sync orchestration**

Use dependency injection:

```js
function createCommerceSyncService({ provider, adapter, repository, now = () => new Date() }) {
  return { syncCatalog, syncSales, syncAll };
}
```

Catalog sync upserts stores, listings, and all `supplyPriceList` intervals. Sales sync calls `result_type` 1, 2, and 3 with `data_type="5"`, `date_unit="4"`, pages through results, merges diagnostics, and UPSERTs only fields actually returned.

- [ ] **Step 4: Add guarded scheduler**

Start scheduling only when `COMMERCE_SYNC_SCHEDULE_ENABLED=true` and provider mode is `live`. Use six-hour catalog and daily sales timers with `.unref()`. The database active key prevents overlap after restarts or duplicate timers. Export scheduler construction for deterministic fake-clock tests.

- [ ] **Step 5: Run sync checks**

Run: `node server/scripts/verifyCommerceSyncService.js && node --check server/index.js`

Expected: PASS; fixture tests perform no network requests.

- [ ] **Step 6: Commit**

```bash
git add server/services/commerceSyncWindow.js server/services/commerceSyncService.js server/services/commerceSyncScheduler.js server/scripts/verifyCommerceSyncService.js server/index.js package.json
git commit -m "feat: synchronize Temu commerce metrics"
```

---

### Task 5: Product Mapping and Main-Image Deployment Domain

**Files:**
- Create: `server/services/commerceCatalogService.js`
- Create: `server/services/mainImageDeploymentService.js`
- Create: `server/scripts/verifyMainImageDeployment.js`
- Modify: `server/repositories/commerceRepository.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `mapListing({ listingId, productCardId, productSkuId, actor })`.
- Produces: `deployMainImage({ listingId, sourceType, generatedVersionId, productImageId, effectiveFrom, confirmedLive, operatorNote, actor })`.
- Produces: dashboard deployment rows with source metadata and transition-day markers.

- [ ] **Step 1: Write failing domain tests**

Install existing storage fixtures for product cards/images/generated versions and fake only the commerce repository. Verify:

```js
await assert.rejects(() => service.deployMainImage({
  sourceType: "frame_generated",
  generatedVersionId: "version_not_selected",
  confirmedLive: true
}), error => error.code === "IMAGE_NOT_ADOPTED");

await assert.rejects(() => service.deployMainImage({
  sourceType: "user_upload",
  productImageId: "product_image_active",
  confirmedLive: false
}), error => error.code === "MAIN_IMAGE_NOT_CONFIRMED");
```

Add active product/SKU ownership checks, selected generated-version checks using existing `selectionCount`/`isSelected`, correct role permissions, deployment overlap, source-type exclusivity, and transition-day calculation.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyMainImageDeployment.js`

Expected: FAIL because catalog and deployment services do not exist.

- [ ] **Step 3: Implement minimal mapping and deployment rules**

Read existing product facts through `readDatabase()`. Reject archived or cross-card SKU mappings. A generated source requires a countable generated version with adoption count greater than zero; an uploaded source requires an active product image owned by the mapped product card. Append existing audit logs for mapping and deployment actions without copying platform payloads.

- [ ] **Step 4: Run domain and regression checks**

Run: `node server/scripts/verifyMainImageDeployment.js && node server/scripts/verifyProductCardService.js && node server/scripts/verifyGenerationAdoptionMetrics.js`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/services/commerceCatalogService.js server/services/mainImageDeploymentService.js server/scripts/verifyMainImageDeployment.js server/repositories/commerceRepository.js package.json
git commit -m "feat: track Temu main image deployments"
```

---

### Task 6: Commerce HTTP API and Permissions

**Files:**
- Create: `server/routes/commerce.js`
- Create: `server/scripts/verifyCommerceHttp.js`
- Modify: `server/index.js`
- Modify: `package.json`

**Interfaces:**
- Produces HTTP endpoints:
  - `GET /api/commerce/status`
  - `GET /api/commerce/stores`
  - `GET /api/commerce/listings`
  - `PATCH /api/commerce/listings/:id/mapping`
  - `POST /api/commerce/sync-runs`
  - `GET /api/commerce/sync-runs`
  - `POST /api/commerce/listings/:id/main-image-deployments`
  - `GET /api/commerce/listings/:id/dashboard`

- [ ] **Step 1: Write failing isolated HTTP tests**

Create an Express test server with injected services. Verify anonymous access is rejected when auth is required; admin can sync; operator can map/deploy; designer receives 403 for writes but 200 for reads. Validate dates, IDs, source type, and `confirmedLive=true` server-side.

Assert every response omits keys matching `/secret|token|authorization|cookie/i`, and upstream safe errors contain only `code`, `safeSummary`, `retryable`, and `requestId`.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyCommerceHttp.js`

Expected: FAIL because commerce routes do not exist.

- [ ] **Step 3: Implement routes with dependency injection**

Export both `createCommerceRouter(dependencies)` for tests and the default configured router for the app. Use `requireAuth`, `requireRole(["admin"])` for sync, and `requireRole(["admin", "operator"])` for mapping/deployment. Keep all reads authenticated.

- [ ] **Step 4: Run HTTP checks**

Run: `node server/scripts/verifyCommerceHttp.js && node server/scripts/verifyHttpApi.js`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/routes/commerce.js server/scripts/verifyCommerceHttp.js server/index.js package.json
git commit -m "feat: expose commerce dashboard API"
```

---

### Task 7: Platform Commerce Dashboard UI

**Files:**
- Create: `commerceDashboard.js`
- Create: `server/scripts/verifyCommerceDashboardUi.js`
- Modify: `index.html`
- Modify: `app.js`
- Modify: `styles.css`
- Modify: `server/index.js`
- Modify: `package.json`

**Interfaces:**
- Produces browser module `FrameCommerceDashboard.mount({ request, currentUser, showView })`.
- Consumes only the commerce HTTP endpoints from Task 6.
- Emits mapping/deployment forms only for permitted roles; never handles credentials.

- [ ] **Step 1: Write failing UI source and state tests**

Assert the page contains navigation and view landmarks, filters, four KPI labels, trend SVG/canvas container, main-image timeline, sync status, and unavailable-capability text. Test pure helpers:

```js
assert.equal(formatMetric(null), "—");
assert.equal(formatMetric(0), "0");
assert.equal(statusCopy("permission_missing"), "缺少接口权限");
assert.equal(priceLabel({ metricDefinition: "temu_supply_price" }), "当前供货价");
assert.equal(canTriggerSync({ role: "designer" }), false);
```

Add stale-response suppression when filters change and tests that fixture mode always renders “测试数据”. Assert source contains no labels “活动价”, “点击率”, “加购率”, or “转化率” as numeric KPI cards.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyCommerceDashboardUi.js`

Expected: FAIL because the dashboard module and markup do not exist.

- [ ] **Step 3: Add the isolated view and module**

Implement the approved hierarchy:

```text
店铺/站点/日期/SPU筛选 + 同步状态
当前主图和商品身份
当前供货价 / 近7天销量 / 订单量 / 销售额
按日销量趋势，标记主图启用时间
主图使用历史
未开放流量指标的明确说明
```

Use existing `apiRequest`, navigation, auth identity, and CSS conventions. The trend must have accessible labels and distinguish missing data, real zero, transition days, stale data, and failed sync. The main-image form requires the explicit “已在 Temu 后台完成主图更换” checkbox.

- [ ] **Step 4: Wire static serving and page activation**

Add `commerceDashboard.js` to the server static allowlist and script tags. Add `commerce` to `views`, page title mapping, and the existing navigation activation flow without refactoring unrelated views.

- [ ] **Step 5: Run UI and encoding checks**

Run: `node server/scripts/verifyCommerceDashboardUi.js && npm run encoding:check && node --check commerceDashboard.js && node --check app.js`

Expected: PASS with no mojibake or console-source syntax errors.

- [ ] **Step 6: Commit**

```bash
git add commerceDashboard.js server/scripts/verifyCommerceDashboardUi.js index.html app.js styles.css server/index.js package.json
git commit -m "feat: add Temu commerce data dashboard"
```

---

### Task 8: End-to-End Fixture Acceptance and Documentation

**Files:**
- Create: `server/scripts/verifyCommerceAcceptance.js`
- Create: `docs/verification/lingxing-temu-public-openapi-phase-one.md`
- Modify: `package.json`
- Modify: `README.md`
- Modify: `.env.example`

**Interfaces:**
- Produces: `npm run verify:commerce` aggregating provider, adapter, PostgreSQL, sync, deployment, HTTP, UI, and acceptance checks.
- Produces: an operator-facing record of what is verified offline and what still requires real credentials.

- [ ] **Step 1: Write failing end-to-end acceptance**

Use a temporary PostgreSQL database, fixture provider, real services, and isolated Express server. Execute:

```text
sync catalog
sync 90-day fixture sales window
map one SPU to an existing product card/SKU
deploy one adopted generated image
deploy one active uploaded image at a later time
read dashboard
repeat the same sync window
```

Assert only one row per natural key, prior deployment is closed, trend contains the switch marker and transition day, fixture banner is present in response metadata, and unavailable traffic metrics have capability state but no numeric values.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyCommerceAcceptance.js`

Expected: FAIL until all wiring and aggregate command exist.

- [ ] **Step 3: Add aggregate command and verification record**

Add:

```json
"verify:commerce": "node server/scripts/verifyLingxingProvider.js && node server/scripts/verifyLingxingCommerceAdapter.js && node server/scripts/verifyCommercePostgres.js && node server/scripts/verifyCommerceSyncService.js && node server/scripts/verifyMainImageDeployment.js && node server/scripts/verifyCommerceHttp.js && node server/scripts/verifyCommerceDashboardUi.js && node server/scripts/verifyCommerceAcceptance.js"
```

Document exact fixture mode startup, disabled mode behavior, live environment variables, official endpoints, “供货价” semantics, and the real-live verification gate. State plainly that exposure/click/add-to-cart/conversion are unavailable through the public API.

- [ ] **Step 4: Run focused and full regression verification**

Run:

```bash
npm run verify:commerce
npm run verify
git diff --check
git status --short
```

Expected: all checks pass; no unexpected generated files or secrets appear.

- [ ] **Step 5: Commit**

```bash
git add server/scripts/verifyCommerceAcceptance.js docs/verification/lingxing-temu-public-openapi-phase-one.md README.md .env.example package.json
git commit -m "test: verify Lingxing Temu commerce flow"
```

## Plan Self-Review Results

- Spec coverage: every first-phase requirement maps to Tasks 1–8; prohibited traffic and competitor metrics remain outside implementation.
- Official contract correction: `supplyPriceList` is stored as supply-price intervals; sales/order/amount require three `result_type` calls.
- Type consistency: listing identity is store + site + SPU throughout; daily facts preserve null versus zero; money remains decimal strings/NUMERIC.
- Security consistency: provider owns tokens/signatures; routes and UI never receive credentials; production fixture fallback is prohibited.
- Execution choice: the user previously selected inline execution in the current session, so implementation proceeds with `superpowers:executing-plans` in the existing isolated worktree.
