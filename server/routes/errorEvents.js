const express = require("express");
const { requireRoleAlways } = require("../middleware/auth");
const errorEventService = require("../services/errorEventService");
const { subscribeErrorEvents } = require("../services/errorEventStream");
const { createHttpError } = require("../utils/errors");
const { sendSuccess } = require("../utils/response");

const router = express.Router();

function optionalText(value, limit) {
  const text = typeof value === "string" ? value.trim() : "";
  return text ? text.slice(0, limit) : undefined;
}

router.post("/client", requireRoleAlways(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    const message = optionalText(req.body?.message, 1000);
    if (!message) throw createHttpError(400, "VALIDATION_ERROR", "Browser error message is required");
    const event = await errorEventService.recordErrorEvent({
      source: "browser",
      severity: "error",
      actorId: req.currentUser?.id,
      message,
      stack: optionalText(req.body?.stack, 4000),
      errorCode: optionalText(req.body?.errorCode, 100) || "BROWSER_ERROR",
      taskId: optionalText(req.body?.taskId, 300),
      jobId: optionalText(req.body?.jobId, 300),
      slotId: optionalText(req.body?.slotId, 300),
      upstreamTaskId: optionalText(req.body?.upstreamTaskId, 300),
      metadata: {
        sourceUrl: optionalText(req.body?.sourceUrl, 1000),
        line: Number(req.body?.line) || undefined,
        column: Number(req.body?.column) || undefined,
        userAgent: optionalText(req.headers["user-agent"], 500),
        context: req.body?.metadata
      }
    });
    sendSuccess(res, { errorEventId: event.id }, 201);
  } catch (error) {
    next(error);
  }
});

router.get("/stream", requireRoleAlways(["admin"]), (req, res) => {
  const configuredLifetime = Number(process.env.ERROR_EVENT_STREAM_MAX_MS);
  const lifetimeMs = Number.isInteger(configuredLifetime) && configuredLifetime > 0
    ? Math.min(configuredLifetime, 300000)
    : 60000;
  res.status(200);
  res.set({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no"
  });
  res.flushHeaders();
  let closed = false;
  let unsubscribe = () => {};
  let heartbeat;
  let expiry;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    clearTimeout(expiry);
    unsubscribe();
  };
  const write = (frame) => {
    if (closed) return;
    if (!res.write(frame)) {
      cleanup();
      res.end();
    }
  };
  unsubscribe = subscribeErrorEvents((event) => {
    write(`id: ${event.id}\nevent: error-event\ndata: ${JSON.stringify(event)}\n\n`);
  });
  heartbeat = setInterval(() => write(": heartbeat\n\n"), 15000);
  expiry = setTimeout(() => {
    cleanup();
    res.end();
  }, lifetimeMs);
  req.on("close", cleanup);
  write("event: ready\ndata: {}\n\n");
});

router.get("/", requireRoleAlways(["admin"]), async (req, res, next) => {
  try {
    const errorEvents = await errorEventService.listErrorEvents(req.query);
    sendSuccess(res, { errorEvents });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
