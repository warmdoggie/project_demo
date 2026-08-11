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
const localHistoryNormalizer = app.slice(
  app.indexOf("function versionToHistoryRecord"),
  app.indexOf("function loadHistoryRecords")
);
const backendHistoryNormalizer = app.slice(
  app.indexOf("function backendHistoryItemToRecord"),
  app.indexOf("async function loadBackendHistoryRecords")
);
const historyDownloadSection = app.slice(
  app.indexOf("function setHistoryDownloadFeedback"),
  app.indexOf("function setSuiteFeedback")
);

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
expect(historyDownloadSection.includes("function historyDownloadUrl(record)"), "History exposes a direct protected download URL helper");
expect(historyDownloadSection.includes("function triggerHistoryDownload(record)"), "History exposes a direct browser download trigger");
expect(historyDownloadSection.includes("download: triggerHistoryDownload"), "Sequential downloads use the direct trigger");
expect(historyDownloadSection.includes("window.location.assign(historyDownloadUrl(record))"), "History downloads navigate directly to the protected attachment");
expect(!historyDownloadSection.includes("URL.createObjectURL("), "History downloads do not create Blob URLs");
expect(!historyDownloadSection.includes("response.blob()"), "History downloads do not buffer image responses in the page");
expect(
  styles.includes(".history-thumb.remote img") && /object-fit:\s*contain/.test(styles),
  "Real history images are contained without cropping"
);
expect(
  !/\.history-thumb\.single\s*\{[^}]*aspect-ratio:\s*4\s*\/\s*5/s.test(styles),
  "Single mode no longer changes card media ratio"
);
expect(serverIndex.includes('"/historySelection.js"'), "Server exposes the browser helper");
expect(
  backendHistoryNormalizer.includes('item.workflowType === "sku_image"'),
  "Backend history keeps the sku_image workflow instead of coercing it to single"
);
expect(
  backendHistoryNormalizer.includes("imageType: item.imageType"),
  "Backend history keeps the SKU result image type"
);
expect(
  localHistoryNormalizer.includes("imageType: version.imageType"),
  "Local history keeps the SKU result image type"
);
expect(app.includes('return "AI SKU 图 · 产品质地"'), "SKU texture history uses the product-texture label");
expect(app.includes('return "AI SKU 图 · 模特妆效"'), "SKU model history uses the model-effect label");
expect(
  app.includes("historyLabel(record.mode, record.imageType)"),
  "History rendering passes the result image type into its label"
);

console.log(JSON.stringify({ ok: true, cases: 24 }, null, 2));
