const fs = require("fs");
const path = require("path");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

const root = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
const styles = fs.readFileSync(path.join(root, "styles.css"), "utf8");
const serverIndex = fs.readFileSync(path.join(root, "server", "index.js"), "utf8");

expect(html.includes('id="historySelectVisible"'), "History exposes select-visible control");
expect(html.includes('id="historySelectedCount"'), "History exposes selected count");
expect(html.includes('id="historyDownloadSelected"'), "History exposes local-download action");
expect(
  /id="historyDownloadFeedback"[^>]*aria-live="polite"/.test(html),
  "Download result is announced accessibly"
);
expect(html.includes('<script src="historySelection.js"></script>'), "Selection helper loads before app orchestration");
expect(!app.includes('data-open-history='), "History cards no longer return to a canvas");
expect(app.includes('data-select-history='), "History cards expose explicit selection");
expect(app.includes("HistorySelection.downloadSequential"), "Selected images download sequentially");
expect(
  app.includes('/api/history/${encodeURIComponent(record.id)}/download'),
  "Downloads use the persisted version endpoint"
);
expect(
  styles.includes(".history-thumb.remote img") && /object-fit:\s*contain/.test(styles),
  "Real history images are contained without cropping"
);
expect(
  !/\.history-thumb\.single\s*\{[^}]*aspect-ratio:\s*4\s*\/\s*5/s.test(styles),
  "Single mode no longer changes card media ratio"
);
expect(serverIndex.includes('"/historySelection.js"'), "Server exposes the browser helper");

console.log(JSON.stringify({ ok: true, cases: 12 }, null, 2));
