const express = require("express");
const productCardService = require("../services/productCardService");
const productImageService = require("../services/productImageService");
const storedImageService = require("../services/storedImageService");
const { requireAuth, requireRole } = require("../middleware/auth");
const { uploadProductImages, validateUploadedImageBytes } = require("../middleware/upload");
const { createHttpError } = require("../utils/errors");
const { sendSuccess } = require("../utils/response");

const router = express.Router();
const writeRoles = ["admin", "operator", "designer"];

function parseMetadata(raw, files) {
  try {
    const metadata = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!Array.isArray(metadata) || metadata.length !== files.length) throw new Error("invalid metadata");
    return metadata;
  } catch (error) {
    throw createHttpError(400, "VALIDATION_ERROR", "metadata must be a JSON array aligned with files", {
      fileName: files[0]?.originalname || null
    });
  }
}

router.get("/product-cards", requireAuth, async (req, res, next) => {
  try {
    const result = await productCardService.listProductCards(req.query);
    sendSuccess(res, { productCards: result.items, nextCursor: result.nextCursor });
  } catch (error) {
    next(error);
  }
});

router.post("/product-cards", requireRole(writeRoles), async (req, res, next) => {
  try {
    const productCard = await productCardService.createProductCard(req.body, req.currentUser?.id);
    sendSuccess(res, { productCard }, 201);
  } catch (error) {
    next(error);
  }
});

router.get("/product-cards/:id", requireAuth, async (req, res, next) => {
  try {
    const productCard = await productCardService.getProductCardDetail(req.params.id);
    sendSuccess(res, { productCard });
  } catch (error) {
    next(error);
  }
});

router.patch("/product-cards/:id", requireRole(writeRoles), async (req, res, next) => {
  try {
    const productCard = await productCardService.updateProductCard(
      req.params.id, req.body, req.currentUser?.id
    );
    sendSuccess(res, { productCard });
  } catch (error) {
    next(error);
  }
});

router.post("/product-cards/:id/archive", requireRole(writeRoles), async (req, res, next) => {
  try {
    const productCard = await productCardService.archiveProductCard(
      req.params.id, req.body, req.currentUser?.id
    );
    sendSuccess(res, { productCard });
  } catch (error) {
    next(error);
  }
});

router.post("/product-cards/:id/skus", requireRole(writeRoles), async (req, res, next) => {
  try {
    const productSku = await productCardService.createProductSku(
      req.params.id, req.body, req.currentUser?.id
    );
    sendSuccess(res, { productSku }, 201);
  } catch (error) {
    next(error);
  }
});

router.patch("/product-skus/:id", requireRole(writeRoles), async (req, res, next) => {
  try {
    const productSku = await productCardService.updateProductSku(
      req.params.id, req.body, req.currentUser?.id
    );
    sendSuccess(res, { productSku });
  } catch (error) {
    next(error);
  }
});

router.post("/product-skus/:id/archive", requireRole(writeRoles), async (req, res, next) => {
  try {
    const productSku = await productCardService.archiveProductSku(
      req.params.id, req.body, req.currentUser?.id
    );
    sendSuccess(res, { productSku });
  } catch (error) {
    next(error);
  }
});

router.post(
  "/product-cards/:id/images",
  requireRole(writeRoles),
  uploadProductImages.array("files", 8),
  validateUploadedImageBytes,
  async (req, res, next) => {
    const files = req.files || [];
    let metadata;
    try {
      if (!files.length) throw createHttpError(400, "VALIDATION_ERROR", "files are required");
      metadata = parseMetadata(req.body.metadata, files);
    } catch (error) {
      next(error);
      return;
    }

    const created = [];
    const failures = [];
    for (const [index, file] of files.entries()) {
      try {
        created.push(await storedImageService.persistProductImageUpload({
          productCardId: req.params.id,
          file,
          metadata: metadata[index] || {},
          actorId: req.currentUser?.id
        }));
      } catch (error) {
        if (!Number.isInteger(error.status) || error.status < 400 || error.status >= 500 || !error.code) {
          next(error);
          return;
        }
        failures.push({
          fileName: file.originalname || file.filename,
          code: error.code || "UPLOAD_FAILED",
          message: error.message
        });
      }
    }

    sendSuccess(res, { images: created, failures }, failures.length ? 207 : 201);
  }
);

router.patch("/product-images/:id", requireRole(writeRoles), async (req, res, next) => {
  try {
    const productImage = await productImageService.updateProductImage(
      req.params.id, req.body, req.currentUser?.id
    );
    sendSuccess(res, { productImage });
  } catch (error) {
    next(error);
  }
});

router.post("/product-images/:id/default", requireRole(writeRoles), async (req, res, next) => {
  try {
    const productImage = await productImageService.setDefaultProductImage(
      req.params.id, req.body, req.currentUser?.id
    );
    sendSuccess(res, { productImage });
  } catch (error) {
    next(error);
  }
});

router.post("/product-images/:id/archive", requireRole(writeRoles), async (req, res, next) => {
  try {
    const productImage = await productImageService.archiveProductImage(
      req.params.id, req.body, req.currentUser?.id
    );
    sendSuccess(res, { productImage });
  } catch (error) {
    next(error);
  }
});

router.post("/product-cards/:id/resolve-selection", requireAuth, async (req, res, next) => {
  try {
    const selection = await productCardService.resolveSelection(req.params.id, req.body);
    sendSuccess(res, selection);
  } catch (error) {
    next(error);
  }
});

module.exports = router;
