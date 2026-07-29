const express = require("express");
const path = require("path");
const referenceAssetService = require("../services/referenceAssetService");
const { requireAuth, requireRole } = require("../middleware/auth");
const { uploadImages } = require("../middleware/upload");
const { sendSuccess } = require("../utils/response");

const router = express.Router();
const writeRoles = ["admin", "operator", "designer"];

router.get("/", requireAuth, async (req, res, next) => {
  try {
    const assets = await referenceAssetService.listReferenceAssets({ limit: req.query.limit });
    sendSuccess(res, { assets });
  } catch (error) {
    next(error);
  }
});

router.post("/upload", requireRole(writeRoles), uploadImages.array("files", 8), async (req, res, next) => {
  try {
    const assets = [];
    for (const file of req.files || []) {
      const url = `/uploads/${path.basename(file.filename)}`;
      assets.push(await referenceAssetService.createReferenceAsset({
        fileName: file.originalname || file.filename,
        mimeType: file.mimetype,
        size: file.size,
        url,
        thumbnailUrl: url,
        storageType: "local",
        createdBy: req.currentUser?.id
      }));
    }
    sendSuccess(res, { assets }, 201);
  } catch (error) {
    next(error);
  }
});

router.delete("/:id", requireRole(writeRoles), async (req, res, next) => {
  try {
    const asset = await referenceAssetService.deleteReferenceAsset(req.params.id, req.currentUser?.id);
    sendSuccess(res, { asset });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
