const assert = require("assert/strict");
const express = require("express");
const session = require("express-session");
const net = require("net");
const path = require("path");
const { spawn } = require("child_process");
const { mock } = require("node:test");
require("../config/env");

const {
  createSessionInvalidator,
  createSessionOptions,
  createSessionStore,
  sessionVersionOf,
  trustProxyHops
} = require("../services/sessionService");
const { createAttachCurrentUser } = require("../middleware/auth");
const { nextSessionVersion } = require("../services/authService");
const { createTemporaryPostgresDatabase } = require("./postgresTestDatabase");

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

function listen(app) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
    server.once("error", reject);
  });
}

function closeServer(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

async function request(baseUrl, route, options = {}) {
  const response = await fetch(`${baseUrl}${route}`, options);
  const payload = await response.json().catch(() => null);
  return { response, payload };
}

async function verifySessionVersionDefaults() {
  assert.equal(sessionVersionOf({ id: "legacy-user" }), 1, "legacy users must default to session version 1");
  assert.equal(sessionVersionOf({ sessionVersion: 4 }), 4, "stored positive integer session versions must be preserved");
  assert.equal(nextSessionVersion({ sessionVersion: 4 }), 5, "session invalidation must increment the stored version");
  assert.equal(nextSessionVersion({ id: "legacy-user" }), 2, "invalidating a legacy user must increment its default version");
}

function runMiddleware(middleware, req) {
  return new Promise((resolve, reject) => {
    middleware(req, {}, (error) => error ? reject(error) : resolve(req));
  });
}

async function verifyCurrentUserResolution() {
  const activeUser = {
    id: "user-active",
    name: "Active User",
    email: "active@example.com",
    passwordHash: "must-not-enter-request-context",
    role: "operator",
    status: "active",
    sessionVersion: 3
  };
  const attachActive = createAttachCurrentUser({
    findUserById: async (userId) => userId === activeUser.id ? activeUser : null
  });
  const activeRequest = await runMiddleware(attachActive, {
    session: { userId: activeUser.id, sessionVersion: 3 }
  });
  assert.deepEqual(activeRequest.currentUser, {
    id: activeUser.id,
    name: activeUser.name,
    email: activeUser.email,
    role: activeUser.role,
    status: activeUser.status,
    preferences: {}
  }, "matching sessions must resolve a fresh public user record");

  for (const [label, user, sessionVersion] of [
    ["stale", activeUser, 2],
    ["disabled", { ...activeUser, status: "disabled" }, 3],
    ["missing", null, 3]
  ]) {
    let destroyed = false;
    const attachRejected = createAttachCurrentUser({ findUserById: async () => user });
    const rejectedRequest = await runMiddleware(attachRejected, {
      session: {
        userId: activeUser.id,
        sessionVersion,
        destroy(callback) {
          destroyed = true;
          callback();
        }
      }
    });
    assert.equal(rejectedRequest.currentUser, null, `${label} sessions must not authenticate a user`);
    assert.equal(destroyed, true, `${label} sessions must be destroyed immediately`);
  }
}

async function verifyInvalidationQuery() {
  const cases = [
    { label: "schema-qualified", tableName: "tenant.user_sessions", qualifiedName: `"tenant"."user_sessions"` },
    { label: "custom unqualified", tableName: "custom_sessions", qualifiedName: `"custom_sessions"` },
    { label: "default", tableName: undefined, qualifiedName: `"user_sessions"` }
  ];

  for (const testCase of cases) {
    const calls = [];
    const invalidate = createSessionInvalidator({
      tableName: testCase.tableName,
      pool: {
        async query(text, values) {
          calls.push({ text, values });
          if (text === "SELECT to_regclass($1) AS name") {
            return { rows: [{ name: testCase.qualifiedName }] };
          }
          return { rowCount: 2, rows: [] };
        }
      }
    });

    await invalidate("user-42");
    assert.deepEqual(calls, [
      {
        text: "SELECT to_regclass($1) AS name",
        values: [testCase.qualifiedName]
      },
      {
        text: `DELETE FROM ${testCase.qualifiedName} WHERE sess->>'userId' = $1`,
        values: ["user-42"]
      }
    ], `${testCase.label} session invalidation must target the parsed relation`);
  }

  const invalidateBeforeFirstLogin = createSessionInvalidator({
    tableName: "user_sessions",
    pool: {
      async query(text) {
        assert.equal(text, "SELECT to_regclass($1) AS name", "a missing session table must be checked without deleting from it");
        return { rows: [{ name: null }] };
      }
    }
  });
  await invalidateBeforeFirstLogin("user-without-sessions");

  for (const tableName of ["", ".user_sessions", "tenant.", "a.b.c", "tenant;drop_table.user_sessions"]) {
    assert.throws(
      () => createSessionInvalidator({ pool: { query() {} }, tableName }),
      /SESSION_TABLE_NAME/,
      `invalid session relation ${JSON.stringify(tableName)} must be rejected before SQL is built`
    );
  }
}

async function verifyPostgresStoreConfiguration() {
  const cases = [
    { label: "schema-qualified", tableName: "tenant.user_sessions", qualifiedName: `"tenant"."user_sessions"` },
    { label: "custom unqualified", tableName: "custom_sessions", qualifiedName: `"custom_sessions"` },
    { label: "default", tableName: undefined, qualifiedName: `"user_sessions"` }
  ];

  for (const testCase of cases) {
    const calls = [];
    const pool = {
      async query(text, values) {
        calls.push({ text, values });
        if (text === "SELECT to_regclass($1::text)") return { rows: [{ to_regclass: null }] };
        if (text.startsWith("INSERT INTO")) return { rows: [{ sid: values[2] }] };
        return { rows: [] };
      }
    };
    const store = createSessionStore({ pool, tableName: testCase.tableName });

    try {
      await new Promise((resolve, reject) => {
        store.set("session-1", {
          cookie: { maxAge: 32400000 },
          userId: "store-user",
          sessionVersion: 1
        }, (error) => error ? reject(error) : resolve());
      });
      assert.ok(
        calls.some(({ text }) => text.includes(`CREATE TABLE ${testCase.qualifiedName}`)),
        `${testCase.label} PostgreSQL store must create the parsed relation`
      );
      const insert = calls.find(({ text }) => text.startsWith(`INSERT INTO ${testCase.qualifiedName}`));
      assert.ok(insert, `${testCase.label} PostgreSQL store must persist into the parsed relation`);
      assert.deepEqual(Object.keys(insert.values[0]).sort(), ["cookie", "sessionVersion", "userId"], "persisted session data must not contain a user snapshot");
    } finally {
      await store.close();
    }
  }

  for (const tableName of ["", ".user_sessions", "tenant.", "a.b.c", "tenant;drop_table.user_sessions"]) {
    assert.throws(
      () => createSessionStore({ pool: { query() {} }, tableName }),
      /SESSION_TABLE_NAME/,
      `invalid session relation ${JSON.stringify(tableName)} must be rejected before store creation`
    );
  }
}

async function verifySecureCookieBehindProxy(sessionTtl) {
  const env = {
    NODE_ENV: "production",
    SESSION_SECRET: "session-verifier-secret",
    ...(sessionTtl ? { SESSION_TTL_MS: sessionTtl } : {}),
    TRUST_PROXY_HOPS: "1"
  };
  const app = express();
  const options = createSessionOptions({ env, store: new session.MemoryStore() });
  app.set("trust proxy", trustProxyHops(env));
  app.use(session(options));
  app.post("/login", (req, res) => {
    req.session.userId = "cookie-user";
    req.session.sessionVersion = 1;
    res.json({ ok: true });
  });
  app.get("/me", (req, res) => {
    res.status(req.session.userId ? 200 : 401).json({ userId: req.session.userId || null });
  });
  const server = await listen(app);
  const { port } = server.address();

  mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 10, 9, 22) });
  try {
    const response = await fetch(`http://127.0.0.1:${port}/login`, {
      method: "POST",
      headers: { "X-Forwarded-Proto": "https" }
    });
    await response.json();
    const cookie = response.headers.get("set-cookie") || "";
    assert.match(cookie, /^frame\.sid=/, "the cookie name must remain frame.sid");
    assert.match(cookie, /; HttpOnly(?:;|$)/, "the session cookie must be HttpOnly");
    assert.match(cookie, /; Secure(?:;|$)/, "the session cookie must be Secure behind the trusted proxy");
    assert.match(cookie, /; SameSite=Strict(?:;|$)/, "the production session cookie must use SameSite=Strict");
    const expires = Date.parse(/; Expires=([^;]+)/.exec(cookie)?.[1]);
    assert.equal(expires, Date.UTC(2026, 10, 10, 7), "the browser cookie must remain valid for nine hours across midnight");
    mock.timers.setTime(Date.UTC(2026, 10, 10, 6, 59));
    const stillLoggedIn = await fetch(`http://127.0.0.1:${port}/me`, {
      headers: { "X-Forwarded-Proto": "https", Cookie: cookie.split(";")[0] }
    });
    assert.equal(stillLoggedIn.status, 200, "a session must still authenticate eight hours and 59 minutes after login");
    assert.equal((await stillLoggedIn.json()).userId, "cookie-user");
    assert.equal(trustProxyHops({}), 1, "one proxy hop must be trusted by default");
    assert.equal(trustProxyHops({ TRUST_PROXY_HOPS: "2" }), 2, "an explicit proxy hop count must be honored");
  } finally {
    mock.timers.reset();
    await closeServer(server);
  }

  assert.equal(
    createSessionOptions({ env: { ...env, SESSION_TTL_MS: "32400000" }, store: new session.MemoryStore() }).cookie.maxAge,
    32400000,
    "production must accept an explicit nine-hour lifetime"
  );
  assert.throws(
    () => createSessionOptions({
      env: { ...env, SESSION_TTL_MS: "3600000" },
      store: new session.MemoryStore()
    }),
    /SESSION_TTL_MS.*32400000/,
    "production sessions must reject a lifetime other than exactly nine hours"
  );
  assert.equal(
    createSessionOptions({
      env: { NODE_ENV: "development", SESSION_SECRET: "dev-secret", SESSION_TTL_MS: "3600000" },
      store: new session.MemoryStore()
    }).cookie.maxAge,
    3600000,
    "development session lifetime overrides must remain supported"
  );
}

