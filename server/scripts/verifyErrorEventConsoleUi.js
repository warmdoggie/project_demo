const assert = require("node:assert/strict");
const { mountErrorEventConsole } = require("../../errorEventConsoleUi");

class FakeElement {
  constructor(selectors = {}) {
    this.selectors = selectors;
    this.listeners = {};
    this.attributes = {};
    this.children = [];
    this.dataset = {};
    this.hidden = false;
    this.value = "";
    this.textContent = "";
    this.scrollTop = 0;
    this.scrollHeight = 100;
  }
  querySelector(selector) { return this.selectors[selector]; }
  addEventListener(type, listener) { this.listeners[type] = listener; }
  dispatch(type) { this.listeners[type]?.({ target: this }); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
}

class FakeEventSource {
  static instances = [];
  constructor(url, options) {
    this.url = url;
    this.options = options;
    this.listeners = {};
    this.closed = false;
    FakeEventSource.instances.push(this);
  }
  addEventListener(type, listener) { this.listeners[type] = listener; }
  emit(type, data) { this.listeners[type]?.(data === undefined ? {} : { data: JSON.stringify(data) }); }
  close() { this.closed = true; }
}

async function main() {
  const close = new FakeElement();
  const source = new FakeElement();
  const search = new FakeElement();
  const pause = new FakeElement();
  const list = new FakeElement();
  const status = new FakeElement();
  const count = new FakeElement();
  const root = new FakeElement({
    "[data-error-console-close]": close,
    "[data-error-console-source]": source,
    "[data-error-console-search]": search,
    "[data-error-console-pause]": pause,
    "[data-error-console-list]": list,
    "[data-error-console-status]": status,
    "[data-error-console-count]": count
  });
  const toggle = new FakeElement();
  const document = { createElement: () => new FakeElement() };
  const requestedPaths = [];
  const controller = mountErrorEventConsole({
    root,
    toggle,
    document,
    EventSource: FakeEventSource,
    streamUrl: "https://frame.test/api/error-events/stream",
    apiRequest: async (path) => {
      requestedPaths.push(path);
      return {
        errorEvents: [
          { id: "error_api", source: "api", errorCode: "INVALID", message: "bad request", createdAt: "2026-08-25T09:00:00.000Z" },
          { id: "error_browser", source: "browser", errorCode: "RENDER", message: "render failed", createdAt: "2026-08-25T09:01:00.000Z" }
        ]
      };
    }
  });

  controller.setUser({ id: "admin_1", role: "admin" });
  await controller.open();
  const stream = FakeEventSource.instances[0];
  stream.emit("open");
  assert.deepEqual(requestedPaths, ["/api/error-events?limit=200"]);
  assert.equal(stream.url, "https://frame.test/api/error-events/stream");
  assert.equal(stream.options.withCredentials, true);
  assert.equal(root.hidden, false);
  assert.equal(toggle.hidden, false);
  assert.equal(list.children.length, 2);
  assert.equal(status.textContent, "实时连接正常");

  source.value = "browser";
  source.dispatch("change");
  assert.equal(list.children.length, 1, "source controls filter rendered cards");
  source.value = "all";
  source.dispatch("change");
  stream.emit("error-event", {
    id: "error_live",
    source: "generation",
    errorCode: "TIMEOUT",
    message: "provider timed out",
    createdAt: "2026-08-25T09:02:00.000Z"
  });
  assert.equal(count.textContent, "3 / 3", "live events update the visible counter");
  assert.equal(list.children[0].dataset.source, "generation");

  pause.dispatch("click");
  assert.equal(pause.getAttribute("aria-pressed"), "true");
  close.dispatch("click");
  assert.equal(root.hidden, true);
  assert.equal(stream.closed, true);

  console.log(JSON.stringify({ ok: true, cases: 15 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
