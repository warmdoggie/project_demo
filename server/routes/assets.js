const express = require("express");
const assetService = require("../services/assetService");
const { requireAuth, requireRole } = require("../middleware/auth");
const storedImageService = require("../services/storedImageService");
const { uploadImages } = require("../middleware/upload");
const rejectWorkspaceIdentityOverride = require("../middleware/rejectWorkspaceIdentityOverride");
const { createHttpError } = require("../utils/errors");
const { sendSuccess } = require("../utils/response");

const router = express.Router({ mergeParams: true });

router.post("/upload", requireRole(["admin", "operator", "designer"]), uploadImages.array("files", 8), rejectWorkspaceIdentityOverride, async (req, res, next) => {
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
      const asset = await storedImageService.persistTaskUpload({
        taskId: req.params.taskId,
        type,
        file,
        actor: req.currentUser,
        metadata,
        sortOrder: baseSortOrder + index,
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
      req.currentUser
    );
    sendSuccess(res, { assets }, 201);
  } catch (error) {
    next(error);
  }
});

router.post("/", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    if (process.env.NODE_ENV === "production") {
      throw createHttpError(400, "VALIDATION_ERROR", "Production image records must be created from a validated upload");
    }
    const asset = await assetService.createAsset(req.params.taskId, req.body, { actor: req.currentUser });
    sendSuccess(res, { asset }, 201);
  } catch (error) {
    next(error);
  }
});

router.get("/", requireAuth, async (req, res, next) => {
  try {
    const assets = await assetService.listAssetsForTask(req.params.taskId, req.currentUser);
    sendSuccess(res, { assets });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
