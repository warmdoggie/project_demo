const express = require("express");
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

  return router;
}

module.exports = createStoredObjectRouter();
module.exports.createStoredObjectRouter = createStoredObjectRouter;
