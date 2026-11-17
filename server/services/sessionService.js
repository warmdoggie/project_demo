const session = require("express-session");
const connectPgSimple = require("connect-pg-simple");
const { getPool } = require("../repositories/postgresRepository");

const DEFAULT_SESSION_TABLE_NAME = "user_sessions";
const SESSION_MAX_AGE_MS = 32400000;
const SAFE_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

function quoteIdentifier(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

function parseSessionTableName(value) {
  const parts = String(value === undefined ? DEFAULT_SESSION_TABLE_NAME : value).split(".");
  if (parts.length > 2 || parts.some((part) => !SAFE_IDENTIFIER.test(part))) {
    throw new Error("SESSION_TABLE_NAME must be a safe table name or schema.table name");
  }

  const [first, second] = parts;
  const schemaName = second ? first : undefined;
  const tableName = second || first;
  return {
    schemaName,
    tableName,
    qualifiedName: schemaName
      ? `${quoteIdentifier(schemaName)}.${quoteIdentifier(tableName)}`
      : quoteIdentifier(tableName)
  };
}

function sessionVersionOf(user) {
  const version = user?.sessionVersion;
  return Number.isInteger(version) && version > 0 ? version : 1;
}

function createSessionStore({ pool, tableName }) {
  const relation = parseSessionTableName(tableName);
  const PostgresStore = connectPgSimple(session);
  return new PostgresStore({
    pool,
    schemaName: relation.schemaName,
    tableName: relation.tableName,
    createTableIfMissing: true
  });
}

function createSessionInvalidator({ pool, tableName }) {
  const relation = parseSessionTableName(tableName);

  return async function invalidate(userId) {
    const table = await pool.query("SELECT to_regclass($1) AS name", [relation.qualifiedName]);
    if (!table.rows[0]?.name) return;

    await pool.query(
      `DELETE FROM ${relation.qualifiedName} WHERE sess->>'userId' = $1`,
      [String(userId)]
    );
  };
}

function invalidateUserSessions(userId) {
  return createSessionInvalidator({
    pool: getPool(),
    tableName: process.env.SESSION_TABLE_NAME
  })(userId);
}

function trustProxyHops(env = process.env) {
  return Number(env.TRUST_PROXY_HOPS || 1);
}

function createSessionOptions({ env = process.env, store }) {
  const isProduction = env.NODE_ENV === "production";
  const maxAge = Number(env.SESSION_TTL_MS || SESSION_MAX_AGE_MS);
  // Accept the previous deployment's setting so old-image recovery can reuse its environment.
  if (isProduction && maxAge !== SESSION_MAX_AGE_MS && maxAge !== 28800000) {
    throw new Error(`SESSION_TTL_MS must be 28800000 or ${SESSION_MAX_AGE_MS} in production`);
  }

  return {
    store,
    name: "frame.sid",
    secret: env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: isProduction ? "strict" : "lax",
      secure: isProduction,
      maxAge: isProduction ? SESSION_MAX_AGE_MS : maxAge
    }
  };
}

module.exports = {
  createSessionInvalidator,
  createSessionOptions,
  createSessionStore,
  invalidateUserSessions,
  sessionVersionOf,
  trustProxyHops
};
