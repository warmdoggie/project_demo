const { updateDatabase } = require("../repositories/storageRepository");
const { appendAuditLog } = require("../services/auditService");
const { createHttpError } = require("../utils/errors");

const FORBIDDEN_FIELDS = new Set([
  "ownerUserId",
  "createdBy",
  "actorId",
  "reviewerId",
  "deletedBy"
]);
const MUTATION_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

async function rejectWorkspaceIdentityOverride(req, _res, next) {
  if (!MUTATION_METHODS.has(req.method)) return next();
  const fields = Object.keys(req.body || {})
    .filter((field) => FORBIDDEN_FIELDS.has(field))
    .sort();
  if (!fields.length) return next();

  await updateDatabase((db) => appendAuditLog(db, {
    actorId: req.currentUser.id,
    action: "workspace.identity_override_rejected",
    entityType: "request",
    entityId: req.path,
    metadata: { fields, method: req.method },
    createdAt: new Date().toISOString()
  }));
  return next(createHttpError(
    400,
    "WORKSPACE_IDENTITY_OVERRIDE_FORBIDDEN",
    "Workspace identity is assigned by the server"
  ));
}

module.exports = rejectWorkspaceIdentityOverride;
