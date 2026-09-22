/**
 * Multishade repository — save and load the per-plan shade family + shade scope.
 *
 * Owns its own table (`multishade_suites`) and its own pool access. It reads the pool from the shared
 * postgres repository (`getPool`) — reuse, not modification — and ensures its own schema lazily, so
 * the single-shade storage module is never edited. Deleting the multishade directory plus this table
 * removes the feature entirely.
 */

const { ensureDatabase, getPool } = require("../repositories/postgresRepository");
const { ensureMultishadeSchema } = require("./multishadeSchema");
const { normalizeShadeFamily } = require("./shadeFamilyFacts");
const { resolveShadeScopeSuite } = require("./shadeScopeConfig");

async function ensureReady() {
  await ensureDatabase();
  await ensureMultishadeSchema(getPool());
}

/**
 * Normalize a multishade suite input. Pure — no pool access — so it can be pinned without a database.
 * It never refuses: a bad shade or a bad scope degrades and is reported in `degradations`, so the run
 * proceeds and the user is told what changed.
 *
 * @returns `{ ok: true, value: { shades, shadeScope }, degradations }`.
 */
function normalizeMultishadeSuite(input = {}) {
  const family = normalizeShadeFamily(input.shades);
  const scope = resolveShadeScopeSuite(input.shadeScope);
  return {
    ok: true,
    value: {
      shades: family.shades,
      shadeScope: input.shadeScope && typeof input.shadeScope === "object" ? input.shadeScope : {}
    },
    degradations: [...family.degradations, ...scope.degradations]
  };
}

/**
 * Upsert one plan's multishade configuration. Returns the normalized value plus degradations so the
 * caller can surface what was adjusted.
 */
async function saveMultishadeSuite(planId, input = {}) {
  const normalized = normalizeMultishadeSuite(input);
  await ensureReady();
  await getPool().query(
    `INSERT INTO multishade_suites (plan_id, shades, shade_scope, created_at, updated_at)
     VALUES ($1, $2::jsonb, $3::jsonb, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
     ON CONFLICT (plan_id) DO UPDATE SET
       shades = EXCLUDED.shades,
       shade_scope = EXCLUDED.shade_scope,
       updated_at = CURRENT_TIMESTAMP`,
    [String(planId || ""), JSON.stringify(normalized.value.shades), JSON.stringify(normalized.value.shadeScope)]
  );
  return { ...normalized.value, degradations: normalized.degradations };
}

/**
 * Load one plan's multishade configuration, or null when the plan has none.
 */
async function getMultishadeSuite(planId) {
  await ensureReady();
  const result = await getPool().query(
    "SELECT shades, shade_scope FROM multishade_suites WHERE plan_id = $1 LIMIT 1",
    [String(planId || "")]
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    shades: row.shades,
    shadeScope: row.shade_scope
  };
}

module.exports = {
  getMultishadeSuite,
  normalizeMultishadeSuite,
  saveMultishadeSuite
};
