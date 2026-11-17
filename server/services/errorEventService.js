const crypto = require("crypto");
const {
  appendErrorEventRecord,
  listErrorEventRecords
} = require("../repositories/storageRepository");
const { createId } = require("../utils/ids");
const {
  hashRawResponse,
  responseKeys,
  sanitizeResponsePreview,
  sanitizeStructuredPreview
} = require("./promptModelDiagnostics");
const { publishErrorEvent } = require("./errorEventStream");

const DEFAULT_RETENTION_DAYS = 90;
const DEFAULT_MAX_EVENTS = 20000;

function text(value, limit = 300) {
  return sanitizeResponsePreview(value ?? "", limit).trim();
}

function markdownText(value, limit = 300) {
  return text(value, limit)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/([\\`*_[\]{}()#+.!|\-])/g, "\\$1");
}

function markdownInlineCode(value, limit = 300) {
  return text(value, limit)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/`/g, "&#96;");
}

function positiveInteger(value, fallback, maximum = Number.MAX_SAFE_INTEGER) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? Math.min(number, maximum) : fallback;
}

function eventTime(value) {
  const time = Date.parse(String(value || ""));
  return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY;
}

function diagnosticResponse(input, error) {
  if (input.rawResponse !== undefined) {
    return {
      responsePreview: sanitizeStructuredPreview(input.rawResponse, 4000),
      responseHash: hashRawResponse(input.rawResponse),
      responseKeys: responseKeys(input.rawResponse)
    };
  }
  const responsePreview = text(error?.providerResponsePreview || input.responsePreview, 4000);
  const responseHash = text(error?.providerResponseHash || input.responseHash, 64);
  const keys = error?.providerResponseKeys || input.responseKeys;
  return {
    ...(responsePreview ? { responsePreview } : {}),
    ...(/^[a-f0-9]{64}$/.test(responseHash) ? { responseHash } : {}),
    ...(Array.isArray(keys) ? { responseKeys: keys.map((key) => text(key, 100)).filter(Boolean).slice(0, 100) } : {})
  };
}

function createErrorEvent(input = {}, options = {}) {
  const error = input.error || {};
  const now = new Date(options.now || Date.now()).toISOString();
  const message = text(error.message || input.message || "Unexpected application error", 1000);
  const errorCode = text(error.code || input.errorCode || "UNEXPECTED_ERROR", 100);
  const source = text(input.source || "server", 100);
  const stackPreview = text(error.stack || input.stack, 4000);
  const fingerprint = crypto.createHash("sha256")
    .update(JSON.stringify({ source, errorCode, message, stack: stackPreview.split("\n").slice(0, 4) }))
    .digest("hex");
  const retentionDays = positiveInteger(
    options.retentionDays ?? process.env.ERROR_EVENT_RETENTION_DAYS,
    DEFAULT_RETENTION_DAYS,
    3650
  );
  const requestMethod = text(input.request?.method, 20);
  const requestPath = text(input.request?.path, 1000);

  return {
    id: createId("error"),
    source,
    severity: text(input.severity || "error", 20),
    environment: text(input.environment || process.env.NODE_ENV || "development", 50),
    actorId: text(input.actorId || "system", 200),
    errorCode,
    message,
    fingerprint,
    ...(stackPreview ? { stackPreview } : {}),
    ...diagnosticResponse(input, error),
    ...(text(error.failureCategory || input.failureCategory, 100) ? { failureCategory: text(error.failureCategory || input.failureCategory, 100) } : {}),
    ...(/^[A-Z0-9_]{1,64}$/.test(error.transportCode || "") ? { transportCode: error.transportCode } : {}),
    ...(error.requestStage === "suite_design_review" ? { requestStage: error.requestStage } : {}),
    ...(Number(error.statusCode || input.statusCode) ? { statusCode: Number(error.statusCode || input.statusCode) } : {}),
    ...(text(error.provider || input.provider, 100) ? { provider: text(error.provider || input.provider, 100) } : {}),
    ...(text(error.model || input.model, 200) ? { model: text(error.model || input.model, 200) } : {}),
    ...(text(error.providerStatus || input.providerStatus, 100) ? { providerStatus: text(error.providerStatus || input.providerStatus, 100) } : {}),
    ...(text(error.upstreamTaskId || input.upstreamTaskId, 300) ? { upstreamTaskId: text(error.upstreamTaskId || input.upstreamTaskId, 300) } : {}),
    ...(text(input.taskId, 300) ? { taskId: text(input.taskId, 300) } : {}),
    ...(text(input.jobId, 300) ? { jobId: text(input.jobId, 300) } : {}),
    ...(text(input.slotId, 300) ? { slotId: text(input.slotId, 300) } : {}),
    ...(requestMethod || requestPath ? { request: { ...(requestMethod ? { method: requestMethod } : {}), ...(requestPath ? { path: requestPath } : {}) } } : {}),
    ...(input.metadata !== undefined ? { metadataPreview: sanitizeStructuredPreview(input.metadata, 2000) } : {}),
    createdAt: now,
    expiresAt: new Date(Date.parse(now) + retentionDays * 24 * 60 * 60 * 1000).toISOString()
  };
}

