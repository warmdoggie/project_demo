const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const express = require("express");

process.env.AUTH_REQUIRED = "true";
process.env.STORAGE_DRIVER = "json";
process.env.STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "frame-realtime-errors-"));

const errorEventRoutes = require("../routes/errorEvents");
const { ensureDatabase } = require("../repositories/storageRepository");
const { publishErrorEvent, subscribeErrorEvents } = require("../services/errorEventStream");
const { sendError } = require("../utils/response");

function createApp() {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const role = req.headers["x-test-role"];
    req.currentUser = role ? { id: `${role}-user`, role } : null;
    next();
  });
  app.use("/api/error-events", errorEventRoutes);
  app.use((error, req, res, next) => {
    if (error.status && error.code) return sendError(res, error.status, error.code, error.message);
    next(error);
  });
  return app;
}

async function readSseEvent(response, eventName) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) throw new Error(`SSE stream closed before ${eventName}`);
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split("\n\n");
      buffer = frames.pop();
      for (const frame of frames) {
        const event = frame.match(/^event: (.+)$/m)?.[1];
        const data = frame.match(/^data: (.+)$/m)?.[1];
        if (event === eventName && data) return JSON.parse(data);
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

async function main() {
  await ensureDatabase();
  const server = await new Promise((resolve) => {
    const listening = createApp().listen(0, "127.0.0.1", () => resolve(listening));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const abortController = new AbortController();
  try {
    const forbidden = await fetch(`${baseUrl}/api/error-events/stream`, {
      headers: { "x-test-role": "designer" }
    });
    assert.equal(forbidden.status, 403, "only administrators may subscribe to live error events");

    const stream = await fetch(`${baseUrl}/api/error-events/stream`, {
      headers: { "x-test-role": "admin" },
      signal: abortController.signal
    });
    assert.equal(stream.status, 200, "administrators can open the live error-event stream");
    assert.match(stream.headers.get("content-type") || "", /^text\/event-stream/);

    const nextEvent = readSseEvent(stream, "error-event");
    const submitted = await fetch(`${baseUrl}/api/error-events/client`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-test-role": "operator" },
      body: JSON.stringify({ message: "live browser render failed", taskId: "task_live_1" })
    });
    assert.equal(submitted.status, 201);
    const event = await Promise.race([
      nextEvent,
      new Promise((_, reject) => setTimeout(() => reject(new Error("live event timed out")), 1000))
    ]);
    assert.equal(event.source, "browser");
    assert.equal(event.taskId, "task_live_1");
    assert.equal(event.message, "live browser render failed");
    assert.ok(event.id, "live events retain their persisted correlation ID");

    const unsubscribeBrokenListener = subscribeErrorEvents(() => { throw new Error("closed response"); });
    assert.doesNotThrow(() => publishErrorEvent({ id: "error_listener_failure" }),
      "a disconnected SSE listener cannot break durable error persistence");
    unsubscribeBrokenListener();

    process.env.ERROR_EVENT_STREAM_MAX_MS = "30";
    const expiringStream = await fetch(`${baseUrl}/api/error-events/stream`, {
      headers: { "x-test-role": "admin" }
    });
    const expiringReader = expiringStream.body.getReader();
    const expired = await Promise.race([
      (async () => {
        while (true) {
          const { done } = await expiringReader.read();
          if (done) return true;
        }
      })(),
      new Promise((resolve) => setTimeout(() => resolve(false), 500))
    ]);
    delete process.env.ERROR_EVENT_STREAM_MAX_MS;
    assert.equal(expired, true, "live streams expire so reconnects must periodically reauthorize the administrator");

    console.log(JSON.stringify({ ok: true, cases: 10 }, null, 2));
  } finally {
    abortController.abort();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(process.env.STORAGE_DIR, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
