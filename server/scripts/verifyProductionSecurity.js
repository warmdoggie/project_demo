const assert = require("assert/strict");
const http = require("http");

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function request(server, pathname) {
  const address = server.address();
  return new Promise((resolve, reject) => {
    const outgoing = http.request({
      host: "127.0.0.1",
      port: address.port,
      path: pathname,
      method: "GET"
    }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve({
        status: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(chunks).toString("utf8")
      }));
    });
    outgoing.on("error", reject);
    outgoing.end();
  });
}

async function expectLoginFailure(promise) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.status, 401);
    assert.equal(error.message, "Invalid email or password");
    return true;
  });
}

async function verifyAccountLockAndAudit(database) {
  const storagePath = require.resolve("../repositories/storageRepository");
  const storage = require(storagePath);
  require.cache[storagePath].exports = {
    ...storage,
    ensureDatabase: async () => database.current,
    readDatabase: async () => clone(database.current),
    updateDatabase: async (updater) => {
      database.current = await updater(clone(database.current));
      return clone(database.current);
    }
  };

  delete require.cache[require.resolve("../services/authService")];
  const authModule = require("../services/authService");
  let now = Date.parse("2026-08-01T00:00:00.000Z");
  const dependencies = {
    clock: () => new Date(now),
    readDatabase: require.cache[storagePath].exports.readDatabase,
    updateDatabase: require.cache[storagePath].exports.updateDatabase
  };
  const auth = typeof authModule.createAuthService === "function"
    ? authModule.createAuthService(dependencies)
    : authModule;

  for (let attempt = 1; attempt <= 5; attempt += 1) {
    await expectLoginFailure(auth.login({
      email: "owner@example.com",
      password: "wrong-password"
    }, { ip: "203.0.113.8" }));
  }

  const lockedUser = database.current.users[0];
  assert.equal(lockedUser.failedLoginCount, 5, "Five wrong passwords persist the authoritative failure count");
  assert.equal(
    lockedUser.lockedUntil,
    "2026-08-01T00:15:00.000Z",
    "The fifth wrong password locks the account for fifteen minutes"
  );

  await expectLoginFailure(auth.login({
    email: "owner@example.com",
    password: "correct-password"
  }, { ip: "203.0.113.8" }));

  now += FIFTEEN_MINUTES_MS;
  const authenticated = await auth.login({
    email: "owner@example.com",
    password: "correct-password"
  }, { ip: "203.0.113.8" });
  assert.equal(authenticated.id, "user_owner");
  assert.equal(database.current.users[0].failedLoginCount, 0);
  assert.equal(database.current.users[0].failedLoginWindowStartedAt, null);
  assert.equal(database.current.users[0].lockedUntil, null);

  await expectLoginFailure(auth.login({
    email: "owner@example.com",
    password: "wrong-password"
  }, { ip: "203.0.113.8" }));
  const firstWindow = database.current.users[0].failedLoginWindowStartedAt;
  now += FIFTEEN_MINUTES_MS;
  await expectLoginFailure(auth.login({
    email: "owner@example.com",
    password: "wrong-password"
  }, { ip: "203.0.113.8" }));
  assert.equal(database.current.users[0].failedLoginCount, 1, "An expired failure window starts a new count");
  assert.notEqual(database.current.users[0].failedLoginWindowStartedAt, firstWindow);
  assert.equal(database.current.users[0].lockedUntil, null);

  const loginAudits = database.current.auditLogs.filter((entry) => entry.action.startsWith("auth.login_"));
  assert(loginAudits.some((entry) => entry.action === "auth.login_succeeded"));
  assert(loginAudits.some((entry) => entry.action === "auth.login_failed"));
  for (const entry of loginAudits) {
    assert.deepEqual(Object.keys(entry.metadata).sort(), ["email", "ip", "result"]);
    assert.equal(entry.metadata.email, "owner@example.com");
    assert.equal(entry.metadata.ip, "203.0.113.8");
    assert.match(entry.metadata.result, /^(success|failure)$/);
  }
  const serializedAudits = JSON.stringify(loginAudits);
  for (const forbidden of [
    "wrong-password",
    "correct-password",
    database.current.users[0].passwordHash,
    process.env.SESSION_SECRET,
    process.env.APIMART_API_KEY,
    "frame.sid"
  ]) assert(!serializedAudits.includes(forbidden), `Audit entries must not contain ${forbidden}`);
  assert(!/["'](?:password|passwordHash|sessionId|sessionSecret|providerSecret)["']/i.test(serializedAudits));
}

async function verifyIpRateLimit() {
  let createLoginRateLimit;
  try {
    ({ createLoginRateLimit } = require("../middleware/loginRateLimit"));
  } catch {
    createLoginRateLimit = () => (_req, _res, next) => next();
  }
  let now = Date.parse("2026-08-01T01:00:00.000Z");
  const limiter = createLoginRateLimit({ clock: () => now });
  const attempt = () => new Promise((resolve) => {
    limiter({ ip: "198.51.100.12" }, {}, (error) => resolve(error || null));
  });
  for (let index = 0; index < 20; index += 1) assert.equal(await attempt(), null);
  const blocked = await attempt();
  assert.equal(blocked?.status, 429, "The twenty-first IP attempt is rejected");
  assert.equal(blocked?.message, "Invalid email or password");
  now += FIFTEEN_MINUTES_MS;
  assert.equal(await attempt(), null, "The IP window expires after fifteen minutes");
}

async function verifyHttpSecurity() {
  process.env.NODE_ENV = "production";
  process.env.STORAGE_DRIVER = "postgres";
  process.env.DATABASE_URL = "postgresql://frame:unused@127.0.0.1:5432/frame";
  process.env.SESSION_SECRET = "task-10-session-secret-not-for-audits";
  process.env.ALLOWED_ORIGINS = "https://frame.heciai.net";
  process.env.AUTH_REQUIRED = "true";
  process.env.OBJECT_STORAGE_DRIVER = "oss";
  process.env.OSS_REGION = "oss-cn-heyuan";
  process.env.OSS_BUCKET = "heci-002";
  process.env.OSS_ENDPOINT = "https://oss-cn-heyuan-internal.aliyuncs.com";
  process.env.OSS_PUBLIC_ENDPOINT = "https://oss-cn-heyuan.aliyuncs.com";
  process.env.OSS_PREFIX = "frame/";
  process.env.APIMART_DOWNLOAD_IMAGES = "true";
  process.env.APIMART_API_KEY = "task-10-provider-secret-not-for-audits";
  process.env.BACKGROUND_REMOVAL_ENABLED = "false";

  const { app, ready } = require("../index");
  await ready;
  process.env.AUTH_REQUIRED = "false";
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });

  try {
    const health = await request(server, "/api/health");
    assert.equal(health.status, 200, "Health remains public");
    for (const secret of [process.env.SESSION_SECRET, process.env.APIMART_API_KEY, "unused"]) {
      assert(!health.body.includes(secret), "Health must not expose configured secrets");
    }
    assert.equal(health.headers["x-content-type-options"], "nosniff");
    assert.equal(health.headers["x-powered-by"], undefined);

    for (const pathname of ["/api/tasks", "/api/history", "/api/reference-assets"]) {
      const response = await request(server, pathname);
      assert.equal(response.status, 401, `${pathname} requires authentication in production`);
    }
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await require("../repositories/postgresRepository").getPool().end();
  }
}

async function main() {
  process.env.SESSION_SECRET = "task-10-session-secret-not-for-audits";
  process.env.APIMART_API_KEY = "task-10-provider-secret-not-for-audits";
  const bcrypt = require("bcryptjs");
  const database = {
    current: {
      ...require("../repositories/jsonRepository").emptyDatabase,
      users: [{
        id: "user_owner",
        name: "Owner",
        email: "owner@example.com",
        passwordHash: await bcrypt.hash("correct-password", 4),
        role: "admin",
        status: "active",
        sessionVersion: 1,
        createdAt: "2026-07-01T00:00:00.000Z",
        updatedAt: "2026-07-01T00:00:00.000Z"
      }],
      auditLogs: []
    }
  };

  await verifyAccountLockAndAudit(database);
  await verifyIpRateLimit();
  await verifyHttpSecurity();
  console.log(JSON.stringify({ ok: true, cases: 48 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
