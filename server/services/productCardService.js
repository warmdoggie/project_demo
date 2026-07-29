const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const {
  ARRAY_FACT_FIELDS,
  TEXT_FACT_FIELDS,
  normalizeProductCard,
  normalizeProductSku,
  resolveProductSelection
} = require("./productCardDomain");

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function notFound(entity) {
  return createHttpError(404, "NOT_FOUND", `${entity} was not found`);
}

function stale() {
  return createHttpError(409, "PRODUCT_CARD_STALE", "Product card data has changed");
}

function archived(entity) {
  return createHttpError(409, "PRODUCT_CARD_ARCHIVED", `${entity} is archived`);
}

function assertPatchFields(input, allowedFields) {
  const unsupported = Object.keys(input || {}).filter((field) => !allowedFields.has(field));
  if (unsupported.length) {
    throw createHttpError(400, "VALIDATION_ERROR", `Unsupported PATCH fields: ${unsupported.join(", ")}`);
  }
}

const CARD_PATCH_FIELDS = new Set([
  "productName", "brand", "category", ...ARRAY_FACT_FIELDS, ...TEXT_FACT_FIELDS, "expectedUpdatedAt"
]);
const SKU_PATCH_FIELDS = new Set([
  "skuCode", "label", "color", "specification", ...ARRAY_FACT_FIELDS, ...TEXT_FACT_FIELDS,
  "inheritFields", "expectedUpdatedAt"
]);

function requireExpectedUpdatedAt(target, input) {
  if (!text(input?.expectedUpdatedAt) || input.expectedUpdatedAt !== target.updatedAt) throw stale();
}

function audit(db, input) {
  return appendAuditLog(db, input);
}

async function createProductCard(input, actorId) {
  const normalized = normalizeProductCard(input);
  const now = new Date().toISOString();
  const card = {
    id: createId("product_card"),
    ...normalized,
    createdBy: text(actorId),
    createdAt: now,
    updatedAt: now
  };

  await updateDatabase((db) => audit({
    ...db,
    productCards: [card, ...(db.productCards || [])]
  }, {
    actorId,
    action: "product_card.created",
    entityType: "productCard",
    entityId: card.id,
    createdAt: now
  }));
  return card;
}

async function listProductCards(filters = {}) {
  const db = await readDatabase();
  const query = text(filters.query).toLowerCase();
  const status = text(filters.status) || "active";
  const limit = Math.min(Math.max(Number(filters.limit) || 30, 1), 200);
  const matchingSkuCardIds = new Set((db.productSkus || [])
    .filter((sku) => sku.status === status)
    .filter((sku) => `${text(sku.skuCode)} ${text(sku.label)}`.toLowerCase().includes(query))
    .map((sku) => sku.productCardId));
  const items = (db.productCards || [])
    .filter((card) => card.status === status)
    .filter((card) => !query
      || `${text(card.productName)} ${text(card.brand)}`.toLowerCase().includes(query)
      || matchingSkuCardIds.has(card.id))
    .sort((left, right) => String(right.updatedAt).localeCompare(String(left.updatedAt))
      || String(right.id).localeCompare(String(left.id)));
  const cursor = text(filters.cursor);
  const start = cursor ? items.findIndex((item) => item.id === cursor) + 1 : 0;
  const page = items.slice(start, start + limit);
  return {
    items: page,
    nextCursor: start + page.length < items.length && page.length ? page[page.length - 1].id : null
  };
}

async function getProductCardDetail(id) {
  const db = await readDatabase();
  const card = (db.productCards || []).find((item) => item.id === text(id));
  if (!card) throw notFound("Product card");
  const images = (db.productImages || []).filter((image) => image.productCardId === card.id && image.status === "active");
  const skus = (db.productSkus || [])
    .filter((sku) => sku.productCardId === card.id && sku.status === "active")
    .map((sku) => ({
      ...sku,
      defaultImageId: images.find((image) => image.productSkuId === sku.id && image.isDefault)?.id || null
    }));
  return { ...card, skus, images };
}

async function updateProductCard(id, input, actorId) {
  let updated;
  await updateDatabase((db) => {
    const current = (db.productCards || []).find((card) => card.id === text(id));
    if (!current) throw notFound("Product card");
    if (current.status !== "active") throw archived("Product card");
    assertPatchFields(input, CARD_PATCH_FIELDS);
    requireExpectedUpdatedAt(current, input);
    const now = new Date().toISOString();
    updated = { ...current, ...normalizeProductCard({ ...current, ...input }), updatedAt: now };
    return audit({
      ...db,
      productCards: db.productCards.map((card) => card.id === current.id ? updated : card)
    }, {
      actorId,
      action: "product_card.updated",
      entityType: "productCard",
      entityId: current.id,
      createdAt: now
    });
  });
  return updated;
}

