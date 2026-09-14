const COMMERCE_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS commerce_stores (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    provider_store_id TEXT NOT NULL,
    platform TEXT NOT NULL,
    name TEXT NOT NULL,
    region TEXT,
    timezone TEXT,
    fulfillment_mode TEXT NOT NULL,
    status TEXT NOT NULL,
    source_updated_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    UNIQUE(provider, provider_store_id)
  );

  CREATE TABLE IF NOT EXISTS commerce_listings (
    id TEXT PRIMARY KEY,
    store_id TEXT NOT NULL REFERENCES commerce_stores(id),
    platform_spu TEXT NOT NULL,
    title TEXT NOT NULL,
    source_image_url TEXT,
    status TEXT NOT NULL,
    product_card_id TEXT,
    product_sku_id TEXT,
    source_updated_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    UNIQUE(store_id, platform_spu)
  );

  CREATE TABLE IF NOT EXISTS commerce_listing_variants (
    id TEXT PRIMARY KEY,
    listing_id TEXT NOT NULL REFERENCES commerce_listings(id),
    source_product_id TEXT NOT NULL,
    platform_skc_id TEXT,
    platform_skc TEXT,
    merchant_sku TEXT,
    seller_sku TEXT,
    title TEXT NOT NULL,
    source_image_url TEXT,
    status TEXT NOT NULL,
    source_updated_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    UNIQUE(listing_id, source_product_id)
  );

  CREATE TABLE IF NOT EXISTS commerce_sync_runs (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    provider_mode TEXT NOT NULL,
    trigger_type TEXT NOT NULL,
    scope TEXT NOT NULL,
    requested_from DATE,
    requested_to DATE,
    status TEXT NOT NULL,
    active_key TEXT UNIQUE,
    store_count INTEGER NOT NULL DEFAULT 0,
    success_count INTEGER NOT NULL DEFAULT 0,
    failure_count INTEGER NOT NULL DEFAULT 0,
    started_by TEXT,
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL
  );

  CREATE TABLE IF NOT EXISTS listing_supply_prices (
    id TEXT PRIMARY KEY,
    variant_id TEXT NOT NULL REFERENCES commerce_listing_variants(id),
    price NUMERIC(20,6) NOT NULL,
    currency TEXT NOT NULL,
    effective_from DATE NOT NULL,
    effective_to DATE,
    source_record_hash TEXT NOT NULL,
    sync_run_id TEXT NOT NULL REFERENCES commerce_sync_runs(id),
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    UNIQUE(variant_id, currency, effective_from)
  );

  CREATE TABLE IF NOT EXISTS listing_daily_snapshots (
    id TEXT PRIMARY KEY,
    store_id TEXT NOT NULL REFERENCES commerce_stores(id),
    listing_id TEXT NOT NULL REFERENCES commerce_listings(id),
    source_date DATE NOT NULL,
    source_timezone TEXT,
    site_code TEXT NOT NULL,
    unit_sales INTEGER,
    order_count INTEGER,
    sales_amount NUMERIC(20,6),
    currency TEXT,
    sales_metric_definition TEXT NOT NULL,
    order_metric_definition TEXT NOT NULL,
    source_record_hash TEXT NOT NULL,
    source_updated_at TIMESTAMPTZ,
    sync_run_id TEXT NOT NULL REFERENCES commerce_sync_runs(id),
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    UNIQUE(store_id, listing_id, source_date, site_code)
  );

  CREATE TABLE IF NOT EXISTS commerce_traffic_import_batches (
    id TEXT PRIMARY KEY,
    source_page_url TEXT NOT NULL,
    captured_at TIMESTAMPTZ NOT NULL,
    imported_by TEXT NOT NULL,
    row_count INTEGER NOT NULL,
    imported_count INTEGER NOT NULL,
    unchanged_count INTEGER NOT NULL,
    created_at TIMESTAMPTZ NOT NULL
  );

  CREATE TABLE IF NOT EXISTS commerce_traffic_refresh_requests (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL CHECK (status IN ('queued', 'claimed', 'succeeded', 'failed')),
    active_key TEXT UNIQUE,
    requested_by TEXT NOT NULL,
    requested_at TIMESTAMPTZ NOT NULL,
    platform_spus JSONB NOT NULL DEFAULT '[]'::jsonb,
    requested_from DATE,
    requested_to DATE,
    collector_id TEXT,
    claimed_by TEXT,
    claimed_at TIMESTAMPTZ,
    claim_expires_at TIMESTAMPTZ,
    import_batch_id TEXT REFERENCES commerce_traffic_import_batches(id),
    error_code TEXT,
    completed_at TIMESTAMPTZ
  );

  ALTER TABLE commerce_traffic_refresh_requests
    ADD COLUMN IF NOT EXISTS platform_spus JSONB NOT NULL DEFAULT '[]'::jsonb;
  ALTER TABLE commerce_traffic_refresh_requests
    ADD COLUMN IF NOT EXISTS requested_from DATE;
  ALTER TABLE commerce_traffic_refresh_requests
    ADD COLUMN IF NOT EXISTS requested_to DATE;

  CREATE TABLE IF NOT EXISTS listing_traffic_daily_snapshots (
    id TEXT PRIMARY KEY,
    store_id TEXT NOT NULL REFERENCES commerce_stores(id),
    listing_id TEXT NOT NULL REFERENCES commerce_listings(id),
    source_date DATE NOT NULL,
    site_code TEXT NOT NULL,
    impressions INTEGER,
    clicks INTEGER,
    visitors INTEGER,
    page_views INTEGER,
    add_to_cart_users INTEGER,
    favorite_users INTEGER,
    paid_orders INTEGER,
    paid_units INTEGER,
    all_paid_buyers INTEGER,
    detail_paid_buyers INTEGER,
    activity_price NUMERIC(20,6),
    declared_price NUMERIC(20,6),
    supply_price NUMERIC(20,6),
    price_currency TEXT,
    source_record_hash TEXT NOT NULL,
    captured_at TIMESTAMPTZ NOT NULL,
    import_batch_id TEXT NOT NULL REFERENCES commerce_traffic_import_batches(id),
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    UNIQUE(store_id, listing_id, source_date, site_code)
  );

  ALTER TABLE listing_traffic_daily_snapshots
    ADD COLUMN IF NOT EXISTS activity_price NUMERIC(20,6);
  ALTER TABLE listing_traffic_daily_snapshots
    ADD COLUMN IF NOT EXISTS declared_price NUMERIC(20,6);
  ALTER TABLE listing_traffic_daily_snapshots
    ADD COLUMN IF NOT EXISTS supply_price NUMERIC(20,6);
  ALTER TABLE listing_traffic_daily_snapshots
    ADD COLUMN IF NOT EXISTS price_currency TEXT;

  CREATE TABLE IF NOT EXISTS commerce_user_spus (
    user_id TEXT NOT NULL,
    platform_spu TEXT NOT NULL,
    visibility TEXT NOT NULL DEFAULT 'shared',
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, platform_spu)
  );
  CREATE INDEX IF NOT EXISTS idx_commerce_user_spus_user
    ON commerce_user_spus(user_id, created_at DESC);
  ALTER TABLE commerce_user_spus
    ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'shared';
  DO $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'commerce_user_spus_visibility_check') THEN
      ALTER TABLE commerce_user_spus
        ADD CONSTRAINT commerce_user_spus_visibility_check
        CHECK (visibility IN ('private', 'shared'));
    END IF;
  END $$;
  CREATE INDEX IF NOT EXISTS idx_commerce_user_spus_visibility
    ON commerce_user_spus(platform_spu) WHERE visibility = 'shared';

  CREATE TABLE IF NOT EXISTS commerce_sync_run_errors (
    id TEXT PRIMARY KEY,
    sync_run_id TEXT NOT NULL REFERENCES commerce_sync_runs(id),
    store_id TEXT,
    listing_id TEXT,
    error_class TEXT NOT NULL,
    error_code TEXT NOT NULL,
    safe_summary TEXT NOT NULL,
    retryable BOOLEAN NOT NULL,
    attempt INTEGER NOT NULL,
    occurred_at TIMESTAMPTZ NOT NULL
  );

  CREATE TABLE IF NOT EXISTS main_image_deployments (
    id TEXT PRIMARY KEY,
    listing_id TEXT NOT NULL REFERENCES commerce_listings(id),
    source_type TEXT NOT NULL,
    generated_version_id TEXT,
    product_image_id TEXT,
    effective_from TIMESTAMPTZ NOT NULL,
    effective_to TIMESTAMPTZ,
    confirmed_live BOOLEAN NOT NULL,
    operator_note TEXT,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    CHECK ((generated_version_id IS NOT NULL)::int + (product_image_id IS NOT NULL)::int = 1),
    CHECK (effective_to IS NULL OR effective_to > effective_from)
  );

  CREATE UNIQUE INDEX IF NOT EXISTS idx_main_image_one_current
    ON main_image_deployments(listing_id) WHERE effective_to IS NULL;
  CREATE INDEX IF NOT EXISTS idx_commerce_listings_store_spu
    ON commerce_listings(store_id, platform_spu);
  CREATE INDEX IF NOT EXISTS idx_commerce_variants_listing_sku
    ON commerce_listing_variants(listing_id, merchant_sku, seller_sku);
  CREATE INDEX IF NOT EXISTS idx_listing_daily_dashboard
    ON listing_daily_snapshots(listing_id, source_date);
  CREATE INDEX IF NOT EXISTS idx_listing_traffic_dashboard
    ON listing_traffic_daily_snapshots(listing_id, source_date);
  CREATE INDEX IF NOT EXISTS idx_traffic_refresh_claim
    ON commerce_traffic_refresh_requests(status, requested_at);
  CREATE INDEX IF NOT EXISTS idx_supply_price_listing_dates
    ON listing_supply_prices(variant_id, effective_from, effective_to);
  CREATE INDEX IF NOT EXISTS idx_main_image_listing_dates
    ON main_image_deployments(listing_id, effective_from, effective_to);
`;

async function ensureCommerceSchema(pool) {
  await pool.query(COMMERCE_SCHEMA_SQL);
}

module.exports = {
  COMMERCE_SCHEMA_SQL,
  ensureCommerceSchema
};
