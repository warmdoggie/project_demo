const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { renderThumbnailPreviews, replaceInputFiles } = require("../../fileUploadUi");

function createElement(tagName) {
  const listeners = new Map();
  return {
    tagName: tagName.toUpperCase(),
    children: [],
    className: "",
    textContent: "",
    append(...children) { this.children.push(...children); },
    addEventListener(type, listener) { listeners.set(type, listener); },
    click() {
      const event = {
        defaultPrevented: false,
        propagationStopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.propagationStopped = true; }
      };
      listeners.get("click")?.(event);
      return event;
    },
    replaceChildren(...children) { this.children = children; },
    setAttribute(name, value) { this[name] = value; }
  };
}

const target = createElement("div");
const removed = [];
renderThumbnailPreviews({
  document: { createElement },
  target,
  items: [{ url: "blob:first" }, { url: "blob:second" }],
  altPrefix: "已选择产品图",
  onRemove: (index) => removed.push(index)
});

assert.equal(target.children.length, 2, "renders one tile per selected image");
assert.ok(target.children.every((item) => item.className === "file-upload-preview-item"));
assert.deepEqual(target.children.map((item) => item.children.map((child) => child.tagName)), [
  ["IMG", "BUTTON"],
  ["IMG", "BUTTON"]
]);
assert.equal(target.children[0].children[0].alt, "已选择产品图 1");
assert.equal(target.children[0].children[1].type, "button");
assert.equal(target.children[0].children[1]["aria-label"], "删除第 1 张图片");
assert.equal(target.children[0].children[1].textContent, "×");
assert.ok(!target.children.some((item) => item.textContent.includes("first")), "does not render file names");

const deleteEvent = target.children[1].children[1].click();
assert.deepEqual(removed, [1], "delete action reports the selected index");
assert.equal(deleteEvent.defaultPrevented, true, "delete does not activate the wrapping file label");
assert.equal(deleteEvent.propagationStopped, true, "delete does not bubble to the wrapping file label");

const fallbackTarget = createElement("div");
renderThumbnailPreviews({
  document: { createElement },
  target: fallbackTarget,
  items: [{ url: "" }],
  onRemove: () => {}
});
assert.equal(fallbackTarget.children[0].children[0].className, "file-upload-preview-fallback", "failed previews keep a removable placeholder");

const displayOnlyTarget = createElement("div");
renderThumbnailPreviews({
  document: { createElement },
  target: displayOnlyTarget,
  items: [{ url: "/stored.png" }],
  removable: false
});
assert.deepEqual(displayOnlyTarget.children[0].children.map((child) => child.tagName), ["IMG"], "stored previews have no delete action");

const retainedFile = { name: "retained.png" };
const input = { files: [], value: "selected" };
replaceInputFiles(input, [retainedFile], () => ({ items: { values: [], add(file) { this.values.push(file); } }, get files() { return this.items.values; } }));
assert.deepEqual(input.files, [retainedFile], "rebuilds the native file list after deletion");

const serverSource = fs.readFileSync(path.join(__dirname, "../index.js"), "utf8");
assert.ok(serverSource.includes('"/fileUploadUi.js"'), "server exposes the shared browser helper");

console.log(JSON.stringify({ ok: true, cases: 14 }, null, 2));
