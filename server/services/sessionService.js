const session = require("express-session");
const connectPgSimple = require("connect-pg-simple");
const { getPool } = require("../repositories/postgresRepository");

function quoteIdentifier(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

function sessionVersionOf(user) {
  const version = user?.sessionVersion;
  return Number.isInteger(version) && version > 0 ? version : 1;
}

function createSessionStore({ pool, tableName }) {
  const PostgresStore = connectPgSimple(session);
  return new PostgresStore({
    pool,
    tableName,
    createTableIfMissing: true
  });
}

function createSessionInvalidator({ pool, tableName }) {
  const quotedTableName = quoteIdentifier(tableName);

  return async function invalidate(userId) {
    const table = await pool.query("SELECT to_regclass($1) AS name", [quotedTableName]);
    if (!table.rows[0]?.name) return;

    await pool.query(
      `DELETE FROM ${quotedTableName} WHERE sess->>'userId' = $1`,
      [String(userId)]
    );
  };
}

function invalidateUserSessions(userId) {
  return createSessionInvalidator({
    pool: getPool(),
    tableName: process.env.SESSION_TABLE_NAME || "user_sessions"
  })(userId);
}

function trustProxyHops(env = process.env) {
  return Number(env.TRUST_PROXY_HOPS || 1);
}

function createSessionOptions({ env = process.env, store }) {
  const isProduction = env.NODE_ENV === "production";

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
      maxAge: Number(env.SESSION_TTL_MS || 28800000)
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
