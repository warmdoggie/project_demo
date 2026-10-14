const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync(require.resolve("../../templateApply.js"), "utf8");
const listener = source.match(/root\.ownerDocument\?\.addEventListener\("keydown", (\(event\) => \{[\s\S]*?)\n    \}\);/)[1] + "\n}";
let deletes = 0;
let prevented = 0;
// The inline workspace is visible while the legacy modal remains hidden.
const modal = { hidden: true };
const root = { classList: { contains: () => true } };
const setWorkspace = { hidden: false };
const target = { isContentEditable: false, closest: () => null };
const handler = vm.runInNewContext(`(${listener})`, {
  root, modal, setWorkspace, pagePreview: { hidden: true },
  closeModal() {}, closePagePreview() {},
  setLayerEditor: { querySelector: () => ({ click: () => deletes++ }) }
});
function press(overrides = {}) {
  handler({ key: "Backspace", target, preventDefault: () => prevented++, ...overrides });
}
press();
assert.equal(deletes, 1, "Backspace deletes the selected layer");
assert.equal(prevented, 1, "handled Backspace prevents browser default");
for (const overrides of [
  { target: { closest: () => ({}), isContentEditable: false } },
  { target: { closest: () => null, isContentEditable: true } },
  { isComposing: true }, { ctrlKey: true }, { metaKey: true },
  { altKey: true }, { repeat: true }, { defaultPrevented: true }, { key: "a" }
]) press(overrides);
assert.equal(deletes, 1, "typing and modified/repeated keys do not delete");
setWorkspace.hidden = true;
press();
setWorkspace.hidden = false;
root.classList.contains = () => false;
press();
assert.equal(deletes, 1, "hidden editor does not delete");
console.log("Template Backspace checks passed");
