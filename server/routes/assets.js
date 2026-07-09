const express = require("express");
const assetService = require("../services/assetService");
const { sendSuccess } = require("../utils/response");

const router = express.Router({ mergeParams: true });

router.post("/", async (req, res, next) => {
  try {
    const asset = await assetService.createAsset(req.params.taskId, req.body);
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
