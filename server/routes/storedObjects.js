const express = require("express");
const { requireAuthAlways } = require("../middleware/auth");
const storedImageService = require("../services/storedImageService");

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
    try {
      const record = await resolveStoredRecord({ kind, id: req.params.id });
      const location = await createSignedReadUrl({ ...record, expiresSeconds: 300 });
      res.redirect(302, location);
    } catch (error) {
      next(error);
    }
  }

  router.use(requireAuthAlways);
  router.get("/assets/:id", (req, res, next) => redirectStoredObject("assets", req, res, next));
  router.get("/reference-assets/:id", (req, res, next) => redirectStoredObject("reference-assets", req, res, next));

  return router;
}

module.exports = createStoredObjectRouter();
module.exports.createStoredObjectRouter = createStoredObjectRouter;
