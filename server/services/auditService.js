const { readDatabase } = require("../repositories/storageRepository");
const { createId } = require("../utils/ids");

function normalizeString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeLimit(value) {
  const limit = Number(value) || 50;
  return Math.min(Math.max(limit, 1), 200);
}

function createAuditLog(input = {}) {
  return {
    id: createId("audit"),
    actorId: normalizeString(input.actorId) || "system",
    action: normalizeString(input.action),
    entityType: normalizeString(input.entityType),
    entityId: normalizeString(input.entityId),
    metadata: input.metadata && typeof input.metadata === "object" ? input.metadata : {},
    createdAt: input.createdAt || new Date().toISOString()
  };
}

function appendAuditLog(db, input) {
  const auditLog = createAuditLog(input);

  return {
    ...db,
    auditLogs: [auditLog, ...(Array.isArray(db.auditLogs) ? db.auditLogs : [])]
  };
}

async function listAuditLogs(filters = {}) {
  const db = await readDatabase();
  const actorId = normalizeString(filters.actorId);
  const action = normalizeString(filters.action);
  const entityType = normalizeString(filters.entityType);
  const entityId = normalizeString(filters.entityId);
  const limit = normalizeLimit(filters.limit);

  return db.auditLogs
    .filter((item) => !actorId || item.actorId === actorId)
    .filter((item) => !action || item.action === action)
    .filter((item) => !entityType || item.entityType === entityType)
    .filter((item) => !entityId || item.entityId === entityId)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .slice(0, limit);
}

module.exports = {
  appendAuditLog,
  createAuditLog,
  listAuditLogs
};
