const { createHttpError } = require("../utils/errors");

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeActor(user) {
  const id = text(user?.id);
  const role = text(user?.role);
  if (!id) throw createHttpError(401, "UNAUTHORIZED", "Login is required");
  return { id, role };
}

function canReadOwner(user, ownerUserId) {
  const actor = normalizeActor(user);
  return actor.role === "admin" || Boolean(typeof ownerUserId === "string" && ownerUserId && ownerUserId === actor.id);
}

function canWriteOwner(user, ownerUserId) {
  const actor = normalizeActor(user);
  return Boolean(typeof ownerUserId === "string" && ownerUserId && ownerUserId === actor.id);
}

function requireOwnerRead(actor, ownerUserId) {
  if (!canReadOwner(actor, ownerUserId)) {
    throw createHttpError(404, "NOT_FOUND", "Resource was not found");
  }
}

function requireOwnerWrite(actor, ownerUserId) {
  if (canWriteOwner(actor, ownerUserId)) return;
  if (normalizeActor(actor).role === "admin" && canReadOwner(actor, ownerUserId)) {
    throw createHttpError(
      403,
      "READ_ONLY_ADMIN_ACCESS",
      "Administrator access to another workspace is read-only"
    );
  }
  throw createHttpError(404, "NOT_FOUND", "Resource was not found");
}

function ownershipInconsistent(actor, safeAdminMessage) {
  if (normalizeActor(actor).role === "admin") {
    throw createHttpError(409, "OWNERSHIP_INCONSISTENT", text(safeAdminMessage) || "Workspace ownership is inconsistent");
  }
  throw createHttpError(404, "NOT_FOUND", "Resource was not found");
}

function findTaskForAccess(db, taskId, actor, mode = "read") {
  const task = (db?.tasks || []).find((item) => item.id === text(taskId));
  if (!task) throw createHttpError(404, "NOT_FOUND", "Task was not found");
  if (mode === "write") requireOwnerWrite(actor, task.ownerUserId);
  else requireOwnerRead(actor, task.ownerUserId);
  return task;
}

function findReferenceForAccess(db, referenceId, actor, mode = "read") {
  const asset = (db?.referenceAssets || []).find((item) => item.id === text(referenceId));
  if (!asset) throw createHttpError(404, "NOT_FOUND", "Reference asset was not found");
  if (mode === "write") requireOwnerWrite(actor, asset.ownerUserId);
  else requireOwnerRead(actor, asset.ownerUserId);
  return asset;
}

function filterTasksForRead(tasks, actor) {
  return (tasks || []).filter((task) => canReadOwner(actor, task.ownerUserId));
}

function filterReferencesForRead(referenceAssets, actor) {
  return (referenceAssets || []).filter((asset) => canReadOwner(actor, asset.ownerUserId));
}

function ownerSummary(db, ownerUserId, actorInput) {
  const actor = normalizeActor(actorInput);
  if (actor.role !== "admin") return undefined;
  const normalizedOwnerId = text(ownerUserId);
  if (!normalizedOwnerId) return { id: null, name: "Legacy unowned", email: "" };
  const user = (db?.users || []).find((candidate) => candidate.id === normalizedOwnerId);
  return user
    ? { id: user.id, name: text(user.name), email: text(user.email) }
    : { id: normalizedOwnerId, name: "Unknown owner", email: "" };
}

module.exports = {
  canReadOwner,
  canWriteOwner,
  filterReferencesForRead,
  filterTasksForRead,
  findReferenceForAccess,
  findTaskForAccess,
  normalizeActor,
  ownerSummary,
  ownershipInconsistent,
  requireOwnerRead,
  requireOwnerWrite
};
