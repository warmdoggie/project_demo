const storageRepository = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const { createHttpError } = require("../utils/errors");

function assertWriter(actor) {
  if (!actor || !["admin", "operator"].includes(actor.role)) {
    throw createHttpError(403, "COMMERCE_WRITE_FORBIDDEN", "Admin or operator role is required");
  }
}

function createCommerceCatalogService({
  commerceRepository,
  readDatabase = storageRepository.readDatabase,
  updateDatabase = storageRepository.updateDatabase,
  now = () => new Date()
}) {
  if (!commerceRepository) throw new TypeError("A commerce repository is required");

  async function mapListing({ listingId, productCardId, productSkuId = null, actor }) {
    assertWriter(actor);
    const database = await readDatabase();
    const card = (database.productCards || []).find((item) => item.id === productCardId);
    if (!card || card.status !== "active") {
      throw createHttpError(409, "PRODUCT_CARD_INACTIVE", "Product card must be active");
    }
    if (productSkuId) {
      const sku = (database.productSkus || []).find((item) => item.id === productSkuId);
      if (!sku || sku.status !== "active" || sku.productCardId !== card.id) {
        throw createHttpError(409, "PRODUCT_SKU_MISMATCH", "Product SKU must be active and belong to the product card");
      }
    }
    const mapped = await commerceRepository.mapListing({ listingId, productCardId, productSkuId });
    const createdAt = now().toISOString();
    await updateDatabase((current) => appendAuditLog(current, {
      actorId: actor.id,
      action: "commerce_listing.mapped",
      entityType: "commerceListing",
      entityId: listingId,
      metadata: { productCardId, productSkuId },
      createdAt
    }));
    return mapped;
  }

  return { mapListing };
}

module.exports = {
  assertWriter,
  createCommerceCatalogService
};
