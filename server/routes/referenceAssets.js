const express = require("express");
const referenceAssetService = require("../services/referenceAssetService");
const { requireAuth, requireRole } = require("../middleware/auth");
const storedImageService = require("../services/storedImageService");
const { uploadImages } = require("../middleware/upload");
const rejectWorkspaceIdentityOverride = require("../middleware/rejectWorkspaceIdentityOverride");
const { sendSuccess } = require("../utils/response");

const router = express.Router();
const writeRoles = ["admin", "operator", "designer"];

router.get("/", requireAuth, async (req, res, next) => {
  try {
    const assets = await referenceAssetService.listReferenceAssets({ limit: req.query.limit }, req.currentUser);
    sendSuccess(res, { assets });
  } catch (error) {
    next(error);
  }
});

router.post("/upload", requireRole(writeRoles), uploadImages.array("files", 8), rejectWorkspaceIdentityOverride, async (req, res, next) => {
  try {
    const assets = [];
    for (const file of req.files || []) {
      assets.push(await storedImageService.persistReferenceUpload({
        file,
        actor: req.currentUser
      }));
    }
    sendSuccess(res, { assets }, 201);
  } catch (error) {
    next(error);
  }
});

router.delete("/:id", requireRole(writeRoles), async (req, res, next) => {
  try {
    const asset = await referenceAssetService.deleteReferenceAsset(req.params.id, req.currentUser);
    sendSuccess(res, { asset });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
