const crypto = require("node:crypto");
const fs = require("node:fs");
const fsPromises = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const express = require("express");
const multer = require("multer");
const { requireRole } = require("../middleware/auth");
const { uploadImages } = require("../middleware/upload");
const { validateImageFile } = require("../middleware/validateImageUpload");
const { createHttpError } = require("../utils/errors");
const { sendSuccess } = require("../utils/response");
const {
  DEFAULT_ASSETS_DIR,
  XLSX_CONTENT_TYPE,
  addTemplateCategory,
  addTemplateRegion,
  appendTemplateImages,
  createTemplateWorkbookBuffer,
  importTemplateWorkbook,
  removeTemplateImage
} = require("../services/templateLibraryService");

const router = express.Router();
const incomingDir = path.join(os.tmpdir(), "frame-template-library");
fs.mkdirSync(incomingDir, { recursive: true });

const templateUpload = multer({
  storage: multer.diskStorage({
    destination: incomingDir,
    filename: (_req, file, callback) => callback(null, `${crypto.randomUUID()}${path.extname(file.originalname || ".xlsx").toLowerCase()}`)
  }),
  limits: { fileSize: 300 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, callback) => {
    if (path.extname(file.originalname || "").toLowerCase() !== ".xlsx") {
      callback(createHttpError(400, "TEMPLATE_LIBRARY_TYPE_INVALID", "模板库只支持 .xlsx 文件"));
      return;
    }
    callback(null, true);
  }
}).single("file");

function receiveTemplateWorkbook(req, res, next) {
  templateUpload(req, res, (error) => {
    if (!error) {
      next();
      return;
    }
    if (error.status && error.code) {
      next(error);
      return;
    }
    if (error.code === "LIMIT_FILE_SIZE") {
      next(createHttpError(413, "TEMPLATE_LIBRARY_FILE_TOO_LARGE", "Excel 文件不能超过 300 MB"));
      return;
    }
    next(createHttpError(400, "TEMPLATE_LIBRARY_FILE_INVALID", "请上传一个有效的 .xlsx 文件"));
  });
}

router.get("/download", async (_req, res, next) => {
  try {
    const manifest = JSON.parse(await fsPromises.readFile(path.join(DEFAULT_ASSETS_DIR, "templates.json"), "utf8"));
    const buffer = await createTemplateWorkbookBuffer({ manifest });
    res.setHeader("Content-Type", XLSX_CONTENT_TYPE);
    res.setHeader("Content-Disposition", `attachment; filename="template-library.xlsx"; filename*=UTF-8''${encodeURIComponent("垫图爆款素材.xlsx")}`);
    res.send(buffer);
  } catch (error) {
    next(error);
  }
});

router.post("/regions", requireRole(["admin", "operator", "designer", "reviewer"]), async (req, res, next) => {
  try {
    const result = await addTemplateRegion({ name: req.body?.name });
    sendSuccess(res, { region: result.manifest.regions.at(-1), regions: result.manifest.regions });
  } catch (error) {
    next(error);
  }
});

router.post("/categories", requireRole(["admin", "operator", "designer", "reviewer"]), async (req, res, next) => {
  try {
    const result = await addTemplateCategory({ region: req.body?.region, name: req.body?.name });
    const region = result.manifest.regions.find((item) => item.name === req.body?.region);
    sendSuccess(res, { region, regions: result.manifest.regions });
  } catch (error) {
    next(error);
  }
});

router.post("/images", requireRole(["admin", "operator", "designer", "reviewer"]), uploadImages.array("files", 8), async (req, res, next) => {
  try {
    const files = req.files || [];
    for (const file of files) await validateImageFile(file);
    const result = await appendTemplateImages({
      region: req.body?.region,
      category: req.body?.category,
      files
    });
    const region = result.manifest.regions.find((item) => item.name === req.body?.region);
    const category = region?.categories.find((item) => item.name === req.body?.category);
    sendSuccess(res, {
      added: files.length,
      total: result.manifest.total,
      region: req.body?.region,
      category: req.body?.category,
      count: category?.count || 0
    }, 201);
  } catch (error) {
    next(error);
  }
});

router.delete("/images/:id", requireRole(["admin", "operator", "designer", "reviewer"]), async (req, res, next) => {
  try {
    const result = await removeTemplateImage({ id: req.params.id });
    sendSuccess(res, { id: Number(req.params.id), total: result.manifest.total });
  } catch (error) {
    next(error);
  }
});

router.post("/import", requireRole("admin"), receiveTemplateWorkbook, async (req, res, next) => {
  try {
    if (!req.file?.path) throw createHttpError(400, "TEMPLATE_LIBRARY_FILE_REQUIRED", "请选择要上传的 Excel 文件");
    const result = await importTemplateWorkbook(req.file.path);
    sendSuccess(res, {
      total: result.manifest.total,
      regions: [...new Set(result.manifest.templates.map((template) => template.region))],
      categories: [...new Set(result.manifest.templates.map((template) => template.category))]
    });
  } catch (error) {
    next(error);
  } finally {
    if (req.file?.path) await fsPromises.rm(req.file.path, { force: true }).catch(() => undefined);
  }
});

module.exports = router;
