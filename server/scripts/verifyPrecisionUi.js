const fs = require("fs");
const path = require("path");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

const root = path.join(__dirname, "..", "..");
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");
const html = read("index.html");
const app = read("app.js");
const styles = read("styles.css");
const taskList = read("workspaceTaskList.js");
const server = read("server/index.js");
const singleConversation = read("singleConversationWorkspace.js");

expect(!html.includes('data-view="precision"'), "Retired precision navigation must not remain in the page");
expect(!html.includes('data-method="precision"'), "Retired precision creation entry must not remain in the method picker");
expect(!html.includes('data-generation-task-group="precision"'), "Retired precision tasks must not remain in the active workspace sidebar");
expect(!html.includes('id="precisionView"'), "Retired precision workspace markup must not remain in the page");
expect(!html.includes('src="precisionSourceMetadata.js"'), "Retired precision metadata code must not load in the browser");
expect(!html.includes('src="precisionWorkspace.js"'), "Retired precision workspace code must not load in the browser");
expect(!app.includes("PrecisionWorkspace"), "The app shell must not mount or route to the retired precision workspace");
expect(!/\bprecision\s*:\s*\{\s*el:\s*document\.querySelector\("#precisionView"\)/.test(app),
  "The retired precision view must not remain registered");
expect(!taskList.includes('"sku_image", "precision"'), "The active task sidebar must not expose a precision workflow group");
expect(!styles.includes(".precision-creator-shell") && !styles.includes('body[data-view="precision"]'),
  "Retired precision-only styles must be removed");
expect(!server.includes('"/precisionSourceMetadata.js"') && !server.includes('"/precisionWorkspace.js"'),
  "The server must not publish retired precision-only browser bundles");
expect(!fs.existsSync(path.join(root, "precisionSourceMetadata.js")), "The retired precision metadata bundle must be deleted");
expect(!fs.existsSync(path.join(root, "precisionWorkspace.js")), "The retired precision workspace bundle must be deleted");

expect(html.includes('<script src="precisionRegionSelection.js"></script>'),
  "Shared region geometry must remain loaded for conversational single-image editing");
expect(singleConversation.includes('require("./precisionRegionSelection.js")')
  && singleConversation.includes("root.PrecisionRegionSelection"),
"Conversational single-image editing must keep consuming the shared region geometry");
expect(fs.existsSync(path.join(root, "server", "routes", "precisionWorkflows.js")),
  "Precision backend routes must remain for historical data and API compatibility");
expect(fs.existsSync(path.join(root, "server", "services", "precisionWorkflowService.js")),
  "Precision backend services must remain for historical data and API compatibility");
expect(server.includes('require("./routes/precisionWorkflows")') && server.includes('app.use("/api", precisionWorkflowRoutes)'),
  "Precision backend API compatibility must remain mounted");

console.log("Precision UI retirement verification passed (frontend removed; shared and backend compatibility retained).");
