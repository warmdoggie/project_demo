const crypto = require("node:crypto");

function value(value) {
  return value === undefined ? null : value;
}

function iso(value) {
  return value instanceof Date ? value.toISOString() : value ?? null;
}

function hash(record) {
  return crypto.createHash("sha256").update(JSON.stringify(record)).digest("hex");
}

function notFound(code, message) {
  const error = new Error(message);
  error.code = code;
  error.status = 404;
  return error;
}

function conflict(code, message) {
  const error = new Error(message);
  error.code = code;
  error.status = 409;
  return error;
}

function mapStore(row) {
  return {
    id: row.id,
    provider: row.provider,
    providerStoreId: row.provider_store_id,
    platform: row.platform,
    name: row.name,
    region: row.region,
    timezone: row.timezone,
    fulfillmentMode: row.fulfillment_mode,
    status: row.status,
    sourceUpdatedAt: iso(row.source_updated_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at)
  };
}

function mapListingRow(row) {
  return {
    id: row.id,
    storeId: row.store_id,
    providerStoreId: row.provider_store_id,
    siteCode: row.site_code,
    platformSpu: row.platform_spu,
    platformSkc: row.platform_skc,
    merchantSku: row.merchant_sku,
    title: row.title,
    sourceImageUrl: row.source_image_url,
    status: row.status,
    productCardId: row.product_card_id,
    productSkuId: row.product_sku_id,
    sourceUpdatedAt: iso(row.source_updated_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at)
  };
}

function mapSyncRun(row, errors = []) {
  return {
    id: row.id,
    provider: row.provider,
    providerMode: row.provider_mode,
    triggerType: row.trigger_type,
    scope: row.scope,
    requestedFrom: row.requested_from,
    requestedTo: row.requested_to,
    status: row.status,
    activeKey: row.active_key,
    storeCount: row.store_count,
    successCount: row.success_count,
    failureCount: row.failure_count,
    startedBy: row.started_by,
    startedAt: iso(row.started_at),
    completedAt: iso(row.completed_at),
    createdAt: iso(row.created_at),
    errors
  };
}

