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

function pngBytes() {
  return Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
}

function jpegBytes() {
  return Buffer.from("/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJUAB//Z", "base64");
}

function gifBytes() {
  return Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");
}

function webpBytes() {
  return Buffer.from("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==", "base64");
}

function validImageFixtures() {
  return [
    { name: "valid-png.jpg", type: "image/jpeg", content: pngBytes(), mimeType: "image/png", extension: ".png" },
    { name: "valid-jpeg.png", type: "image/png", content: jpegBytes(), mimeType: "image/jpeg", extension: ".jpg" },
    { name: "valid-gif.png", type: "image/png", content: gifBytes(), mimeType: "image/gif", extension: ".gif" },
    { name: "valid-webp.png", type: "image/png", content: webpBytes(), mimeType: "image/webp", extension: ".webp" }
  ];
}

function truncatedImageFixtures() {
  const png = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png, 0);
  png.writeUInt32BE(13, 8);
  png.write("IHDR", 12, "ascii");
  png.writeUInt32BE(1, 16);
  png.writeUInt32BE(1, 20);

  const gif = Buffer.alloc(10);
  gif.write("GIF89a", 0, "ascii");
  gif.writeUInt16LE(1, 6);
  gif.writeUInt16LE(1, 8);

  const webp = Buffer.alloc(16);
  webp.write("RIFF", 0, "ascii");
  webp.writeUInt32LE(8, 4);
  webp.write("WEBP", 8, "ascii");
  webp.write("VP8 ", 12, "ascii");

  return [
    { name: "truncated.png", type: "image/png", content: png },
    { name: "truncated.jpg", type: "image/jpeg", content: Buffer.from([0xff, 0xd8, 0xff, 0xe0]) },
    { name: "truncated.gif", type: "image/gif", content: gif },
    { name: "truncated.webp", type: "image/webp", content: webp }
  ];
}

function corruptImageFixtures() {
  const png = Buffer.from(pngBytes());
  png[29] ^= 0xff;
  const jpeg = Buffer.from(jpegBytes());
  const frameOffset = jpeg.indexOf(Buffer.from([0xff, 0xc0]));
  jpeg[frameOffset + 9] = 4;
  const gif = Buffer.from(gifBytes());
  const imageOffset = gif.indexOf(0x2c);
  gif.writeUInt16LE(0, imageOffset + 5);
  const webp = Buffer.from(webpBytes());
  webp[20] = 0;
  return [
    { name: "corrupt-crc.png", type: "image/png", content: png },
    { name: "corrupt-frame.jpg", type: "image/jpeg", content: jpeg },
    { name: "corrupt-dimensions.gif", type: "image/gif", content: gif },
    { name: "corrupt-signature.webp", type: "image/webp", content: webp }
  ];
}

