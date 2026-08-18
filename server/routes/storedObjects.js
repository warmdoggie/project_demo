const express = require("express");
const { pipeline } = require("stream/promises");
const { requireAuthAlways } = require("../middleware/auth");
const storedImageService = require("../services/storedImageService");
const { createHttpError } = require("../utils/errors");

function privateObjectUnavailable() {
  return createHttpError(503, "PRIVATE_OBJECT_UNAVAILABLE", "Private object is temporarily unavailable");
}

function createStoredObjectRouter(options = {}) {
  const router = express.Router();
  const resolveStoredRecord = options.resolveStoredRecord || storedImageService.resolveStoredRecord;
  const createSignedReadUrl = options.objectStorage
    ? ({ objectKey, expiresSeconds }) => options.objectStorage.createSignedReadUrl({
      key: objectKey,
      expiresSeconds
    })
    : options.createSignedReadUrl || storedImageService.createSignedReadUrl;
  const getObjectStream = options.objectStorage?.getObjectStream
    ? ({ objectKey }) => options.objectStorage.getObjectStream({ key: objectKey })
    : options.getObjectStream || storedImageService.getObjectStream;

  async function streamLocalObject(record, res, next) {
    let object;
    try {
      object = await getObjectStream(record);
    } catch (_) {
      next(privateObjectUnavailable());
      return;
    }

    res.set("Cache-Control", "private, no-store");
    if (object.contentType) res.set("Content-Type", object.contentType);
    if (Number.isFinite(Number(object.size)) && Number(object.size) >= 0) {
      res.set("Content-Length", String(object.size));
    }
    if (object.etag) {
      const etag = String(object.etag);
      res.set("ETag", etag.startsWith('"') || etag.startsWith('W/"') ? etag : `"${etag}"`);
    }

    try {
      await pipeline(object.body, res);
    } catch (_) {
      if (!res.headersSent) next(privateObjectUnavailable());
      else res.destroy();
    }
  }

  async function redirectStoredObject(kind, req, res, next) {
    let record;
    try {
      record = await resolveStoredRecord({ kind, id: req.params.id, actor: req.currentUser });
    } catch (error) {
      const expectedError = (error.status === 404 && error.code === "NOT_FOUND")
        || (error.status === 409 && ["OBJECT_NOT_MIGRATED", "OWNERSHIP_INCONSISTENT"].includes(error.code));
      next(expectedError ? error : privateObjectUnavailable());
      return;
    }

    if (record.storageType === "local") {
      await streamLocalObject(record, res, next);
      return;
    }

    try {
      const location = await createSignedReadUrl({ ...record, expiresSeconds: 300 });
      res.set("Cache-Control", "private, no-store");
      res.redirect(302, location);
    } catch (_) {
      next(privateObjectUnavailable());
    }
  }

  router.use(requireAuthAlways);
  router.get("/assets/:id", (req, res, next) => redirectStoredObject("assets", req, res, next));
  router.get("/reference-assets/:id", (req, res, next) => redirectStoredObject("reference-assets", req, res, next));
  router.get("/product-images/:id", (req, res, next) => redirectStoredObject("product-images", req, res, next));

  return router;
}

module.exports = createStoredObjectRouter();
module.exports.createStoredObjectRouter = createStoredObjectRouter;
