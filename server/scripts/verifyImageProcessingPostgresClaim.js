const assert = require("assert/strict");
const { Pool } = require("pg");
require("../config/env");
const { createTemporaryPostgresDatabase } = require("./postgresTestDatabase");

async function main() {
  const testDatabase = await createTemporaryPostgresDatabase(
    process.env.DATABASE_URL,
    "frame_image_claim"
  );
  process.env.STORAGE_DRIVER = "postgres";
  process.env.DATABASE_URL = testDatabase.connectionString;

  const repository = require("../repositories/storageRepository");
  const postgresRepository = require("../repositories/postgresRepository");
  try {
    await repository.ensureDatabase();
    await repository.updateDatabase((db) => ({
      ...db,
      imageProcessingJobs: [{
        id: "image_job_claim",
        status: "queued",
        createdAt: "2026-07-27T00:00:00.000Z",
        updatedAt: "2026-07-27T00:00:00.000Z"
      }]
    }));

    const now = "2026-07-27T01:00:00.000Z";
    const attempts = await Promise.all([
      postgresRepository.claimImageProcessingJob("image_job_claim", {
        workerId: "worker-a",
        now,
        leaseExpiresAt: "2026-07-27T01:01:00.000Z"
      }),
      postgresRepository.claimImageProcessingJob("image_job_claim", {
        workerId: "worker-b",
        now,
        leaseExpiresAt: "2026-07-27T01:01:00.000Z"
      })
    ]);
    const claimed = attempts.filter(Boolean);
    assert.equal(claimed.length, 1, "Only one PostgreSQL worker can claim a queued job");
    assert.equal(claimed[0].status, "processing");
    assert.ok(["worker-a", "worker-b"].includes(claimed[0].workerId));
    assert.equal(claimed[0].startedAt, now);

    await repository.updateDatabase((db) => ({
      ...db,
      assets: [],
      imageProcessingJobs: [{
        id: "image_job_snapshot",
        status: "processing",
        outputAssetIds: [],
        createdAt: now,
        updatedAt: now
      }]
    }));
    const readerPool = postgresRepository.getPool();
    const writerPool = new Pool({ connectionString: testDatabase.connectionString });
    const originalQuery = readerPool.query.bind(readerPool);
    let releaseRead;
    let reachedImageJobs;
    const readPaused = new Promise((resolve) => { reachedImageJobs = resolve; });
    const resumeRead = new Promise((resolve) => { releaseRead = resolve; });
    const intercept = (query) => (...input) => {
      const callback = typeof input.at(-1) === "function" ? input.pop() : null;
      const execute = async () => {
        if (String(input[0]).includes("SELECT data FROM records WHERE collection = $1") && input[1]?.[0] === "imageProcessingJobs") {
          reachedImageJobs();
          await resumeRead;
        }
        return query(...input);
      };
      if (!callback) return execute();
      execute().then((result) => callback(null, result), callback);
      return undefined;
    };
    readerPool.query = intercept(originalQuery);
    try {
      const reading = postgresRepository.readDatabase();
      const paused = await Promise.race([
        readPaused.then(() => true),
        new Promise((resolve) => setTimeout(() => resolve(false), 100))
      ]);
      if (paused) {
        await writerPool.query("BEGIN");
        await writerPool.query(
          `INSERT INTO records (collection, id, data)
           VALUES ('assets', 'asset_snapshot', $1::jsonb)
           ON CONFLICT (collection, id) DO UPDATE SET data = EXCLUDED.data`,
          [JSON.stringify({ id: "asset_snapshot", taskId: "task_snapshot" })]
        );
        await writerPool.query(
          `UPDATE records
           SET data = data || $1::jsonb
           WHERE collection = 'imageProcessingJobs' AND id = 'image_job_snapshot'`,
          [JSON.stringify({ status: "awaiting_confirmation", outputAssetIds: ["asset_snapshot"] })]
        );
        await writerPool.query("COMMIT");
      }
      releaseRead();
      const snapshot = await reading;
      const snapshotJob = snapshot.imageProcessingJobs.find((job) => job.id === "image_job_snapshot");
      assert.equal(
        snapshotJob.outputAssetIds.includes("asset_snapshot"),
        snapshot.assets.some((asset) => asset.id === "asset_snapshot"),
        "One readDatabase call must not mix collection snapshots across a concurrent commit"
      );
    } finally {
      releaseRead();
      readerPool.query = originalQuery;
      await writerPool.end();
    }

    console.log(JSON.stringify({ ok: true, cases: 5 }, null, 2));
  } finally {
    await postgresRepository.getPool().end();
    await testDatabase.cleanup();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
