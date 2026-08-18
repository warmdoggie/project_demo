# Product Image OSS Persistence Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make new product-card images durable in private OSS, serve them through FRAME authentication, and preserve actionable compatibility for missing legacy local records.

**Architecture:** Extend the existing stored-image write-then-record service with a product-image boundary instead of adding a host upload volume. Product-image records retain canonical object metadata and authenticated FRAME URLs; task submission checks object existence and copies the object fields into task assets. Legacy local records remain readable only when their files still exist.

**Tech Stack:** Node.js, Express, Multer memory storage, Sharp upload validation, existing object-storage abstraction, PostgreSQL/JSON repository adapters, private OSS.

## Global Constraints

- New product images use private object storage as their persistence source; do not add a `/uploads` production volume.
- Object keys must not contain user file names, credentials, or unchecked path segments.
- OSS write failure creates no database row; database failure deletes the newly written object.
- Do not delete, archive, or fabricate the currently missing legacy product-image record.
- API responses must not expose OSS credentials, signed-query parameters, or long-lived private URLs.
- Preserve all unrelated untracked workspace files.

---

### Task 1: Product-image object identity and record schema

**Files:**
- Modify: `server/storage/objectKeys.js`
- Modify: `server/storage/storedObjectUrls.js`
- Modify: `server/services/productCardDomain.js`
- Test: `server/scripts/verifyObjectKeys.js`
- Test: `server/scripts/verifyProductCardDomain.js`

**Interfaces:**
- Produces: `productImageSourceKey({ productImageId, extension }): string`
- Produces: `storedProductImageUrl(productImageId): string`
- Produces: normalized product-image fields `bucket`, `objectKey`, `sha256`, `width`, `height`

- [ ] **Step 1: Add failing key, URL, and normalization assertions**

```js
assert.equal(
  productImageSourceKey({ productImageId: "product_image_123", extension: "png" }),
  "frame/product-images/product_image_123/source.png"
);
assert.equal(storedProductImageUrl("product_image_123"), "/api/stored-objects/product-images/product_image_123");
const normalized = normalizeProductImage({
  productCardId: "card_1", role: "primary", storageType: "oss",
  bucket: "private", objectKey: "frame/product-images/product_image_123/source.png",
  sha256: "a".repeat(64), width: 1200, height: 1200
});
assert.equal(normalized.bucket, "private");
assert.equal(normalized.sha256, "a".repeat(64));
assert.equal(normalized.width, 1200);
assert.equal(normalized.height, 1200);
```

- [ ] **Step 2: Run the focused checks and confirm RED**

Run: `node server/scripts/verifyObjectKeys.js && node server/scripts/verifyProductCardDomain.js`

Expected: FAIL because the key/URL exports and normalized object fields do not exist.

- [ ] **Step 3: Add the minimal key, URL, and field implementation**

```js
function productImageSourceKey({ productImageId, extension }) {
  return `frame/product-images/${safeSegment(productImageId, "productImageId")}/source.${safeExtension(extension)}`;
}

function storedProductImageUrl(productImageId) {
  return `/api/stored-objects/product-images/${productImageId}`;
}
```

In `normalizeProductImage`, retain trimmed `bucket`, `objectKey`, and `sha256`, plus positive integer `width` and `height`, without changing existing role/default/status validation.

- [ ] **Step 4: Run the focused checks and confirm GREEN**

Run: `node server/scripts/verifyObjectKeys.js && node server/scripts/verifyProductCardDomain.js`

Expected: both scripts exit 0.

- [ ] **Step 5: Commit the schema boundary**

```bash
git add server/storage/objectKeys.js server/storage/storedObjectUrls.js server/services/productCardDomain.js server/scripts/verifyObjectKeys.js server/scripts/verifyProductCardDomain.js
git commit -m "feat: define stored product image identity"
```

### Task 2: Transactional product-image persistence

**Files:**
- Modify: `server/services/storedImageService.js`
- Modify: `server/services/productImageService.js`
- Modify: `server/middleware/upload.js`
- Test: `server/scripts/verifyStoredImageUpload.js`
- Test: `server/scripts/verifyProductCardService.js`

**Interfaces:**
- Consumes: `productImageSourceKey`, `storedProductImageUrl`
- Produces: `persistProductImageUpload({ productCardId, file, metadata, actorId }): Promise<ProductImage>`
- Extends: `createProductImages(productCardId, input, actorId, { preallocatedIds }): Promise<ProductImage[]>`

