const express = require("express");
const { createHttpError } = require("../utils/errors");
const { sendError } = require("../utils/response");

process.env.AUTH_REQUIRED = "true";

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  const { createHistoryRouter } = require("../routes/history");
  const fakeHistoryService = { listHistory: async () => [] };
  const fakeDownloadService = {
    async getDownload(versionId) {
      if (versionId !== "version_ok") {
        throw createHttpError(404, "NOT_FOUND", "Saved history item was not found");
      }
      return {
        bytes: Buffer.from("png-bytes"),
        fileName: "Product-suite-V1-1.png",
        mimeType: "image/png"
      };
    }
  };

  const app = express();
  app.use((req, _res, next) => {
    req.currentUser = req.get("X-Test-User") === "yes" ? { id: "user_1", role: "designer" } : null;
    next();
  });
  app.use("/api/history", createHistoryRouter({
    historyService: fakeHistoryService,
    historyDownloadService: fakeDownloadService
  }));
  app.use((error, _req, res, _next) => {
    sendError(res, error.status || 500, error.code || "INTERNAL_ERROR", error.message);
  });

  const server = await new Promise((resolve) => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });

  try {
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}/api/history`;
    const anonymous = await fetch(`${baseUrl}/version_ok/download`);
    expect(anonymous.status === 401, "Anonymous download is rejected");

    const missing = await fetch(`${baseUrl}/version_missing/download`, { headers: { "X-Test-User": "yes" } });
    expect(missing.status === 404, "Missing saved version returns 404");

    const success = await fetch(`${baseUrl}/version_ok/download`, { headers: { "X-Test-User": "yes" } });
    expect(success.status === 200 && await success.text() === "png-bytes", "Authenticated image bytes are returned");
    expect(success.headers.get("content-type")?.startsWith("image/png"), "Image MIME type is returned");
    expect(
      /attachment/i.test(success.headers.get("content-disposition") || "")
        && (success.headers.get("content-disposition") || "").includes("Product-suite-V1-1.png"),
      "Attachment filename is returned"
    );

    console.log(JSON.stringify({ ok: true, cases: 3 }, null, 2));
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
