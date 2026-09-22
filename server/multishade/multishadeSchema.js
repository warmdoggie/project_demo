/**
 * Multishade storage schema — a dedicated table, not a new `records` collection.
 *
 * The single-shade pipeline keeps everything in the generic `records` table keyed by `collection`.
 * Multishade deliberately does not add a collection there: adding one would mean editing the shared
 * `emptyDatabase` shape and the snapshot projection, which is exactly the "touching single-shade
 * storage" this design refuses. Instead it owns a private table, ensured lazily on first use, so the
 * single-shade storage layer is left byte-for-byte untouched and the table drops cleanly.
 *
 * The table stores one row per plan: the user-declared shade family and the per-slot shade scope. It
 * does not store per-cell results — those belong to the generation path, whose anti-overwrite keys are
 * the matrix `cellId`s.
 */

const MULTISHADE_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS multishade_suites (
    plan_id TEXT PRIMARY KEY,
    shades JSONB NOT NULL,
    shade_scope JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`;

let schemaReady;

/**
 * Idempotent, lazily cached. Called from the multishade repository on first use, not from the shared
 * `ensureDatabase`, so the shared storage module needs no edit.
 */
function ensureMultishadeSchema(pool) {
  if (!schemaReady) {
    schemaReady = pool.query(MULTISHADE_SCHEMA_SQL).catch((error) => {
      schemaReady = undefined;
      throw error;
    });
  }
  return schemaReady;
}

module.exports = {
  MULTISHADE_SCHEMA_SQL,
  ensureMultishadeSchema
};
