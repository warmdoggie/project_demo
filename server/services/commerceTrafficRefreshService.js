const { normalizeTrafficImport } = require("./commerceTrafficImportService");

function requiredText(value, field) {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) {
    const error = new Error(`${field} is required`);
    error.code = "VALIDATION_ERROR";
    error.status = 400;
    throw error;
  }
  return normalized;
}

function validation(message) {
  const error = new Error(message);
  error.code = "VALIDATION_ERROR";
  error.status = 400;
  return error;
}

function normalizePlatformSpus(value) {
  if (!Array.isArray(value)) throw validation("platformSpus must be an array");
  const output = [...new Set(value.map((item) => String(item || "").trim()).filter(Boolean))];
  if (!output.length) throw validation("platformSpus must contain at least one value");
  if (output.length > 20) throw validation("platformSpus may contain at most 20 values");
  if (output.some((item) => item.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(item))) {
    throw validation("platformSpus contains an invalid value");
  }
  return output;
}

function normalizeDateRange(from, to) {
  if (!from && !to) return { requestedFrom: null, requestedTo: null };
  const valid = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))
    && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
  if (!valid(from) || !valid(to) || String(from) > String(to)) {
    throw validation("requestedFrom and requestedTo must be a valid ascending date range");
  }
  return { requestedFrom: String(from), requestedTo: String(to) };
}

function createCommerceTrafficRefreshService({ repository, leaseMilliseconds = 300000 }) {
  if (!repository || typeof repository.createTrafficRefreshRequest !== "function") {
    throw new TypeError("A traffic refresh repository is required");
  }
  if (typeof repository.importTrafficBatchForRefresh !== "function") {
    throw new TypeError("An atomic traffic refresh import repository is required");
  }
  return {
    request({ requestedBy, platformSpus, requestedFrom, requestedTo }) {
      return repository.createTrafficRefreshRequest({
        requestedBy,
        platformSpus: normalizePlatformSpus(platformSpus),
        ...normalizeDateRange(requestedFrom, requestedTo)
      });
    },
    latest() {
      return repository.latestTrafficRefreshRequest();
    },
    get({ requestId }) {
      return repository.getTrafficRefreshRequest(requestId);
    },
    claim({ collectorId, claimedBy }) {
      return repository.claimTrafficRefreshRequest({
        collectorId: requiredText(collectorId, "collectorId"),
        claimedBy,
        leaseMilliseconds
      });
    },
    async importClaimed({ requestId, collectorId, actorId, batch }) {
      const normalizedCollectorId = requiredText(collectorId, "collectorId");
      return repository.importTrafficBatchForRefresh({
        requestId,
        collectorId: normalizedCollectorId,
        claimedBy: actorId,
        input: { ...normalizeTrafficImport(batch), actorId }
      });
    },
    fail({ requestId, collectorId, actorId, errorCode }) {
      return repository.failTrafficRefreshRequest({
        requestId,
        collectorId: requiredText(collectorId, "collectorId"),
        claimedBy: actorId,
        errorCode: requiredText(errorCode, "errorCode")
      });
    },
    renew({ requestId, collectorId, actorId }) {
      return repository.renewTrafficRefreshRequestClaim({
        requestId,
        collectorId: requiredText(collectorId, "collectorId"),
        claimedBy: actorId,
        leaseMilliseconds
      });
    }
  };
}

module.exports = { createCommerceTrafficRefreshService };
