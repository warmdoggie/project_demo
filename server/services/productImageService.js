const { updateDatabase } = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const { normalizeProductImage } = require("./productCardDomain");

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function notFound() {
  return createHttpError(404, "NOT_FOUND", "Product image was not found");
}

function stale() {
  return createHttpError(409, "PRODUCT_CARD_STALE", "Product card data has changed");
}

function archived() {
  return createHttpError(409, "PRODUCT_CARD_ARCHIVED", "Product image is archived");
}

function assertPatchFields(input) {
  const allowed = new Set(["role", "productSkuId", "expectedUpdatedAt"]);
  const unsupported = Object.keys(input || {}).filter((field) => !allowed.has(field));
  if (unsupported.length) {
    throw createHttpError(400, "VALIDATION_ERROR", `Unsupported PATCH fields: ${unsupported.join(", ")}`);
  }
}

function requireExpectedUpdatedAt(target, input) {
  if (!text(input?.expectedUpdatedAt) || input.expectedUpdatedAt !== target.updatedAt) throw stale();
}

function validateCardAndSku(db, productCardId, productSkuId) {
  const card = (db.productCards || []).find((item) => item.id === productCardId);
  if (!card || card.status !== "active") {
    throw createHttpError(404, "NOT_FOUND", "Product card was not found");
  }
  if (productSkuId) {
    const sku = (db.productSkus || []).find((item) => item.id === productSkuId);
    if (!sku || sku.status !== "active" || sku.productCardId !== productCardId) {
      throw createHttpError(400, "VALIDATION_ERROR", "Product SKU must be active and belong to the product card");
    }
  }
}

function appendAudits(db, records, action, actorId, now) {
  return records.reduce((next, record) => appendAuditLog(next, {
    actorId,
    action,
    entityType: "productImage",
    entityId: record.id,
    createdAt: now
  }), db);
}

async function createProductImages(productCardId, input, actorId, options = {}) {
  const cardId = text(productCardId);
  const rawImages = Array.isArray(input?.images) ? input.images : [];
  if (!rawImages.length) throw createHttpError(400, "VALIDATION_ERROR", "images are required");
  const normalizedImages = rawImages.map((image) => normalizeProductImage({
    ...image,
    productCardId: cardId,
    isDefault: false
  }));
  let created;
  await updateDatabase((db) => {
    normalizedImages.forEach((image) => validateCardAndSku(db, cardId, image.productSkuId));
    const now = new Date().toISOString();
    const preallocatedIds = Array.isArray(options.preallocatedIds) ? options.preallocatedIds : [];
    if (preallocatedIds.length && preallocatedIds.length !== normalizedImages.length) {
      throw createHttpError(400, "VALIDATION_ERROR", "preallocated product image IDs must align with images");
    }
    created = normalizedImages.map((image, index) => ({
      id: text(preallocatedIds[index]) || createId("product_image"),
      ...image,
      createdBy: text(actorId),
      createdAt: now,
      updatedAt: now
    }));
    return appendAudits({
      ...db,
      productImages: [...created, ...(db.productImages || [])]
    }, created, "product_image.created", actorId, now);
  });
  return created;
}

async function updateProductImage(id, input, actorId) {
  let updated;
  await updateDatabase((db) => {
    const current = (db.productImages || []).find((image) => image.id === text(id));
    if (!current) throw notFound();
    if (current.status !== "active") throw archived();
    assertPatchFields(input);
    requireExpectedUpdatedAt(current, input);
    const normalized = normalizeProductImage({
      ...current,
      ...input,
      productCardId: current.productCardId,
      productSkuId: Object.prototype.hasOwnProperty.call(input || {}, "productSkuId")
        ? input.productSkuId
        : current.productSkuId,
      isDefault: current.isDefault
    });
    if (current.isDefault && (normalized.status !== current.status
      || normalized.role !== current.role
      || normalized.productSkuId !== current.productSkuId)) {
      throw createHttpError(400, "VALIDATION_ERROR", "Set another default image before changing this image");
    }
    validateCardAndSku(db, current.productCardId, normalized.productSkuId);
    const now = new Date().toISOString();
    updated = { ...current, ...normalized, updatedAt: now };
    return appendAuditLog({
      ...db,
      productImages: db.productImages.map((image) => image.id === current.id ? updated : image)
    }, {
      actorId,
      action: "product_image.updated",
      entityType: "productImage",
      entityId: current.id,
      createdAt: now
    });
  });
  return updated;
}

async function setDefaultProductImage(id, input, actorId) {
  let updated;
  await updateDatabase((db) => {
    const target = (db.productImages || []).find((image) => image.id === text(id));
    if (!target) throw notFound();
    requireExpectedUpdatedAt(target, input);
    validateCardAndSku(db, target.productCardId, target.productSkuId);
    if (target.status !== "active" || target.role !== "primary" || !target.productSkuId) {
      throw createHttpError(400, "VALIDATION_ERROR", "Default image must be an active SKU-owned primary image");
    }
    const now = new Date().toISOString();
    const productImages = db.productImages.map((image) => image.productSkuId === target.productSkuId
      ? { ...image, isDefault: image.id === target.id, updatedAt: now }
      : image);
    updated = productImages.find((image) => image.id === target.id);
    return appendAuditLog({ ...db, productImages }, {
      actorId,
      action: "product_image.defaulted",
      entityType: "productImage",
      entityId: target.id,
      createdAt: now
    });
  });
  return updated;
}

async function archiveProductImage(id, input, actorId) {
  let archived;
  await updateDatabase((db) => {
    const current = (db.productImages || []).find((image) => image.id === text(id));
    if (!current) throw notFound();
    requireExpectedUpdatedAt(current, input);
    const now = new Date().toISOString();
    archived = { ...current, status: "archived", isDefault: false, updatedAt: now };
    return appendAuditLog({
      ...db,
      productImages: db.productImages.map((image) => image.id === current.id ? archived : image)
    }, {
      actorId,
      action: "product_image.archived",
      entityType: "productImage",
      entityId: current.id,
      createdAt: now
    });
  });
  return archived;
}

module.exports = {
  archiveProductImage,
  createProductImages,
  setDefaultProductImage,
  updateProductImage
};
