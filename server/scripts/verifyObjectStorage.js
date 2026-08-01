const assert = require("assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const { Readable } = require("stream");
const { spawnSync } = require("child_process");
const { createObjectStorage } = require("../storage/objectStorage");
const { createLocalObjectStorage } = require("../storage/localObjectStorage");
const { createOssObjectStorage } = require("../storage/ossObjectStorage");

async function pathExists(targetPath) {
  return fs.access(targetPath).then(() => true, (error) => {
    if (error.code === "ENOENT") return false;
    throw error;
  });
}

async function readStream(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

async function verifyLocalStorage() {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "frame-object-storage-"));

  try {
    const storage = createLocalObjectStorage({ rootDir, publicBasePath: "/local-objects" });
    await assert.rejects(async () => storage.putObject({ key: "frame/../outside", body: Buffer.from("bad") }), /path segments/);
    await assert.rejects(async () => storage.putObject({ key: "frame/..\\outside", body: Buffer.from("bad") }), /backslashes/);
    assert.deepEqual(await fs.readdir(rootDir), []);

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
    const filePath = path.join(rootDir, "stream-source.bin");
    await fs.writeFile(filePath, "streamed-image");
    const streamKey = "frame/tasks/task_1/sources/streamed.png";
    const streamed = await storage.putFile({ key: streamKey, filePath, contentType: "image/png", metadata: { sha256: "stream-digest" }, ifAbsent: true });
    const streamedRead = await storage.getObjectStream({ key: streamKey });
    assert.equal((await readStream(streamedRead.body)).toString(), "streamed-image", "Local adapter must expose bounded stream I/O");
    assert.equal(streamed.size, 14);
    assert.equal(
      await storage.createSignedReadUrl({ key, expiresSeconds: 300 }),
      "/local-objects/frame/tasks/task_1/sources/asset_1.png"
    );
    assert.throws(() => storage.getObject({ key: "../outside" }), /frame prefix/);
    assert.throws(() => storage.putObject({ key: "frame/../../outside", body: Buffer.from("bad") }), /path segments/);

    await storage.deleteObject({ key });
    await storage.deleteObject({ key });
    assert.equal(await storage.exists({ key }), false);
  } finally {
    await fs.rm(rootDir, { recursive: true, force: true });
  }
}

async function verifyDefaultLocalStorageIsolation() {
  const storageDir = await fs.mkdtemp(path.join(os.tmpdir(), "frame-object-storage-default-"));
  const projectRoot = path.join(__dirname, "..", "..");
  const key = "frame/tasks/storage_dir_probe/sources/asset.png";
  const legacyProbeDir = path.join(projectRoot, "server", "storage", "objects", "frame", "tasks", "storage_dir_probe");
  const legacyMetadataDir = path.join(projectRoot, "server", "storage", "objects", ".metadata", "frame", "tasks", "storage_dir_probe");

  try {
    assert.equal(await pathExists(legacyProbeDir), false, "refuse to run when the legacy object probe path already exists");
    assert.equal(await pathExists(legacyMetadataDir), false, "refuse to run when the legacy metadata probe path already exists");
    const result = spawnSync(process.execPath, ["-e", [
      "const { createLocalObjectStorage } = require('./server/storage/localObjectStorage');",
      `createLocalObjectStorage().putObject({ key: '${key}', body: Buffer.from('probe') })`,
      ".catch((error) => { console.error(error); process.exit(1); });"
    ].join("\n")], {
      cwd: projectRoot,
      env: { ...process.env, STORAGE_DIR: storageDir },
      encoding: "utf8"
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      await fs.readFile(path.join(storageDir, "objects", ...key.split("/")), "utf8"),
      "probe",
      "default local object storage must remain inside STORAGE_DIR"
    );
    assert.equal(await pathExists(legacyProbeDir), false, "default local storage must not create the legacy object probe path");
    assert.equal(await pathExists(legacyMetadataDir), false, "default local storage must not create the legacy metadata probe path");
  } finally {
    await fs.rm(storageDir, { recursive: true, force: true });
  }
}

async function verifyLocalLinkContainment() {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "frame-object-storage-link-root-"));
  const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "frame-object-storage-link-outside-"));
  const frameLink = path.join(rootDir, "frame");

  try {
    await fs.symlink(outsideDir, frameLink, "junction");
    const storage = createLocalObjectStorage({ rootDir });
    await assert.rejects(
      storage.createSignedReadUrl({ key: "frame/item.png", expiresSeconds: 300 }),
      /symbolic link or junction/
    );
    await assert.rejects(
      storage.putObject({ key: "frame/tasks/task_1/sources/asset_1.png", body: Buffer.from("escape") }),
      /symbolic link or junction/
    );
    assert.deepEqual(await fs.readdir(outsideDir), []);
  } finally {
    await fs.unlink(frameLink).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    await fs.rm(rootDir, { recursive: true, force: true });
    await fs.rm(outsideDir, { recursive: true, force: true });
  }
}

