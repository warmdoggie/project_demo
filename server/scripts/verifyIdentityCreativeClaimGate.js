const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { Pool } = require("pg");
const { createGenerationSlotLease } = require("../services/generationSlotLease");
const jsonRepository = require("../repositories/jsonRepository");
const postgresRepository = require("../repositories/postgresRepository");
const { assertPipelineExecutionEnabled } = require("../services/promptPipelineRegistry");

function pipelineGuard(context) {
  return assertPipelineExecutionEnabled(context.pipelineVersion, context.env);
}

function claim(overrides = {}) {
  return {
    claimId: crypto.randomUUID(),
    workerId: "identity-claim-gate-test",
    now: "2026-08-18T00:00:00.000Z",
    leaseExpiresAt: "2026-08-18T00:02:00.000Z",
    ...overrides
  };
}

async function verifyLeasePreGateAndClaimRace() {
  const closedIdentityContext = {
    pipelineVersion: "identity_creative_v1",
    env: { PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED: "false" }
  };
  let claimCalls = 0;
  let operationCalls = 0;
  const preGateRepository = {
    claimGenerationSlot: async () => {
      claimCalls += 1;
      return { claimed: true };
    },
    renewGenerationSlotClaim: async () => true,
    releaseGenerationSlotClaim: async () => true
  };
  const preGateLease = createGenerationSlotLease({
    repository: preGateRepository,
    resolvePipelineContext: async () => closedIdentityContext,
    assertExecutionEnabled: pipelineGuard,
    leaseMs: 120000,
    renewMs: 30000
  });
  await assert.rejects(
    preGateLease.run({ jobId: "prequeued-identity-job", slotId: "slot-1" }, async () => {
      operationCalls += 1;
    }),
    (error) => error?.code === "PIPELINE_DISABLED"
  );
  assert.equal(claimCalls, 0, "Prequeued identity work is rejected from its persisted Job pipeline before any claim call");
  assert.equal(operationCalls, 0, "Prequeued identity work never enters the slot operation after rollback");

  let switchEnabled = true;
  let claimWrites = 0;
  const raceRepository = {
    claimGenerationSlot: async (_jobId, _slotId, _claim, options) => {
      switchEnabled = false;
      options.beforePersistClaim({
        ...options.pipelineContext,
        env: { PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED: String(switchEnabled) }
      });
      claimWrites += 1;
      return { claimed: true };
    },
    renewGenerationSlotClaim: async () => true,
    releaseGenerationSlotClaim: async () => true
  };
  const raceLease = createGenerationSlotLease({
    repository: raceRepository,
    resolvePipelineContext: async () => ({
      pipelineVersion: "identity_creative_v1",
      env: { PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED: String(switchEnabled) }
    }),
    assertExecutionEnabled: pipelineGuard,
    leaseMs: 120000,
    renewMs: 30000
  });
  await assert.rejects(
    raceLease.run({ jobId: "identity-race-job", slotId: "slot-1" }, async () => undefined),
    (error) => error?.code === "PIPELINE_DISABLED"
  );
  assert.equal(claimWrites, 0, "Closing the switch at the persistence hook prevents a claim write without compensating release");

  let legacyWrites = 0;
  const legacyRepository = {
    claimGenerationSlot: async (_jobId, _slotId, _claim, options) => {
      options.beforePersistClaim(options.pipelineContext);
      legacyWrites += 1;
      return { claimed: true };
    },
    renewGenerationSlotClaim: async () => true,
    releaseGenerationSlotClaim: async () => true
  };
  const legacyLease = createGenerationSlotLease({
    repository: legacyRepository,
    resolvePipelineContext: async () => ({
      pipelineVersion: "legacy_v5",
      env: { PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED: "false" }
    }),
    assertExecutionEnabled: pipelineGuard,
    leaseMs: 120000,
    renewMs: 30000
  });
  const legacyResult = await legacyLease.run({ jobId: "legacy-job", slotId: "slot-1" }, async () => "legacy-ran");
  assert.deepEqual(legacyResult, { executed: true, value: "legacy-ran" });
  assert.equal(legacyWrites, 1, "Rollback keeps legacy claim and execution available");
}

