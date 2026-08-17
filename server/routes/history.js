const express = require("express");
const defaultHistoryService = require("../services/historyService");
const defaultHistoryDownloadService = require("../services/historyDownloadService");
const { requireAuth } = require("../middleware/auth");
const { sendSuccess } = require("../utils/response");

function createHistoryRouter(dependencies = {}) {
  const historyService = dependencies.historyService || defaultHistoryService;
  const historyDownloadService = dependencies.historyDownloadService || defaultHistoryDownloadService;
  const router = express.Router();

  router.get("/:versionId/download", requireAuth, async (req, res, next) => {
    try {
      const result = await historyDownloadService.getDownload(req.params.versionId, { actor: req.currentUser });
      res.status(200);
      res.type(result.mimeType);
      res.attachment(result.fileName);
      res.send(result.bytes);
    } catch (error) {
      next(error);
    }
  });

  router.get("/", requireAuth, async (req, res, next) => {
    try {
      const result = await historyService.listHistoryPage(req.query, req.currentUser);
      sendSuccess(res, result);
    } catch (error) {
      next(error);
    }
  });

  return router;
}

const router = createHistoryRouter();
module.exports = router;
module.exports.createHistoryRouter = createHistoryRouter;
