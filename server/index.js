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
const imageModelRoutes = require("./routes/imageModels");
const historyRoutes = require("./routes/history");
const imageProcessingJobRoutes = require("./routes/imageProcessingJobs");
const metricsRoutes = require("./routes/metrics");
const referenceAssetRoutes = require("./routes/referenceAssets");
const promptOptimizationRoutes = require("./routes/promptOptimizations");
// The "新套图生成" wizard's own router. Mounted on a path of its own, not on bare `/api`, so it cannot
// shadow any existing route; and it is mounted after `requireAuth` above, so it inherits the same auth
// gate as everything else. Removing this line and the one below removes the module completely.
const suiteStudioRoutes = require("./routes/suiteStudio");
const productCardRoutes = require("./routes/productCards");
const singlePromptDraftRoutes = require("./routes/singlePromptDrafts");
const storedObjectRoutes = require("./routes/storedObjects");
const precisionWorkflowRoutes = require("./routes/precisionWorkflows");
const revisionBatchRoutes = require("./routes/revisionBatches");
const skuImageRoutes = require("./routes/skuImages");
const taskRoutes = require("./routes/tasks");
const versionRoutes = require("./routes/versions");
const verificationReportRoutes = require("./routes/verificationReports");
const visualAnnotationRoutes = require("./routes/visualAnnotations");
const developmentVisualPrefillRoutes = require("./routes/developmentVisualPrefill");
const visualResearchRoutes = require("./routes/visualResearch");
const directVisualAnalysisRoutes = require("./routes/directVisualAnalysis");
const templateLibraryRoutes = require("./routes/templateLibrary");
const templateApplyLibraryRoutes = require("./routes/templateApplyLibrary");
const errorEventRoutes = require("./routes/errorEvents");
const { createCommerceRouter } = require("./routes/commerce");
const { attachCurrentUser, requireAuth, requireAuthAlways, requireRoleAlways } = require("./middleware/auth");
const rejectWorkspaceIdentityOverride = require("./middleware/rejectWorkspaceIdentityOverride");
const { uploadsDir } = require("./config/storagePaths");
const { sendError } = require("./utils/response");
const { sanitizeResponsePreview } = require("./services/promptModelDiagnostics");
const { recordErrorEventWithTimeout } = require("./services/errorEventService");
const { contentSecurityPolicyDirectives } = require("./config/contentSecurityPolicy");
const { sendMockGeneratedImage } = require("./services/mockGeneratedImage");
const { ensureDatabase } = require("./repositories/storageRepository");
const { ensureDefaultUser } = require("./services/authService");
const generationRunner = require("./services/generationRunner");
const imageProcessingRunner = require("./services/imageProcessingRunner");
const { developmentVisualPrefillRunner } = require("./services/developmentVisualPrefillRunner");
const visualResearchRunner = require("./services/visualResearchRunner");
const { scheduleVisualResearchRecovery } = visualResearchRunner;
const { assertRuntimeConfig } = require("./config/validateRuntimeConfig");
const { getPool } = require("./repositories/postgresRepository");
const { createCommerceRepository } = require("./repositories/commerceRepository");
const { createCommerceProvider } = require("./services/commerceProviderFactory");
const lingxingCommerceAdapter = require("./services/lingxingCommerceAdapter");
const { createCommerceSyncService } = require("./services/commerceSyncService");
const { createCommerceSyncScheduler } = require("./services/commerceSyncScheduler");
const { createCommerceCatalogService } = require("./services/commerceCatalogService");
const { createMainImageDeploymentService } = require("./services/mainImageDeploymentService");
const { createCommerceTrafficImportService } = require("./services/commerceTrafficImportService");
const { createCommerceTrafficRefreshService } = require("./services/commerceTrafficRefreshService");
const {
  createSessionOptions,
  createSessionStore,
  trustProxyHops
} = require("./services/sessionService");

const runtimeConfig = assertRuntimeConfig();
for (const warning of runtimeConfig.warnings) {
  console.warn(`[configuration] ${warning}`);
}

