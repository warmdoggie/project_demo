const bcrypt = require("bcryptjs");
const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");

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

  return publicUser(user);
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

module.exports = {
  createUser,
  ensureDefaultUser,
  login,
  publicUser
};
