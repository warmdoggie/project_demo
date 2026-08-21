const bcrypt = require("bcryptjs");
const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const { invalidateUserSessions, sessionVersionOf } = require("./sessionService");

const ROLES = new Set(["admin", "operator", "designer", "reviewer"]);
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_LOCK_MS = 15 * 60 * 1000;
const LOGIN_FAILURE_LIMIT = 5;

function normalizeString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function publicUser(user) {
  if (!user) return null;

  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    status: user.status,
    preferences: user.preferences?.imageModelId
      ? { imageModelId: user.preferences.imageModelId }
      : {}
  };
}

function nextSessionVersion(user) {
  return sessionVersionOf(user) + 1;
}

async function findUserById(userId) {
  const db = await readDatabase();
  return db.users.find((user) => user.id === userId) || null;
}

async function listUsers() {
  const db = await readDatabase();
  return db.users.filter((user) => user.status === "active").map(publicUser);
}

async function ensureDefaultUser() {
  const db = await readDatabase();

  if (db.users.length) return null;

  const configuredEmail = normalizeString(process.env.DEFAULT_ADMIN_EMAIL);
  const configuredName = normalizeString(process.env.DEFAULT_ADMIN_NAME);
  const configuredPassword = String(process.env.DEFAULT_ADMIN_PASSWORD || "");
  if (process.env.NODE_ENV === "production") {
    if (!configuredEmail || !configuredName || !configuredPassword) {
      throw new Error("DEFAULT_ADMIN_EMAIL, DEFAULT_ADMIN_NAME, and DEFAULT_ADMIN_PASSWORD are required in production");
    }
    if (configuredPassword.length < 16 || new Set(["admin123", "frameadmin-2026!", "<set-on-ecs>", "change-me"]).has(configuredPassword.toLowerCase())) {
      throw new Error("DEFAULT_ADMIN_PASSWORD must be at least 16 characters and must not use a known default in production");
    }
  }

  const now = new Date().toISOString();
  const password = configuredPassword || "admin123";
  const user = {
    id: createId("user"),
    name: configuredName || "Admin",
    email: configuredEmail || "admin@example.com",
    passwordHash: await bcrypt.hash(password, 10),
    role: "admin",
    status: "active",
    sessionVersion: 1,
    createdAt: now,
    updatedAt: now
  };

  await updateDatabase((currentDb) => ({
    ...currentDb,
    users: [user, ...currentDb.users]
  }));

  return publicUser(user);
}

function clockDate(clock) {
  const value = clock();
  return value instanceof Date ? new Date(value.getTime()) : new Date(value);
}

function loginAudit(db, { user, email, ip, result, now }) {
  return appendAuditLog(db, {
    actorId: user?.id || email || "anonymous",
    action: result === "success" ? "auth.login_succeeded" : "auth.login_failed",
    entityType: "auth",
    entityId: user?.id || email,
    metadata: { email, ip, result },
    createdAt: now
  });
}

function createAuthService({
  updateDatabase: update = updateDatabase,
  comparePassword = bcrypt.compare,
  clock = () => new Date()
} = {}) {
  return {
    async login(input, context = {}) {
      const email = normalizeString(input?.email).toLowerCase();
      const password = String(input?.password || "");
      const ip = normalizeString(context.ip) || "unknown";
      const auditEmail = email || "anonymous";

      let authenticatedUser = null;
      await update(async (db) => {
        const nowDate = clockDate(clock);
        const now = nowDate.toISOString();
        if (!email || !password) {
          return loginAudit(db, { email: auditEmail, ip, result: "failure", now });
        }
        const user = db.users.find((item) => normalizeString(item.email).toLowerCase() === email);

        if (!user || user.status !== "active") {
          return loginAudit(db, { user, email, ip, result: "failure", now });
        }

        const lockedUntilMs = Date.parse(user.lockedUntil || "");
        if (Number.isFinite(lockedUntilMs) && lockedUntilMs > nowDate.getTime()) {
          return loginAudit(db, { user, email, ip, result: "failure", now });
        }

        const passwordMatches = await comparePassword(password, user.passwordHash || "");
        if (!passwordMatches) {
          const windowStartedAtMs = Date.parse(user.failedLoginWindowStartedAt || "");
          const isCurrentWindow = Number.isFinite(windowStartedAtMs)
            && nowDate.getTime() >= windowStartedAtMs
            && nowDate.getTime() - windowStartedAtMs < LOGIN_WINDOW_MS;
          const failedLoginCount = isCurrentWindow
            ? Math.max(0, Number(user.failedLoginCount) || 0) + 1
            : 1;
          const updatedUser = {
            ...user,
            failedLoginCount,
            failedLoginWindowStartedAt: isCurrentWindow ? user.failedLoginWindowStartedAt : now,
            lockedUntil: failedLoginCount >= LOGIN_FAILURE_LIMIT
              ? new Date(nowDate.getTime() + LOGIN_LOCK_MS).toISOString()
              : null,
            updatedAt: now
          };
          const nextDb = {
            ...db,
            users: db.users.map((item) => item.id === user.id ? updatedUser : item)
          };
          return loginAudit(nextDb, { user: updatedUser, email, ip, result: "failure", now });
        }

        authenticatedUser = {
          ...user,
          failedLoginCount: 0,
          failedLoginWindowStartedAt: null,
          lockedUntil: null,
          updatedAt: now
        };
        const nextDb = {
          ...db,
          users: db.users.map((item) => item.id === user.id ? authenticatedUser : item)
        };
        return loginAudit(nextDb, { user: authenticatedUser, email, ip, result: "success", now });
      });

      if (!authenticatedUser) {
        throw createHttpError(401, "UNAUTHORIZED", "Invalid email or password");
      }

      return {
        ...publicUser(authenticatedUser),
        sessionVersion: sessionVersionOf(authenticatedUser)
      };
    }
  };
}