function appendErrorEvent(db, input, options = {}) {
  const event = createErrorEvent(input, options);
  const retentionDays = positiveInteger(
    options.retentionDays ?? process.env.ERROR_EVENT_RETENTION_DAYS,
    DEFAULT_RETENTION_DAYS,
    3650
  );
  const cutoff = Date.parse(event.createdAt) - retentionDays * 24 * 60 * 60 * 1000;
  const maxEvents = positiveInteger(options.maxEvents ?? process.env.ERROR_EVENT_MAX_RECORDS, DEFAULT_MAX_EVENTS, 1000000);
  const retained = (Array.isArray(db.errorEvents) ? db.errorEvents : [])
    .filter((candidate) => eventTime(candidate.createdAt) >= cutoff)
    .sort((left, right) => eventTime(right.createdAt) - eventTime(left.createdAt));
  return { ...db, errorEvents: [event, ...retained].slice(0, maxEvents) };
}

function queryErrorEventsFromDatabase(db, filters = {}, options = {}) {
  const fields = ["source", "severity", "errorCode", "failureCategory", "provider", "taskId", "jobId", "slotId", "upstreamTaskId", "fingerprint"];
  const limit = positiveInteger(filters.limit, 100, 1000);
  const now = Date.parse(options.now || new Date().toISOString());
  const retentionDays = positiveInteger(
    options.retentionDays ?? process.env.ERROR_EVENT_RETENTION_DAYS,
    DEFAULT_RETENTION_DAYS,
    3650
  );
  return [...(Array.isArray(db.errorEvents) ? db.errorEvents : [])]
    .filter((event) => {
      const expiresAt = eventTime(event.expiresAt);
      return expiresAt !== Number.NEGATIVE_INFINITY
        ? expiresAt > now
        : eventTime(event.createdAt) + retentionDays * 24 * 60 * 60 * 1000 > now;
    })
    .filter((event) => fields.every((field) => !text(filters[field], 300) || event[field] === text(filters[field], 300)))
    .sort((left, right) => eventTime(right.createdAt) - eventTime(left.createdAt))
    .slice(0, limit);
}

async function listErrorEvents(filters = {}) {
  return listErrorEventRecords(filters);
}

async function recordErrorEvent(input, options = {}) {
  const event = createErrorEvent(input, options);
  const maxEvents = positiveInteger(options.maxEvents ?? process.env.ERROR_EVENT_MAX_RECORDS, DEFAULT_MAX_EVENTS, 1000000);
  const persistedEvent = await appendErrorEventRecord(event, { maxEvents });
  publishErrorEvent(persistedEvent);
  return persistedEvent;
}

async function recordErrorEventWithTimeout(input, options = {}) {
  const timeoutMs = positiveInteger(
    options.timeoutMs ?? process.env.ERROR_EVENT_WRITE_TIMEOUT_MS,
    250,
    250
  );
  const record = options.record || ((value) => recordErrorEvent(value, options));
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`Error event persistence exceeded ${timeoutMs}ms`);
      error.code = "ERROR_EVENT_WRITE_TIMEOUT";
      reject(error);
    }, timeoutMs);
  });
  try {
    return await Promise.race([record(input), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function formatErrorReport(events, filters = {}) {
  const generatedAt = new Date(filters.generatedAt || Date.now()).toISOString();
  const filterLines = Object.entries(filters)
    .filter(([key, value]) => key !== "generatedAt" && value !== undefined && value !== "")
    .map(([key, value]) => `- ${markdownText(key, 100)}: \`${markdownInlineCode(value, 500)}\``);
  const sections = events.map((event) => {
    const identities = ["taskId", "jobId", "slotId", "upstreamTaskId", "provider", "model", "failureCategory", "statusCode", "fingerprint"]
      .filter((key) => event[key] !== undefined)
      .map((key) => `- ${key}: \`${markdownInlineCode(event[key], 500)}\``)
      .join("\n");
    const response = event.responsePreview
      ? `\n\nProvider response preview:\n\n\`\`\`json\n${String(event.responsePreview).replace(/```/g, "` ` `")}\n\`\`\``
      : "";
    return `## ${markdownText(event.createdAt, 100)} · ${markdownText(event.source, 100)}\n\n- Event: \`${markdownInlineCode(event.id, 500)}\`\n- Code: \`${markdownInlineCode(event.errorCode, 500)}\`\n- Message: ${markdownText(event.message, 2000)}${identities ? `\n${identities}` : ""}${response}`;
  });
  return `# FRAME Error Report\n\nGenerated: ${generatedAt}\n\n${filterLines.length ? `Filters:\n\n${filterLines.join("\n")}\n\n` : ""}Events: ${events.length}\n\n${sections.join("\n\n") || "No matching error events."}\n`;
}

module.exports = {
  appendErrorEvent,
  createErrorEvent,
  formatErrorReport,
  listErrorEvents,
  queryErrorEventsFromDatabase,
  recordErrorEvent,
  recordErrorEventWithTimeout
};