function decoderInvalidImageFixtures() {
  return [
    { name: "invalid-pixels.png", type: "image/png", content: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAAUlEQVQAKDh96AAAAABJRU5ErkJggg==", "base64") },
    { name: "invalid-entropy.jpg", type: "image/jpeg", content: Buffer.from("/9j/wAALCAABAAEBAREA/9oACAEBAAA/AAH/2Q==", "base64") },
    { name: "invalid-lzw.gif", type: "image/gif", content: Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAnwBADs=", "base64") },
    { name: "invalid-bitstream.webp", type: "image/webp", content: Buffer.from("UklGRhIAAABXRUJQVlA4TAUAAAAvAAAAAAA=", "base64") }
  ];
}

function trailingPayloadFixtures() {
  const suffix = Buffer.from("TRAIL", "ascii");
  return [
    { name: "trailing.png", type: "image/png", content: Buffer.concat([pngBytes(), suffix]) },
    { name: "trailing.jpg", type: "image/jpeg", content: Buffer.concat([jpegBytes(), suffix, Buffer.from([0xff, 0xd9])]) },
    { name: "trailing.gif", type: "image/gif", content: Buffer.concat([gifBytes(), suffix]) },
    { name: "trailing.webp", type: "image/webp", content: Buffer.concat([webpBytes(), suffix]) }
  ];
}

function imageForm(files, metadata) {
  const form = new FormData();
  files.forEach(({ name, content = pngBytes(), type = "image/png" }) => {
    form.append("files", new Blob([content], { type }), name);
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
  process.env.AI_PROVIDER = "apimart";
  process.env.VISUAL_ANALYZER_PROVIDER = "mock";
  process.env.CREATIVE_PLANNER_PROVIDER = "mock";
  process.env.COPY_AGENT_PROVIDER = "mock";
  process.env.FIDELITY_PROVIDER = "mock";

  // The runtime remains PostgreSQL-only. This verification imports the exported app
  // against the repository's legacy JSON test driver without changing that guard.
  require("../config/validateRuntimeConfig").assertRuntimeConfig = () => ({ warnings: [] });
  const session = require("express-session");
  require("../repositories/postgresRepository").getPool = () => ({
    query() {
      throw new Error("Product card HTTP verification must not query PostgreSQL");
    }
  });
  require("../services/sessionService").createSessionStore = () => new session.MemoryStore();
  const { app, ready } = require("../index");
  const { uploadsDir } = require("../config/storagePaths");
  const { readDatabase } = require("../repositories/storageRepository");
  const { detectedImageType } = require("../middleware/upload");
  await ready;
  let decodeYieldedToEventLoop = false;
  const pendingDecode = detectedImageType(pngBytes());
  setImmediate(() => { decodeYieldedToEventLoop = true; });
  assert.deepEqual(await pendingDecode, {
    mimeType: "image/png",
    extension: ".png",
    pages: 1,
    pixelCount: 1
  }, "native decoding returns canonical metadata and decoded resource size");
  assert.equal(decodeYieldedToEventLoop, true, "full image decoding yields instead of blocking the event loop in JavaScript");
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
    const statusCardPatch = await request(baseUrl, `/api/product-cards/${card.id}`, jsonOptions("PATCH", {
      status: "archived",
      expectedUpdatedAt: card.updatedAt
    }, designerCookie));
    assert.equal(statusCardPatch.response.status, 400, "ordinary card PATCH rejects lifecycle fields");

    const updatedCardResult = await request(baseUrl, `/api/product-cards/${card.id}`, jsonOptions("PATCH", {
      category: "beauty",
      expectedUpdatedAt: card.updatedAt
    }, designerCookie));
    assert.equal(updatedCardResult.response.status, 200, "designer edits a product card");
    let currentCard = updatedCardResult.payload.data.productCard;

    const createdSku = await request(baseUrl, `/api/product-cards/${card.id}/skus`, jsonOptions("POST", {
      skuCode: "03",
      label: "03 Rose",
      color: "Rose",
      packageText: ["ROSE BOX"],
      claims: ["Rose shine"]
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
    const statusSkuPatch = await request(baseUrl, `/api/product-skus/${secondSku.id}`, jsonOptions("PATCH", {
      status: "archived",
      expectedUpdatedAt: updatedSecondSku.updatedAt
    }, designerCookie));
    assert.equal(statusSkuPatch.response.status, 400, "ordinary SKU PATCH rejects lifecycle fields");

    const archivedSkuResult = await request(baseUrl, `/api/product-skus/${secondSku.id}/archive`, jsonOptions("POST", {
      expectedUpdatedAt: updatedSecondSku.updatedAt
    }, designerCookie));
    assert.equal(archivedSkuResult.response.status, 200, "designer archives a product SKU");
    assert.equal(archivedSkuResult.payload.data.productSku.status, "archived");
    const archivedSkuPatch = await request(baseUrl, `/api/product-skus/${secondSku.id}`, jsonOptions("PATCH", {
      label: "Restored through PATCH",
      expectedUpdatedAt: archivedSkuResult.payload.data.productSku.updatedAt
    }, designerCookie));
    assert.equal(archivedSkuPatch.response.status, 409, "archived SKU records reject ordinary edits");

    const groupedSkuResult = await request(baseUrl, `/api/product-cards/${card.id}/skus`, jsonOptions("POST", {
      skuCode: "05",
      label: "05 Coral",
      packageText: ["CORAL BOX"],
      claims: ["Coral shine"]
    }, designerCookie));
    assert.equal(groupedSkuResult.response.status, 201, "designer creates a second active SKU with different effective facts");
    const groupedSku = groupedSkuResult.payload.data.productSku;

    const storedImageService = require("../services/storedImageService");
    const persistProductImageUpload = storedImageService.persistProductImageUpload;
    const filesBeforeUnexpectedFailure = await fs.readdir(uploadsDir).catch(() => []);
    storedImageService.persistProductImageUpload = async () => {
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
      storedImageService.persistProductImageUpload = persistProductImageUpload;
    }
    assert.equal(unexpectedUpload.response.status, 500, "unexpected upload failures use central error handling");
    assert.equal(unexpectedUpload.payload.error.code, "INTERNAL_ERROR");
    assert.equal(unexpectedUpload.payload.error.message, "服务器暂时无法完成本次操作，原因尚未确认。请稍后重试；若持续出现，请联系管理员。");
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

    const filesBeforeTruncatedUploads = await fs.readdir(uploadsDir).catch(() => []);
    const imagesBeforeTruncatedUploads = (await request(baseUrl, `/api/product-cards/${card.id}`, {
      headers: { Cookie: designerCookie }
    })).payload.data.productCard.images.length;
    for (const fixture of [
      ...truncatedImageFixtures(),
      ...corruptImageFixtures(),
      ...decoderInvalidImageFixtures(),
      ...trailingPayloadFixtures()
    ]) {
      const truncatedUpload = await request(baseUrl, `/api/product-cards/${card.id}/images`, {
        method: "POST",
        headers: { Cookie: designerCookie },
        body: imageForm([fixture], [{ productSkuId: sku.id, role: "angle" }])
      });
      assert.equal(truncatedUpload.response.status, 400, `${fixture.name} is rejected instead of trusting a partial signature`);
      assert.equal(truncatedUpload.payload.error.details?.fileName, fixture.name, `${fixture.name} rejection identifies the client file`);
    }
    assert.deepEqual(await fs.readdir(uploadsDir).catch(() => []), filesBeforeTruncatedUploads, "corrupt image rejection leaves no upload files");
    assert.equal((await request(baseUrl, `/api/product-cards/${card.id}`, {
      headers: { Cookie: designerCookie }
    })).payload.data.productCard.images.length, imagesBeforeTruncatedUploads, "corrupt image rejection creates no image records");

    async function assertUploadLimit(envName, limit, fixtures, label) {
      const previous = process.env[envName];
      const filesBefore = await fs.readdir(uploadsDir).catch(() => []);
      const imagesBefore = (await request(baseUrl, `/api/product-cards/${card.id}`, {
        headers: { Cookie: designerCookie }
      })).payload.data.productCard.images.length;
      process.env[envName] = String(limit);
      let limited;
      try {
        limited = await request(baseUrl, `/api/product-cards/${card.id}/images`, {
          method: "POST",
          headers: { Cookie: designerCookie },
          body: imageForm(fixtures, fixtures.map(() => ({ productSkuId: sku.id, role: "angle" })))
        });
      } finally {
        if (previous === undefined) delete process.env[envName];
        else process.env[envName] = previous;
      }
      assert.equal(limited.response.status, 400, label);
      assert.deepEqual(await fs.readdir(uploadsDir).catch(() => []), filesBefore, `${label} leaves no upload files`);
      assert.equal((await request(baseUrl, `/api/product-cards/${card.id}`, {
        headers: { Cookie: designerCookie }
      })).payload.data.productCard.images.length, imagesBefore, `${label} creates no image records`);
    }
    const twoOnePixelPngs = [
      { name: "limit-a.png", content: pngBytes() },
      { name: "limit-b.png", content: pngBytes() }
    ];
    await assertUploadLimit("UPLOAD_MAX_TOTAL_SIZE", pngBytes().length, twoOnePixelPngs, "aggregate upload bytes are bounded");
    await assertUploadLimit("UPLOAD_MAX_TOTAL_PIXELS", 1, twoOnePixelPngs, "aggregate decoded pixels are bounded");
    await assertUploadLimit("UPLOAD_MAX_TOTAL_PAGES", 1, twoOnePixelPngs, "aggregate decoded pages are bounded");

    const validFormats = validImageFixtures();
    const validFormatUpload = await request(baseUrl, `/api/product-cards/${card.id}/images`, {
      method: "POST",
      headers: { Cookie: designerCookie },
      body: imageForm(validFormats, validFormats.map(() => ({ productSkuId: sku.id, role: "angle" })))
    });
    assert.equal(validFormatUpload.response.status, 201, "complete supported image structures remain uploadable");
    for (const fixture of validFormats) {
      const expectedFileName = `${path.parse(fixture.name).name}${fixture.extension}`;
      const stored = validFormatUpload.payload.data.images.find((image) => image.fileName === expectedFileName);
      assert.equal(stored?.mimeType, fixture.mimeType, `${fixture.name} is stored with its decoded MIME type`);
    }

    const upload = await request(baseUrl, `/api/product-cards/${card.id}/images`, {
      method: "POST",
      headers: { Cookie: designerCookie },
      body: imageForm([
        { name: "03-primary.jpg" },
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
    assert.equal(primary.mimeType, "image/png", "stored image MIME is derived from bytes rather than the original extension");
    assert.equal(primary.url, `/api/stored-objects/product-images/${primary.id}`, "stored images use the authenticated object route");
    assert.equal(primary.storageType, "local", "the local test driver still uses object storage semantics");
    assert.match(primary.objectKey, new RegExp(`^frame/product-images/${primary.id}/source\\.png$`));
    assert.equal(primary.fileName, "03-primary.png", "stored display filename uses the extension derived from image bytes");

    const filesBeforePartialUpload = await fs.readdir(uploadsDir).catch(() => []);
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
      (await fs.readdir(uploadsDir).catch(() => [])).length,
      filesBeforePartialUpload.length,
      "object-backed partial uploads do not create local upload files"
    );

    const filesBeforeInvalidMetadata = await fs.readdir(uploadsDir).catch(() => []);
    const invalidMetadataUpload = await request(baseUrl, `/api/product-cards/${card.id}/images`, {
      method: "POST",
      headers: { Cookie: designerCookie },
      body: imageForm([{ name: "invalid-metadata.png" }], { role: "primary" })
    });
    assert.equal(invalidMetadataUpload.response.status, 400, "invalid metadata arrays are rejected");
    assert.equal(invalidMetadataUpload.payload.error.details.fileName, "invalid-metadata.png");
    assert.deepEqual(
      await fs.readdir(uploadsDir).catch(() => []),
      filesBeforeInvalidMetadata,
      "fatal metadata errors remove all files written by that request"
    );

    const filesBeforeMulterRejection = await fs.readdir(uploadsDir).catch(() => []);
    const unsupportedForm = new FormData();
    unsupportedForm.append("files", new Blob(["not-an-image"], { type: "image/png" }), "spoofed-source.jpg");
    unsupportedForm.append("metadata", JSON.stringify([{ productSkuId: sku.id, role: "primary" }]));
    const multerRejected = await request(baseUrl, `/api/product-cards/${card.id}/images`, {
      method: "POST",
      headers: { Cookie: designerCookie },
      body: unsupportedForm
    });
    assert.equal(multerRejected.response.status, 400, "a spoofed image MIME type is rejected by byte inspection");
    assert.equal(
      multerRejected.payload.error.details?.fileName,
      "spoofed-source.jpg",
      "byte validation identifies the original filename"
    );
    assert.deepEqual(await fs.readdir(uploadsDir).catch(() => []), filesBeforeMulterRejection);

    const filesBeforeMixedMagic = await fs.readdir(uploadsDir).catch(() => []);
    const imagesBeforeMixedMagic = (await request(baseUrl, `/api/product-cards/${card.id}`, {
      headers: { Cookie: designerCookie }
    })).payload.data.productCard.images.length;
    const mixedMagicUpload = await request(baseUrl, `/api/product-cards/${card.id}/images`, {
      method: "POST",
      headers: { Cookie: designerCookie },
      body: imageForm([
        { name: "first-valid.png" },
        { name: "second-spoofed.png", content: Buffer.from("not-an-image") }
      ], [
        { productSkuId: sku.id, role: "angle" },
        { productSkuId: sku.id, role: "angle" }
      ])
    });
    assert.equal(mixedMagicUpload.response.status, 400, "a later spoofed file rejects the whole untrusted byte batch");
    assert.deepEqual(await fs.readdir(uploadsDir).catch(() => []), filesBeforeMixedMagic, "mixed-format rejection leaves no local upload files");
    assert.equal((await request(baseUrl, `/api/product-cards/${card.id}`, {
      headers: { Cookie: designerCookie }
    })).payload.data.productCard.images.length, imagesBeforeMixedMagic, "mixed-format rejection creates no image records");

    const immutableImagePatch = await request(baseUrl, `/api/product-images/${primary.id}`, jsonOptions("PATCH", {
      fileName: "03-primary-approved.png",
      url: "/uploads/redirected.png",
      expectedUpdatedAt: primary.updatedAt
    }, designerCookie));
    assert.equal(immutableImagePatch.response.status, 400, "image PATCH rejects immutable uploaded-file identity fields");
    const primaryAfterImmutablePatch = await request(baseUrl, `/api/product-cards/${card.id}`, {
      headers: { Cookie: designerCookie }
    });
    primary = primaryAfterImmutablePatch.payload.data.productCard.images.find((image) => image.id === primary.id);
    assert.notEqual(primary.url, "/uploads/redirected.png", "rejected image identity changes are not persisted");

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
    const zeroSkuSelection = await request(baseUrl, `/api/product-cards/${card.id}/resolve-selection`, jsonOptions("POST", {
      productSkuIds: [],
      productImageIds: []
    }, designerCookie));
    assert.equal(zeroSkuSelection.response.status, 400, "production selection requires at least one active SKU");
    const groupedResolved = await request(baseUrl, `/api/product-cards/${card.id}/resolve-selection`, jsonOptions("POST", {
      productSkuIds: [sku.id, groupedSku.id],
      productImageIds: [primary.id, detail.id]
    }, designerCookie));
    assert.equal(groupedResolved.response.status, 200, "two SKUs with differing packaging and claims resolve through HTTP");
    assert.deepEqual(groupedResolved.payload.data.skuFacts.map((entry) => ({
      skuId: entry.skuId,
      packageText: entry.facts.packageText,
      claims: entry.facts.claims
    })), [
      { skuId: sku.id, packageText: ["ROSE BOX"], claims: ["Rose shine"] },
      { skuId: groupedSku.id, packageText: ["CORAL BOX"], claims: ["Coral shine"] }
    ], "HTTP resolution keeps each SKU's effective facts grouped");
    const zeroSkuAtomicTask = await request(baseUrl, "/api/tasks/from-product-card", jsonOptions("POST", {
      task: {
        title: "Atomic source requires a SKU",
        workflowType: "single",
        brief: {
          productCardSource: {
            productCardId: card.id,
            productSkuIds: [],
            productImageIds: []
          },
          productFacts: { productName: "Velvet Lip Gloss", skuFacts: [] }
        }
      },
      expectedSelection: {
        card: groupedResolved.payload.data.card,
        skus: [],
        images: []
      }
    }, designerCookie));
    assert.equal(zeroSkuAtomicTask.response.status, 400, "the atomic task endpoint also requires at least one selected SKU");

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
      role: "detail",
      expectedUpdatedAt: angle.updatedAt
    }, designerCookie));
    assert.equal(imageVersionChange.response.status, 200);
    angle = imageVersionChange.payload.data.productImage;
    assert.equal(await imageVersionController.confirm({}), null, "image-only updatedAt changes return the controller to review");
    assert.equal(imageVersionController.getState().phase, "reviewing");
    const imageReview = imageVersionController.getState().card.images.find((image) => image.id === angle.id);
    assert.equal(imageReview.role, "detail", "image re-review displays the fresh role");
    assert.equal(imageReview.thumbnailUrl, angle.thumbnailUrl, "image re-review displays the fresh thumbnail");
    assert.equal(imageReview.updatedAt, angle.updatedAt, "image re-review displays the fresh version");
    const imageVersionResult = await imageVersionController.confirm({});
    assert.equal(imageVersionResult.images.find((image) => image.id === angle.id).role, "detail", "second confirm returns the fresh image object");

    const archivedImageResult = await request(baseUrl, `/api/product-images/${detail.id}/archive`, jsonOptions("POST", {
      expectedUpdatedAt: detail.updatedAt
    }, designerCookie));
    assert.equal(archivedImageResult.response.status, 200, "designer archives a product image");
    const archivedImagePatch = await request(baseUrl, `/api/product-images/${detail.id}`, jsonOptions("PATCH", {
      role: "angle",
      expectedUpdatedAt: archivedImageResult.payload.data.productImage.updatedAt
    }, designerCookie));
    assert.equal(archivedImagePatch.response.status, 409, "archived product images reject ordinary edits");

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
    function atomicTaskPayload(title, workflowType, source, expectedSelection) {
      return {
        task: {
          title,
          productName: "Velvet Lip Gloss",
          workflowType,
          brief: { productCardSource: source, productFacts: approvedFacts }
        },
        expectedSelection
      };
    }
    const tasksBeforeArchivedSelection = await request(baseUrl, "/api/tasks?limit=100", {
      headers: { Cookie: designerCookie }
    });
    const assetsBeforeArchivedSelection = (await readDatabase()).assets.length;
    const archivedSelectionSource = {
      productCardId: card.id,
      productSkuIds: [sku.id],
      productImageIds: [primary.id, detail.id, angle.id]
    };
    const archivedAtomicTask = await request(baseUrl, "/api/tasks/from-product-card", jsonOptions("POST",
      atomicTaskPayload("Archived selection must not create", "single", archivedSelectionSource, {
        card: initiallyResolved.payload.data.card,
        skus: initiallyResolved.payload.data.skus,
        images: initiallyResolved.payload.data.images
      }), designerCookie));
    assert.equal(archivedAtomicTask.response.status, 409, "an image archived after review rejects atomic task creation");
    const tasksAfterArchivedSelection = await request(baseUrl, "/api/tasks?limit=100", {
      headers: { Cookie: designerCookie }
    });
    assert.equal(
      tasksAfterArchivedSelection.payload.data.tasks.length,
      tasksBeforeArchivedSelection.payload.data.tasks.length,
      "an archived atomic selection creates zero tasks"
    );
    assert.equal((await readDatabase()).assets.length, assetsBeforeArchivedSelection, "an archived atomic selection creates zero assets");
    const productCardSource = {
      productCardId: card.id,
      productSkuIds: [sku.id],
      productImageIds: [primary.id, angle.id]
    };
    const ordinarySourceTask = await request(baseUrl, "/api/tasks", jsonOptions("POST", {
      title: "Ordinary route cannot claim a product card source",
      workflowType: "single",
      brief: { productCardSource, productFacts: approvedFacts }
    }, designerCookie));
    assert.equal(ordinarySourceTask.response.status, 400, "ordinary task creation rejects productCardSource");
    const ordinaryManualTask = await request(baseUrl, "/api/tasks", jsonOptions("POST", {
      title: "Manual task remains supported",
      workflowType: "single",
      brief: { productFacts: approvedFacts }
    }, designerCookie));
    assert.equal(ordinaryManualTask.response.status, 201, "ordinary manual task creation remains supported without a product-card source");
    const tasksBeforeUpdatedSelection = await request(baseUrl, "/api/tasks?limit=100", {
      headers: { Cookie: designerCookie }
    });
    const assetsBeforeUpdatedSelection = (await readDatabase()).assets.length;
    await new Promise((resolve) => setTimeout(resolve, 2));
    const atomicRaceImageUpdate = await request(baseUrl, `/api/product-images/${angle.id}`, jsonOptions("PATCH", {
      role: "angle",
      expectedUpdatedAt: angle.updatedAt
    }, designerCookie));
    assert.equal(atomicRaceImageUpdate.response.status, 200);
    angle = atomicRaceImageUpdate.payload.data.productImage;
    const updatedAtomicTask = await request(baseUrl, "/api/tasks/from-product-card", jsonOptions("POST",
      atomicTaskPayload("Updated selection must not create", "single", productCardSource, {
        card: freshSelection.payload.data.card,
        skus: freshSelection.payload.data.skus,
        images: freshSelection.payload.data.images
      }), designerCookie));
    assert.equal(updatedAtomicTask.response.status, 409, "an image updated after review rejects atomic task creation");
    const tasksAfterUpdatedSelection = await request(baseUrl, "/api/tasks?limit=100", {
      headers: { Cookie: designerCookie }
    });
    assert.equal(
      tasksAfterUpdatedSelection.payload.data.tasks.length,
      tasksBeforeUpdatedSelection.payload.data.tasks.length,
      "an updated atomic selection creates zero tasks"
    );
    assert.equal((await readDatabase()).assets.length, assetsBeforeUpdatedSelection, "an updated atomic selection creates zero assets");
    const atomicFreshSelection = await request(baseUrl, `/api/product-cards/${card.id}/resolve-selection`, jsonOptions("POST", {
      productSkuIds: [sku.id],
      productImageIds: [primary.id, angle.id]
    }, designerCookie));
    assert.equal(atomicFreshSelection.response.status, 200);
    const groupedAtomicSelection = await request(baseUrl, `/api/product-cards/${card.id}/resolve-selection`, jsonOptions("POST", {
      productSkuIds: [sku.id, groupedSku.id],
      productImageIds: [primary.id, angle.id]
    }, designerCookie));
    assert.equal(groupedAtomicSelection.response.status, 200);
    const groupedSource = {
      productCardId: card.id,
      productSkuIds: [sku.id, groupedSku.id],
      productImageIds: [primary.id, angle.id]
    };
    const groupedFacts = {
      ...groupedAtomicSelection.payload.data.productFacts,
      packageText: [],
      claims: [],
      skuFacts: groupedAtomicSelection.payload.data.skuFacts
    };
    const groupedTask = await request(baseUrl, "/api/tasks/from-product-card", jsonOptions("POST", {
      task: {
        title: "Two SKU grouped snapshot",
        productName: "Velvet Lip Gloss",
        workflowType: "suite",
        brief: { productCardSource: groupedSource, productFacts: groupedFacts }
      },
      expectedSelection: {
        card: groupedAtomicSelection.payload.data.card,
        skus: groupedAtomicSelection.payload.data.skus,
        images: groupedAtomicSelection.payload.data.images
      }
    }, designerCookie));
    assert.equal(groupedTask.response.status, 201, "atomic HTTP creation accepts the reviewed two-SKU selection");
    assert.deepEqual(groupedTask.payload.data.task.brief.productFacts.skuFacts, groupedFacts.skuFacts, "the atomic task snapshot preserves both SKU fact groups");
    async function assertAtomicVersionRejection(expectedSelection, label) {
      const before = await readDatabase();
      const rejected = await request(baseUrl, "/api/tasks/from-product-card", jsonOptions("POST",
        atomicTaskPayload(`${label} must not create`, "single", productCardSource, expectedSelection), designerCookie));
      assert.equal(rejected.response.status, 409, `${label} rejects atomic task creation`);
      const after = await readDatabase();
      assert.equal(after.tasks.length, before.tasks.length, `${label} creates zero tasks`);
      assert.equal(after.assets.length, before.assets.length, `${label} creates zero assets`);
    }
    await assertAtomicVersionRejection({
      ...atomicFreshSelection.payload.data,
      card: { ...atomicFreshSelection.payload.data.card, updatedAt: "stale-card-version" }
    }, "a stale card version");
    await assertAtomicVersionRejection({
      ...atomicFreshSelection.payload.data,
      skus: atomicFreshSelection.payload.data.skus.map((item) => ({
        ...item,
        updatedAt: "stale-sku-version"
      }))
    }, "a stale SKU version");
    const sourceBCardResult = await request(baseUrl, "/api/product-cards", jsonOptions("POST", {
      productName: "Source B Product"
    }, designerCookie));
    const sourceBCard = sourceBCardResult.payload.data.productCard;
    const sourceBSkuResult = await request(baseUrl, `/api/product-cards/${sourceBCard.id}/skus`, jsonOptions("POST", {
      skuCode: "B-01",
      label: "Source B"
    }, designerCookie));
    const sourceBSku = sourceBSkuResult.payload.data.productSku;
    const sourceBUpload = await request(baseUrl, `/api/product-cards/${sourceBCard.id}/images`, {
      method: "POST",
      headers: { Cookie: designerCookie },
      body: imageForm([{ name: "source-b-primary.png" }], [
        { productSkuId: sourceBSku.id, role: "primary" }
      ])
    });
    const sourceBImage = sourceBUpload.payload.data.images[0];
    const objectStorage = require("../storage/objectStorage").createObjectStorage();
    await objectStorage.deleteObject({ key: sourceBImage.objectKey });
    const invalidSourceBSelection = await request(baseUrl, `/api/product-cards/${sourceBCard.id}/resolve-selection`, jsonOptions("POST", {
      productSkuIds: [sourceBSku.id],
      productImageIds: [sourceBImage.id]
    }, designerCookie));
    assert.equal(invalidSourceBSelection.response.status, 200);
    const databaseBeforeInvalidSource = await readDatabase();
    const invalidSourceTask = await request(baseUrl, "/api/tasks/from-product-card", jsonOptions("POST",
      atomicTaskPayload("Invalid source image must not create", "single", {
        productCardId: sourceBCard.id,
        productSkuIds: [sourceBSku.id],
        productImageIds: [sourceBImage.id]
      }, {
        card: invalidSourceBSelection.payload.data.card,
        skus: invalidSourceBSelection.payload.data.skus,
        images: invalidSourceBSelection.payload.data.images
      }), designerCookie));
    assert.equal(invalidSourceTask.response.status, 409, "atomic creation rejects a selected local image whose file is unavailable");
    assert.equal(invalidSourceTask.payload.error.code, "PRODUCT_IMAGE_UNAVAILABLE");
    const databaseAfterInvalidSource = await readDatabase();
    assert.equal(databaseAfterInvalidSource.tasks.length, databaseBeforeInvalidSource.tasks.length, "an invalid source image creates zero tasks");
    assert.equal(databaseAfterInvalidSource.assets.length, databaseBeforeInvalidSource.assets.length, "an invalid source image creates zero assets");
    const tasksBeforeSourceMismatch = await request(baseUrl, "/api/tasks?limit=100", {
      headers: { Cookie: designerCookie }
    });
    const assetsBeforeSourceMismatch = (await readDatabase()).assets.length;
    const sourceMismatchTask = await request(baseUrl, "/api/tasks/from-product-card", jsonOptions("POST",
      atomicTaskPayload("Source A cannot copy B", "single", {
        ...productCardSource,
        productImageIds: [sourceBImage.id]
      }, {
        card: atomicFreshSelection.payload.data.card,
        skus: atomicFreshSelection.payload.data.skus,
        images: [{ id: sourceBImage.id, updatedAt: sourceBImage.updatedAt }]
      }), designerCookie));
    assert.equal(sourceMismatchTask.response.status, 409, "a source-A task cannot atomically copy a source-B image");
    const tasksAfterSourceMismatch = await request(baseUrl, "/api/tasks?limit=100", {
      headers: { Cookie: designerCookie }
    });
    assert.equal(
      tasksAfterSourceMismatch.payload.data.tasks.length,
      tasksBeforeSourceMismatch.payload.data.tasks.length,
      "a mismatched atomic source creates zero tasks"
    );
    assert.equal((await readDatabase()).assets.length, assetsBeforeSourceMismatch, "a mismatched atomic source creates zero assets");
    const createdTask = await request(baseUrl, "/api/tasks/from-product-card", jsonOptions("POST",
      atomicTaskPayload("Product card snapshot task", "single", productCardSource, {
        card: atomicFreshSelection.payload.data.card,
        skus: atomicFreshSelection.payload.data.skus,
        images: atomicFreshSelection.payload.data.images
      }), designerCookie));
    assert.equal(createdTask.response.status, 201, "designer atomically creates a product-card task and assets");
    const task = createdTask.payload.data.task;
    assert.deepEqual(task.brief.productCardSource, {
      productCardId: card.id,
      productSkuIds: [sku.id],
      productImageIds: [primary.id, angle.id]
    });
    assert.deepEqual(task.brief.productFacts.skuFacts, freshSelection.payload.data.skuFacts);
    assert.deepEqual(task.brief.productFacts.claims, ["User-approved high shine copy"]);
    const copiedAssets = createdTask.payload.data.assets;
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
    const anonymousTasks = await request(baseUrl, "/api/tasks?limit=100");
    assert.equal(anonymousTasks.response.status, 401, "task lists require authentication when AUTH_REQUIRED is enabled");
    const anonymousTask = await request(baseUrl, `/api/tasks/${task.id}`);
    assert.equal(anonymousTask.response.status, 401, "task snapshots require authentication when AUTH_REQUIRED is enabled");
    const anonymousAssets = await request(baseUrl, `/api/tasks/${task.id}/assets`);
    assert.equal(anonymousAssets.response.status, 401, "task asset reads require authentication when AUTH_REQUIRED is enabled");
    const anonymousReferenceAssets = await request(baseUrl, "/api/reference-assets");
    assert.equal(anonymousReferenceAssets.response.status, 401, "reference asset reads require authentication when AUTH_REQUIRED is enabled");
    const anonymousUpload = await request(baseUrl, primary.url);
    assert.equal(anonymousUpload.response.status, 401, "local uploads require authentication when AUTH_REQUIRED is enabled");
    const reviewerAssets = await request(baseUrl, `/api/tasks/${task.id}/assets`, { headers: { Cookie: reviewerCookie } });
    assert.equal(reviewerAssets.response.status, 404, "a reviewer from another workspace cannot read task assets");
    const reviewerReferenceAssets = await request(baseUrl, "/api/reference-assets", { headers: { Cookie: reviewerCookie } });
    assert.equal(reviewerReferenceAssets.response.status, 200, "authenticated reviewers can read reference assets");
    const reviewerUpload = await request(baseUrl, primary.url, { headers: { Cookie: reviewerCookie } });
    assert.equal(reviewerUpload.response.status, 200, "authenticated reviewers can read protected local uploads");
    process.env.AUTH_REQUIRED = "false";
    try {
      assert.equal((await request(baseUrl, `/api/tasks/${task.id}`)).response.status, 200, "local demo task reads remain available when auth is disabled");
      assert.equal((await request(baseUrl, "/api/reference-assets")).response.status, 200, "local demo reference reads remain available when auth is disabled");
      assert.equal((await request(baseUrl, primary.url)).response.status, 401, "stored product images remain private when demo auth is disabled");
    } finally {
      process.env.AUTH_REQUIRED = "true";
    }

    const createdSuiteTask = await request(baseUrl, "/api/tasks/from-product-card", jsonOptions("POST",
      atomicTaskPayload("Product card snapshot suite task", "suite", productCardSource, {
        card: atomicFreshSelection.payload.data.card,
        skus: atomicFreshSelection.payload.data.skus,
        images: atomicFreshSelection.payload.data.images
      }), designerCookie));
    assert.equal(createdSuiteTask.response.status, 201, "the same card atomically creates a suite task snapshot");
    const suiteTask = createdSuiteTask.payload.data.task;
    assert.deepEqual(suiteTask.brief.productCardSource, task.brief.productCardSource);
    assert.deepEqual(suiteTask.brief.productFacts, approvedFacts);
    const copiedSuiteAssets = createdSuiteTask.payload.data.assets;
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

    const legacyProductCardCopy = await request(
      baseUrl,
      `/api/tasks/${task.id}/assets/from-product-card`,
      jsonOptions("POST", {
        productCardId: card.id,
        productSkuIds: [sku.id],
        productImageIds: [primary.id]
      }, designerCookie)
    );
    assert.equal(legacyProductCardCopy.response.status, 404, "the legacy post-task product-card copy endpoint is retired");
    const unchangedAfterLegacyCopy = await request(baseUrl, `/api/tasks/${task.id}`, {
      headers: { Cookie: designerCookie }
    });
    assert.equal(unchangedAfterLegacyCopy.payload.data.assets.length, copiedAssets.length, "retired legacy copy cannot change the frozen task assets");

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
    const archivedCardPatch = await request(baseUrl, `/api/product-cards/${card.id}`, jsonOptions("PATCH", {
      productName: "Restored through PATCH",
      expectedUpdatedAt: archiveCard.payload.data.productCard.updatedAt
    }, designerCookie));
    assert.equal(archivedCardPatch.response.status, 409, "archived product cards reject ordinary edits");

    const taskAfterCardChanges = await request(baseUrl, `/api/tasks/${task.id}`, {
      headers: { Cookie: designerCookie }
    });
    assert.equal(taskAfterCardChanges.response.status, 200, "the task owner reads the task snapshot");
    assert.deepEqual(taskAfterCardChanges.payload.data.task.brief.productFacts, approvedFacts);
    assert.deepEqual(taskAfterCardChanges.payload.data.task.brief.productCardSource, task.brief.productCardSource);
    assert.deepEqual(taskAfterCardChanges.payload.data.assets, copiedAssets);
    const suiteTaskAfterCardChanges = await request(baseUrl, `/api/tasks/${suiteTask.id}`, {
      headers: { Cookie: designerCookie }
    });
    assert.equal(suiteTaskAfterCardChanges.response.status, 200, "the task owner reads the suite task snapshot");
    assert.deepEqual(suiteTaskAfterCardChanges.payload.data.task.brief.productFacts, approvedFacts);
    assert.deepEqual(suiteTaskAfterCardChanges.payload.data.task.brief.productCardSource, suiteTask.brief.productCardSource);
    assert.deepEqual(suiteTaskAfterCardChanges.payload.data.assets, copiedSuiteAssets);
    assert.deepEqual(
      suiteTaskAfterCardChanges.payload.data.assets.map((asset) => asset.url),
      copiedAssets.map((asset) => asset.url),
      "archiving the card does not change either task's copied asset URLs"
    );
    assert.equal(await objectStorage.exists({ key: primary.objectKey }), true, "stored product bytes remain available after card changes");

    console.log(JSON.stringify({
      ok: true,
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