async function verifyLocalMetadataLinkContainment() {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "frame-object-storage-meta-root-"));
  const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "frame-object-storage-meta-outside-"));
  const metadataRoot = path.join(rootDir, ".metadata");
  const metadataLink = path.join(metadataRoot, "frame");

  try {
    await fs.mkdir(metadataRoot);
    await fs.symlink(outsideDir, metadataLink, "junction");
    const storage = createLocalObjectStorage({ rootDir });
    await assert.rejects(
      storage.putObject({ key: "frame/tasks/task_1/sources/asset_1.png", body: Buffer.from("escape") }),
      /symbolic link or junction/
    );
    assert.deepEqual(await fs.readdir(outsideDir), []);
  } finally {
    await fs.unlink(metadataLink).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    await fs.rm(rootDir, { recursive: true, force: true });
    await fs.rm(outsideDir, { recursive: true, force: true });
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
    async getStream(...args) {
      calls.push(["data.getStream", ...args]);
      return {
        stream: Readable.from([Buffer.from("streamed-"), Buffer.from("image")]),
        res: { headers: { "content-type": "image/png", "content-length": "14", etag: '"stream-etag"' } }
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

  const streamFile = path.join(os.tmpdir(), `frame-oss-stream-${process.pid}.bin`);
  await fs.writeFile(streamFile, "streamed-image");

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
  assert.deepEqual(await storage.putFile({ key, filePath: streamFile, contentType: "image/png", metadata: { sha256: "stream-digest" }, ifAbsent: true }), { key, etag: '"oss-etag"', size: 14 });
  const ossStream = await storage.getObjectStream({ key });
  assert.equal((await readStream(ossStream.body)).toString(), "streamed-image", "OSS adapter must expose the SDK response stream");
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
    ["data.put", key, streamFile, { headers: {
      "x-oss-server-side-encryption": "AES256",
      "Content-Type": "image/png",
      "x-oss-forbid-overwrite": "true",
      "x-oss-meta-sha256": "stream-digest"
    } }],
    ["data.getStream", key],
    ["data.head", key],
    ["signing.signatureUrl", key, { expires: 300 }],
    ["data.delete", key]
  ]);
  await fs.rm(streamFile, { force: true });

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

  const invalidKeys = ["frame/../../outside", "frame/..\\outside"];
  const invalidOperations = [
    (invalidKey) => storage.putObject({ key: invalidKey, body: Buffer.from("bad"), contentType: "image/png" }),
    (invalidKey) => storage.getObject({ key: invalidKey }),
    (invalidKey) => storage.deleteObject({ key: invalidKey }),
    (invalidKey) => storage.exists({ key: invalidKey }),
    (invalidKey) => storage.createSignedReadUrl({ key: invalidKey, expiresSeconds: 300 })
  ];
  for (const invalidKey of invalidKeys) {
    for (const operation of invalidOperations) {
      const before = calls.length;
      await assert.rejects(operation(invalidKey), /path segments|backslashes/);
      assert.equal(calls.length, before);
    }
  }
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
  await verifyDefaultLocalStorageIsolation();
  await verifyLocalLinkContainment();
  await verifyLocalMetadataLinkContainment();
  await verifyOssStorage();
  await verifyDriverSelection();
  console.log("Object storage verification PASS");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
