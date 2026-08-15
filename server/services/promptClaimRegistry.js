const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");

function clean(value) {
  return typeof value === "string" ? value.trim() : "";
}

function fail(message, details) {
  throw createHttpError(400, "VALIDATION_ERROR", message, details);
}

function createClaimRegistry(values = []) {
  return [...new Set(values.map(clean).filter(Boolean))].map((value) => ({
    claimId: createId("claim"), value, status: "pending", source: "user_submitted", copyCandidates: []
  }));
}

function reviewClaims(registry = [], input = {}) {
  const verified = new Set(input.verifiedClaimIds || []);
  const copies = input.approvedCopies || [];
  return registry.map((claim) => {
    const selected = copies.filter((copy) => copy.claimId === claim.claimId);
    if (selected.length && !verified.has(claim.claimId)) fail("Approved copy requires a verified claim", { claimId: claim.claimId });
    if (selected.some((copy) => !clean(copy.copyId) || !clean(copy.text) || /[^\x00-\x7F]/.test(copy.text))) {
      fail("Approved copy requires an id and English-only text", { claimId: claim.claimId });
    }
    if (!verified.has(claim.claimId)) return { ...claim, status: "pending", copyCandidates: [] };
    const copyCandidates = selected.map((copy) => ({ copyId: clean(copy.copyId), text: clean(copy.text), status: "approved" }));
    return { ...claim, status: copyCandidates.length ? "approved" : "verified", source: "user_verified", copyCandidates };
  });
}

function approvedCopyMap(registry = []) {
  return Object.fromEntries(registry.flatMap((claim) => claim.copyCandidates || [])
    .filter((copy) => copy.status === "approved").map((copy) => [copy.copyId, copy.text]));
}

function approvedCopyMeaningMap(registry = []) {
  return Object.fromEntries(registry.flatMap((claim) => (claim.copyCandidates || [])
    .filter((copy) => copy.status === "approved")
    .map((copy) => [copy.copyId, `审核释义：${claim.value}`])));
}

module.exports = { approvedCopyMap, approvedCopyMeaningMap, createClaimRegistry, reviewClaims };