- [ ] **Step 1: Add RED tests for success and both rollback directions**

```js
const created = await service.persistProductImageUpload({
  productCardId: "card_1",
  file: { originalname: "product.png", mimetype: "image/png", buffer: ONE_PIXEL_PNG },
  metadata: { role: "primary", productSkuId: "sku_1" },
  actorId: "designer_1"
});
assert.equal(created.storageType, "oss");
assert.match(created.objectKey, /^frame\/product-images\/product_image_/);
assert.equal(created.url, `/api/stored-objects/product-images/${created.id}`);
```

Add one fake-storage case where `putObject` rejects and assert no record writer call, and one record-writer rejection case asserting `deleteObject` receives the same key.

- [ ] **Step 2: Run the focused checks and confirm RED**

Run: `node server/scripts/verifyStoredImageUpload.js && node server/scripts/verifyProductCardService.js`

Expected: FAIL because `persistProductImageUpload` and preallocated product-image IDs are unsupported.

- [ ] **Step 3: Implement write-then-record using validated memory bytes**

```js
async function persistProductImageUpload({ productCardId, file, metadata, actorId }) {
  const image = await validateImageFile(file, limits);
  const id = allocateId("product_image");
  const objectKey = productImageSourceKey({ productImageId: id, extension: image.extension });
  const url = storedProductImageUrl(id);
  return writeThenRecord({
    key: objectKey,
    file,
    image,
    writeRecord: async () => (await writeProductImages(productCardId, { images: [{
      ...metadata, fileName: file.originalname, mimeType: image.mimeType,
      size: file.buffer.length, storageType, bucket, objectKey, sha256: image.sha256,
      width: image.width, height: image.height, url, thumbnailUrl: url
    }] }, actorId, { preallocatedIds: [id] }))[0]
  });
}
```

Change only `uploadProductImages` to `multer.memoryStorage()`; leave other disk-backed upload middleware unchanged.

- [ ] **Step 4: Run the focused checks and confirm GREEN**

Run: `node server/scripts/verifyStoredImageUpload.js && node server/scripts/verifyProductCardService.js`

Expected: both scripts exit 0, including object rollback assertions.

- [ ] **Step 5: Commit transactional persistence**

```bash
git add server/services/storedImageService.js server/services/productImageService.js server/middleware/upload.js server/scripts/verifyStoredImageUpload.js server/scripts/verifyProductCardService.js
git commit -m "feat: persist product images in object storage"
```

### Task 3: Replace the local upload route

**Files:**
- Modify: `server/routes/productCards.js`
- Test: `server/scripts/verifyProductCardHttp.js`

**Interfaces:**
- Consumes: `persistProductImageUpload({ productCardId, file, metadata, actorId })`
- Preserves: HTTP 201 for complete success and 207 with per-file failures for mixed client errors

- [ ] **Step 1: Add a failing HTTP assertion for object-backed upload records**

```js
assert.equal(uploadResponse.status, 201);
assert.equal(uploadResponse.payload.data.images[0].storageType, "oss");
assert.match(uploadResponse.payload.data.images[0].url, /^\/api\/stored-objects\/product-images\//);
assert.ok(uploadResponse.payload.data.images[0].objectKey);
assert.equal(uploadResponse.payload.data.images[0].url.startsWith("/uploads/"), false);
```