const commerceProviderState = createCommerceProvider({ env: process.env });
const commerceRuntime = {
  ...commerceProviderState,
  repository: createCommerceRepository({ pool: getPool() }),
  syncService: null,
  scheduler: null,
  catalogService: null,
  deploymentService: null,
  trafficImportService: null
};
commerceRuntime.catalogService = createCommerceCatalogService({
  commerceRepository: commerceRuntime.repository
});
commerceRuntime.deploymentService = createMainImageDeploymentService({
  commerceRepository: commerceRuntime.repository
});
commerceRuntime.trafficImportService = createCommerceTrafficImportService({
  repository: commerceRuntime.repository
});
commerceRuntime.trafficRefreshService = createCommerceTrafficRefreshService({
  repository: commerceRuntime.repository,
  leaseMilliseconds: Number(process.env.COMMERCE_TRAFFIC_REFRESH_LEASE_MS || 300000)
});
if (commerceProviderState.provider) {
  commerceRuntime.syncService = createCommerceSyncService({
    provider: commerceProviderState.provider,
    adapter: lingxingCommerceAdapter,
    repository: commerceRuntime.repository
  });
}

const app = express();
const port = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === "production";
const frontendRoot = path.join(__dirname, "..");
const allowedOrigins = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

function requestErrorCorrelation(req) {
  const segments = String(req.path || "").split("/").filter(Boolean).map((segment) => {
    try { return decodeURIComponent(segment); } catch { return segment; }
  });
  const valueAfter = (label, prefix) => {
    const index = segments.indexOf(label);
    const value = index >= 0 ? segments[index + 1] : undefined;
    return value?.startsWith(`${prefix}_`) ? value : undefined;
  };
  return {
    taskId: valueAfter("tasks", "task"),
    jobId: valueAfter("generation-jobs", "job"),
    slotId: valueAfter("slots", "slot")
  };
}

app.set("trust proxy", trustProxyHops(process.env));
app.disable("x-powered-by");
app.use(helmet({
  contentSecurityPolicy: {
    directives: contentSecurityPolicyDirectives(process.env)
  }
}));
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

  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");

  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }

  next();
});

app.use("/uploads", requireAuth, express.static(uploadsDir));
app.get("/assets/templates.json", (req, res) => {
  res.setHeader("Cache-Control", "no-cache");
  res.sendFile(path.join(__dirname, "..", "assets", "templates.json"));
});
app.use("/assets", express.static(path.join(__dirname, "..", "assets"), { maxAge: "7d" }));
app.get("/mock/generated-:index.svg", sendMockGeneratedImage);
app.get("/mock/generated-:index.png", sendMockGeneratedImage);
app.use("/api/auth", authRoutes);
app.use("/api/health", healthRoutes);
app.use("/api", imageModelRoutes);
app.use("/api", isProduction ? requireAuthAlways : requireAuth);
app.use("/api", rejectWorkspaceIdentityOverride);
app.use("/api/stored-objects", storedObjectRoutes);
app.use("/api/audit-logs", auditLogRoutes);
app.use("/api/error-events", errorEventRoutes);
app.use("/api", singlePromptDraftRoutes);
app.use("/api/tasks", taskRoutes);
app.use("/api/tasks/:taskId/assets", assetRoutes);
app.use("/api/history", historyRoutes);
app.use("/api/metrics", metricsRoutes);
app.use("/api", imageProcessingJobRoutes);
app.use("/api/reference-assets", referenceAssetRoutes);
app.use("/api/template-library", templateLibraryRoutes);
app.use("/api/template-apply", templateApplyLibraryRoutes);
app.use("/api", promptOptimizationRoutes);
app.use("/api/suite-studio", suiteStudioRoutes);
app.use("/api", productCardRoutes);
app.use("/api", precisionWorkflowRoutes);
app.use("/api/revision-batches", revisionBatchRoutes);
app.use("/api/versions", versionRoutes);
app.use("/api", verificationReportRoutes);
app.use("/api", generationJobRoutes);
app.use("/api", skuImageRoutes);
app.use("/api/visual-annotations/projects/:projectId/development-prefill", developmentVisualPrefillRoutes);
app.use("/api/visual-annotations", visualAnnotationRoutes);
app.use("/api/visual-research", visualResearchRoutes);
app.use("/api/direct-visual-analysis", directVisualAnalysisRoutes);
app.use("/api/commerce", createCommerceRouter({
  env: process.env,
  providerState: commerceProviderState,
  repository: commerceRuntime.repository,
  syncService: commerceRuntime.syncService,
  catalogService: commerceRuntime.catalogService,
  deploymentService: commerceRuntime.deploymentService,
  trafficImportService: commerceRuntime.trafficImportService,
  trafficRefreshService: commerceRuntime.trafficRefreshService
}));

