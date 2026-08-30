const assert = require("node:assert/strict");
const { createErrorEventConsoleController } = require("../../errorEventConsole");

async function main() {
  const renders = [];
  let streamHandlers;
  let disconnected = false;
  let loads = 0;
  const controller = createErrorEventConsoleController({
    loadEvents: async () => {
      loads += 1;
      return [
        { id: "error_api", source: "api", errorCode: "VALIDATION_ERROR", message: "request invalid", createdAt: "2026-08-25T09:00:00.000Z" },
        { id: "error_browser", source: "browser", errorCode: "BROWSER_ERROR", message: "render failed", createdAt: "2026-08-25T09:01:00.000Z" }
      ];
    },
    connect(handlers) {
      streamHandlers = handlers;
      handlers.onOpen();
      return () => { disconnected = true; };
    },
    render: (state) => renders.push(state)
  });

  controller.setUser({ id: "designer_1", role: "designer" });
  await controller.open();
  assert.equal(loads, 0, "non-administrators cannot activate the diagnostic console");
  assert.equal(renders.at(-1).available, false);

  controller.setUser({ id: "admin_1", role: "admin" });
  await controller.open();
  assert.equal(loads, 1, "opening the administrator console loads recent errors once");
  assert.equal(renders.at(-1).connected, true);
  assert.equal(renders.at(-1).visibleEvents.length, 2);
  assert.equal(renders.at(-1).visibleEvents[0].id, "error_browser", "newest errors render first");

  streamHandlers.onEvent({
    id: "error_generation",
    source: "generation",
    errorCode: "GENERATION_FAILED",
    message: "provider timed out",
    taskId: "task_live_1",
    createdAt: "2026-08-25T09:02:00.000Z"
  });
  assert.equal(renders.at(-1).total, 3, "live errors join the loaded history");
  streamHandlers.onEvent({ id: "error_generation", source: "generation", message: "duplicate" });
  assert.equal(renders.at(-1).total, 3, "reconnected streams do not duplicate an existing event");

  controller.setSource("browser");
  assert.deepEqual(renders.at(-1).visibleEvents.map((event) => event.id), ["error_browser"]);
  controller.setSource("all");
  controller.setQuery("task_live_1");
  assert.deepEqual(renders.at(-1).visibleEvents.map((event) => event.id), ["error_generation"],
    "search includes correlation identifiers as well as messages");

  controller.setPaused(true);
  assert.equal(renders.at(-1).autoScroll, false, "pause keeps receiving events without forcing scroll position");
  controller.close();
  assert.equal(disconnected, true, "closing the console releases the live connection");

  let finishSlowLoad;
  let slowHandlers;
  let slowDisconnects = 0;
  let slowState;
  const slowController = createErrorEventConsoleController({
    loadEvents: () => new Promise((resolve) => { finishSlowLoad = resolve; }),
    connect(handlers) {
      slowHandlers = handlers;
      return () => { slowDisconnects += 1; };
    },
    render: (state) => { slowState = state; }
  });
  slowController.setUser({ id: "admin_1", role: "admin" });
  const slowOpen = slowController.open();
  assert.ok(slowHandlers, "the live stream connects before history loading so errors cannot fall into a startup gap");
  slowHandlers.onEvent({
    id: "error_during_history",
    source: "api",
    message: "arrived during history load",
    createdAt: "2026-08-25T09:03:00.000Z"
  });
  finishSlowLoad([{ id: "error_history", source: "browser", message: "loaded history", createdAt: "2026-08-25T09:02:00.000Z" }]);
  await slowOpen;
  assert.deepEqual(slowState.visibleEvents.map((event) => event.id), ["error_during_history", "error_history"],
    "events received during history loading are merged with the snapshot");

  let finishClosingLoad;
  const closingController = createErrorEventConsoleController({
    loadEvents: () => new Promise((resolve) => { finishClosingLoad = resolve; }),
    connect: () => () => { slowDisconnects += 1; },
    render: () => {}
  });
  closingController.setUser({ id: "admin_1", role: "admin" });
  const closingOpen = closingController.open();
  closingController.close();
  finishClosingLoad([]);
  await closingOpen;
  assert.equal(slowDisconnects, 1, "closing during history loading releases the already-open live connection");

  let reconnectLoad = 0;
  let reconnectHandlers;
  let reconnectState;
  const reconnectController = createErrorEventConsoleController({
    loadEvents: async () => reconnectLoad++ === 0
      ? [{ id: "error_before_disconnect", source: "api", message: "before", createdAt: "2026-08-25T09:00:00.000Z" }]
      : [{ id: "error_during_disconnect", source: "api", message: "during", createdAt: "2026-08-25T09:01:00.000Z" }],
    connect(handlers) {
      reconnectHandlers = handlers;
      return () => {};
    },
    render: (state) => { reconnectState = state; }
  });
  reconnectController.setUser({ id: "admin_1", role: "admin" });
  await reconnectController.open();
  reconnectHandlers.onOpen();
  reconnectHandlers.onError();
  reconnectHandlers.onOpen();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(reconnectState.visibleEvents.map((event) => event.id), ["error_during_disconnect", "error_before_disconnect"],
    "reconnecting reloads and merges errors persisted while the stream was offline");

  console.log(JSON.stringify({ ok: true, cases: 17 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
