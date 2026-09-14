const crypto = require("node:crypto");

function value(value) {
  return value === undefined ? null : value;
}

function iso(value) {
  return value instanceof Date ? value.toISOString() : value ?? null;
}

function dateOnly(value) {
  if (!value) return null;
  if (typeof value === "string") return value.slice(0, 10);
  if (value instanceof Date) {
    const part = (number) => String(number).padStart(2, "0");
    return `${value.getFullYear()}-${part(value.getMonth() + 1)}-${part(value.getDate())}`;
  }
  return String(value).slice(0, 10);
}

function optionalNumber(value) {
  return value === null || value === undefined ? null : Number(value);
}

function hash(record) {
  return crypto.createHash("sha256").update(JSON.stringify(record)).digest("hex");
}

function ratio(numerator, denominator) {
  if (numerator === null || denominator === null || denominator === 0) return null;
  return numerator / denominator;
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
    platformSpu: row.platform_spu,
    title: row.title,
    sourceImageUrl: row.source_image_url,
    status: row.status,
    productCardId: row.product_card_id,
    productSkuId: row.product_sku_id,
    sourceUpdatedAt: iso(row.source_updated_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    variants: row.variants || []
  };
}

function mapVariantRow(row) {
  return {
    id: row.id,
    listingId: row.listing_id,
    sourceProductId: row.source_product_id,
    platformSkcId: row.platform_skc_id,
    platformSkc: row.platform_skc,
    merchantSku: row.merchant_sku,
    sellerSku: row.seller_sku,
    title: row.title,
    sourceImageUrl: row.source_image_url,
    status: row.status,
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

function mapTrafficRefreshRequest(row) {
  if (!row) return null;
  return {
    id: row.id,
    status: row.status,
    requestedBy: row.requested_by,
    requestedAt: iso(row.requested_at),
    platformSpus: Array.isArray(row.platform_spus) ? row.platform_spus : [],
    requestedFrom: dateOnly(row.requested_from),
    requestedTo: dateOnly(row.requested_to),
    collectorId: row.collector_id,
    claimedBy: row.claimed_by,
    claimedAt: iso(row.claimed_at),
    claimExpiresAt: iso(row.claim_expires_at),
    importBatchId: row.import_batch_id,
    errorCode: row.error_code,
    completedAt: iso(row.completed_at)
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
          AND l.platform_spu = $2`,
      [record.providerStoreId, record.platformSpu]
    );
    if (!result.rowCount) throw notFound("COMMERCE_LISTING_NOT_FOUND", "Commerce listing was not found");
    return result.rows[0];
  }

  async function ensureTrafficIdentity(record, client) {
    const timestamp = now();
    const store = await client.query(
      `INSERT INTO commerce_stores (
         id, provider, provider_store_id, platform, name, region, timezone,
         fulfillment_mode, status, source_updated_at, created_at, updated_at
       ) VALUES ($1,'lingxing',$2,'temu',$3,$4,NULL,'unknown','active',NULL,$5,$5)
       ON CONFLICT (provider, provider_store_id) DO UPDATE SET
         name=CASE WHEN commerce_stores.name=commerce_stores.provider_store_id AND EXCLUDED.name<>EXCLUDED.provider_store_id
                   THEN EXCLUDED.name ELSE commerce_stores.name END,
         updated_at=EXCLUDED.updated_at
       RETURNING id`,
      [idGenerator(), record.providerStoreId, record.providerStoreName || record.providerStoreId, record.siteCode, timestamp]
    );
    await client.query(
      `INSERT INTO commerce_listings (
         id, store_id, platform_spu, title, source_image_url, status,
         source_updated_at, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,NULL,'active',NULL,$5,$5)
       ON CONFLICT (store_id, platform_spu) DO UPDATE SET
         title=CASE WHEN commerce_listings.title=commerce_listings.platform_spu AND EXCLUDED.title<>EXCLUDED.platform_spu
                    THEN EXCLUDED.title ELSE commerce_listings.title END,
         updated_at=EXCLUDED.updated_at`,
      [idGenerator(), store.rows[0].id, record.platformSpu, record.productTitle || record.platformSpu, timestamp]
    );
  }

  async function createTrafficRefreshRequest({ requestedBy, platformSpus = [], requestedFrom = null, requestedTo = null }) {
    const timestamp = now();
    const result = await pool.query(
       `INSERT INTO commerce_traffic_refresh_requests (
          id, status, active_key, requested_by, requested_at,
          platform_spus, requested_from, requested_to
        ) VALUES ($1,'queued','traffic-refresh',$2,$3,$4::jsonb,$5,$6)
       ON CONFLICT (active_key) DO UPDATE SET active_key=EXCLUDED.active_key
       RETURNING *`,
      [idGenerator(), requestedBy, timestamp, JSON.stringify(platformSpus), requestedFrom, requestedTo]
    );
    return mapTrafficRefreshRequest(result.rows[0]);
  }

  async function claimTrafficRefreshRequest({ collectorId, claimedBy, leaseMilliseconds }) {
    const timestamp = now();
    const expiresAt = new Date(timestamp.getTime() + leaseMilliseconds);
    const result = await pool.query(
      `WITH candidate AS (
         SELECT id FROM commerce_traffic_refresh_requests
          WHERE status='queued' OR (status='claimed' AND claim_expires_at <= $1)
          ORDER BY requested_at, id
          FOR UPDATE SKIP LOCKED LIMIT 1
       )
       UPDATE commerce_traffic_refresh_requests r SET
         status='claimed', collector_id=$2, claimed_by=$3,
         claimed_at=$1, claim_expires_at=$4
       FROM candidate WHERE r.id=candidate.id RETURNING r.*`,
      [timestamp, collectorId, claimedBy, expiresAt]
    );
    return mapTrafficRefreshRequest(result.rows[0]);
  }

  async function completeTrafficRefreshRequest({ requestId, collectorId, claimedBy, importBatchId }) {
    const timestamp = now();
    const result = await pool.query(
      `UPDATE commerce_traffic_refresh_requests SET
         status='succeeded', active_key=NULL, import_batch_id=$4,
         claim_expires_at=NULL, completed_at=$5
       WHERE id=$1 AND status='claimed' AND collector_id=$2 AND claimed_by=$3
         AND claim_expires_at > $5
       RETURNING *`,
      [requestId, collectorId, claimedBy, importBatchId, timestamp]
    );
    if (!result.rowCount) throw conflict("TRAFFIC_REFRESH_CLAIM_INVALID", "Traffic refresh request is not claimed by this collector");
    return mapTrafficRefreshRequest(result.rows[0]);
  }

  async function failTrafficRefreshRequest({ requestId, collectorId, claimedBy, errorCode }) {
    const result = await pool.query(
      `UPDATE commerce_traffic_refresh_requests SET
         status='failed', active_key=NULL, error_code=$4,
         claim_expires_at=NULL, completed_at=$5
       WHERE id=$1 AND status='claimed' AND collector_id=$2 AND claimed_by=$3
         AND claim_expires_at > $5
       RETURNING *`,
      [requestId, collectorId, claimedBy, errorCode, now()]
    );
    if (!result.rowCount) throw conflict("TRAFFIC_REFRESH_CLAIM_INVALID", "Traffic refresh request is not claimed by this collector");
    return mapTrafficRefreshRequest(result.rows[0]);
  }

  async function renewTrafficRefreshRequestClaim({ requestId, collectorId, claimedBy, leaseMilliseconds }) {
    const timestamp = now();
    const expiresAt = new Date(timestamp.getTime() + leaseMilliseconds);
    const result = await pool.query(
      `UPDATE commerce_traffic_refresh_requests SET claim_expires_at=$4
       WHERE id=$1 AND status='claimed' AND collector_id=$2 AND claimed_by=$3
         AND claim_expires_at > $5
       RETURNING *`,
      [requestId, collectorId, claimedBy, expiresAt, timestamp]
    );
    if (!result.rowCount) throw conflict("TRAFFIC_REFRESH_CLAIM_INVALID", "Traffic refresh request is not claimed by this collector");
    return mapTrafficRefreshRequest(result.rows[0]);
  }

  async function latestTrafficRefreshRequest() {
    const result = await pool.query(
      "SELECT * FROM commerce_traffic_refresh_requests ORDER BY requested_at DESC, id DESC LIMIT 1"
    );
    return mapTrafficRefreshRequest(result.rows[0]);
  }

  async function getTrafficRefreshRequest(id) {
    const result = await pool.query(
      "SELECT * FROM commerce_traffic_refresh_requests WHERE id=$1",
      [id]
    );
    if (!result.rowCount) throw notFound("TRAFFIC_REFRESH_REQUEST_NOT_FOUND", "Traffic refresh request was not found");
    return mapTrafficRefreshRequest(result.rows[0]);
  }

  async function findVariantIdentity(record, client = pool) {
    const result = await client.query(
      `SELECT v.*, l.platform_spu, s.provider_store_id
         FROM commerce_listing_variants v
         JOIN commerce_listings l ON l.id = v.listing_id
         JOIN commerce_stores s ON s.id = l.store_id
        WHERE s.provider = 'lingxing' AND s.provider_store_id = $1
          AND v.source_product_id = $2`,
      [record.providerStoreId, record.sourceProductId]
    );
    if (!result.rowCount) throw notFound("COMMERCE_VARIANT_NOT_FOUND", "Commerce listing variant was not found");
    return result.rows[0];
  }

  async function variantsForListing(listingId, client = pool) {
    const result = await client.query(
      "SELECT * FROM commerce_listing_variants WHERE listing_id=$1 ORDER BY source_product_id, id",
      [listingId]
    );
    return result.rows.map(mapVariantRow);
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
    const output = new Map();
    for (const listing of listings) {
      const store = await findStore(listing.providerStoreId);
      const timestamp = now();
      const result = await pool.query(
        `INSERT INTO commerce_listings (
           id, store_id, platform_spu, title, source_image_url, status,
           source_updated_at, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8)
         ON CONFLICT (store_id, platform_spu) DO UPDATE SET
           title=EXCLUDED.title, source_image_url=EXCLUDED.source_image_url,
           status=EXCLUDED.status, source_updated_at=EXCLUDED.source_updated_at,
           updated_at=EXCLUDED.updated_at
         RETURNING *`,
        [
          idGenerator(), store.id, listing.platformSpu, listing.title,
          value(listing.sourceImageUrl), listing.status, value(listing.sourceUpdatedAt), timestamp
        ]
      );
      const listingRow = result.rows[0];
      await pool.query(
        `INSERT INTO commerce_listing_variants (
           id, listing_id, source_product_id, platform_skc_id, platform_skc,
           merchant_sku, seller_sku, title, source_image_url, status,
           source_updated_at, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12)
         ON CONFLICT (listing_id, source_product_id) DO UPDATE SET
           platform_skc_id=EXCLUDED.platform_skc_id, platform_skc=EXCLUDED.platform_skc,
           merchant_sku=EXCLUDED.merchant_sku, seller_sku=EXCLUDED.seller_sku,
           title=EXCLUDED.title, source_image_url=EXCLUDED.source_image_url,
           status=EXCLUDED.status, source_updated_at=EXCLUDED.source_updated_at,
           updated_at=EXCLUDED.updated_at`,
        [
          idGenerator(), listingRow.id, listing.sourceProductId, value(listing.platformSkcId),
          value(listing.platformSkc), value(listing.merchantSku), value(listing.sellerSku),
          listing.title, value(listing.sourceImageUrl), listing.status,
          value(listing.sourceUpdatedAt), timestamp
        ]
      );
      output.set(listingRow.id, { ...listingRow, provider_store_id: store.provider_store_id });
    }
    const normalized = [];
    for (const row of output.values()) {
      normalized.push(mapListingRow({ ...row, variants: await variantsForListing(row.id) }));
    }
    return normalized;
  }

  async function upsertSupplyPrices(prices, syncRunId) {
    const output = [];
    for (const price of prices) {
      const variant = await findVariantIdentity(price);
      const timestamp = now();
      const sourceHash = hash(price);
      const result = await pool.query(
        `INSERT INTO listing_supply_prices (
           id, variant_id, price, currency, effective_from, effective_to,
           source_record_hash, sync_run_id, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)
         ON CONFLICT (variant_id, currency, effective_from) DO UPDATE SET
           price=EXCLUDED.price, effective_to=EXCLUDED.effective_to,
           source_record_hash=EXCLUDED.source_record_hash, sync_run_id=EXCLUDED.sync_run_id,
           updated_at=EXCLUDED.updated_at
         RETURNING *`,
        [
          idGenerator(), variant.id, price.price, price.currency, price.effectiveFrom,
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

  async function importTrafficBatchWithClient(input, client) {
    const batchId = input.id || idGenerator();
    const timestamp = now();
    let importedCount = 0;
    let unchangedCount = 0;
    await client.query(
        `INSERT INTO commerce_traffic_import_batches (
           id, source_page_url, captured_at, imported_by, row_count,
           imported_count, unchanged_count, created_at
         ) VALUES ($1,$2,$3,$4,$5,0,0,$6)`,
        [batchId, input.sourcePageUrl, input.capturedAt, input.actorId, input.rows.length, timestamp]
    );
    for (const snapshot of input.rows) {
        await ensureTrafficIdentity(snapshot, client);
        const listing = await findListingIdentity(snapshot, client);
        const sourceHash = hash(snapshot);
        const existing = await client.query(
          `SELECT source_record_hash FROM listing_traffic_daily_snapshots
           WHERE store_id=$1 AND listing_id=$2 AND source_date=$3 AND site_code=$4`,
          [listing.store_id, listing.id, snapshot.sourceDate, snapshot.siteCode]
        );
        if (existing.rowCount && existing.rows[0].source_record_hash === sourceHash) {
          unchangedCount += 1;
          continue;
        }
        await client.query(
          `INSERT INTO listing_traffic_daily_snapshots (
             id, store_id, listing_id, source_date, site_code, impressions, clicks,
             visitors, page_views, add_to_cart_users, favorite_users, paid_orders,
             paid_units, all_paid_buyers, detail_paid_buyers, activity_price,
             declared_price, supply_price, price_currency, source_record_hash,
             captured_at, import_batch_id, created_at, updated_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$23)
           ON CONFLICT (store_id, listing_id, source_date, site_code) DO UPDATE SET
             impressions=EXCLUDED.impressions, clicks=EXCLUDED.clicks,
             visitors=EXCLUDED.visitors, page_views=EXCLUDED.page_views,
             add_to_cart_users=EXCLUDED.add_to_cart_users,
             favorite_users=EXCLUDED.favorite_users, paid_orders=EXCLUDED.paid_orders,
             paid_units=EXCLUDED.paid_units, all_paid_buyers=EXCLUDED.all_paid_buyers,
             detail_paid_buyers=EXCLUDED.detail_paid_buyers,
             activity_price=COALESCE(EXCLUDED.activity_price, listing_traffic_daily_snapshots.activity_price),
             declared_price=COALESCE(EXCLUDED.declared_price, listing_traffic_daily_snapshots.declared_price),
             supply_price=COALESCE(EXCLUDED.supply_price, listing_traffic_daily_snapshots.supply_price),
             price_currency=COALESCE(NULLIF(EXCLUDED.price_currency, ''), listing_traffic_daily_snapshots.price_currency),
             source_record_hash=EXCLUDED.source_record_hash,
             captured_at=EXCLUDED.captured_at, import_batch_id=EXCLUDED.import_batch_id,
             updated_at=EXCLUDED.updated_at`,
          [
            idGenerator(), listing.store_id, listing.id, snapshot.sourceDate, snapshot.siteCode,
            value(snapshot.impressions), value(snapshot.clicks), value(snapshot.visitors),
            value(snapshot.pageViews), value(snapshot.addToCartUsers), value(snapshot.favoriteUsers),
            value(snapshot.paidOrders), value(snapshot.paidUnits), value(snapshot.allPaidBuyers),
            value(snapshot.detailPaidBuyers), value(snapshot.activityPrice), value(snapshot.declaredPrice),
            value(snapshot.supplyPrice), value(snapshot.priceCurrency), sourceHash,
            input.capturedAt, batchId, timestamp
          ]
        );
        importedCount += 1;
    }
    await client.query(
        `UPDATE commerce_traffic_import_batches
         SET imported_count=$2, unchanged_count=$3 WHERE id=$1`,
        [batchId, importedCount, unchangedCount]
    );
    return {
      id: batchId,
      rowCount: input.rows.length,
      importedCount,
      unchangedCount,
      capturedAt: input.capturedAt
    };
  }

  async function importTrafficBatch(input) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const batch = await importTrafficBatchWithClient(input, client);
      await client.query("COMMIT");
      return batch;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async function importTrafficBatchForRefresh({ requestId, collectorId, claimedBy, input }) {
    const client = await pool.connect();
    const timestamp = now();
    try {
      await client.query("BEGIN");
      const locked = await client.query(
        `SELECT * FROM commerce_traffic_refresh_requests
         WHERE id=$1 AND status='claimed' AND collector_id=$2 AND claimed_by=$3
           AND claim_expires_at > $4
         FOR UPDATE`,
        [requestId, collectorId, claimedBy, timestamp]
      );
      if (!locked.rowCount) {
        throw conflict("TRAFFIC_REFRESH_CLAIM_INVALID", "Traffic refresh request is not actively claimed by this collector");
      }
      const batch = await importTrafficBatchWithClient(input, client);
      const completed = await client.query(
        `UPDATE commerce_traffic_refresh_requests SET
           status='succeeded', active_key=NULL, import_batch_id=$2,
           claim_expires_at=NULL, completed_at=$3
         WHERE id=$1 RETURNING *`,
        [requestId, batch.id, timestamp]
      );
      await client.query("COMMIT");
      return { request: mapTrafficRefreshRequest(completed.rows[0]), batch };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async function listStores() {
    const result = await pool.query("SELECT * FROM commerce_stores ORDER BY name, id");
    return result.rows.map(mapStore);
  }

  async function listUserSpus(userId) {
    const owner = String(userId || "");
    const result = await pool.query(
      `SELECT DISTINCT ON (platform_spu) platform_spu, user_id, visibility
         FROM commerce_user_spus
        WHERE user_id=$1 OR visibility='shared'
        ORDER BY platform_spu, (user_id=$1) DESC, created_at`,
      [owner]
    );
    return result.rows.map((row) => ({
      platformSpu: row.platform_spu,
      visibility: row.visibility === "private" ? "private" : "shared",
      isMine: row.user_id === owner
    }));
  }

  async function saveUserSpus(userId, spus = [], { visibility = "shared" } = {}) {
    const normalized = [...new Set(spus.map((spu) => String(spu || "").trim()).filter(Boolean))];
    if (!normalized.length) return [];
    await pool.query(
      `INSERT INTO commerce_user_spus (user_id, platform_spu, visibility)
       SELECT $1, UNNEST($2::text[]), $3
       ON CONFLICT (user_id, platform_spu) DO UPDATE SET visibility=EXCLUDED.visibility`,
      [String(userId || ""), normalized, visibility === "private" ? "private" : "shared"]
    );
    return listUserSpus(userId);
  }

  async function deleteUserSpu(userId, platformSpu) {
    await pool.query("DELETE FROM commerce_user_spus WHERE user_id=$1 AND platform_spu=$2", [String(userId || ""), String(platformSpu || "").trim()]);
    return { platformSpu: String(platformSpu || "").trim() };
  }

  async function listListings({ storeId } = {}) {
    const result = await pool.query(
      `SELECT l.*, s.provider_store_id FROM commerce_listings l
       JOIN commerce_stores s ON s.id=l.store_id
       WHERE ($1::text IS NULL OR l.store_id=$1)
       ORDER BY l.title, l.id`,
      [value(storeId)]
    );
    const output = [];
    for (const row of result.rows) {
      output.push(mapListingRow({ ...row, variants: await variantsForListing(row.id) }));
    }
    return output;
  }

  async function getListing(id, client = pool) {
    const result = await client.query(
      `SELECT l.*, s.provider_store_id FROM commerce_listings l
       JOIN commerce_stores s ON s.id=l.store_id WHERE l.id=$1`,
      [id]
    );
    if (!result.rowCount) throw notFound("COMMERCE_LISTING_NOT_FOUND", "Commerce listing was not found");
    return mapListingRow({ ...result.rows[0], variants: await variantsForListing(id, client) });
  }

  async function mapListing(input) {
    const result = await pool.query(
      `UPDATE commerce_listings SET product_card_id=$2, product_sku_id=$3, updated_at=$4
       WHERE id=$1 RETURNING *`,
      [input.listingId, input.productCardId, value(input.productSkuId), now()]
    );
    if (!result.rowCount) throw notFound("COMMERCE_LISTING_NOT_FOUND", "Commerce listing was not found");
    return getListing(result.rows[0].id);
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
    const [daily, traffic, prices, deployments] = await Promise.all([
      pool.query(
        `SELECT * FROM listing_daily_snapshots
         WHERE listing_id=$1 AND source_date BETWEEN $2 AND $3 ORDER BY source_date`,
        [listingId, from, to]
      ),
      pool.query(
        `SELECT * FROM listing_traffic_daily_snapshots
         WHERE listing_id=$1 AND source_date BETWEEN $2 AND $3
         ORDER BY source_date, site_code`,
        [listingId, from, to]
      ),
      pool.query(
        `SELECT p.*, v.source_product_id, v.merchant_sku, v.seller_sku
           FROM listing_supply_prices p
           JOIN commerce_listing_variants v ON v.id=p.variant_id
          WHERE v.listing_id=$1 ORDER BY p.effective_from, v.source_product_id`,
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
        sourceDate: dateOnly(row.source_date),
        siteCode: row.site_code,
        unitSales: row.unit_sales,
        orderCount: row.order_count,
        salesAmount: row.sales_amount,
        currency: row.currency,
        syncRunId: row.sync_run_id
      })),
      traffic: traffic.rows.map((row) => ({
        sourceDate: dateOnly(row.source_date),
        siteCode: row.site_code,
        impressions: row.impressions,
        clicks: row.clicks,
        visitors: row.visitors,
        pageViews: row.page_views,
        addToCartUsers: row.add_to_cart_users,
        favoriteUsers: row.favorite_users,
        paidOrders: row.paid_orders,
        paidUnits: row.paid_units,
        allPaidBuyers: row.all_paid_buyers,
        detailPaidBuyers: row.detail_paid_buyers,
        activityPrice: row.activity_price,
        declaredPrice: row.declared_price,
        supplyPrice: row.supply_price,
        priceCurrency: row.price_currency,
        clickThroughRate: ratio(row.clicks, row.impressions),
        addToCartRate: ratio(row.add_to_cart_users, row.visitors),
        visitorConversionRate: ratio(row.all_paid_buyers, row.visitors),
        detailConversionRate: ratio(row.detail_paid_buyers, row.visitors),
        clickOrderConversionRate: ratio(row.paid_orders, row.clicks),
        exposureOrderConversionRate: ratio(row.paid_orders, row.impressions),
        capturedAt: iso(row.captured_at),
        importBatchId: row.import_batch_id
      })),
      supplyPrices: prices.rows.map((row) => ({
        id: row.id,
        sourceProductId: row.source_product_id,
        merchantSku: row.merchant_sku,
        sellerSku: row.seller_sku,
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

  async function listProductPerformance({ from, to }) {
    const result = await pool.query(
      `WITH product_sites AS (
         SELECT listing_id, site_code FROM listing_traffic_daily_snapshots
          WHERE source_date BETWEEN $1 AND $2
         UNION
         SELECT listing_id, site_code FROM listing_daily_snapshots
          WHERE source_date BETWEEN $1 AND $2
       )
       SELECT l.id AS listing_id, l.platform_spu, l.title, l.source_image_url,
              s.id AS store_id, s.name AS store_name, s.region,
              ps.site_code,
              sales.unit_sales, sales.order_count, sales.sales_amount, sales.currency,
              traffic.impressions, traffic.clicks, traffic.visitors,
              traffic.add_to_cart_users, traffic.all_paid_buyers,
              traffic.last_captured_at
         FROM product_sites ps
         JOIN commerce_listings l ON l.id=ps.listing_id
         JOIN commerce_stores s ON s.id=l.store_id
         LEFT JOIN LATERAL (
           SELECT SUM(unit_sales) AS unit_sales, SUM(order_count) AS order_count,
                  SUM(sales_amount) AS sales_amount, MAX(currency) AS currency
             FROM listing_daily_snapshots d
            WHERE d.listing_id=ps.listing_id AND d.site_code=ps.site_code
              AND d.source_date BETWEEN $1 AND $2
         ) sales ON TRUE
         LEFT JOIN LATERAL (
           SELECT SUM(impressions) AS impressions, SUM(clicks) AS clicks,
                  SUM(visitors) AS visitors, SUM(add_to_cart_users) AS add_to_cart_users,
                  SUM(all_paid_buyers) AS all_paid_buyers, MAX(captured_at) AS last_captured_at
             FROM listing_traffic_daily_snapshots t
            WHERE t.listing_id=ps.listing_id AND t.site_code=ps.site_code
              AND t.source_date BETWEEN $1 AND $2
         ) traffic ON TRUE
        ORDER BY l.platform_spu, s.name, ps.site_code`,
      [from, to]
    );
    return result.rows.map((row) => ({
      listingId: row.listing_id,
      platformSpu: row.platform_spu,
      title: row.title,
      sourceImageUrl: row.source_image_url,
      storeId: row.store_id,
      storeName: row.store_name,
      region: row.region,
      siteCode: row.site_code,
      unitSales: optionalNumber(row.unit_sales),
      orderCount: optionalNumber(row.order_count),
      salesAmount: optionalNumber(row.sales_amount),
      currency: row.currency,
      impressions: optionalNumber(row.impressions),
      clicks: optionalNumber(row.clicks),
      visitors: optionalNumber(row.visitors),
      addToCartUsers: optionalNumber(row.add_to_cart_users),
      allPaidBuyers: optionalNumber(row.all_paid_buyers),
      lastCapturedAt: iso(row.last_captured_at)
    }));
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
    claimTrafficRefreshRequest,
    completeTrafficRefreshRequest,
    createTrafficRefreshRequest,
    createMainImageDeployment,
    createSyncRun,
    finishSyncRun,
    getDashboard,
    getListing,
    getTrafficRefreshRequest,
    importTrafficBatch,
    importTrafficBatchForRefresh,
    failTrafficRefreshRequest,
    listListings,
    listUserSpus,
    listProductPerformance,
    listStores,
    saveUserSpus,
    deleteUserSpu,
    listSyncRuns,
    latestTrafficRefreshRequest,
    renewTrafficRefreshRequestClaim,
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
