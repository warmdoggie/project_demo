require("./config/env");
const express = require("express");
const helmet = require("helmet");
const session = require("express-session");
const path = require("path");
const auditLogRoutes = require("./routes/auditLogs");
const authRoutes = require("./routes/auth");
const assetRoutes = require("./routes/assets");
const generationJobRoutes = require("./routes/generationJobs");
const healthRoutes = require("./routes/health");
const historyRoutes = require("./routes/history");
const imageProcessingJobRoutes = require("./routes/imageProcessingJobs");
const referenceAssetRoutes = require("./routes/referenceAssets");
const promptOptimizationRoutes = require("./routes/promptOptimizations");
const singlePromptDraftRoutes = require("./routes/singlePromptDrafts");
const storedObjectRoutes = require("./routes/storedObjects");
const precisionWorkflowRoutes = require("./routes/precisionWorkflows");
const revisionBatchRoutes = require("./routes/revisionBatches");
const taskRoutes = require("./routes/tasks");
const versionRoutes = require("./routes/versions");
const verificationReportRoutes = require("./routes/verificationReports");
const { attachCurrentUser, requireAuth, requireAuthAlways } = require("./middleware/auth");
const rejectWorkspaceIdentityOverride = require("./middleware/rejectWorkspaceIdentityOverride");
const { uploadsDir } = require("./config/storagePaths");
const { sendError } = require("./utils/response");
const { sanitizeResponsePreview } = require("./services/promptModelDiagnostics");
const { ensureDatabase } = require("./repositories/storageRepository");
const { ensureDefaultUser } = require("./services/authService");
const generationRunner = require("./services/generationRunner");
const imageProcessingRunner = require("./services/imageProcessingRunner");
const { assertRuntimeConfig } = require("./config/validateRuntimeConfig");
const { getPool } = require("./repositories/postgresRepository");
const {
  createSessionOptions,
  createSessionStore,
  trustProxyHops
} = require("./services/sessionService");

const runtimeConfig = assertRuntimeConfig();
for (const warning of runtimeConfig.warnings) {
  console.warn(`[configuration] ${warning}`);
}

const app = express();
const port = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === "production";
const frontendRoot = path.join(__dirname, "..");
const allowedOrigins = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

app.set("trust proxy", trustProxyHops(process.env));
app.disable("x-powered-by");
app.use(isProduction ? helmet({
  contentSecurityPolicy: {
    directives: {
      imgSrc: ["'self'", "data:", "blob:", "https://heci-002.oss-cn-heyuan.aliyuncs.com"]
    }
  }
}) : helmet());
app.use(express.json({ limit: process.env.JSON_BODY_LIMIT || "1mb" }));
app.use(session(createSessionOptions({
  env: process.env,
  store: createSessionStore({
    pool: getPool(),
    tableName: process.env.SESSION_TABLE_NAME
  })
})));
app.use(attachCurrentUser);

app.use((req, res, next) => {
  const origin = req.headers.origin;
  const allowOrigin = allowedOrigins.length
    ? allowedOrigins.includes(origin)
    : !isProduction;

  if (origin && allowOrigin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Credentials", "true");
  }

  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");

  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }

  next();
});

app.use("/uploads", express.static(uploadsDir));
function sendMockGeneratedImage(req, res) {
  const index = String(req.params.index || "1").replace(/[^\d]/g, "") || "1";
  const label = `Mock ${index}`;
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800" viewBox="0 0 800 800">',
    '<rect width="800" height="800" fill="#f5f7f8"/>',
    '<rect x="80" y="80" width="640" height="640" rx="24" fill="#ffffff" stroke="#d8dee4" stroke-width="2"/>',
    `<text x="400" y="380" text-anchor="middle" font-family="Arial, sans-serif" font-size="52" font-weight="700" fill="#24313f">${label}</text>`,
    '<text x="400" y="440" text-anchor="middle" font-family="Arial, sans-serif" font-size="24" fill="#65758b">generated preview placeholder</text>',
    "</svg>"
  ].join("");

  res.type("image/svg+xml").send(svg);
}

app.get("/mock/generated-:index.svg", sendMockGeneratedImage);
app.get("/mock/generated-:index.png", sendMockGeneratedImage);
app.use("/api/auth", authRoutes);
app.use("/api/health", healthRoutes);
app.use("/api", isProduction ? requireAuthAlways : requireAuth);
app.use("/api", rejectWorkspaceIdentityOverride);
app.use("/api/stored-objects", storedObjectRoutes);
app.use("/api/audit-logs", auditLogRoutes);
app.use("/api", singlePromptDraftRoutes);
app.use("/api/tasks", taskRoutes);
app.use("/api/tasks/:taskId/assets", assetRoutes);
app.use("/api/history", historyRoutes);
app.use("/api", imageProcessingJobRoutes);
app.use("/api/reference-assets", referenceAssetRoutes);
app.use("/api", promptOptimizationRoutes);
app.use("/api", precisionWorkflowRoutes);
app.use("/api/revision-batches", revisionBatchRoutes);
app.use("/api/versions", versionRoutes);
app.use("/api", verificationReportRoutes);
app.use("/api", generationJobRoutes);

app.get(["/", "/index.html"], (req, res) => {
  res.sendFile(path.join(frontendRoot, "index.html"), { dotfiles: "allow" });
});
app.get(["/app.js", "/styles.css", "/uploadFileCollection.js", "/assetLibrarySelection.js", "/generationLifecycle.js", "/productImageStandardization.js", "/promptOptimizationWorkspace.js", "/precisionWorkspace.js"], (req, res) => {
  res.sendFile(path.join(frontendRoot, req.path.slice(1)), { dotfiles: "allow" });
});

app.use((req, res) => {
  sendError(res, 404, "NOT_FOUND", `Route ${req.method} ${req.path} was not found`);
});

app.use((err, req, res, next) => {
  const structuredLog = {
    method: req.method,
    path: req.path,
    status: err.status || 500,
    code: err.code || "INTERNAL_ERROR",
    message: sanitizeResponsePreview(err.message || "Unexpected server error", 1000),
    executionId: err.details?.executionId,
    stageRunId: err.details?.stageRunId,
    stage: err.details?.stage
  };
  if (!err.status || !err.code) structuredLog.stack = isProduction ? undefined : sanitizeResponsePreview(err.stack || "", 2000);
  console.error("API error", structuredLog);
  if (err.status && err.code) {
    sendError(res, err.status, err.code, err.message, err.details);
    return;
  }
  sendError(res, 500, "INTERNAL_ERROR", "Unexpected server error");
});

const ready = ensureDatabase()
  .then(() => ensureDefaultUser())
  .then(() => generationRunner.recoverInterruptedJobs())
  .then(() => imageProcessingRunner.recoverInterruptedJobs());

if (require.main === module) {
  ready.then(() => {
    app.listen(port, () => {
      console.log(`Backend server listening on http://localhost:${port}`);
    });
  }).catch((error) => {
    console.error("Failed to initialize backend storage");
    console.error(error);
    process.exit(1);
  });
}

module.exports = {
  app,
  ready
};
