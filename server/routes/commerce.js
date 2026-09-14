const express = require("express");
const crypto = require("node:crypto");
const { requireAuth, requireRole } = require("../middleware/auth");
const { createHttpError } = require("../utils/errors");
const { sendSuccess } = require("../utils/response");

const SENSITIVE_KEY = /secret|token|authorization|cookie|requestedBy|claimedBy|collectorId/i;
const SPU_VISIBILITIES = new Set(["private", "shared"]);

function publicData(value) {
  if (Array.isArray(value)) return value.map(publicData);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !SENSITIVE_KEY.test(key))
    .map(([key, item]) => [key, publicData(item)]));
}

function requiredText(value, field) {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) throw createHttpError(400, "VALIDATION_ERROR", `${field} is required`);
  return normalized;
}

function safeCommerceError(error) {
  if (!String(error?.code || "").startsWith("LINGXING_")) return error;
  const status = error.code === "LINGXING_RATE_LIMITED" ? 429 : 502;
  return createHttpError(status, error.code, error.safeSummary || "Lingxing request failed", {
    code: error.code,
    safeSummary: error.safeSummary || "Lingxing request failed",
    retryable: error.retryable === true,
    requestId: error.requestId || null
  });
}

function sameSecret(left, right) {
  const leftHash = crypto.createHash("sha256").update(String(left || "")).digest();
  const rightHash = crypto.createHash("sha256").update(String(right || "")).digest();
  return crypto.timingSafeEqual(leftHash, rightHash);
}