app.get(["/", "/index.html"], (req, res) => {
  res.sendFile(path.join(frontendRoot, "index.html"), { dotfiles: "allow" });
});
app.get("/admin/errors", requireRoleAlways(["admin"]), (_req, res) => {
  res.sendFile(path.join(frontendRoot, "admin-errors.html"), { dotfiles: "allow" });
});
app.get(["/adminErrorCenter.js", "/adminErrorCenter.css"], requireRoleAlways(["admin"]), (req, res) => {
  res.sendFile(path.join(frontendRoot, req.path.slice(1)), { dotfiles: "allow" });
});
app.get("/errorEventReporter.js", (_req, res) => {
  res.sendFile(path.join(frontendRoot, "errorEventReporter.js"), { dotfiles: "allow" });
});
app.get(["/app.js", "/styles.css", "/errorEventConsole.js", "/errorEventConsoleUi.js", "/commerceDashboard.js", "/uploadFileCollection.js", "/fileUploadUi.js", "/assetLibrarySelection.js", "/generationLifecycle.js", "/imageModelSelection.js", "/singleOutputState.js", "/singleConversationContext.js", "/singleConversationWorkspace.js", "/templateDock.js", "/suiteStudio.js", "/templateApply.js", "/workspaceDraftModel.js", "/workspaceDraftStore.js", "/workspaceResultReadStore.js", "/workspaceCoordinator.js", "/workspaceRefreshCoordinator.js", "/workspaceTaskList.js", "/historyPagination.js", "/historySelection.js", "/inputHistory.js", "/productImageStandardization.js", "/suiteBriefTemplates.js", "/suiteWorkspaceState.js", "/promptOptimizationWorkspace.js", "/precisionRegionSelection.js", "/productCardSelection.js", "/productCardUiAdapters.js", "/skuImageWorkspace.js", "/visualAnnotationState.js", "/visualAnnotationWorkspace.js", "/visualResearchWorkspace.js", "/directVisualAnalysisWorkspace.js"], (req, res) => {
  res.sendFile(path.join(frontendRoot, req.path.slice(1)), { dotfiles: "allow" });
});

app.use((req, res) => {
  sendError(res, 404, "NOT_FOUND", `Route ${req.method} ${req.path} was not found`);
});

app.use(async (err, req, res, next) => {
  const requestCorrelation = requestErrorCorrelation(req);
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
  await recordErrorEventWithTimeout({
    source: "api",
    severity: (err.status || 500) >= 500 ? "error" : "warning",
    actorId: req.currentUser?.id,
    error: err,
    errorCode: structuredLog.code,
    statusCode: structuredLog.status,
    taskId: err.details?.taskId || requestCorrelation.taskId,
    jobId: err.details?.jobId || requestCorrelation.jobId,
    slotId: err.details?.slotId || requestCorrelation.slotId,
    upstreamTaskId: err.details?.upstreamTaskId,
    request: { method: req.method, path: req.path },
    metadata: {
      executionId: structuredLog.executionId,
      stageRunId: structuredLog.stageRunId,
      stage: structuredLog.stage
    }
  }).catch((recordError) => {
    console.error("Failed to persist API error event", {
      code: recordError?.code || "ERROR_EVENT_PERSISTENCE_FAILED",
      message: sanitizeResponsePreview(recordError?.message || "Error event persistence failed", 500)
    });
  });
  if (err.status && err.code) {
    sendError(res, err.status, err.code, err.message, err.details);
    return;
  }
  sendError(res, 500, "INTERNAL_ERROR", "Unexpected server error");
});

const ready = ensureDatabase()
  .then(() => ensureDefaultUser())
  .then(() => generationRunner.recoverInterruptedJobs())
  .then(() => imageProcessingRunner.recoverInterruptedJobs())
  .then(() => process.env.NODE_ENV === "development"
    ? developmentVisualPrefillRunner.recoverInterruptedBatches()
    : [])
  .then(() => {
    scheduleVisualResearchRecovery({
      recover: () => visualResearchRunner.recoverInterruptedRuns(),
      onError: (error) => console.error("Visual research background recovery failed", {
        code: error?.code || "VISUAL_RESEARCH_RECOVERY_FAILED",
        category: error?.category || "unknown"
      })
    });
    if (commerceRuntime.syncService) {
      commerceRuntime.scheduler = createCommerceSyncScheduler({
        env: process.env,
        providerMode: commerceRuntime.mode,
        syncService: commerceRuntime.syncService,
        onError: (error) => console.error("Commerce sync failed", {
          code: error?.code || "COMMERCE_SYNC_FAILED",
          retryable: error?.retryable === true
        })
      });
    }
  });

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
  commerceRuntime,
  ready
};
