const assert = require("assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const { createObjectStorage } = require("../storage/objectStorage");
const { createLocalObjectStorage } = require("../storage/localObjectStorage");
const { createOssObjectStorage } = require("../storage/ossObjectStorage");

async function verifyLocalStorage() {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "frame-object-storage-"));

  try {
    const storage = createLocalObjectStorage({ rootDir, publicBasePath: "/local-objects" });
    const key = "frame/tasks/task_1/sources/asset_1.png";
    const stored = await storage.putObject({
      key,
      body: Buffer.from("image"),
      contentType: "image/png",
      metadata: { sha256: "abc" }
    });

    assert.equal(stored.key, key);
    assert.equal(stored.size, 5);
    assert.ok(stored.etag);
    assert.deepEqual(await storage.getObject({ key }), {
      body: Buffer.from("image"),
      contentType: "image/png",
      etag: stored.etag
    });
    assert.equal(await storage.exists({ key }), true);
    assert.equal(
      await storage.createSignedReadUrl({ key, expiresSeconds: 300 }),
      "/local-objects/frame/tasks/task_1/sources/asset_1.png"
    );
    assert.throws(() => storage.getObject({ key: "../outside" }), /frame prefix/);
    assert.throws(() => storage.putObject({ key: "frame/../../outside", body: Buffer.from("bad") }), /root directory/);

    await storage.deleteObject({ key });
    await storage.deleteObject({ key });
    assert.equal(await storage.exists({ key }), false);
  } finally {
    await fs.rm(rootDir, { recursive: true, force: true });
  }
}

async function verifyOssStorage() {
  const calls = [];
  const key = "frame/tasks/task_1/sources/asset_1.png";
  const dataClient = {
    async put(...args) {
      calls.push(["data.put", ...args]);
      return { res: { headers: { etag: '"oss-etag"' } } };
    },
    async get(...args) {
      calls.push(["data.get", ...args]);
      return {
        content: Buffer.from("image"),
        res: { headers: { "content-type": "image/png", etag: '"oss-etag"' } }
      };
    },
    async head(...args) {
      calls.push(["data.head", ...args]);
      return { status: 200 };
    },
    async delete(...args) {
      calls.push(["data.delete", ...args]);
      return { res: { status: 204 } };
    }
  };
  const signingClient = {
    signatureUrl(...args) {
      calls.push(["signing.signatureUrl", ...args]);
      return "https://heci-002.oss-cn-heyuan.aliyuncs.com/signed";
    }
  };
  const storage = createOssObjectStorage({ dataClient, signingClient, prefix: "frame/" });

  assert.deepEqual(await storage.putObject({
    key,
    body: Buffer.from("image"),
    contentType: "image/png",
    metadata: { sha256: "abc", attempt: 2 }
  }), { key, etag: '"oss-etag"', size: 5 });
  assert.deepEqual(await storage.getObject({ key }), {
    body: Buffer.from("image"),
    contentType: "image/png",
    etag: '"oss-etag"'
  });
  assert.equal(await storage.exists({ key }), true);
  assert.equal(await storage.createSignedReadUrl({ key, expiresSeconds: 300 }), "https://heci-002.oss-cn-heyuan.aliyuncs.com/signed");
  await storage.deleteObject({ key });

  assert.deepEqual(calls, [
    ["data.put", key, Buffer.from("image"), { headers: {
      "x-oss-server-side-encryption": "AES256",
      "Content-Type": "image/png",
      "x-oss-meta-sha256": "abc",
      "x-oss-meta-attempt": "2"
    } }],
    ["data.get", key],
    ["data.head", key],
    ["signing.signatureUrl", key, { expires: 300 }],
    ["data.delete", key]
  ]);

  const missingClient = {
    ...dataClient,
    async head() {
      const error = new Error("missing");
      error.status = 404;
      throw error;
    },
    async delete() {
      const error = new Error("missing");
      error.code = "NoSuchKey";
      throw error;
    }
  };
  const missingStorage = createOssObjectStorage({ dataClient: missingClient, signingClient, prefix: "frame/" });
  assert.equal(await missingStorage.exists({ key }), false);
  await missingStorage.deleteObject({ key });

  const callsBeforeInvalidKey = calls.length;
  await assert.rejects(storage.putObject({ key: "other/file.png", body: Buffer.from("bad") }), /frame prefix/);
  assert.equal(calls.length, callsBeforeInvalidKey);
}

async function verifyDriverSelection() {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "frame-object-storage-driver-"));

  try {
    const local = createObjectStorage({ driver: "LOCAL", local: { rootDir } });
    assert.equal(typeof local.putObject, "function");
    assert.throws(() => createObjectStorage({ driver: "unknown" }), /Unsupported object storage driver/);
  } finally {
    await fs.rm(rootDir, { recursive: true, force: true });
  }
}

async function main() {
  await verifyLocalStorage();
  await verifyOssStorage();
  await verifyDriverSelection();
  console.log("Object storage verification PASS");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