const configuredAuthService = createAuthService();

async function login(input, context) {
  return configuredAuthService.login(input, context);
}

async function createUser(input) {
  const name = normalizeString(input?.name);
  const email = normalizeString(input?.email).toLowerCase();
  const password = String(input?.password || "");
  const role = normalizeString(input?.role) || "operator";

  if (!name || !email || !password) {
    throw createHttpError(400, "VALIDATION_ERROR", "name, email and password are required");
  }

  if (!ROLES.has(role)) {
    throw createHttpError(400, "VALIDATION_ERROR", "role is not supported");
  }

  let createdUser;
  await updateDatabase(async (db) => {
    if (db.users.some((user) => normalizeString(user.email).toLowerCase() === email)) {
      throw createHttpError(409, "CONFLICT", "email is already registered");
    }

    const now = new Date().toISOString();
    createdUser = {
      id: createId("user"),
      name,
      email,
      passwordHash: await bcrypt.hash(password, 10),
      role,
      status: "active",
      sessionVersion: 1,
      createdAt: now,
      updatedAt: now
    };

    return appendAuditLog({
      ...db,
      users: [createdUser, ...db.users]
    }, {
      actorId: normalizeString(input?.createdBy) || createdUser.id,
      action: "user.created",
      entityType: "user",
      entityId: createdUser.id,
      metadata: {
        email: createdUser.email,
        role: createdUser.role
      },
      createdAt: now
    });
  });

  return publicUser(createdUser);
}

async function updateUserStatus(userId, status, actorId) {
  if (!new Set(["active", "disabled"]).has(status)) {
    throw createHttpError(400, "VALIDATION_ERROR", "status must be active or disabled");
  }

  let updatedUser;
  await updateDatabase((db) => {
    const now = new Date().toISOString();
    const users = db.users.map((user) => {
      if (user.id !== userId) return user;
      updatedUser = {
        ...user,
        status,
        sessionVersion: status === "disabled" ? nextSessionVersion(user) : sessionVersionOf(user),
        updatedAt: now
      };
      return updatedUser;
    });

    if (!updatedUser) {
      throw createHttpError(404, "NOT_FOUND", `User not found: ${userId}`);
    }

    return appendAuditLog({
      ...db,
      users
    }, {
      actorId,
      action: "user.status_updated",
      entityType: "user",
      entityId: updatedUser.id,
      metadata: { status },
      createdAt: now
    });
  });

  if (status === "disabled") await invalidateUserSessions(updatedUser.id);
  return publicUser(updatedUser);
}

async function resetDefaultAdminPassword() {
  const email = normalizeString(process.env.DEFAULT_ADMIN_EMAIL || "admin@example.com").toLowerCase();
  const password = String(process.env.DEFAULT_ADMIN_PASSWORD || "");

  if (!password) {
    throw createHttpError(400, "VALIDATION_ERROR", "DEFAULT_ADMIN_PASSWORD is required");
  }

  let updatedUser;
  await updateDatabase(async (db) => {
    const now = new Date().toISOString();
    const users = await Promise.all(db.users.map(async (user) => {
      if (normalizeString(user.email).toLowerCase() !== email) return user;

      updatedUser = {
        ...user,
        passwordHash: await bcrypt.hash(password, 10),
        sessionVersion: nextSessionVersion(user),
        updatedAt: now
      };
      return updatedUser;
    }));

    if (!updatedUser) {
      throw createHttpError(404, "NOT_FOUND", `Default admin user not found: ${email}`);
    }

    return appendAuditLog({
      ...db,
      users
    }, {
      actorId: updatedUser.id,
      action: "user.password_reset",
      entityType: "user",
      entityId: updatedUser.id,
      metadata: {
        email: updatedUser.email
      },
      createdAt: now
    });
  });

  await invalidateUserSessions(updatedUser.id);

  return publicUser(updatedUser);
}

module.exports = {
  createAuthService,
  createUser,
  ensureDefaultUser,
  findUserById,
  listUsers,
  login,
  nextSessionVersion,
  publicUser,
  resetDefaultAdminPassword,
  updateUserStatus
};