function startApp({ databaseUrl, email, password, port }) {
  let stderr = "";
  const child = spawn(process.execPath, [path.join(__dirname, "..", "index.js")], {
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: "development",
      STORAGE_DRIVER: "postgres",
      DATABASE_URL: databaseUrl,
      AUTH_REQUIRED: "true",
      AI_PROVIDER: "apimart",
      PROMPT_AGENT_PROVIDER: "mock",
      FIDELITY_PROVIDER: "mock",
      SESSION_SECRET: "postgres-session-verifier-secret",
      SESSION_TTL_MS: "32400000",
      SESSION_TABLE_NAME: "user_sessions",
      DEFAULT_ADMIN_EMAIL: email,
      DEFAULT_ADMIN_PASSWORD: password,
      DEFAULT_ADMIN_NAME: "Session Verifier Admin"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
  return { child, getStderr: () => stderr };
}

async function waitForHealth(baseUrl, child) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Server exited before becoming ready (${child.exitCode})`);
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return;
    } catch (_) {
      // The child may still be binding its port.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Server did not become healthy in time");
}

async function stopApp(instance) {
  instance.child.kill();
  await new Promise((resolve) => {
    if (instance.child.exitCode !== null) return resolve();
    instance.child.once("exit", resolve);
    setTimeout(resolve, 2000);
  });
  const stderr = instance.getStderr().trim();
  if (stderr) process.stderr.write(`${stderr}\n`);
}

function runAdminReset({ databaseUrl, email, password }) {
  return new Promise((resolve, reject) => {
    let stderr = "";
    const child = spawn(process.execPath, [path.join(__dirname, "resetAdminPassword.js")], {
      env: {
        ...process.env,
        STORAGE_DRIVER: "postgres",
        DATABASE_URL: databaseUrl,
        SESSION_TABLE_NAME: "user_sessions",
        DEFAULT_ADMIN_EMAIL: email,
        DEFAULT_ADMIN_PASSWORD: password
      },
      stdio: ["ignore", "pipe", "pipe"]
    });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    child.once("error", reject);
    child.once("exit", (code) => code === 0
      ? resolve()
      : reject(new Error(`Admin password reset exited ${code}: ${stderr.trim()}`)));
  });
}

async function verifyPostgresRestartAndInvalidation() {
  const testDatabase = await createTemporaryPostgresDatabase(process.env.DATABASE_URL, "frame_sessions");
  const { Pool } = require("pg");
  const email = "session-admin@example.com";
  const oldPassword = "SessionPassword-2026!";
  const newPassword = "SessionPassword-2026-New!";
  let instance;

  try {
    const portA = await findFreePort();
    instance = startApp({ databaseUrl: testDatabase.connectionString, email, password: oldPassword, port: portA });
    const baseUrlA = `http://127.0.0.1:${portA}`;
    await waitForHealth(baseUrlA, instance.child);
    const loginA = await request(baseUrlA, "/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: oldPassword })
    });
    assert.equal(loginA.response.status, 200, `initial login failed: ${JSON.stringify(loginA.payload)}`);
    const adminId = loginA.payload.data.user.id;
    let originalCookie = loginA.response.headers.get("set-cookie")?.split(";")[0];
    assert.ok(originalCookie?.startsWith("frame.sid="), "initial login must return a session cookie");
    const legacyPool = new Pool({ connectionString: testDatabase.connectionString });
    try {
      const legacy = (await legacyPool.query("SELECT sid, sess FROM user_sessions WHERE sess->>'userId' = $1", [adminId])).rows[0];
      legacy.sess.cookie.originalMaxAge = 28800000;
      legacy.sess.cookie.expires = new Date(Date.now() + 28800000).toISOString();
      await legacyPool.query("UPDATE user_sessions SET sess = $1, expire = $2 WHERE sid = $3", [legacy.sess, legacy.sess.cookie.expires, legacy.sid]);
    } finally {
      await legacyPool.end();
    }
    await stopApp(instance);
    instance = null;

    const portB = await findFreePort();
    instance = startApp({ databaseUrl: testDatabase.connectionString, email, password: oldPassword, port: portB });
    const baseUrlB = `http://127.0.0.1:${portB}`;
    await waitForHealth(baseUrlB, instance.child);
    const afterRestart = await request(baseUrlB, "/api/auth/me", { headers: { Cookie: originalCookie } });
    assert.equal(afterRestart.response.status, 200, "the same session cookie must survive an app restart");
    assert.equal(afterRestart.payload?.data?.user?.email, email, "the restarted app must reload the current user from PostgreSQL");

    const renewedAt = Date.now();
    const renewedLogin = await request(baseUrlB, "/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: originalCookie },
      body: JSON.stringify({ email, password: oldPassword })
    });
    assert.equal(renewedLogin.response.status, 200);
    const renewedHeader = renewedLogin.response.headers.get("set-cookie") || "";
    const renewedCookie = renewedHeader.split(";")[0];
    const renewedExpiry = Date.parse(/; Expires=([^;]+)/.exec(renewedHeader)?.[1]);
    assert.ok(renewedExpiry >= renewedAt + 32399000, "re-login with an existing eight-hour session must issue a fresh nine-hour cookie");
    assert.notEqual(renewedCookie, originalCookie, "successful login must rotate the session identifier");
    const superseded = await request(baseUrlB, "/api/auth/me", { headers: { Cookie: originalCookie } });
    assert.equal(superseded.response.status, 401, "the pre-login session identifier must no longer authenticate");
    originalCookie = renewedCookie;

    const operatorEmail = "session-operator@example.com";
    const operatorPassword = "OperatorPassword-2026!";
    const createdOperator = await request(baseUrlB, "/api/auth/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: originalCookie },
      body: JSON.stringify({ name: "Session Operator", email: operatorEmail, password: operatorPassword, role: "operator" })
    });
    assert.equal(createdOperator.response.status, 201, "administrator must be able to create the invalidation test user");
    const operatorId = createdOperator.payload.data.user.id;
    const operatorLogin = await request(baseUrlB, "/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: operatorEmail, password: operatorPassword })
    });
    assert.equal(operatorLogin.response.status, 200, "the invalidation test user must be able to log in while active");
    const operatorCookie = operatorLogin.response.headers.get("set-cookie")?.split(";")[0];
    const disabled = await request(baseUrlB, `/api/auth/users/${operatorId}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: originalCookie },
      body: JSON.stringify({ status: "disabled" })
    });
    assert.equal(disabled.response.status, 200, "administrator must be able to disable a user");
    const disabledSession = await request(baseUrlB, "/api/auth/me", { headers: { Cookie: operatorCookie } });
    assert.equal(disabledSession.response.status, 401, "disabling a user must immediately invalidate the old session");
    const invalidStatus = await request(baseUrlB, `/api/auth/users/${operatorId}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: originalCookie },
      body: JSON.stringify({ status: "pending" })
    });
    assert.equal(invalidStatus.response.status, 400, "status updates must reject values other than active or disabled");
    const reactivated = await request(baseUrlB, `/api/auth/users/${operatorId}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: originalCookie },
      body: JSON.stringify({ status: "active" })
    });
    assert.equal(reactivated.response.status, 200, "administrator must be able to reactivate a disabled user");
    const reactivatedLogin = await request(baseUrlB, "/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: operatorEmail, password: operatorPassword })
    });
    assert.equal(reactivatedLogin.response.status, 200, "a reactivated user must be able to log in again");
    const reactivatedCookie = reactivatedLogin.response.headers.get("set-cookie")?.split(";")[0];
    const forbiddenStatusUpdate = await request(baseUrlB, `/api/auth/users/${adminId}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: reactivatedCookie },
      body: JSON.stringify({ status: "disabled" })
    });
    assert.equal(forbiddenStatusUpdate.response.status, 403, "non-administrators must not update user status");

    await runAdminReset({ databaseUrl: testDatabase.connectionString, email, password: newPassword });
    const stalePasswordSession = await request(baseUrlB, "/api/auth/me", { headers: { Cookie: originalCookie } });
    assert.equal(stalePasswordSession.response.status, 401, "password reset must immediately invalidate the old session");
    const newLogin = await request(baseUrlB, "/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: newPassword })
    });
    assert.equal(newLogin.response.status, 200, "the reset password must authenticate successfully");
    const newCookie = newLogin.response.headers.get("set-cookie")?.split(";")[0];

    const pool = new Pool({ connectionString: testDatabase.connectionString });
    try {
      const table = await pool.query("SELECT to_regclass('public.user_sessions') AS name");
      assert.equal(table.rows[0]?.name, "user_sessions", "connect-pg-simple must create user_sessions");
      const sessions = await pool.query("SELECT sess FROM user_sessions");
      assert.ok(sessions.rows.length > 0, "at least one persisted session must remain for inspection");
      for (const { sess } of sessions.rows) {
        assert.equal(sess.cookie.originalMaxAge, 32400000, "persisted login sessions must use the nine-hour lifetime");
        assert.equal(Object.hasOwn(sess, "user"), false, "persisted sessions must not contain a user snapshot");
        assert.equal(JSON.stringify(sess).includes("passwordHash"), false, "persisted sessions must never contain passwordHash");
        assert.equal(typeof sess.userId, "string", "persisted authenticated sessions must contain userId");
        assert.equal(Number.isInteger(sess.sessionVersion), true, "persisted authenticated sessions must contain sessionVersion");
      }
    } finally {
      await pool.end();
    }

    const logout = await request(baseUrlB, "/api/auth/logout", { method: "POST", headers: { Cookie: newCookie } });
    assert.equal(logout.response.status, 200, "logout must succeed");
    const loggedOut = await request(baseUrlB, "/api/auth/me", { headers: { Cookie: newCookie } });
    assert.equal(loggedOut.response.status, 401, "logout must invalidate the persisted session immediately");
  } finally {
    if (instance) await stopApp(instance);
    await testDatabase.cleanup();
  }
}

async function main() {
  await verifySessionVersionDefaults();
  await verifyCurrentUserResolution();
  await verifyPostgresStoreConfiguration();
  await verifyInvalidationQuery();
  await verifySecureCookieBehindProxy();
  await verifySecureCookieBehindProxy("28800000");
  if (process.argv.includes("--unit")) {
    console.log(JSON.stringify({ ok: true, cases: 31, database: "not requested" }, null, 2));
    return;
  }
  await verifyPostgresRestartAndInvalidation();
  console.log(JSON.stringify({ ok: true, cases: 42 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
