const { createHttpError } = require("../utils/errors");

const ARRAY_FACT_FIELDS = [
  "packageText", "claims", "ingredients", "accessories",
  "craft", "usageAdvice", "afterSales"
];
const TEXT_FACT_FIELDS = ["dimensions"];
const STATUS_VALUES = new Set(["active", "archived"]);
const IMAGE_ROLES = new Set(["primary", "angle", "detail"]);

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function uniqueStrings(values) {
  return [...new Set((Array.isArray(values) ? values : [values]).map(text).filter(Boolean))];
}

function validation(message, details) {
  return createHttpError(400, "VALIDATION_ERROR", message, details);
}

function status(value) {
  const normalized = text(value) || "active";
  if (!STATUS_VALUES.has(normalized)) throw validation("status must be active or archived");
  return normalized;
}

function normalizeFactFields(input, fields = [...ARRAY_FACT_FIELDS, ...TEXT_FACT_FIELDS], includeAbsent = false) {
  return fields.reduce((result, field) => {
    if (!includeAbsent && !Object.prototype.hasOwnProperty.call(input, field)) return result;
    result[field] = ARRAY_FACT_FIELDS.includes(field) ? uniqueStrings(input[field]) : text(input[field]);
    return result;
  }, {});
}

function normalizeProductCard(input = {}) {
  const productName = text(input.productName);
  if (!productName) throw validation("productName is required");
  return {
    productName,
    brand: text(input.brand),
    category: text(input.category),
    ...normalizeFactFields(input, undefined, true),
    status: status(input.status)
  };
}

function normalizeProductSku(input = {}) {
  const productCardId = text(input.productCardId);
  const skuCode = text(input.skuCode);
  if (!productCardId || !skuCode) throw validation("productCardId and skuCode are required");
  return {
    productCardId,
    skuCode,
    label: text(input.label),
    color: text(input.color),
    specification: text(input.specification),
    ...normalizeFactFields(input),
    status: status(input.status)
  };
}

function normalizeProductImage(input = {}) {
  const role = text(input.role);
  if (!IMAGE_ROLES.has(role)) throw validation("role must be primary, angle, or detail");
  const productCardId = text(input.productCardId);
  const productSkuId = text(input.productSkuId);
  const isDefault = input.isDefault === true;
  if (isDefault && role !== "primary") throw validation("Only primary images can be default");
  if (isDefault && !productSkuId) throw validation("Default images must belong to a SKU");
  return {
    productCardId,
    productSkuId: productSkuId || null,
    role,
    isDefault,
    fileName: text(input.fileName),
    mimeType: text(input.mimeType),
    size: Number.isFinite(input.size) && input.size >= 0 ? input.size : 0,
    url: text(input.url),
    thumbnailUrl: text(input.thumbnailUrl),
    storageType: text(input.storageType),
    bucket: text(input.bucket),
    objectKey: text(input.objectKey),
    sha256: text(input.sha256),
    width: Number.isSafeInteger(input.width) && input.width > 0 ? input.width : 0,
    height: Number.isSafeInteger(input.height) && input.height > 0 ? input.height : 0,
    status: status(input.status)
  };
}

function effectiveSkuFacts(card, sku) {
  const result = {
    productName: card.productName,
    brand: text(card.brand),
    category: text(card.category)
  };
  for (const field of [...ARRAY_FACT_FIELDS, ...TEXT_FACT_FIELDS]) {
    result[field] = Object.prototype.hasOwnProperty.call(sku, field) ? sku[field] : card[field];
  }
  return result;
}

function resolveProductSelection(card, skus, images, selectedSkuIds, selectedImageIds) {
  if (!card || card.status !== "active") throw validation("Product card must be active");
  const requestedSkuIds = Array.isArray(selectedSkuIds) ? selectedSkuIds : [];
  if (!requestedSkuIds.length) throw validation("Select at least one active SKU");
  const selectedSkuIdSet = new Set(requestedSkuIds);
  if (selectedSkuIdSet.size !== requestedSkuIds.length) {
    throw validation("Selected SKU ids must not contain duplicates");
  }
  const byId = new Map((Array.isArray(skus) ? skus : []).map((sku) => [sku.id, sku]));
  const selectedSkus = requestedSkuIds.map((id) => {
    const sku = byId.get(id);
    if (!sku || sku.status !== "active" || sku.productCardId !== card.id) {
      throw validation("Selected SKU must be active and belong to the product card");
    }
    return sku;
  });
  const productFacts = {
    ...effectiveSkuFacts(card, {}),
    skus: selectedSkus.map((sku) => ({
      id: sku.skuCode,
      label: text(sku.label),
      color: text(sku.color),
      specification: text(sku.specification)
    }))
  };
  const skuFacts = selectedSkus.map((sku) => ({
    skuId: sku.id,
    skuCode: sku.skuCode,
    label: text(sku.label),
    color: text(sku.color),
    specification: text(sku.specification),
    overrideFields: [...ARRAY_FACT_FIELDS, ...TEXT_FACT_FIELDS]
      .filter((field) => Object.prototype.hasOwnProperty.call(sku, field)),
    facts: effectiveSkuFacts(card, sku)
  }));
  const imageById = new Map((Array.isArray(images) ? images : []).map((image) => [image.id, image]));
  const selectedImages = (Array.isArray(selectedImageIds) ? selectedImageIds : []).map((id) => {
    const image = imageById.get(id);
    if (!image || image.status !== "active" || image.productCardId !== card.id
      || (image.productSkuId && !selectedSkuIdSet.has(image.productSkuId))) {
      throw validation("Selected image must be active and belong to the product card or selected SKU");
    }
    return image;
  });
  return {
    productFacts,
    skuFacts,
    productImageIds: selectedImages.map((image) => image.id),
    card: { id: card.id, updatedAt: card.updatedAt },
    skus: selectedSkus.map((sku) => ({ id: sku.id, updatedAt: sku.updatedAt })),
    images: selectedImages.map((image) => ({ id: image.id, updatedAt: image.updatedAt }))
  };
}

module.exports = {
  ARRAY_FACT_FIELDS,
  TEXT_FACT_FIELDS,
  STATUS_VALUES,
  IMAGE_ROLES,
  normalizeProductCard,
  normalizeProductSku,
  normalizeProductImage,
  effectiveSkuFacts,
  resolveProductSelection
};