function createCommerceRouter({
  env = process.env,
  providerState,
  repository,
  syncService,
  catalogService,
  deploymentService,
  trafficImportService,
  trafficRefreshService
}) {
  const router = express.Router();
  const writers = requireRole(["admin", "operator"]);
  const administrators = requireRole(["admin"]);
  const registeredCollector = (req, res, next) => {
    const expected = String(env.COMMERCE_TRAFFIC_COLLECTOR_TOKEN || "").trim();
    if (!expected) {
      next(createHttpError(409, "TRAFFIC_COLLECTOR_NOT_CONFIGURED", "Fixed traffic collector is not configured"));
      return;
    }
    if (!sameSecret(req.get("X-Frame-Collector-Token"), expected)) {
      next(createHttpError(403, "TRAFFIC_COLLECTOR_FORBIDDEN", "Fixed traffic collector authorization failed"));
      return;
    }
    next();
  };

  router.get("/status", requireAuth, (req, res) => {
    sendSuccess(res, publicData({
      mode: providerState?.mode || "disabled",
      isTestData: providerState?.isTestData === true,
      scheduleEnabled: String(env.COMMERCE_SYNC_SCHEDULE_ENABLED || "").toLowerCase() === "true",
      capabilities: {
        stores: { available: Boolean(repository) },
        temuCatalog: { available: Boolean(syncService) },
        salesMetrics: { available: Boolean(syncService) },
        trafficMetrics: {
          available: Boolean(trafficImportService),
          mode: trafficImportService ? "local_collector" : null,
          reason: trafficImportService
            ? null
            : "Lingxing public OpenAPI does not expose Temu product traffic metrics"
        },
        competitorMetrics: {
          available: false,
          reason: "No authorized public data source is configured"
        }
      }
    }));
  });

  router.get("/stores", requireAuth, async (req, res, next) => {
    try {
      sendSuccess(res, publicData({ stores: await repository.listStores() }));
    } catch (error) {
      next(safeCommerceError(error));
    }
  });

  router.get("/listings", requireAuth, async (req, res, next) => {
    try {
      sendSuccess(res, publicData({ listings: await repository.listListings({ storeId: req.query.storeId }) }));
    } catch (error) {
      next(safeCommerceError(error));
    }
  });

  router.get("/my-spus", requireAuth, async (req, res, next) => {
    try {
      sendSuccess(res, publicData({ spus: await repository.listUserSpus(req.currentUser.id) }));
    } catch (error) { next(safeCommerceError(error)); }
  });

  router.post("/my-spus", requireAuth, async (req, res, next) => {
    try {
      const spus = [...new Set((Array.isArray(req.body?.platformSpus) ? req.body.platformSpus : [])
        .map((spu) => String(spu || "").trim()).filter(Boolean))];
      if (!spus.length || spus.length > 20) throw createHttpError(400, "VALIDATION_ERROR", "platformSpus must contain between 1 and 20 items");
      const requested = req.body?.visibility;
      const visibility = requested === undefined || requested === null || requested === ""
        ? "shared"
        : String(requested);
      if (!SPU_VISIBILITIES.has(visibility)) throw createHttpError(400, "VALIDATION_ERROR", "visibility must be either private or shared");
      sendSuccess(res, publicData({ spus: await repository.saveUserSpus(req.currentUser.id, spus, { visibility }) }), 201);
    } catch (error) { next(safeCommerceError(error)); }
  });

  router.delete("/my-spus/:spu", requireAuth, async (req, res, next) => {
    try {
      sendSuccess(res, publicData({ spu: await repository.deleteUserSpu(req.currentUser.id, requiredText(req.params.spu, "spu")) }));
    } catch (error) { next(safeCommerceError(error)); }
  });

  router.get("/product-performance", requireAuth, async (req, res, next) => {
    try {
      const rows = await repository.listProductPerformance({
        from: requiredText(req.query.from, "from"),
        to: requiredText(req.query.to, "to")
      });
      sendSuccess(res, publicData({ rows }));
    } catch (error) {
      next(safeCommerceError(error));
    }
  });

  router.patch("/listings/:id/mapping", writers, async (req, res, next) => {
    try {
      const listing = await catalogService.mapListing({
        listingId: requiredText(req.params.id, "listingId"),
        productCardId: requiredText(req.body?.productCardId, "productCardId"),
        productSkuId: req.body?.productSkuId || null,
        actor: req.currentUser
      });
      sendSuccess(res, publicData({ listing }));
    } catch (error) {
      next(safeCommerceError(error));
    }
  });

  router.post("/sync-runs", administrators, async (req, res, next) => {
    try {
      if (!syncService) throw createHttpError(409, "COMMERCE_SYNC_DISABLED", "Commerce synchronization is disabled");
      const scope = requiredText(req.body?.scope, "scope");
      const common = {
        actorId: req.currentUser.id,
        triggerType: "manual"
      };
      let result;
      if (scope === "catalog") result = await syncService.syncCatalog(common);
      else if (scope === "sales") {
        result = await syncService.syncSales({
          ...common,
          from: requiredText(req.body?.from, "from"),
          to: requiredText(req.body?.to, "to")
        });
      } else if (scope === "all") {
        result = await syncService.syncAll({
          ...common,
          from: req.body?.from,
          to: req.body?.to
        });
      } else {
        throw createHttpError(400, "VALIDATION_ERROR", "scope must be catalog, sales, or all");
      }
      sendSuccess(res, publicData({ syncRun: result }), 202);
    } catch (error) {
      next(safeCommerceError(error));
    }
  });

  router.get("/sync-runs", requireAuth, async (req, res, next) => {
    try {
      sendSuccess(res, publicData({ syncRuns: await repository.listSyncRuns({ limit: req.query.limit }) }));
    } catch (error) {
      next(safeCommerceError(error));
    }
  });

  router.post("/traffic-import/batches", writers, async (req, res, next) => {
    try {
      if (!trafficImportService) {
        throw createHttpError(409, "TRAFFIC_IMPORT_DISABLED", "Traffic import is disabled");
      }
      const batch = await trafficImportService.importBatch({
        input: req.body,
        actorId: req.currentUser.id
      });
      sendSuccess(res, publicData({ batch }), 201);
    } catch (error) {
      next(safeCommerceError(error));
    }
  });

  router.post("/traffic-refresh-requests", requireAuth, async (req, res, next) => {
    try {
      if (!trafficRefreshService) throw createHttpError(409, "TRAFFIC_REFRESH_DISABLED", "Traffic refresh is disabled");
      const refreshRequest = await trafficRefreshService.request({
        requestedBy: req.currentUser.id,
        platformSpus: req.body?.platformSpus,
        requestedFrom: req.body?.requestedFrom,
        requestedTo: req.body?.requestedTo
      });
      sendSuccess(res, publicData({ refreshRequest }), 202);
    } catch (error) {
      next(safeCommerceError(error));
    }
  });

  router.get("/traffic-refresh-requests/latest", requireAuth, async (req, res, next) => {
    try {
      const refreshRequest = trafficRefreshService ? await trafficRefreshService.latest() : null;
      sendSuccess(res, publicData({ refreshRequest }));
    } catch (error) {
      next(safeCommerceError(error));
    }
  });

  router.get("/traffic-refresh-requests/:id", requireAuth, async (req, res, next) => {
    try {
      if (!trafficRefreshService) throw createHttpError(409, "TRAFFIC_REFRESH_DISABLED", "Traffic refresh is disabled");
      const refreshRequest = await trafficRefreshService.get({
        requestId: requiredText(req.params.id, "requestId")
      });
      sendSuccess(res, publicData({ refreshRequest }));
    } catch (error) {
      next(safeCommerceError(error));
    }
  });

  router.post("/traffic-refresh-requests/claim", writers, registeredCollector, async (req, res, next) => {
    try {
      if (!trafficRefreshService) throw createHttpError(409, "TRAFFIC_REFRESH_DISABLED", "Traffic refresh is disabled");
      const refreshRequest = await trafficRefreshService.claim({
        collectorId: requiredText(req.body?.collectorId, "collectorId"),
        claimedBy: req.currentUser.id
      });
      sendSuccess(res, publicData({ refreshRequest }));
    } catch (error) {
      next(safeCommerceError(error));
    }
  });

  router.post("/traffic-refresh-requests/:id/import", writers, registeredCollector, async (req, res, next) => {
    try {
      if (!trafficRefreshService) throw createHttpError(409, "TRAFFIC_REFRESH_DISABLED", "Traffic refresh is disabled");
      const result = await trafficRefreshService.importClaimed({
        requestId: requiredText(req.params.id, "requestId"),
        collectorId: requiredText(req.body?.collectorId, "collectorId"),
        actorId: req.currentUser.id,
        batch: req.body?.batch
      });
      sendSuccess(res, publicData({ refreshRequest: result.request, batch: result.batch }), 201);
    } catch (error) {
      next(safeCommerceError(error));
    }
  });

  router.post("/traffic-refresh-requests/:id/renew", writers, registeredCollector, async (req, res, next) => {
    try {
      if (!trafficRefreshService) throw createHttpError(409, "TRAFFIC_REFRESH_DISABLED", "Traffic refresh is disabled");
      const refreshRequest = await trafficRefreshService.renew({
        requestId: requiredText(req.params.id, "requestId"),
        collectorId: requiredText(req.body?.collectorId, "collectorId"),
        actorId: req.currentUser.id
      });
      sendSuccess(res, publicData({ refreshRequest }));
    } catch (error) {
      next(safeCommerceError(error));
    }
  });

  router.post("/traffic-refresh-requests/:id/fail", writers, registeredCollector, async (req, res, next) => {
    try {
      if (!trafficRefreshService) throw createHttpError(409, "TRAFFIC_REFRESH_DISABLED", "Traffic refresh is disabled");
      const refreshRequest = await trafficRefreshService.fail({
        requestId: requiredText(req.params.id, "requestId"),
        collectorId: requiredText(req.body?.collectorId, "collectorId"),
        actorId: req.currentUser.id,
        errorCode: requiredText(req.body?.errorCode, "errorCode")
      });
      sendSuccess(res, publicData({ refreshRequest }));
    } catch (error) {
      next(safeCommerceError(error));
    }
  });

  router.post("/listings/:id/main-image-deployments", writers, async (req, res, next) => {
    try {
      if (req.body?.confirmedLive !== true) {
        throw createHttpError(400, "MAIN_IMAGE_NOT_CONFIRMED", "confirmedLive must be true");
      }
      const deployment = await deploymentService.deployMainImage({
        listingId: requiredText(req.params.id, "listingId"),
        sourceType: requiredText(req.body?.sourceType, "sourceType"),
        generatedVersionId: req.body?.generatedVersionId || null,
        productImageId: req.body?.productImageId || null,
        effectiveFrom: requiredText(req.body?.effectiveFrom, "effectiveFrom"),
        confirmedLive: true,
        operatorNote: req.body?.operatorNote || null,
        actor: req.currentUser
      });
      sendSuccess(res, publicData({ deployment }), 201);
    } catch (error) {
      next(safeCommerceError(error));
    }
  });

  router.get("/listings/:id/dashboard", requireAuth, async (req, res, next) => {
    try {
      const dashboard = await deploymentService.getDashboard({
        listingId: requiredText(req.params.id, "listingId"),
        from: requiredText(req.query.from, "from"),
        to: requiredText(req.query.to, "to")
      });
      sendSuccess(res, publicData({ dashboard }));
    } catch (error) {
      next(safeCommerceError(error));
    }
  });

  return router;
}

module.exports = {
  createCommerceRouter,
  publicData,
  safeCommerceError
};
