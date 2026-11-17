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

  await expectLoginFailure(auth.login({
    email: "",
    password: "missing-email-password-must-not-be-audited"
  }, { ip: "192.0.2.44" }));
  await expectLoginFailure(auth.login({
    email: "owner@example.com",
    password: ""
  }, { ip: "192.0.2.44" }));
  const missingFieldAudits = database.current.auditLogs.slice(0, 2);
  assert.equal(missingFieldAudits.length, 2);
  assert(missingFieldAudits.every((entry) => entry.action === "auth.login_failed"));
  assert(missingFieldAudits.some((entry) => entry.metadata.email === "anonymous"));
  assert(missingFieldAudits.some((entry) => entry.metadata.email === "owner@example.com"));
  for (const entry of missingFieldAudits) {
    assert.deepEqual(Object.keys(entry.metadata).sort(), ["email", "ip", "result"]);
    assert.equal(entry.metadata.ip, "192.0.2.44");
    assert.equal(entry.metadata.result, "failure");
  }
  assert(!JSON.stringify(missingFieldAudits).includes("missing-email-password-must-not-be-audited"));

  const storageFailure = new Error("audit storage unavailable");
  const failingAuth = authModule.createAuthService({
    clock: dependencies.clock,
    updateDatabase: async () => { throw storageFailure; }
  });
  await assert.rejects(
    failingAuth.login({ email: "", password: "not-audited" }, { ip: "192.0.2.45" }),
    (error) => error === storageFailure,
    "A failed audit write must propagate instead of reporting an authentication result"
  );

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

  const loginAudits = database.current.auditLogs.filter((entry) => (
    entry.action.startsWith("auth.login_") && entry.metadata.ip === "203.0.113.8"
  ));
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

  const boundedBuckets = new Map();
  const boundedLimiter = createLoginRateLimit({
    buckets: boundedBuckets,
    clock: () => now,
    maxBuckets: 2
  });
  const boundedAttempt = (ip) => new Promise((resolve) => {
    boundedLimiter({ ip }, {}, (error) => resolve(error || null));
  });
  for (let index = 0; index < 20; index += 1) {
    assert.equal(await boundedAttempt("198.51.100.20"), null);
  }
  assert.equal(await boundedAttempt("198.51.100.21"), null);
  assert.equal(await boundedAttempt("198.51.100.22"), null);
  assert.equal(boundedBuckets.size, 2, "The configured global bucket capacity is a hard bound");
  assert.equal(boundedBuckets.has("198.51.100.20"), false);
  assert.equal(
    await boundedAttempt("198.51.100.20"),
    null,
    "Deterministic capacity eviction removes the oldest IP bucket"
  );

  const buckets = new Map();
  let cleanupNow = Date.parse("2026-08-01T03:00:00.000Z");
  const cleanupLimiter = createLoginRateLimit({
    buckets,
    clock: () => cleanupNow,
    maxBuckets: 3
  });
  const cleanupAttempt = (ip) => new Promise((resolve) => {
    cleanupLimiter({ ip }, {}, (error) => resolve(error || null));
  });
  await cleanupAttempt("203.0.113.10");
  cleanupNow += 10 * 60 * 1000;
  await cleanupAttempt("203.0.113.11");
  cleanupNow += 6 * 60 * 1000;
  await cleanupAttempt("203.0.113.12");
  assert.equal(buckets.has("203.0.113.10"), false, "Expired buckets are removed across multiple IPs");
  assert.equal(buckets.has("203.0.113.11"), true, "Unexpired buckets survive cleanup");
  assert.equal(buckets.has("203.0.113.12"), true);
  assert.equal(buckets.size, 2);
}

async function verifyProductionBootstrapAdmin(database) {
  const originalDatabase = clone(database.current);
  const originalEnvironment = Object.fromEntries(
    ["NODE_ENV", "DEFAULT_ADMIN_EMAIL", "DEFAULT_ADMIN_NAME", "DEFAULT_ADMIN_PASSWORD"]
      .map((key) => [key, process.env[key]])
  );
  database.current = { ...clone(require("../repositories/jsonRepository").emptyDatabase), users: [] };
  process.env.NODE_ENV = "production";
  delete process.env.DEFAULT_ADMIN_EMAIL;
  delete process.env.DEFAULT_ADMIN_NAME;
  delete process.env.DEFAULT_ADMIN_PASSWORD;

  try {
    const { ensureDefaultUser } = require("../services/authService");
    await assert.rejects(
      ensureDefaultUser(),
      /DEFAULT_ADMIN_EMAIL, DEFAULT_ADMIN_NAME, and DEFAULT_ADMIN_PASSWORD are required in production/,
      "Production bootstrap must fail closed instead of creating the admin123 fallback account"
    );
    assert.equal(database.current.users.length, 0, "Failed production bootstrap must not create a user");
  } finally {
    database.current = originalDatabase;
    for (const [key, value] of Object.entries(originalEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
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
  process.env.OSS_SIGNED_URL_TTL_SECONDS = "300";
  process.env.UPLOAD_MAX_SIZE = "31457280";
  process.env.UPLOAD_MAX_FILES = "8";
  process.env.UPLOAD_MAX_PIXELS = "40000000";
  process.env.SESSION_TTL_MS = "32400000";
  process.env.SESSION_TABLE_NAME = "user_sessions";
  process.env.TRUST_PROXY_HOPS = "1";
  process.env.APP_VERSION = "0123456789abcdef0123456789abcdef01234567";
  process.env.DEFAULT_ADMIN_EMAIL = "security-admin@frame.heciai.net";
  process.env.DEFAULT_ADMIN_NAME = "Security Admin";
  process.env.DEFAULT_ADMIN_PASSWORD = "Security-Admin-Password-2026!";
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
    const healthPayload = JSON.parse(health.body);
    assert.equal(healthPayload.success, true);
    assert.equal(healthPayload.data.status, "ok");
    assert.equal(healthPayload.data.version, process.env.APP_VERSION, "Health must expose the immutable release SHA");
    for (const key of ["users", "tasks", "assets", "generationJobs", "generatedVersions"]) {
      assert.equal(Object.hasOwn(healthPayload.data.storage, key), false, `Health must not expose global ${key} counts`);
    }
    assert.equal(health.headers["x-content-type-options"], "nosniff");
    assert.equal(health.headers["x-powered-by"], undefined);
    const contentSecurityPolicy = health.headers["content-security-policy"];
    const imageDirective = contentSecurityPolicy
      .split(";")
      .map((directive) => directive.trim().split(/\s+/))
      .find(([name]) => name === "img-src");
    assert.deepEqual(imageDirective, [
      "img-src",
      "'self'",
      "data:",
      "blob:",
      "https://heci-002.oss-cn-heyuan.aliyuncs.com"
    ]);
    const previewUrl = URL.createObjectURL(new Blob([Buffer.from("preview")], { type: "image/png" }));
    try {
      assert.equal(new URL(previewUrl).protocol, "blob:");
      assert(imageDirective.includes(new URL(previewUrl).protocol), "Production CSP must render real object-URL previews");
    } finally {
      URL.revokeObjectURL(previewUrl);
    }
    assert(!contentSecurityPolicy.includes("*"), "CSP must not use a wildcard source");
    assert(!contentSecurityPolicy.includes("oss-cn-heyuan-internal.aliyuncs.com"));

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
  await verifyProductionBootstrapAdmin(database);
  await verifyHttpSecurity();
  console.log(JSON.stringify({ ok: true, cases: 69 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
