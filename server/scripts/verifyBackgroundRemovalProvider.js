const assert = require("assert/strict");
const crypto = require("crypto");
const fs = require("fs/promises");
const http = require("http");
const os = require("os");
const path = require("path");
const AdmZip = require("adm-zip");

function pngHeader(width = 1, height = 1) {
  const buffer = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write("IHDR", 12, "ascii");
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function validMetadata(files, overrides = {}) {
  return {
    schemaVersion: 1,
    width: 1,
    height: 1,
    modelName: "fake-model",
    modelVersion: "1.2.3",
    durationMs: 12,
    foregroundBoundingBox: [0, 0, 1, 1],
    foregroundAreaRatio: 1,
    semiTransparentRatio: 0,
    riskFlags: ["TOUCHES_IMAGE_EDGE"],
    sha256: {
      "cutout.png": sha256(files["cutout.png"] || Buffer.alloc(0)),
      "mask.png": sha256(files["mask.png"] || Buffer.alloc(0)),
      "white.png": sha256(files["white.png"] || Buffer.alloc(0))
    },
    ...overrides
  };
}

function resultBundle(options = {}) {
  const files = {
    "cutout.png": pngHeader(),
    "mask.png": pngHeader(),
    "white.png": pngHeader(),
    ...(options.files || {})
  };
  const zip = new AdmZip();
  for (const [name, data] of Object.entries(files)) {
    if (data !== null) zip.addFile(name, data);
  }
  if (!options.omitMetadata) {
    zip.addFile("metadata.json", Buffer.from(JSON.stringify(
      validMetadata(files, options.metadata || {})
    )));
  }
  for (const [name, data] of options.extraEntries || []) zip.addFile(name, data);
  return zip.toBuffer();
}

async function startServer(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

async function expectProviderCode(operation, code) {
  await assert.rejects(operation, (error) => error.code === code);
}

async function main() {
  process.env.STORAGE_DRIVER = "json";
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-background-provider-"));
  const sourcePath = path.join(process.env.STORAGE_DIR, "source.png");
  await fs.writeFile(sourcePath, pngHeader());

  const { createBackgroundRemovalProvider } = require("../providers/backgroundRemovalProvider");
  const { parseResultBundle } = require("../services/backgroundRemovalBundle");
  const imageProcessingService = require("../services/imageProcessingService");
  const repository = require("../repositories/storageRepository");

  let requestEvidence;
  const successServer = await startServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      requestEvidence = {
        token: req.headers["x-service-token"],
        contentType: req.headers["content-type"],
        body: Buffer.concat(chunks)
      };
      res.writeHead(200, { "Content-Type": "application/zip" });
      res.end(resultBundle());
    });
  });

  try {
    const actor = { id: "user_designer", role: "designer" };
    const provider = createBackgroundRemovalProvider({
      baseUrl: successServer.baseUrl,
      token: "node-service-token",
      timeoutMs: 2_000,
      maxResultBytes: 1024 * 1024
    });
    const result = await provider.removeBackground({
      sourcePath,
      fileName: "product.png",
      mimeType: "image/png"
    });
    assert.equal(requestEvidence.token, "node-service-token");
    assert.match(requestEvidence.contentType, /^multipart\/form-data; boundary=/);
    assert.ok(requestEvidence.body.includes(Buffer.from("product.png")));
    assert.deepEqual(Object.keys(result.files).sort(), ["cutout.png", "mask.png", "white.png"]);
    assert.equal(result.metadata.modelName, "fake-model");

    await repository.ensureDatabase();
    await fs.mkdir(path.join(process.env.STORAGE_DIR, "uploads"), { recursive: true });
    await fs.copyFile(sourcePath, path.join(process.env.STORAGE_DIR, "uploads", "product.png"));
    await repository.updateDatabase((db) => ({
      ...db,
      referenceAssets: [{
        id: "reference_provider_source",
        fileName: "product.png",
        mimeType: "image/png",
        size: 24,
        url: "/uploads/product.png",
        storageType: "local",
        ownerUserId: actor.id,
        ownershipState: "owned",
        createdBy: actor.id,
        createdAt: new Date().toISOString()
      }]
    }));
    const job = await imageProcessingService.createJob("reference_provider_source", {
      idempotencyKey: "provider-persist"
    }, actor);
    await imageProcessingService.claimJob(job.id, "worker-provider", 30_000);
    const persisted = await imageProcessingService.persistResult(job.id, result);
    assert.equal(persisted.job.status, "awaiting_confirmation");
    assert.deepEqual(
      persisted.assets.map((asset) => asset.type).sort(),
      ["product_cutout_rgba", "product_mask", "product_standard_white"]
    );
    for (const asset of persisted.assets) {
      assert.equal(asset.metadata.sourceAssetId, job.sourceAssetId);
      assert.equal(asset.metadata.imageProcessingJobId, job.id);
      await fs.access(path.join(process.env.STORAGE_DIR, "uploads", path.basename(asset.url)));
    }
  } finally {
    await successServer.close();
  }

  const invalidBundles = [
    resultBundle({ files: { "mask.png": null } }),
    resultBundle({ extraEntries: [["../escape.png", Buffer.from("bad")]] }),
    resultBundle({ extraEntries: [["unexpected.png", Buffer.from("bad")]] }),
    resultBundle({ files: { "cutout.png": Buffer.from("not-png") } }),
    resultBundle({ metadata: { width: 2 } }),
    resultBundle({ metadata: { sha256: { "cutout.png": "0".repeat(64), "mask.png": sha256(pngHeader()), "white.png": sha256(pngHeader()) } } })
  ];
  for (const bundle of invalidBundles) {
    assert.throws(
      () => parseResultBundle(bundle, { maxExpandedBytes: 1024 * 1024 }),
      (error) => error.code === "BACKGROUND_REMOVAL_INVALID_RESPONSE"
    );
  }
  assert.throws(
    () => parseResultBundle(resultBundle({ files: { "cutout.png": Buffer.alloc(2048) } }), { maxExpandedBytes: 1024 }),
    (error) => error.code === "BACKGROUND_REMOVAL_INVALID_RESPONSE"
  );

  for (const [status, expectedCode] of [
    [401, "BACKGROUND_REMOVAL_REJECTED"],
    [413, "BACKGROUND_REMOVAL_REJECTED"],
    [503, "BACKGROUND_REMOVAL_UNAVAILABLE"]
  ]) {
    const errorServer = await startServer((_req, res) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: "UPSTREAM", message: "hidden upstream detail" } }));
    });
    try {
      const provider = createBackgroundRemovalProvider({ baseUrl: errorServer.baseUrl, timeoutMs: 500 });
      await expectProviderCode(
        () => provider.removeBackground({ sourcePath, fileName: "product.png", mimeType: "image/png" }),
        expectedCode
      );
    } finally {
      await errorServer.close();
    }
  }

  const timeoutServer = await startServer(() => undefined);
  try {
    const provider = createBackgroundRemovalProvider({ baseUrl: timeoutServer.baseUrl, timeoutMs: 30 });
    await expectProviderCode(
      () => provider.removeBackground({ sourcePath, fileName: "product.png", mimeType: "image/png" }),
      "BACKGROUND_REMOVAL_TIMEOUT"
    );
  } finally {
    await timeoutServer.close();
  }

  const unavailable = createBackgroundRemovalProvider({ baseUrl: "http://127.0.0.1:1", timeoutMs: 100 });
  await expectProviderCode(
    () => unavailable.removeBackground({ sourcePath, fileName: "product.png", mimeType: "image/png" }),
    "BACKGROUND_REMOVAL_UNAVAILABLE"
  );

  console.log(JSON.stringify({ ok: true, cases: 24, storageDir: process.env.STORAGE_DIR }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
