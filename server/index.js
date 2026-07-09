const express = require("express");
const path = require("path");
const assetRoutes = require("./routes/assets");
const generationJobRoutes = require("./routes/generationJobs");
const healthRoutes = require("./routes/health");
const historyRoutes = require("./routes/history");
const taskRoutes = require("./routes/tasks");
const { sendError } = require("./utils/response");
const { ensureDatabase } = require("./repositories/storageRepository");

const app = express();
const port = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === "production";
const allowedOrigins = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

app.use(express.json({ limit: process.env.JSON_BODY_LIMIT || "1mb" }));

app.use((req, res, next) => {
  const origin = req.headers.origin;
  const allowOrigin = allowedOrigins.length
    ? allowedOrigins.includes(origin)
    : !isProduction;

  if (origin && allowOrigin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }

  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");

  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }

  next();
});

app.use("/uploads", express.static(path.join(__dirname, "storage", "uploads")));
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
app.use("/api/health", healthRoutes);
app.use("/api/tasks", taskRoutes);
app.use("/api/tasks/:taskId/assets", assetRoutes);
app.use("/api/history", historyRoutes);
app.use("/api", generationJobRoutes);

const frontendRoot = path.join(__dirname, "..");
app.get(["/", "/index.html"], (req, res) => {
  res.sendFile(path.join(frontendRoot, "index.html"));
});
app.get(["/app.js", "/styles.css"], (req, res) => {
  res.sendFile(path.join(frontendRoot, req.path.slice(1)));
});

app.use((req, res) => {
  sendError(res, 404, "NOT_FOUND", `Route ${req.method} ${req.path} was not found`);
});

app.use((err, req, res, next) => {
  console.error(err);
  if (err.status && err.code) {
    sendError(res, err.status, err.code, err.message, err.details);
    return;
  }
  sendError(res, 500, "INTERNAL_ERROR", "Unexpected server error");
});

ensureDatabase()
  .then(() => {
    app.listen(port, () => {
      console.log(`Backend server listening on http://localhost:${port}`);
    });
  })
  .catch((error) => {
    console.error("Failed to initialize backend storage");
    console.error(error);
    process.exit(1);
  });
