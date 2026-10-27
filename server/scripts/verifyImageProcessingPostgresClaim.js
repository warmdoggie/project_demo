const assert = require("assert/strict");
require("../config/env");
const { createTemporaryPostgresDatabase, endPostgresPoolFully } = require("./postgresTestDatabase");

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
    const originalQuery = readerPool.query.bind(readerPool);
    const recordsSelects = [];
    const intercept = (query) => (...input) => {
      const statement = String(input[0] || "");
      if (/^\s*SELECT\b/i.test(statement) && /\bFROM\s+records\b/i.test(statement)) {
        recordsSelects.push(statement);
      }
      return query(...input);
    };
    readerPool.query = intercept(originalQuery);
    try {
      const snapshot = await postgresRepository.readDatabase();
      assert.equal(
        recordsSelects.length,
        1,
        "One readDatabase call must issue exactly one SELECT against records"
      );
      const snapshotJob = snapshot.imageProcessingJobs.find((job) => job.id === "image_job_snapshot");
      assert.equal(snapshotJob.status, "processing");
    } finally {
      readerPool.query = originalQuery;
    }

    console.log(JSON.stringify({ ok: true, cases: 5 }, null, 2));
  } finally {
    await endPostgresPoolFully(postgresRepository.getPool());
    await testDatabase.cleanup();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
