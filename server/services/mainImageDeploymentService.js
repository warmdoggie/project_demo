const crypto = require("node:crypto");
const storageRepository = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const { createHttpError } = require("../utils/errors");
const {
  generatedAssetIdsOf,
  isCountableGeneratedVersion,
  selectionCountOf
} = require("./generationAdoptionMetricsDomain");
const { assertWriter } = require("./commerceCatalogService");

function validTimestamp(value) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) {
    throw createHttpError(400, "INVALID_EFFECTIVE_TIME", "A valid effectiveFrom time is required");
  }
  return date.toISOString();
}

function addTransitionMarkers(dashboard) {
  const transitionDays = Array.from(new Set((dashboard.deployments || [])
    .map((deployment) => String(deployment.effectiveFrom || "").slice(0, 10))
    .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date))))
    .sort();
  const transitions = new Set(transitionDays);
  return {
    ...dashboard,
    transitionDays,
    daily: (dashboard.daily || []).map((row) => ({
      ...row,
      mainImageChanged: transitions.has(row.sourceDate)
    }))
  };
}

function createMainImageDeploymentService({
  commerceRepository,
  readDatabase = storageRepository.readDatabase,
  updateDatabase = storageRepository.updateDatabase,
  now = () => new Date(),
  idGenerator = () => crypto.randomUUID()
}) {
  if (!commerceRepository) throw new TypeError("A commerce repository is required");

  async function deployMainImage(input) {
    assertWriter(input.actor);
    if (input.confirmedLive !== true) {
      throw createHttpError(400, "MAIN_IMAGE_NOT_CONFIRMED", "Confirm the main image is live in Temu before recording it");
    }
    if (!["frame_generated", "user_upload"].includes(input.sourceType)) {
      throw createHttpError(400, "INVALID_IMAGE_SOURCE", "sourceType must be frame_generated or user_upload");
    }
    const generated = Boolean(input.generatedVersionId);
    const uploaded = Boolean(input.productImageId);
    if (generated === uploaded || (input.sourceType === "frame_generated") !== generated) {
      throw createHttpError(400, "INVALID_IMAGE_SOURCE", "Exactly one matching image source is required");
    }
    const listing = await commerceRepository.getListing(input.listingId);
    if (!listing.productCardId) {
      throw createHttpError(409, "LISTING_NOT_MAPPED", "Map the Temu SPU to a product card first");
    }
    const database = await readDatabase();
    const card = (database.productCards || []).find((item) => item.id === listing.productCardId);
    const sku = listing.productSkuId
      ? (database.productSkus || []).find((item) => item.id === listing.productSkuId)
      : null;
    if (!card || card.status !== "active" || (listing.productSkuId
      && (!sku || sku.status !== "active" || sku.productCardId !== card.id))) {
      throw createHttpError(409, "LISTING_MAPPING_INACTIVE", "Mapped product card and SKU must remain active");
    }

    if (input.sourceType === "frame_generated") {
      const version = (database.generatedVersions || []).find((item) => item.id === input.generatedVersionId);
      const generatedAssetIds = generatedAssetIdsOf(database.assets || []);
      if (!version || version.status !== "generated" || version.imageType !== "main"
        || !isCountableGeneratedVersion(version, generatedAssetIds)
        || selectionCountOf(version) < 1) {
        throw createHttpError(409, "IMAGE_NOT_ADOPTED", "Generated main image must have been adopted before deployment");
      }
    } else {
      const image = (database.productImages || []).find((item) => item.id === input.productImageId);
      if (!image || image.status !== "active" || image.productCardId !== card.id) {
        throw createHttpError(409, "PRODUCT_IMAGE_MISMATCH", "Uploaded image must be active and belong to the mapped product card");
      }
    }

    const deployment = await commerceRepository.createMainImageDeployment({
      id: idGenerator(),
      listingId: input.listingId,
      sourceType: input.sourceType,
      generatedVersionId: input.generatedVersionId || null,
      productImageId: input.productImageId || null,
      effectiveFrom: validTimestamp(input.effectiveFrom),
      confirmedLive: true,
      operatorNote: input.operatorNote || null,
      createdBy: input.actor.id
    });
    const createdAt = now().toISOString();
    await updateDatabase((current) => appendAuditLog(current, {
      actorId: input.actor.id,
      action: "main_image.deployed",
      entityType: "commerceListing",
      entityId: input.listingId,
      metadata: {
        deploymentId: deployment.id,
        sourceType: input.sourceType,
        generatedVersionId: input.generatedVersionId || null,
        productImageId: input.productImageId || null
      },
      createdAt
    }));
    return deployment;
  }

  async function getDashboard(input) {
    return addTransitionMarkers(await commerceRepository.getDashboard(input));
  }

  return { deployMainImage, getDashboard };
}

module.exports = {
  addTransitionMarkers,
  createMainImageDeploymentService
};
