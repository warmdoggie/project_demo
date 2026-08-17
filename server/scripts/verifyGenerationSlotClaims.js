const assert = require("assert/strict");
require("../config/env");
const { createTemporaryPostgresDatabase } = require("./postgresTestDatabase");

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

async function waitFor(predicate, timeoutMs = 2000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for generation slot lease test state");
}

async function main() {
  const baseDatabaseUrl = process.env.DATABASE_URL
    || "postgresql://frame:frame_dev_password@127.0.0.1:5432/frame";
  const testDatabase = await createTemporaryPostgresDatabase(baseDatabaseUrl, "frame_generation_claims");
  process.env.STORAGE_DRIVER = "postgres";
  process.env.DATABASE_URL = testDatabase.connectionString;
  const repository = require("../repositories/postgresRepository");

  try {
    await repository.ensureDatabase();
    const claimInputs = [
      {
        claimId: "claim-left",
        workerId: "worker-left",
        now: "2026-08-15T10:00:00.000Z",
        leaseExpiresAt: "2026-08-15T10:02:00.000Z"
      },
      {
        claimId: "claim-right",
        workerId: "worker-right",
        now: "2026-08-15T10:00:00.000Z",
        leaseExpiresAt: "2026-08-15T10:02:00.000Z"
      }
    ];
    const results = await Promise.all(claimInputs.map((claim) => (
      repository.claimGenerationSlot("job-1", "slot-1", claim)
    )));
    assert.equal(results.filter((result) => result.claimed).length, 1,
      "Concurrent PostgreSQL claimants must produce exactly one owner");

    const winnerIndex = results.findIndex((result) => result.claimed);
    const winner = claimInputs[winnerIndex];
    const loser = claimInputs[1 - winnerIndex];
    assert.equal(await repository.renewGenerationSlotClaim("job-1", "slot-1", {
      claimId: loser.claimId,
      leaseExpiresAt: "2026-08-15T10:03:00.000Z"
    }), false, "A non-owner cannot renew the slot lease");
    assert.equal(await repository.renewGenerationSlotClaim("job-1", "slot-1", {
      claimId: winner.claimId,
      leaseExpiresAt: "2026-08-15T10:03:00.000Z"
    }), true, "The owner can renew the slot lease");

    const blocked = await repository.claimGenerationSlot("job-1", "slot-1", {
      claimId: "claim-blocked",
      workerId: "worker-blocked",
      now: "2026-08-15T10:02:30.000Z",
      leaseExpiresAt: "2026-08-15T10:04:30.000Z"
    });
    assert.equal(blocked.claimed, false, "A renewed unexpired lease blocks takeover");
    assert.equal(blocked.leaseExpiresAt, "2026-08-15T10:03:00.000Z",
      "A denied claimant receives the active lease expiry for scheduling");

    const takeover = await repository.claimGenerationSlot("job-1", "slot-1", {
      claimId: "claim-takeover",
      workerId: "worker-takeover",
      now: "2026-08-15T10:03:00.000Z",
      leaseExpiresAt: "2026-08-15T10:05:00.000Z"
    });
    assert.equal(takeover.claimed, true, "An expired lease permits one takeover");
    assert.equal(await repository.releaseGenerationSlotClaim("job-1", "slot-1", {
      claimId: winner.claimId
    }), false, "The expired owner cannot release the takeover lease");
    assert.equal(await repository.releaseGenerationSlotClaim("job-1", "slot-1", {
      claimId: "claim-takeover"
    }), true, "The active owner can release its lease");

    const afterRelease = await repository.claimGenerationSlot("job-1", "slot-1", {
      claimId: "claim-after-release",
      workerId: "worker-after-release",
      now: "2026-08-15T10:03:01.000Z",
      leaseExpiresAt: "2026-08-15T10:05:01.000Z"
    });
    assert.equal(afterRelease.claimed, true, "Release permits an immediate new claim");

    const { createGenerationSlotLease } = require("../services/generationSlotLease");
    const scheduled = [];
    const lease = createGenerationSlotLease({
      repository,
      workerId: "runner-lease-test",
      leaseMs: 120000,
      renewMs: 30000,
      schedule: (jobId, slotId, leaseExpiresAt) => scheduled.push({ jobId, slotId, leaseExpiresAt })
    });
    const gate = deferred();
    let operationCalls = 0;
    const firstRun = lease.run({ jobId: "job-2", slotId: "slot-2" }, async () => {
      operationCalls += 1;
      await gate.promise;
      return "first-result";
    });
    await waitFor(() => operationCalls === 1);
    const secondRun = await lease.run({ jobId: "job-2", slotId: "slot-2" }, async () => {
      operationCalls += 1;
      return "second-result";
    });
    assert.equal(secondRun.executed, false, "A second process cannot enter an actively leased operation");
    assert.equal(operationCalls, 1, "Only the lease owner invokes Provider work");
    assert.equal(scheduled.length, 1, "A denied execution schedules one retry at lease expiry");
    gate.resolve();
    const firstResult = await firstRun;
    assert.deepEqual(firstResult, { executed: true, value: "first-result" },
      "The lease owner returns its operation result");
    console.log(JSON.stringify({ ok: true, cases: 12, claimed: 1 }, null, 2));
  } finally {
    await repository.getPool().end().catch(() => undefined);
    await testDatabase.cleanup();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
