const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

class Element {
  constructor() { this.children = []; this.listeners = {}; this.className = ""; this.textContent = ""; this.scrollTop = 0; }
  set innerHTML(value) { this.children = []; }
  append(...children) { this.children.push(...children); }
  setAttribute(name, value) { this[name] = value; }
  addEventListener(name, listener) { (this.listeners[name] ||= []).push(listener); }
  dispatch(name) { (this.listeners[name] || []).forEach((listener) => listener({})); }
  closest() { return null; }
  getClientRects() { return [{}]; }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  querySelectorAll(selector) {
    return this.children.flatMap((child) => [
      ...(child.className.split(" ").includes(selector.slice(1)) ? [child] : []),
      ...child.querySelectorAll(selector)
    ]);
  }
}

async function main() {
  const container = new Element();
  const document = new Element();
  document.hidden = false;
  document.getElementById = () => container;
  document.createElement = () => new Element();
  const window = new Element();
  const timers = [];
  let ids = [1];
  let fail = false;
  let pending = null;
  const payload = () => ({ templates: ids.map((id) => ({ id, region: "唇部", category: "口红", seq: id, url: `/assets/templates/t${id}.webp` })) });
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../../templateDock.js"), "utf8"), {
    window, document, Date, setInterval: (callback, delay) => { timers.push({ callback, delay }); },
    fetch: async () => {
      if (fail) throw new Error("offline");
      if (pending) return pending;
      return { ok: true, json: async () => payload() };
    }
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const dock = window.FrameTemplateDock.mount();
  await settle();
  ids = [1, 2];
  dock.expand();
  await settle();
  const cards = () => container.querySelectorAll(".single-conversation-dock-card");
  assert.equal(cards().length, 2, "opening the shared library must fetch another user's upload");
  dock.syncPicked([1]);
  ids = [1, 2, 3];
  window.dispatch("focus");
  await settle();
  assert.equal(cards().length, 3, "returning to the page must synchronize the shared library");
  assert.ok(cards()[0].className.includes("is-picked"), "sync preserves picked conversation references");
  assert.equal(timers.length, 1);
  assert.ok(timers[0].delay > 0 && timers[0].delay <= 30000);
  ids = [1, 3];
  timers[0].callback();
  await settle();
  assert.equal(cards().length, 2, "visible users see another user's deletion without reopening");
  fail = true;
  timers[0].callback();
  await settle();
  assert.equal(cards().length, 2, "a temporary background failure must preserve the last usable library");
  fail = false;
  let resolveOld;
  pending = new Promise((resolve) => { resolveOld = resolve; });
  const old = dock.refresh();
  dock.syncPicked([1]);
  assert.equal(cards().length, 2, "interacting during a background fetch must not blank the library");
  pending = null;
  ids = [1, 3, 4];
  await dock.refresh();
  resolveOld({ ok: true, json: async () => ({ templates: [] }) });
  await old;
  assert.equal(cards().length, 3, "an older response must not replace a newer shared-library snapshot");
  document.hidden = true;
  ids = [];
  timers[0].callback();
  await settle();
  assert.equal(cards().length, 3, "hidden pages do not poll");
  document.hidden = false;
  document.dispatch("visibilitychange");
  await settle();
  assert.equal(cards().length, 0, "showing the page restores synchronization");
  console.log(JSON.stringify({ ok: true, checks: 10 }));
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