async function archiveProductCard(id, input, actorId) {
  let archived;
  await updateDatabase((db) => {
    const current = (db.productCards || []).find((card) => card.id === text(id));
    if (!current) throw notFound("Product card");
    requireExpectedUpdatedAt(current, input);
    const now = new Date().toISOString();
    archived = { ...current, status: "archived", updatedAt: now };
    return audit({
      ...db,
      productCards: db.productCards.map((card) => card.id === current.id ? archived : card),
      productSkus: db.productSkus.map((sku) => sku.productCardId === current.id
        ? { ...sku, status: "archived", updatedAt: now }
        : sku),
      productImages: db.productImages.map((image) => image.productCardId === current.id
        ? { ...image, status: "archived", isDefault: false, updatedAt: now }
        : image)
    }, {
      actorId,
      action: "product_card.archived",
      entityType: "productCard",
      entityId: current.id,
      createdAt: now
    });
  });
  return archived;
}

async function createProductSku(productCardId, input, actorId) {
  let sku;
  await updateDatabase((db) => {
    const card = (db.productCards || []).find((item) => item.id === text(productCardId));
    if (!card || card.status !== "active") throw notFound("Product card");
    const normalized = normalizeProductSku({ ...input, productCardId: card.id });
    if ((db.productSkus || []).some((item) => item.productCardId === card.id
      && text(item.skuCode).toLowerCase() === normalized.skuCode.toLowerCase())) {
      throw createHttpError(409, "PRODUCT_SKU_DUPLICATE", "SKU code already exists for this product card");
    }
    const now = new Date().toISOString();
    sku = {
      id: createId("product_sku"),
      ...normalized,
      createdBy: text(actorId),
      createdAt: now,
      updatedAt: now
    };
    return audit({ ...db, productSkus: [sku, ...(db.productSkus || [])] }, {
      actorId,
      action: "product_sku.created",
      entityType: "productSku",
      entityId: sku.id,
      createdAt: now
    });
  });
  return sku;
}

async function updateProductSku(id, input, actorId) {
  let updated;
  await updateDatabase((db) => {
    const current = (db.productSkus || []).find((sku) => sku.id === text(id));
    if (!current) throw notFound("Product SKU");
    if (current.status !== "active") throw archived("Product SKU");
    const parent = (db.productCards || []).find((card) => card.id === current.productCardId);
    if (!parent || parent.status !== "active") throw archived("Product card");
    assertPatchFields(input, SKU_PATCH_FIELDS);
    requireExpectedUpdatedAt(current, input);
    const factFields = [...ARRAY_FACT_FIELDS, ...TEXT_FACT_FIELDS];
    const inheritedFields = new Set((Array.isArray(input?.inheritFields) ? input.inheritFields : [])
      .filter((field) => factFields.includes(field)));
    const candidate = { ...current, ...input, productCardId: current.productCardId };
    inheritedFields.forEach((field) => { delete candidate[field]; });
    const normalized = normalizeProductSku(candidate);
    if (db.productSkus.some((sku) => sku.id !== current.id
      && sku.productCardId === current.productCardId
      && text(sku.skuCode).toLowerCase() === normalized.skuCode.toLowerCase())) {
      throw createHttpError(409, "PRODUCT_SKU_DUPLICATE", "SKU code already exists for this product card");
    }
    const now = new Date().toISOString();
    const base = { ...current };
    factFields.forEach((field) => { delete base[field]; });
    updated = { ...base, ...normalized, updatedAt: now };
    return audit({ ...db, productSkus: db.productSkus.map((sku) => sku.id === current.id ? updated : sku) }, {
      actorId,
      action: "product_sku.updated",
      entityType: "productSku",
      entityId: current.id,
      createdAt: now
    });
  });
  return updated;
}

async function archiveProductSku(id, input, actorId) {
  let archived;
  await updateDatabase((db) => {
    const current = (db.productSkus || []).find((sku) => sku.id === text(id));
    if (!current) throw notFound("Product SKU");
    requireExpectedUpdatedAt(current, input);
    const now = new Date().toISOString();
    archived = { ...current, status: "archived", updatedAt: now };
    return audit({
      ...db,
      productSkus: db.productSkus.map((sku) => sku.id === current.id ? archived : sku),
      productImages: db.productImages.map((image) => image.productSkuId === current.id
        ? { ...image, status: "archived", isDefault: false, updatedAt: now }
        : image)
    }, {
      actorId,
      action: "product_sku.archived",
      entityType: "productSku",
      entityId: current.id,
      createdAt: now
    });
  });
  return archived;
}

async function resolveSelection(productCardId, selection = {}) {
  const db = await readDatabase();
  const card = (db.productCards || []).find((item) => item.id === text(productCardId));
  return resolveProductSelection(
    card,
    db.productSkus || [],
    db.productImages || [],
    selection.productSkuIds,
    selection.productImageIds
  );
}

module.exports = {
  archiveProductCard,
  archiveProductSku,
  createProductCard,
  createProductSku,
  getProductCardDetail,
  listProductCards,
  resolveSelection,
  updateProductCard,
  updateProductSku
};