async function verifyJsonRepositoryGuard() {
  const jobId = `json-identity-${crypto.randomUUID()}`;
  const original = claim({ claimId: "original", leaseExpiresAt: "2026-08-18T00:10:00.000Z" });
  assert.equal((await jsonRepository.claimGenerationSlot(jobId, "slot-1", original)).claimed, true);
  const before = await jsonRepository.claimGenerationSlot(jobId, "slot-1", claim({
    claimId: "observer-before",
    now: "2026-08-18T00:01:00.000Z",
    leaseExpiresAt: "2026-08-18T00:03:00.000Z"
  }));
  await assert.rejects(
    jsonRepository.claimGenerationSlot(jobId, "slot-1", claim({
      claimId: "forbidden-takeover",
      now: "2026-08-18T00:10:00.000Z",
      leaseExpiresAt: "2026-08-18T00:20:00.000Z"
    }), {
      beforePersistClaim: pipelineGuard,
      pipelineContext: {
        pipelineVersion: "identity_creative_v1",
        env: { PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED: "false" }
      }
    }),
    (error) => error?.code === "PIPELINE_DISABLED"
  );
  const after = await jsonRepository.claimGenerationSlot(jobId, "slot-1", claim({
    claimId: "observer-after",
    now: "2026-08-18T00:01:00.000Z",
    leaseExpiresAt: "2026-08-18T00:03:00.000Z"
  }));
  assert.equal(JSON.stringify(after), JSON.stringify(before), "The observable JSON claim snapshot stays byte-for-byte unchanged");
  assert.equal(await jsonRepository.releaseGenerationSlotClaim(jobId, "slot-1", { claimId: "original" }), true,
    "The original JSON claim remains the owner after the blocked takeover");

  const legacyJobId = `json-legacy-${crypto.randomUUID()}`;
  const legacyClaim = claim();
  const legacy = await jsonRepository.claimGenerationSlot(legacyJobId, "slot-1", legacyClaim, {
    beforePersistClaim: pipelineGuard,
    pipelineContext: {
      pipelineVersion: "legacy_v5",
      env: { PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED: "false" }
    }
  });
  assert.equal(legacy.claimed, true, "The JSON repository still persists legacy claims during rollback");
  await jsonRepository.releaseGenerationSlotClaim(legacyJobId, "slot-1", { claimId: legacyClaim.claimId });
}

async function verifyPostgresRepositoryGuard() {
  const originalQuery = Pool.prototype.query;
  const previousDatabaseUrl = process.env.DATABASE_URL;
  let writeQueries = 0;
  Pool.prototype.query = async function query(sql, values) {
    writeQueries += 1;
    if (/RETURNING lease_expires_at/i.test(String(sql))) {
      return { rowCount: 1, rows: [{ lease_expires_at: new Date(values[5]) }] };
    }
    return { rowCount: 0, rows: [] };
  };
  process.env.DATABASE_URL = "postgresql://guard:guard@127.0.0.1:5432/guard";
  try {
    let identitySwitchEnabled = true;
    await assert.rejects(
      postgresRepository.claimGenerationSlot("postgres-identity", "slot-1", claim(), {
        beforePersistClaim: (context) => {
          identitySwitchEnabled = false;
          pipelineGuard({
            ...context,
            env: { PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED: String(identitySwitchEnabled) }
          });
        },
        pipelineContext: {
          pipelineVersion: "identity_creative_v1"
        }
      }),
      (error) => error?.code === "PIPELINE_DISABLED"
    );
    assert.equal(writeQueries, 0, "PostgreSQL performs no DDL, INSERT, UPDATE, or DELETE for a disabled identity claim");

    const legacy = await postgresRepository.claimGenerationSlot("postgres-legacy", "slot-1", claim(), {
      beforePersistClaim: pipelineGuard,
      pipelineContext: {
        pipelineVersion: "legacy_v5",
        env: { PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED: "false" }
      }
    });
    assert.equal(legacy.claimed, true, "The PostgreSQL repository still persists legacy claims during rollback");
    assert.ok(writeQueries > 0, "The PostgreSQL spy observes the allowed legacy claim write");
  } finally {
    Pool.prototype.query = originalQuery;
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
  }
}

async function main() {
  await verifyLeasePreGateAndClaimRace();
  await verifyJsonRepositoryGuard();
  await verifyPostgresRepositoryGuard();
  console.log(JSON.stringify({ ok: true, cases: 15, identityClaimWrites: 0, legacyClaims: 3 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
