const { readUserById, updateDatabase } = require("../repositories/storageRepository");
const { DEFAULT_IMAGE_MODEL_ID, assertSelectableImageModel } = require("../config/imageModelCatalog");
const { createHttpError } = require("../utils/errors");
const { normalizeActor } = require("./workspaceAccessService");

function requireAuthenticatedActor(actor) {
  if (!actor || actor.isLocalDemo) {
    throw createHttpError(401, "AUTH_REQUIRED", "Login is required to save image model preferences");
  }
  return normalizeActor(actor);
}

function requiredDefaultModelId(input) {
  const defaultModelId = input?.defaultModelId;
  if (typeof defaultModelId !== "string" || !defaultModelId.trim()) {
    throw createHttpError(400, "VALIDATION_ERROR", "defaultModelId is required");
  }
  return defaultModelId;
}

async function getImageModelPreferences(actor) {
  if (!actor || actor.isLocalDemo) return { defaultModelId: DEFAULT_IMAGE_MODEL_ID };
  const normalizedActor = normalizeActor(actor);
  const storedUser = actor.preferences === undefined ? await readUserById(normalizedActor.id) : actor;
  const selected = storedUser?.preferences?.imageModelId;
  let defaultModelId = DEFAULT_IMAGE_MODEL_ID;
  if (selected) {
    try {
      defaultModelId = assertSelectableImageModel({ model: selected }).id;
    } catch (_error) {
      defaultModelId = DEFAULT_IMAGE_MODEL_ID;
    }
  }
  return {
    defaultModelId
  };
}

async function updateImageModelPreferences(actor, input = {}) {
  const normalizedActor = requireAuthenticatedActor(actor);
  const selected = assertSelectableImageModel({ model: requiredDefaultModelId(input) });
  let updated = false;
  await updateDatabase((db) => ({
    ...db,
    users: db.users.map((user) => {
      if (user.id !== normalizedActor.id) return user;
      updated = true;
      return {
        ...user,
        preferences: { ...(user.preferences || {}), imageModelId: selected.id },
        updatedAt: new Date().toISOString()
      };
    })
  }));
  if (!updated) throw createHttpError(404, "NOT_FOUND", "User was not found");
  return { defaultModelId: selected.id };
}

module.exports = {
  getImageModelPreferences,
  updateImageModelPreferences
};
