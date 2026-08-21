const { Pool } = require("pg");

async function endPostgresPoolFully(pool) {
  if (!pool) return;
  const pendingRemovals = pool.totalCount;
  let removed = 0;
  const removalsComplete = pendingRemovals === 0
    ? Promise.resolve()
    : new Promise((resolve) => {
      function onRemove() {
        removed += 1;
        if (removed < pendingRemovals) return;
        pool.removeListener("remove", onRemove);
        resolve();
      }
      pool.on("remove", onRemove);
    });
  await pool.end();
  await removalsComplete;
}

function safeDatabaseName(prefix) {
  const safePrefix = String(prefix || "frame_verify").replace(/[^a-z0-9_]/gi, "_").slice(0, 32);
  return `${safePrefix}_${process.pid}_${Date.now()}`.toLowerCase();
}

async function createTemporaryPostgresDatabase(baseDatabaseUrl, prefix) {
  const normalizedUrl = String(baseDatabaseUrl || "").trim();
  if (!normalizedUrl) throw new Error("DATABASE_URL is required for PostgreSQL HTTP verification");

  const databaseName = safeDatabaseName(prefix);
  const adminPool = new Pool({ connectionString: normalizedUrl });
  const verificationUrl = new URL(normalizedUrl);
  verificationUrl.pathname = `/${databaseName}`;

  try {
    await adminPool.query(`CREATE DATABASE "${databaseName}"`);
  } catch (error) {
    await adminPool.end().catch(() => undefined);
    throw error;
  }

  let cleaned = false;
  return {
    databaseName,
    connectionString: verificationUrl.toString(),
    async cleanup() {
      if (cleaned) return;
      cleaned = true;
      try {
        await adminPool.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      } finally {
        await adminPool.end();
      }
    }
  };
}

module.exports = {
  createTemporaryPostgresDatabase,
  endPostgresPoolFully
};
