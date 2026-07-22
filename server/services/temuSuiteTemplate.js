const { validateSelectedSlots } = require("./temuSlotCatalog");
const { createHttpError } = require("../utils/errors");

const DEFAULT_TEMU_SUITE_TYPES = Object.freeze([
  "hero",
  "core_selling_point",
  "usage_scene",
  "product_detail",
  "comparison",
  "dimensions"
]);

function createSlotInstance(slotType, index) {
  return Object.freeze({
    slotInstanceId: `suite_slot_${String(index + 1).padStart(2, "0")}`,
    slotIndex: index + 1,
    slotType,
    userDirection: ""
  });
}

function createDefaultTemuSuiteSlots() {
  return DEFAULT_TEMU_SUITE_TYPES.map(createSlotInstance);
}

function validateInstances(slots, facts) {
  if (!slots.length || slots.length > 6) {
    throw createHttpError(400, "VALIDATION_ERROR", "Suite must contain 1 to 6 ordered slots");
  }
  const ids = slots.map((slot) => slot.slotInstanceId);
  const indexes = slots.map((slot) => slot.slotIndex);
  if (new Set(ids).size !== ids.length || new Set(indexes).size !== indexes.length) {
    throw createHttpError(400, "VALIDATION_ERROR", "Suite slot instance ids and indexes must be unique");
  }
  for (const slot of slots) validateSelectedSlots([slot.slotType], facts);
  for (const slot of slots) {
    if (slot.userDirection.length > 1000) {
      throw createHttpError(400, "VALIDATION_ERROR", "Suite slot user direction must be at most 1000 characters", { slotInstanceId: slot.slotInstanceId });
    }
  }
  return [...slots].sort((left, right) => left.slotIndex - right.slotIndex);
}

function normalizeTemuSuiteSlots(input = {}, facts = {}) {
  const source = Array.isArray(input.suiteSlots) && input.suiteSlots.length
    ? input.suiteSlots.map((slot, index) => ({
        slotInstanceId: String(slot?.slotInstanceId || `suite_slot_${String(index + 1).padStart(2, "0")}`),
        slotIndex: Number(slot?.slotIndex || index + 1),
        slotType: String(slot?.slotType || "").trim(),
        userDirection: String(slot?.userDirection || "").trim()
      }))
    : (input.selectedSlotIds || []).map(createSlotInstance);
  return validateInstances(source, facts);
}

function replaceTemuSuiteSlot(slots, slotInstanceId, slotType, facts = {}) {
  if (!slots.some((slot) => slot.slotInstanceId === slotInstanceId)) {
    throw createHttpError(404, "NOT_FOUND", "Suite slot instance was not found");
  }
  return validateInstances(slots.map((slot) => (
    slot.slotInstanceId === slotInstanceId ? { ...slot, slotType } : slot
  )), facts);
}

module.exports = {
  DEFAULT_TEMU_SUITE_TYPES,
  createDefaultTemuSuiteSlots,
  normalizeTemuSuiteSlots,
  replaceTemuSuiteSlot
};
