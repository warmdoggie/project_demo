const express = require("express");
const historyService = require("../services/historyService");
const { sendSuccess } = require("../utils/response");

const router = express.Router();

router.get("/", async (req, res, next) => {
  try {
    const items = await historyService.listHistory(req.query);
    sendSuccess(res, { items });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
