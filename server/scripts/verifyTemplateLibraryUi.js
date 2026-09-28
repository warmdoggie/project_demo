const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "../../templateDock.js"), "utf8");

assert.match(source, /single-conversation-dock-card-delete/);
assert.match(source, /single-conversation-dock-card-delete", "×"/);
assert.match(source, /window\.confirm\(/);
assert.match(source, /method:\s*["']DELETE["']/);
assert.match(source, /TEMPLATE_LIBRARY_IMAGE_NOT_FOUND|DELETE_URL/);

console.log(JSON.stringify({ ok: true, checks: 5 }, null, 2));
