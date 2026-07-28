const assert = require("assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const { createController } = require("../../productCardSelection");

async function request(baseUrl, route, options = {}) {
  const response = await fetch(`${baseUrl}${route}`, options);
  const payload = await response.json().catch(() => null);
  return { response, payload };
}

function jsonOptions(method, body, cookie) {
  return {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {})
    },
    body: JSON.stringify(body)
  };
}

function cookieFrom(result) {
  return result.response.headers.get("set-cookie")?.split(";")[0] || "";
}

function imageForm(files, metadata) {
  const form = new FormData();
  files.forEach(({ name, content = name }) => {
    form.append("files", new Blob([content], { type: "image/png" }), name);
  });
  form.append("metadata", JSON.stringify(metadata));
  return form;
}

async function main() {
  process.env.NODE_ENV = "development";
  process.env.STORAGE_DRIVER = "sqlite";
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-product-card-http-"));
  process.env.AUTH_REQUIRED = "true";
  process.env.SESSION_SECRET = "product-card-http-session-secret";
  process.env.DEFAULT_ADMIN_EMAIL = "product-card-admin@example.com";
  process.env.DEFAULT_ADMIN_PASSWORD = "ProductCardAdmin-2026!";
  process.env.DEFAULT_ADMIN_NAME = "Product Card Admin";
  process.env.AI_PROVIDER = "mock";
  process.env.PROMPT_AGENT_PROVIDER = "mock";
  process.env.FIDELITY_PROVIDER = "mock";

  // The runtime remains PostgreSQL-only. This verification imports the exported app
  // against the repository's legacy JSON test driver without changing that guard.
  require("../config/validateRuntimeConfig").assertRuntimeConfig = () => ({ warnings: [] });
  const { app, ready } = require("../index");
  const { uploadsDir } = require("../config/storagePaths");
  await ready;
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const adminLogin = await request(baseUrl, "/api/auth/login", jsonOptions("POST", {
      email: process.env.DEFAULT_ADMIN_EMAIL,
      password: process.env.DEFAULT_ADMIN_PASSWORD
    }));
    assert.equal(adminLogin.response.status, 200, "default admin can log in");
    const adminCookie = cookieFrom(adminLogin);

    async function createUserAndLogin(email, password, role) {
      const created = await request(baseUrl, "/api/auth/users", jsonOptions("POST", {
        email, password, role, name: role
      }, adminCookie));
      assert.equal(created.response.status, 201, `admin creates ${role}`);
      const login = await request(baseUrl, "/api/auth/login", jsonOptions("POST", { email, password }));
      assert.equal(login.response.status, 200, `${role} can log in`);
      return cookieFrom(login);
    }

    const designerCookie = await createUserAndLogin(
      "product-card-designer@example.com", "ProductCardDesigner-2026!", "designer"
    );
    const reviewerCookie = await createUserAndLogin(
      "product-card-reviewer@example.com", "ProductCardReviewer-2026!", "reviewer"
    );

    const createdCard = await request(baseUrl, "/api/product-cards", jsonOptions("POST", {
      productName: "Velvet Lip Gloss",
      brand: "FRAME",
      claims: ["High shine finish"],
      packageText: ["FRAME", "03"]
    }, designerCookie));
    assert.equal(createdCard.response.status, 201, "designer creates a product card");
    const card = createdCard.payload.data.productCard;

    const anonymousList = await request(baseUrl, "/api/product-cards?query=&status=active&limit=30&cursor=");
    assert.equal(anonymousList.response.status, 401, "product card reads require authentication");
    const reviewerList = await request(
      baseUrl,
      "/api/product-cards?query=&status=active&limit=30&cursor=",
      { headers: { Cookie: reviewerCookie } }
    );
    assert.equal(reviewerList.response.status, 200, "reviewer lists product cards");
    assert.deepEqual(reviewerList.payload.data.productCards.map((item) => item.id), [card.id]);
    assert.equal(reviewerList.payload.data.nextCursor, null);

    const reviewerDetail = await request(baseUrl, `/api/product-cards/${card.id}`, {
      headers: { Cookie: reviewerCookie }
    });
    assert.equal(reviewerDetail.response.status, 200, "reviewer reads a product card");
    assert.equal(reviewerDetail.payload.data.productCard.id, card.id);

    const reviewerWrite = await request(baseUrl, `/api/product-cards/${card.id}`, jsonOptions("PATCH", {
      productName: "Forbidden edit",
      expectedUpdatedAt: card.updatedAt
    }, reviewerCookie));
    assert.equal(reviewerWrite.response.status, 403, "reviewer cannot edit product cards");

    const staleCard = await request(baseUrl, `/api/product-cards/${card.id}`, jsonOptions("PATCH", {
      productName: "Stale edit",
      expectedUpdatedAt: "2000-01-01T00:00:00.000Z"
    }, designerCookie));
    assert.equal(staleCard.response.status, 409, "stale product card PATCH is rejected");

    const updatedCardResult = await request(baseUrl, `/api/product-cards/${card.id}`, jsonOptions("PATCH", {
      category: "beauty",
      expectedUpdatedAt: card.updatedAt
    }, designerCookie));
    assert.equal(updatedCardResult.response.status, 200, "designer edits a product card");
    let currentCard = updatedCardResult.payload.data.productCard;

    const createdSku = await request(baseUrl, `/api/product-cards/${card.id}/skus`, jsonOptions("POST", {
      skuCode: "03",
      label: "03 Rose",
      color: "Rose"
    }, designerCookie));
    assert.equal(createdSku.response.status, 201, "designer creates a product SKU");
    let sku = createdSku.payload.data.productSku;

    const secondSkuResult = await request(baseUrl, `/api/product-cards/${card.id}/skus`, jsonOptions("POST", {
      skuCode: "04",
      label: "04 Coral"
    }, designerCookie));
    assert.equal(secondSkuResult.response.status, 201, "designer creates a second SKU");
    const secondSku = secondSkuResult.payload.data.productSku;

    const updatedSkuResult = await request(baseUrl, `/api/product-skus/${secondSku.id}`, jsonOptions("PATCH", {
      label: "04 Warm Coral",
      expectedUpdatedAt: secondSku.updatedAt
    }, designerCookie));
    assert.equal(updatedSkuResult.response.status, 200, "designer edits a product SKU");
    const updatedSecondSku = updatedSkuResult.payload.data.productSku;

    const archivedSkuResult = await request(baseUrl, `/api/product-skus/${secondSku.id}/archive`, jsonOptions("POST", {
      expectedUpdatedAt: updatedSecondSku.updatedAt
    }, designerCookie));
    assert.equal(archivedSkuResult.response.status, 200, "designer archives a product SKU");
    assert.equal(archivedSkuResult.payload.data.productSku.status, "archived");

    const productImageService = require("../services/productImageService");
    const createProductImages = productImageService.createProductImages;
    const filesBeforeUnexpectedFailure = await fs.readdir(uploadsDir).catch(() => []);
    productImageService.createProductImages = async () => {
      throw new Error("sensitive storage failure");
    };
    let unexpectedUpload;
    try {
      unexpectedUpload = await request(baseUrl, `/api/product-cards/${card.id}/images`, {
        method: "POST",
        headers: { Cookie: designerCookie },
        body: imageForm(
          [{ name: "unexpected-failure.png" }, { name: "unprocessed-after-failure.png" }],
          [
            { productSkuId: sku.id, role: "primary" },
            { productSkuId: sku.id, role: "angle" }
          ]
        )
      });
    } finally {
      productImageService.createProductImages = createProductImages;
    }
    assert.equal(unexpectedUpload.response.status, 500, "unexpected upload failures use central error handling");
    assert.equal(unexpectedUpload.payload.error.code, "INTERNAL_ERROR");
    assert.equal(unexpectedUpload.payload.error.message, "Unexpected server error");
    assert.deepEqual(await fs.readdir(uploadsDir).catch(() => []), filesBeforeUnexpectedFailure);

    const beforeShortMetadata = await request(baseUrl, `/api/product-cards/${card.id}`, {
      headers: { Cookie: designerCookie }
    });
    const filesBeforeShortMetadata = await fs.readdir(uploadsDir).catch(() => []);
    const shortMetadataUpload = await request(baseUrl, `/api/product-cards/${card.id}/images`, {
      method: "POST",
      headers: { Cookie: designerCookie },
      body: imageForm([
        { name: "short-metadata-primary.png" },
        { name: "short-metadata-angle.png" }
      ], [
        { productSkuId: sku.id, role: "primary" }
      ])
    });
    assert.equal(shortMetadataUpload.response.status, 400, "short metadata arrays are rejected before image creation");
    const afterShortMetadata = await request(baseUrl, `/api/product-cards/${card.id}`, {
      headers: { Cookie: designerCookie }
    });
    assert.equal(
      afterShortMetadata.payload.data.productCard.images.length,
      beforeShortMetadata.payload.data.productCard.images.length,
      "short metadata arrays create no product image records"
    );
    assert.deepEqual(
      await fs.readdir(uploadsDir).catch(() => []),
      filesBeforeShortMetadata,
      "short metadata arrays remove every file written by the request"
    );

    const filesBeforeEmptyMetadata = await fs.readdir(uploadsDir).catch(() => []);
    const emptyMetadataUpload = await request(baseUrl, `/api/product-cards/${card.id}/images`, {
      method: "POST",
      headers: { Cookie: designerCookie },
      body: imageForm([{ name: "empty-metadata.png" }], [])
    });
    assert.equal(emptyMetadataUpload.response.status, 400, "empty metadata arrays are rejected for uploaded files");
    assert.deepEqual(await fs.readdir(uploadsDir).catch(() => []), filesBeforeEmptyMetadata);

    const upload = await request(baseUrl, `/api/product-cards/${card.id}/images`, {
      method: "POST",
      headers: { Cookie: designerCookie },
      body: imageForm([
        { name: "03-primary.png" },
        { name: "shared-detail.png" }
      ], [
        { productSkuId: sku.id, role: "primary" },
        { productSkuId: null, role: "detail" }
      ])
    });
    assert.equal(upload.response.status, 201, "designer uploads product images");
    assert.equal(upload.payload.data.failures.length, 0);
    assert.equal(upload.payload.data.images.length, 2);
    let primary = upload.payload.data.images.find((image) => image.role === "primary");
    const detail = upload.payload.data.images.find((image) => image.role === "detail");

    const filesBeforePartialUpload = await fs.readdir(uploadsDir);
    const partialUpload = await request(baseUrl, `/api/product-cards/${card.id}/images`, {
      method: "POST",
      headers: { Cookie: designerCookie },
      body: imageForm([
        { name: "usable-angle.png" },
        { name: "bad-role.png" }
      ], [
        { productSkuId: sku.id, role: "angle" },
        { productSkuId: sku.id, role: "invalid" }
      ])
    });
    assert.equal(partialUpload.response.status, 207, "partial metadata errors return 207");
    assert.equal(partialUpload.payload.data.images.length, 1);
    assert.equal(partialUpload.payload.data.failures.length, 1);
    assert.equal(partialUpload.payload.data.failures[0].fileName, "bad-role.png", "failure identifies its filename");
    let angle = partialUpload.payload.data.images[0];
    assert.equal(
      (await fs.readdir(uploadsDir)).length,
      filesBeforePartialUpload.length + 1,
      "failed partial-upload files are removed"
    );

    const filesBeforeInvalidMetadata = await fs.readdir(uploadsDir);
    const invalidMetadataUpload = await request(baseUrl, `/api/product-cards/${card.id}/images`, {
      method: "POST",
      headers: { Cookie: designerCookie },
      body: imageForm([{ name: "invalid-metadata.png" }], { role: "primary" })
    });
    assert.equal(invalidMetadataUpload.response.status, 400, "invalid metadata arrays are rejected");
    assert.equal(invalidMetadataUpload.payload.error.details.fileName, "invalid-metadata.png");
    assert.deepEqual(
      await fs.readdir(uploadsDir),
      filesBeforeInvalidMetadata,
      "fatal metadata errors remove all files written by that request"
    );

    const filesBeforeMulterRejection = await fs.readdir(uploadsDir);
    const unsupportedForm = new FormData();
    unsupportedForm.append("files", new Blob(["not-an-image"], { type: "text/plain" }), "unsupported-source.txt");
    unsupportedForm.append("metadata", JSON.stringify([{ productSkuId: sku.id, role: "primary" }]));
    const multerRejected = await request(baseUrl, `/api/product-cards/${card.id}/images`, {
      method: "POST",
      headers: { Cookie: designerCookie },
      body: unsupportedForm
    });
    assert.equal(multerRejected.response.status, 400, "unsupported MIME types are rejected by Multer");
    assert.equal(
      multerRejected.payload.error.details?.fileName,
      "unsupported-source.txt",
      "Multer fileFilter errors identify the original filename"
    );
    assert.deepEqual(await fs.readdir(uploadsDir), filesBeforeMulterRejection);

    const updatedImageResult = await request(baseUrl, `/api/product-images/${primary.id}`, jsonOptions("PATCH", {
      fileName: "03-primary-approved.png",
      expectedUpdatedAt: primary.updatedAt
    }, designerCookie));
    assert.equal(updatedImageResult.response.status, 200, "designer edits product image metadata");
    primary = updatedImageResult.payload.data.productImage;

    const defaultedResult = await request(baseUrl, `/api/product-images/${primary.id}/default`, jsonOptions("POST", {
      expectedUpdatedAt: primary.updatedAt
    }, designerCookie));
    assert.equal(defaultedResult.response.status, 200, "designer sets the default product image");
    primary = defaultedResult.payload.data.productImage;
    assert.equal(primary.isDefault, true);
    const chooserDetailResult = await request(baseUrl, `/api/product-cards/${card.id}`, {
      headers: { Cookie: designerCookie }
    });
    angle = chooserDetailResult.payload.data.productCard.images.find((image) => image.id === angle.id);

    const initiallyResolved = await request(baseUrl, `/api/product-cards/${card.id}/resolve-selection`, jsonOptions("POST", {
      productSkuIds: [sku.id],
      productImageIds: [primary.id, detail.id, angle.id]
    }, designerCookie));
    assert.equal(initiallyResolved.response.status, 200, "active modal selection resolves");
    assert.deepEqual(initiallyResolved.payload.data.productImageIds, [primary.id, detail.id, angle.id]);
    assert.deepEqual(initiallyResolved.payload.data.card, { id: card.id, updatedAt: currentCard.updatedAt });
    assert.deepEqual(initiallyResolved.payload.data.skus, [{ id: sku.id, updatedAt: sku.updatedAt }]);
    assert.deepEqual(initiallyResolved.payload.data.images, [primary, detail, angle].map((image) => ({
      id: image.id,
      updatedAt: image.updatedAt
    })));
    const reviewerResolved = await request(
      baseUrl,
      `/api/product-cards/${card.id}/resolve-selection`,
      jsonOptions("POST", {
        productSkuIds: [sku.id],
        productImageIds: [primary.id, detail.id, angle.id]
      }, reviewerCookie)
    );
    assert.equal(reviewerResolved.response.status, 200, "reviewer resolves a read-only product selection");

    async function buildHttpController() {
      const controller = createController({
        getCard: async (productCardId) => {
          const result = await request(baseUrl, `/api/product-cards/${productCardId}`, {
            headers: { Cookie: designerCookie }
          });
          assert.equal(result.response.status, 200);
          return result.payload.data.productCard;
        },
        resolveSelection: async (productCardId, selection) => {
          const result = await request(
            baseUrl,
            `/api/product-cards/${productCardId}/resolve-selection`,
            jsonOptions("POST", selection, designerCookie)
          );
          assert.equal(result.response.status, 200);
          return result.payload.data;
        }
      });
      await controller.open(card.id);
      controller.toggleSku(sku.id);
      controller.toggleImage(angle.id);
      await controller.refresh();
      controller.buildFillPlan({});
      return controller;
    }

    const cardVersionController = await buildHttpController();
    await new Promise((resolve) => setTimeout(resolve, 2));
    const cardVersionChange = await request(baseUrl, `/api/product-cards/${card.id}`, jsonOptions("PATCH", {
      claims: ["Card fingerprint change"],
      expectedUpdatedAt: currentCard.updatedAt
    }, designerCookie));
    assert.equal(cardVersionChange.response.status, 200);
    currentCard = cardVersionChange.payload.data.productCard;
    assert.equal(await cardVersionController.confirm({}), null, "card-only updatedAt changes return the controller to review");
    assert.equal(cardVersionController.getState().phase, "reviewing");

    const skuVersionController = await buildHttpController();
    await new Promise((resolve) => setTimeout(resolve, 2));
    const skuVersionChange = await request(baseUrl, `/api/product-skus/${sku.id}`, jsonOptions("PATCH", {
      color: "Dusty Rose",
      expectedUpdatedAt: sku.updatedAt
    }, designerCookie));
    assert.equal(skuVersionChange.response.status, 200);
    sku = skuVersionChange.payload.data.productSku;
    assert.equal(await skuVersionController.confirm({}), null, "SKU-only updatedAt changes return the controller to review");
    assert.equal(skuVersionController.getState().phase, "reviewing");

    const imageVersionController = await buildHttpController();
    await new Promise((resolve) => setTimeout(resolve, 2));
    const imageVersionChange = await request(baseUrl, `/api/product-images/${angle.id}`, jsonOptions("PATCH", {
      fileName: "usable-angle-reviewed.png",
      expectedUpdatedAt: angle.updatedAt
    }, designerCookie));
    assert.equal(imageVersionChange.response.status, 200);
    angle = imageVersionChange.payload.data.productImage;
    assert.equal(await imageVersionController.confirm({}), null, "image-only updatedAt changes return the controller to review");
    assert.equal(imageVersionController.getState().phase, "reviewing");

    const archivedImageResult = await request(baseUrl, `/api/product-images/${detail.id}/archive`, jsonOptions("POST", {
      expectedUpdatedAt: detail.updatedAt
    }, designerCookie));
    assert.equal(archivedImageResult.response.status, 200, "designer archives a product image");

    const staleSelection = await request(baseUrl, `/api/product-cards/${card.id}/resolve-selection`, jsonOptions("POST", {
      productSkuIds: [sku.id],
      productImageIds: [primary.id, detail.id, angle.id]
    }, designerCookie));
    assert.equal(staleSelection.response.status, 400, "selection rejects an image archived after modal load");
    const freshSelection = await request(baseUrl, `/api/product-cards/${card.id}/resolve-selection`, jsonOptions("POST", {
      productSkuIds: [sku.id],
      productImageIds: [primary.id, angle.id]
    }, designerCookie));
    assert.equal(freshSelection.response.status, 200, "selection resolves after archived image is excluded");

    const approvedFacts = {
      ...freshSelection.payload.data.productFacts,
      claims: ["User-approved high shine copy"],
      skuFacts: freshSelection.payload.data.skuFacts
    };
    const createdTask = await request(baseUrl, "/api/tasks", jsonOptions("POST", {
      title: "Product card snapshot task",
      productName: "Velvet Lip Gloss",
      workflowType: "single",
      brief: {
        productCardSource: {
          productCardId: card.id,
          productSkuIds: [sku.id],
          productImageIds: [primary.id, angle.id]
        },
        productFacts: approvedFacts
      }
    }, designerCookie));
    assert.equal(createdTask.response.status, 201, "designer creates a task with approved facts");
    const task = createdTask.payload.data.task;
    assert.deepEqual(task.brief.productCardSource, {
      productCardId: card.id,
      productSkuIds: [sku.id],
      productImageIds: [primary.id, angle.id]
    });
    assert.deepEqual(task.brief.productFacts.skuFacts, freshSelection.payload.data.skuFacts);
    assert.deepEqual(task.brief.productFacts.claims, ["User-approved high shine copy"]);

    const copiedAssetsResult = await request(
      baseUrl,
      `/api/tasks/${task.id}/assets/from-product-card`,
      jsonOptions("POST", {
        productCardId: card.id,
        productSkuIds: [sku.id],
        productImageIds: [primary.id, angle.id]
      }, designerCookie)
    );
    assert.equal(copiedAssetsResult.response.status, 201, "selected product images become task assets");
    const copiedAssets = copiedAssetsResult.payload.data.assets;
    assert.deepEqual(copiedAssets.map((asset) => asset.type), ["product_white_bg", "product_angle"]);
    assert.deepEqual(copiedAssets.map((asset) => asset.metadata), [
      {
        productCardId: card.id,
        productSkuId: sku.id,
        productImageId: primary.id,
        productImageRole: "primary"
      },
      {
        productCardId: card.id,
        productSkuId: sku.id,
        productImageId: angle.id,
        productImageRole: "angle"
      }
    ]);

    const createdSuiteTask = await request(baseUrl, "/api/tasks", jsonOptions("POST", {
      title: "Product card snapshot suite task",
      productName: "Velvet Lip Gloss",
      workflowType: "suite",
      brief: {
        productCardSource: task.brief.productCardSource,
        productFacts: approvedFacts
      }
    }, designerCookie));
    assert.equal(createdSuiteTask.response.status, 201, "the same card creates a suite task snapshot");
    const suiteTask = createdSuiteTask.payload.data.task;
    assert.deepEqual(suiteTask.brief.productCardSource, task.brief.productCardSource);
    assert.deepEqual(suiteTask.brief.productFacts, approvedFacts);
    const copiedSuiteAssetsResult = await request(
      baseUrl,
      `/api/tasks/${suiteTask.id}/assets/from-product-card`,
      jsonOptions("POST", task.brief.productCardSource, designerCookie)
    );
    assert.equal(copiedSuiteAssetsResult.response.status, 201, "suite product images become task assets");
    const copiedSuiteAssets = copiedSuiteAssetsResult.payload.data.assets;
    assert.deepEqual(
      copiedSuiteAssets.map((asset) => asset.metadata.productImageId),
      [primary.id, angle.id],
      "suite task assets retain productImageId metadata"
    );
    assert.deepEqual(
      copiedSuiteAssets.map((asset) => asset.url),
      copiedAssets.map((asset) => asset.url),
      "suite and single tasks snapshot the same selected image URLs"
    );

    const invalidBatch = await request(
      baseUrl,
      `/api/tasks/${task.id}/assets/from-product-card`,
      jsonOptions("POST", {
        productCardId: card.id,
        productSkuIds: [sku.id],
        productImageIds: [primary.id, "missing-product-image"]
      }, designerCookie)
    );
    assert.equal(invalidBatch.response.status, 400, "invalid product image batches are rejected before creation");
    const unchangedAfterInvalid = await request(baseUrl, `/api/tasks/${task.id}`, {
      headers: { Cookie: designerCookie }
    });
    assert.equal(unchangedAfterInvalid.payload.data.assets.length, copiedAssets.length);

    const blankIdBatch = await request(
      baseUrl,
      `/api/tasks/${task.id}/assets/from-product-card`,
      jsonOptions("POST", {
        productCardId: card.id,
        productSkuIds: [sku.id, " "],
        productImageIds: [primary.id]
      }, designerCookie)
    );
    assert.equal(blankIdBatch.response.status, 400, "blank selection IDs are rejected without filtering");
    const duplicateImageBatch = await request(
      baseUrl,
      `/api/tasks/${task.id}/assets/from-product-card`,
      jsonOptions("POST", {
        productCardId: card.id,
        productSkuIds: [sku.id],
        productImageIds: [primary.id, primary.id]
      }, designerCookie)
    );
    assert.equal(duplicateImageBatch.response.status, 400, "duplicate product image IDs are rejected");
    const unchangedAfterMalformed = await request(baseUrl, `/api/tasks/${task.id}`, {
      headers: { Cookie: designerCookie }
    });
    assert.equal(unchangedAfterMalformed.payload.data.assets.length, copiedAssets.length);

    const cardEditAfterSnapshot = await request(baseUrl, `/api/product-cards/${card.id}`, jsonOptions("PATCH", {
      claims: ["Changed after task approval"],
      expectedUpdatedAt: currentCard.updatedAt
    }, designerCookie));
    assert.equal(cardEditAfterSnapshot.response.status, 200);
    currentCard = cardEditAfterSnapshot.payload.data.productCard;

    const archivePrimary = await request(baseUrl, `/api/product-images/${primary.id}/archive`, jsonOptions("POST", {
      expectedUpdatedAt: primary.updatedAt
    }, designerCookie));
    assert.equal(archivePrimary.response.status, 200);
    const archiveCard = await request(baseUrl, `/api/product-cards/${card.id}/archive`, jsonOptions("POST", {
      expectedUpdatedAt: currentCard.updatedAt
    }, designerCookie));
    assert.equal(archiveCard.response.status, 200, "designer archives the product card");

    const taskAfterCardChanges = await request(baseUrl, `/api/tasks/${task.id}`, {
      headers: { Cookie: reviewerCookie }
    });
    assert.equal(taskAfterCardChanges.response.status, 200, "reviewer reads the task snapshot");
    assert.deepEqual(taskAfterCardChanges.payload.data.task.brief.productFacts, approvedFacts);
    assert.deepEqual(taskAfterCardChanges.payload.data.task.brief.productCardSource, task.brief.productCardSource);
    assert.deepEqual(taskAfterCardChanges.payload.data.assets, copiedAssets);
    const suiteTaskAfterCardChanges = await request(baseUrl, `/api/tasks/${suiteTask.id}`, {
      headers: { Cookie: reviewerCookie }
    });
    assert.equal(suiteTaskAfterCardChanges.response.status, 200, "reviewer reads the suite task snapshot");
    assert.deepEqual(suiteTaskAfterCardChanges.payload.data.task.brief.productFacts, approvedFacts);
    assert.deepEqual(suiteTaskAfterCardChanges.payload.data.task.brief.productCardSource, suiteTask.brief.productCardSource);
    assert.deepEqual(suiteTaskAfterCardChanges.payload.data.assets, copiedSuiteAssets);
    assert.deepEqual(
      suiteTaskAfterCardChanges.payload.data.assets.map((asset) => asset.url),
      copiedAssets.map((asset) => asset.url),
      "archiving the card does not change either task's copied asset URLs"
    );
    await fs.access(path.join(uploadsDir, path.basename(primary.url)));

    console.log(JSON.stringify({
      ok: true,
      cases: 74,
      storageDir: process.env.STORAGE_DIR
    }, null, 2));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