function createCommerceRepository({ pool, now = () => new Date(), idGenerator = () => crypto.randomUUID() }) {
  if (!pool || typeof pool.query !== "function") throw new TypeError("A PostgreSQL pool is required");

  async function findStore(providerStoreId, client = pool) {
    const result = await client.query(
      "SELECT * FROM commerce_stores WHERE provider = 'lingxing' AND provider_store_id = $1",
      [providerStoreId]
    );
    if (!result.rowCount) throw notFound("COMMERCE_STORE_NOT_FOUND", "Commerce store was not found");
    return result.rows[0];
  }

  async function findListingIdentity(record, client = pool) {
    const result = await client.query(
      `SELECT l.*, s.provider_store_id
         FROM commerce_listings l
         JOIN commerce_stores s ON s.id = l.store_id
        WHERE s.provider = 'lingxing' AND s.provider_store_id = $1
          AND l.site_code = $2 AND l.platform_spu = $3`,
      [record.providerStoreId, record.siteCode, record.platformSpu]
    );
    if (!result.rowCount) throw notFound("COMMERCE_LISTING_NOT_FOUND", "Commerce listing was not found");
    return result.rows[0];
  }

  async function createSyncRun(input) {
    const timestamp = now();
    const result = await pool.query(
      `INSERT INTO commerce_sync_runs (
         id, provider, provider_mode, trigger_type, scope, requested_from, requested_to,
         status, active_key, started_by, started_at, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,'running',$8,$9,$10,$10)
       ON CONFLICT (active_key) DO UPDATE SET active_key = EXCLUDED.active_key
       RETURNING *`,
      [
        input.id || idGenerator(), input.provider, input.providerMode, input.triggerType,
        input.scope, value(input.requestedFrom), value(input.requestedTo), value(input.activeKey),
        value(input.startedBy), timestamp
      ]
    );
    return mapSyncRun(result.rows[0]);
  }

  async function finishSyncRun(id, result) {
    const updated = await pool.query(
      `UPDATE commerce_sync_runs SET
         status=$2, store_count=$3, success_count=$4, failure_count=$5,
         completed_at=$6, active_key=NULL
       WHERE id=$1 RETURNING *`,
      [id, result.status, result.storeCount || 0, result.successCount || 0, result.failureCount || 0, now()]
    );
    if (!updated.rowCount) throw notFound("COMMERCE_SYNC_RUN_NOT_FOUND", "Commerce sync run was not found");
    return mapSyncRun(updated.rows[0]);
  }

  async function appendSyncError(syncRunId, error) {
    const result = await pool.query(
      `INSERT INTO commerce_sync_run_errors (
         id, sync_run_id, store_id, listing_id, error_class, error_code,
         safe_summary, retryable, attempt, occurred_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [
        error.id || idGenerator(), syncRunId, value(error.storeId), value(error.listingId),
        error.errorClass, error.errorCode, error.safeSummary, error.retryable === true,
        error.attempt, error.occurredAt || now()
      ]
    );
    return result.rows[0];
  }

  async function upsertStores(stores) {
    const output = [];
    for (const store of stores) {
      const timestamp = now();
      const result = await pool.query(
        `INSERT INTO commerce_stores (
           id, provider, provider_store_id, platform, name, region, timezone,
           fulfillment_mode, status, source_updated_at, created_at, updated_at
         ) VALUES ($1,'lingxing',$2,'temu',$3,$4,$5,$6,$7,$8,$9,$9)
         ON CONFLICT (provider, provider_store_id) DO UPDATE SET
           name=EXCLUDED.name, region=EXCLUDED.region, timezone=EXCLUDED.timezone,
           fulfillment_mode=EXCLUDED.fulfillment_mode, status=EXCLUDED.status,
           source_updated_at=EXCLUDED.source_updated_at, updated_at=EXCLUDED.updated_at
         RETURNING *`,
        [
          idGenerator(), store.providerStoreId, store.name, value(store.region), value(store.timezone),
          store.fulfillmentMode, store.status, value(store.sourceUpdatedAt), timestamp
        ]
      );
      output.push(mapStore(result.rows[0]));
    }
    return output;
  }

  async function upsertListings(listings) {
    const output = [];
    for (const listing of listings) {
      const store = await findStore(listing.providerStoreId);
      const timestamp = now();
      const result = await pool.query(
        `INSERT INTO commerce_listings (
           id, store_id, site_code, platform_spu, platform_skc, merchant_sku,
           title, source_image_url, status, source_updated_at, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)
         ON CONFLICT (store_id, site_code, platform_spu) DO UPDATE SET
           platform_skc=EXCLUDED.platform_skc, merchant_sku=EXCLUDED.merchant_sku,
           title=EXCLUDED.title, source_image_url=EXCLUDED.source_image_url,
           status=EXCLUDED.status, source_updated_at=EXCLUDED.source_updated_at,
           updated_at=EXCLUDED.updated_at
         RETURNING *`,
        [
          idGenerator(), store.id, listing.siteCode, listing.platformSpu,
          value(listing.platformSkc), value(listing.merchantSku), listing.title,
          value(listing.sourceImageUrl), listing.status, value(listing.sourceUpdatedAt), timestamp
        ]
      );
      output.push(mapListingRow({ ...result.rows[0], provider_store_id: store.provider_store_id }));
    }
    return output;
  }

  async function upsertSupplyPrices(prices, syncRunId) {
    const output = [];
    for (const price of prices) {
      const listing = await findListingIdentity(price);
      const timestamp = now();
      const sourceHash = hash(price);
      const result = await pool.query(
        `INSERT INTO listing_supply_prices (
           id, listing_id, price, currency, effective_from, effective_to,
           source_record_hash, sync_run_id, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)
         ON CONFLICT (listing_id, currency, effective_from) DO UPDATE SET
           price=EXCLUDED.price, effective_to=EXCLUDED.effective_to,
           source_record_hash=EXCLUDED.source_record_hash, sync_run_id=EXCLUDED.sync_run_id,
           updated_at=EXCLUDED.updated_at
         RETURNING *`,
        [
          idGenerator(), listing.id, price.price, price.currency, price.effectiveFrom,
          value(price.effectiveTo), sourceHash, syncRunId, timestamp
        ]
      );
      output.push(result.rows[0]);
    }
    return output;
  }

  async function upsertDailySnapshots(snapshots, syncRunId) {
    const output = [];
    for (const snapshot of snapshots) {
      const listing = await findListingIdentity(snapshot);
      const timestamp = now();
      const sourceHash = hash(snapshot);
      const result = await pool.query(
        `INSERT INTO listing_daily_snapshots (
           id, store_id, listing_id, source_date, source_timezone, site_code,
           unit_sales, order_count, sales_amount, currency, sales_metric_definition,
           order_metric_definition, source_record_hash, source_updated_at, sync_run_id,
           created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$16)
         ON CONFLICT (store_id, listing_id, source_date, site_code) DO UPDATE SET
           source_timezone=COALESCE(EXCLUDED.source_timezone, listing_daily_snapshots.source_timezone),
           unit_sales=COALESCE(EXCLUDED.unit_sales, listing_daily_snapshots.unit_sales),
           order_count=COALESCE(EXCLUDED.order_count, listing_daily_snapshots.order_count),
           sales_amount=COALESCE(EXCLUDED.sales_amount, listing_daily_snapshots.sales_amount),
           currency=COALESCE(EXCLUDED.currency, listing_daily_snapshots.currency),
           sales_metric_definition=EXCLUDED.sales_metric_definition,
           order_metric_definition=EXCLUDED.order_metric_definition,
           source_record_hash=EXCLUDED.source_record_hash,
           source_updated_at=COALESCE(EXCLUDED.source_updated_at, listing_daily_snapshots.source_updated_at),
           sync_run_id=EXCLUDED.sync_run_id, updated_at=EXCLUDED.updated_at
         RETURNING *`,
        [
          idGenerator(), listing.store_id, listing.id, snapshot.sourceDate,
          value(snapshot.sourceTimezone), snapshot.siteCode, value(snapshot.unitSales),
          value(snapshot.orderCount), value(snapshot.salesAmount), value(snapshot.currency),
          snapshot.salesMetricDefinition, snapshot.orderMetricDefinition, sourceHash,
          value(snapshot.sourceUpdatedAt), syncRunId, timestamp
        ]
      );
      output.push(result.rows[0]);
    }
    return output;
  }

  async function listStores() {
    const result = await pool.query("SELECT * FROM commerce_stores ORDER BY name, id");
    return result.rows.map(mapStore);
  }

  async function listListings({ storeId, siteCode } = {}) {
    const result = await pool.query(
      `SELECT l.*, s.provider_store_id FROM commerce_listings l
       JOIN commerce_stores s ON s.id=l.store_id
       WHERE ($1::text IS NULL OR l.store_id=$1)
         AND ($2::text IS NULL OR l.site_code=$2)
       ORDER BY l.title, l.id`,
      [value(storeId), value(siteCode)]
    );
    return result.rows.map(mapListingRow);
  }

  async function getListing(id, client = pool) {
    const result = await client.query(
      `SELECT l.*, s.provider_store_id FROM commerce_listings l
       JOIN commerce_stores s ON s.id=l.store_id WHERE l.id=$1`,
      [id]
    );
    if (!result.rowCount) throw notFound("COMMERCE_LISTING_NOT_FOUND", "Commerce listing was not found");
    return mapListingRow(result.rows[0]);
  }

  async function mapListing(input) {
    const result = await pool.query(
      `UPDATE commerce_listings SET product_card_id=$2, product_sku_id=$3, updated_at=$4
       WHERE id=$1 RETURNING *`,
      [input.listingId, input.productCardId, value(input.productSkuId), now()]
    );
    if (!result.rowCount) throw notFound("COMMERCE_LISTING_NOT_FOUND", "Commerce listing was not found");
    return mapListingRow(result.rows[0]);
  }

  async function createMainImageDeployment(input) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const listing = await client.query("SELECT id FROM commerce_listings WHERE id=$1 FOR UPDATE", [input.listingId]);
      if (!listing.rowCount) throw notFound("COMMERCE_LISTING_NOT_FOUND", "Commerce listing was not found");
      const latest = await client.query(
        `SELECT effective_from FROM main_image_deployments
         WHERE listing_id=$1 ORDER BY effective_from DESC LIMIT 1`,
        [input.listingId]
      );
      if (latest.rowCount && new Date(input.effectiveFrom) <= latest.rows[0].effective_from) {
        throw conflict("MAIN_IMAGE_DEPLOYMENT_OVERLAP", "Main image effective time overlaps deployment history");
      }
      await client.query(
        "UPDATE main_image_deployments SET effective_to=$2 WHERE listing_id=$1 AND effective_to IS NULL",
        [input.listingId, input.effectiveFrom]
      );
      const inserted = await client.query(
        `INSERT INTO main_image_deployments (
           id, listing_id, source_type, generated_version_id, product_image_id,
           effective_from, effective_to, confirmed_live, operator_note, created_by, created_at
         ) VALUES ($1,$2,$3,$4,$5,$6,NULL,$7,$8,$9,$10) RETURNING *`,
        [
          input.id || idGenerator(), input.listingId, input.sourceType,
          value(input.generatedVersionId), value(input.productImageId), input.effectiveFrom,
          input.confirmedLive === true, value(input.operatorNote), input.createdBy, now()
        ]
      );
      await client.query("COMMIT");
      return inserted.rows[0];
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async function getDashboard({ listingId, from, to }) {
    const listing = await getListing(listingId);
    const [daily, prices, deployments] = await Promise.all([
      pool.query(
        `SELECT * FROM listing_daily_snapshots
         WHERE listing_id=$1 AND source_date BETWEEN $2 AND $3 ORDER BY source_date`,
        [listingId, from, to]
      ),
      pool.query(
        "SELECT * FROM listing_supply_prices WHERE listing_id=$1 ORDER BY effective_from",
        [listingId]
      ),
      pool.query(
        "SELECT * FROM main_image_deployments WHERE listing_id=$1 ORDER BY effective_from",
        [listingId]
      )
    ]);
    return {
      listing,
      daily: daily.rows.map((row) => ({
        sourceDate: row.source_date,
        siteCode: row.site_code,
        unitSales: row.unit_sales,
        orderCount: row.order_count,
        salesAmount: row.sales_amount,
        currency: row.currency,
        syncRunId: row.sync_run_id
      })),
      supplyPrices: prices.rows.map((row) => ({
        id: row.id,
        price: row.price,
        currency: row.currency,
        effectiveFrom: row.effective_from,
        effectiveTo: row.effective_to,
        syncRunId: row.sync_run_id
      })),
      deployments: deployments.rows.map((row) => ({
        id: row.id,
        sourceType: row.source_type,
        generatedVersionId: row.generated_version_id,
        productImageId: row.product_image_id,
        effectiveFrom: iso(row.effective_from),
        effectiveTo: iso(row.effective_to),
        confirmedLive: row.confirmed_live,
        operatorNote: row.operator_note,
        createdBy: row.created_by
      }))
    };
  }

  async function listSyncRuns({ limit = 50 } = {}) {
    const runs = await pool.query(
      "SELECT * FROM commerce_sync_runs ORDER BY created_at DESC, id DESC LIMIT $1",
      [Math.max(1, Math.min(200, Number(limit) || 50))]
    );
    const output = [];
    for (const row of runs.rows) {
      const errors = await pool.query(
        "SELECT * FROM commerce_sync_run_errors WHERE sync_run_id=$1 ORDER BY occurred_at, id",
        [row.id]
      );
      output.push(mapSyncRun(row, errors.rows.map((error) => ({
        id: error.id,
        storeId: error.store_id,
        listingId: error.listing_id,
        errorClass: error.error_class,
        errorCode: error.error_code,
        safeSummary: error.safe_summary,
        retryable: error.retryable,
        attempt: error.attempt,
        occurredAt: iso(error.occurred_at)
      }))));
    }
    return output;
  }

  return {
    appendSyncError,
    createMainImageDeployment,
    createSyncRun,
    finishSyncRun,
    getDashboard,
    getListing,
    listListings,
    listStores,
    listSyncRuns,
    mapListing,
    upsertDailySnapshots,
    upsertListings,
    upsertStores,
    upsertSupplyPrices
  };
}

module.exports = {
  createCommerceRepository
};