Retain a mixed-upload assertion proving one validation failure does not erase successful records.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyProductCardHttp.js`

Expected: FAIL because the route still writes `/uploads/...` local rows.

- [ ] **Step 3: Route each memory upload through stored-image persistence**

Replace the local `url`, `removeUploadedFiles`, and `createProductImages` branch with:

```js
const image = await storedImageService.persistProductImageUpload({
  productCardId: req.params.id,
  file,
  metadata: metadata[index] || {},
  actorId: req.currentUser.id
});
created.push(image);
```

Keep the existing per-file 4xx failure envelope. Let unexpected 5xx errors reach Express without processing later files.

- [ ] **Step 4: Run and confirm GREEN**

Run: `node server/scripts/verifyProductCardHttp.js`

Expected: exit 0 with no `/uploads/` URL for new records.

- [ ] **Step 5: Commit the route cutover**

```bash
git add server/routes/productCards.js server/scripts/verifyProductCardHttp.js
git commit -m "feat: upload product cards to private storage"
```

### Task 4: Authenticated reads and task-selection availability

**Files:**
- Modify: `server/services/storedImageService.js`
- Modify: `server/routes/storedObjects.js`
- Modify: `server/services/taskService.js`
- Test: `server/scripts/verifyPrivateObjectHttp.js`
- Test: `server/scripts/verifyProductCardHttp.js`
- Test: `server/scripts/verifyProductCardSelection.js`

**Interfaces:**
- Extends: `resolveStoredRecord({ kind: "product-images", id, actor })`
- Produces: `requireProductImageAvailable(image): Promise<void>` supporting local and object-backed records

- [ ] **Step 1: Add failing private-read and availability tests**

```js
const response = await authenticatedGet(`/api/stored-objects/product-images/${productImage.id}`);
assert.equal(response.status, 302);
assert.equal(response.headers.get("cache-control"), "private, no-store");
```

Add object-storage `exists({ key })` cases: true allows task creation; false returns 409 `PRODUCT_IMAGE_UNAVAILABLE` with “请在商品卡中重新上传”. Preserve the existing local-present success and local-missing failure assertions.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyPrivateObjectHttp.js && node server/scripts/verifyProductCardHttp.js && node server/scripts/verifyProductCardSelection.js`

Expected: FAIL because product-image object routing and object existence checks are absent.

- [ ] **Step 3: Add product-image resolution and object availability checks**

```js
router.get("/product-images/:id", (req, res, next) =>
  redirectStoredObject("product-images", req, res, next));
```

Resolve only active product-image records, require an authenticated actor, validate that `objectKey` starts with `frame/product-images/${record.id}/`, and return `storageType`, `bucket`, and `objectKey` to the existing redirect/stream boundary.

Inject or import the object-storage `exists` method in `taskService`; for non-local product images require a non-empty canonical key and `await objectStorage.exists({ key })`. Change the public error message to `商品原图已失效，请在商品卡中重新上传后再生成` while retaining code `PRODUCT_IMAGE_UNAVAILABLE`.

- [ ] **Step 4: Copy object metadata into task assets**

Add `bucket`, `objectKey`, `sha256`, `width`, and `height` to the `normalizeAssetInput` call that snapshots selected product images. Do not synthesize `/uploads` URLs for object-backed records.

- [ ] **Step 5: Run and confirm GREEN**

Run: `node server/scripts/verifyPrivateObjectHttp.js && node server/scripts/verifyProductCardHttp.js && node server/scripts/verifyProductCardSelection.js`

Expected: all three scripts exit 0.

- [ ] **Step 6: Commit authenticated consumption**

```bash
git add server/services/storedImageService.js server/routes/storedObjects.js server/services/taskService.js server/scripts/verifyPrivateObjectHttp.js server/scripts/verifyProductCardHttp.js server/scripts/verifyProductCardSelection.js
git commit -m "feat: serve stored product images securely"
```

### Task 5: Regression catalog and product-image verification gate

**Files:**
- Modify: `.agents/skills/diagnosing-frame-errors/references/error-catalog.md`
- Modify: `package.json`

**Interfaces:**
- Produces: `npm run verify:product-image-storage`

- [ ] **Step 1: Add the verified error-catalog entry**

Record the visible symptom, confirmed cause (container-local product upload), producer-side fix (private OSS), regression commands, and legacy re-upload recovery. Do not include production record IDs, object keys, IP addresses, or credentials.

- [ ] **Step 2: Add a focused aggregate script**

```json
"verify:product-image-storage": "node server/scripts/verifyObjectKeys.js && node server/scripts/verifyProductCardDomain.js && node server/scripts/verifyProductCardService.js && node server/scripts/verifyStoredImageUpload.js && node server/scripts/verifyPrivateObjectHttp.js && node server/scripts/verifyProductCardHttp.js && node server/scripts/verifyProductCardSelection.js"
```

- [ ] **Step 3: Run focused and broad verification**

Run: `npm run verify:product-image-storage`

Expected: exit 0.

Run: `npm run encoding:check && npm run verify:postgres`

Expected: exit 0 for both commands.

- [ ] **Step 4: Commit the verified catalog and gate**

```bash
git add .agents/skills/diagnosing-frame-errors/references/error-catalog.md package.json
git commit -m "docs: catalog product image persistence failure"
```
