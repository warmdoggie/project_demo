const express = require("express");
const path = require("path");
const assetService = require("../services/assetService");
const { requireRole } = require("../middleware/auth");
const { uploadImages } = require("../middleware/upload");
const { sendSuccess } = require("../utils/response");

const router = express.Router({ mergeParams: true });

router.post("/upload", requireRole(["admin", "operator", "designer"]), uploadImages.array("files", 8), async (req, res, next) => {
  try {
    const files = req.files || [];
    const type = req.body.type || "reference_layout";
    const baseSortOrder = Number(req.body.sortOrder) || 0;
    let metadata = {};
    if (req.body.metadata) {
      metadata = typeof req.body.metadata === "string" ? JSON.parse(req.body.metadata) : req.body.metadata;
    }
    const createdAssets = [];

    for (const [index, file] of files.entries()) {
      const url = `/uploads/${path.basename(file.filename)}`;
      const asset = await assetService.createAsset(req.params.taskId, {
        type,
        fileName: file.originalname || file.filename,
        mimeType: file.mimetype,
        size: file.size,
        url,
        thumbnailUrl: url,
        storageType: "local",
        sortOrder: baseSortOrder + index,
        metadata,
        createdBy: req.currentUser?.id || req.body?.createdBy
      });
      createdAssets.push(asset);
    }

    sendSuccess(res, {
      assets: createdAssets,
      asset: createdAssets[0] || null
    }, 201);
  } catch (error) {
    next(error);
  }
});

router.post("/from-reference-library", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    const assets = await assetService.createAssetsFromReferenceLibrary(
      req.params.taskId,
      req.body,
      req.currentUser?.id || req.body?.createdBy
    );
    sendSuccess(res, { assets }, 201);
  } catch (error) {
    next(error);
  }
});

router.post("/from-product-card", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    const assets = await assetService.createAssetsFromProductCard(
      req.params.taskId,
      req.body,
      req.currentUser?.id || req.body?.createdBy
    );
    sendSuccess(res, { assets }, 201);
  } catch (error) {
    next(error);
  }
});

router.post("/", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    const asset = await assetService.createAsset(req.params.taskId, {
      ...req.body,
      createdBy: req.currentUser?.id || req.body?.createdBy
    });
    sendSuccess(res, { asset }, 201);
  } catch (error) {
    next(error);
  }
});

router.get("/", async (req, res, next) => {
  try {
    const assets = await assetService.listAssetsForTask(req.params.taskId);
    sendSuccess(res, { assets });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
