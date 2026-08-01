const bcrypt = require("bcryptjs");
const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const { invalidateUserSessions, sessionVersionOf } = require("./sessionService");

const ROLES = new Set(["admin", "operator", "designer", "reviewer"]);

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
    status: user.status
  };
}

function nextSessionVersion(user) {
  return sessionVersionOf(user) + 1;
}

async function findUserById(userId) {
  const db = await readDatabase();
  return db.users.find((user) => user.id === userId) || null;
}

async function ensureDefaultUser() {
  const db = await readDatabase();

  if (db.users.length) return null;

  const now = new Date().toISOString();
  const password = process.env.DEFAULT_ADMIN_PASSWORD || "admin123";
  const user = {
    id: createId("user"),
    name: process.env.DEFAULT_ADMIN_NAME || "Admin",
    email: normalizeString(process.env.DEFAULT_ADMIN_EMAIL) || "admin@example.com",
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

async function login(input) {
  const email = normalizeString(input?.email).toLowerCase();
  const password = String(input?.password || "");

  if (!email || !password) {
    throw createHttpError(400, "VALIDATION_ERROR", "email and password are required");
  }

  const db = await readDatabase();
  const user = db.users.find((item) => normalizeString(item.email).toLowerCase() === email);

  if (!user || user.status !== "active") {
    throw createHttpError(401, "UNAUTHORIZED", "Invalid email or password");
  }

  const passwordMatches = await bcrypt.compare(password, user.passwordHash || "");

  if (!passwordMatches) {
    throw createHttpError(401, "UNAUTHORIZED", "Invalid email or password");
  }

  return {
    ...publicUser(user),
    sessionVersion: sessionVersionOf(user)
  };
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
  createUser,
  ensureDefaultUser,
  findUserById,
  login,
  nextSessionVersion,
  publicUser,
  resetDefaultAdminPassword,
  updateUserStatus
};
