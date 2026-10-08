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
expect(html.includes('id="historyDownloadAdoptionRate"'), "History exposes download-based adoption estimate");
expect(
  /id="historyDownloadFeedback"[^>]*aria-live="polite"/.test(html),
  "Download result is announced accessibly"
);
expect(html.includes('<script src="historySelection.js"></script>'), "Selection helper loads before app orchestration");
expect(!app.includes('data-open-history='), "History cards no longer return to a canvas");
expect(app.includes('data-select-history='), "History cards expose explicit selection");
expect(app.includes("HistorySelection.downloadSequential"), "Selected images download sequentially");
expect(app.includes("metrics.downloadAdoptionRate"), "History renders the download-based adoption estimate");
expect(app.includes("record.downloadCount"), "History cards render per-image download counts");
expect(
  app.includes('/api/history/${encodeURIComponent(record.id)}/download'),
  "Downloads use the persisted version endpoint"
);
expect(historyDownloadSection.includes("function historyDownloadFileName(response, record)"), "History derives attachment filenames");
expect(historyDownloadSection.includes("async function fetchHistoryDownload(record)"), "History fetches each protected attachment");
expect(historyDownloadSection.includes('credentials: "include"'), "History attachment requests include login credentials");
expect(historyDownloadSection.includes("response.blob()"), "History converts each successful response to a Blob");
expect(historyDownloadSection.includes("function saveHistoryBlob(blob, fileName)"), "History exposes an independent Blob save step");
expect(historyDownloadSection.includes("URL.createObjectURL(blob)"), "Each saved response receives an object URL");
expect(historyDownloadSection.includes("link.download = fileName"), "The server-derived filename reaches the browser download link");
expect(historyDownloadSection.includes("link.click()"), "Each temporary download link is activated");
expect(historyDownloadSection.includes("URL.revokeObjectURL(url)"), "Temporary object URLs are released");
expect(historyDownloadSection.includes("fetchDownload: fetchHistoryDownload"), "Sequential downloads fetch every selected record");
expect(historyDownloadSection.includes("saveBlob: saveHistoryBlob"), "Sequential downloads save every fetched Blob");
expect(!historyDownloadSection.includes("window.location.assign("), "History batch downloads never compete for page navigation");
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

console.log(JSON.stringify({ ok: true, cases: 30 }, null, 2));
