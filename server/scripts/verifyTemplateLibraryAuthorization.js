const assert = require("node:assert/strict");
const express = require("express");
const { sendError } = require("../utils/response");

process.env.AUTH_REQUIRED = "true";

const templateLibraryRoutes = require("../routes/templateLibrary");

async function main() {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const role = req.headers["x-test-role"];
    req.currentUser = role ? { id: `${role}-user`, role } : null;
    next();
  });
  app.use("/api/template-library", templateLibraryRoutes);
  app.use((error, req, res, next) => {
    sendError(res, error.status || 500, error.code || "INTERNAL_ERROR", error.message);
  });
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/template-library`;
  async function request(route, role, options = {}) {
    const response = await fetch(`${baseUrl}${route}`, {
      method: "POST",
      ...options,
      headers: { ...(role ? { "x-test-role": role } : {}), ...options.headers }
    });
    return { status: response.status, payload: await response.json() };
  }
  try {
    for (const role of ["admin", "operator", "designer", "reviewer"]) {
      // An empty upload must reach input validation rather than fail authorization.
      const empty = await request("/images", role, {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ region: "唇部", category: "口红" })
      });
      assert.equal(empty.status, 400, `${role} can access image upload`);
      assert.equal(empty.payload.error.code, "TEMPLATE_LIBRARY_IMAGES_REQUIRED");

      const body = new FormData();
      body.append("files", new Blob(["not an image"], { type: "image/png" }), "invalid.png");
      const invalid = await request("/images", role, { body });
      assert.equal(invalid.status, 400);
      assert.equal(invalid.payload.error.code, "VALIDATION_ERROR", "upload still validates image contents");

      for (const [route, method, code] of [
        ["/regions", "POST", "TEMPLATE_LIBRARY_NAME_REQUIRED"],
        ["/categories", "POST", "TEMPLATE_LIBRARY_NAME_REQUIRED"],
        ["/images/invalid", "DELETE", "TEMPLATE_LIBRARY_IMAGE_INVALID"]
      ]) {
        const result = await request(route, role, { method });
        assert.equal(result.status, 400, `${role} can access ${method} ${route}`);
        assert.equal(result.payload.error.code, code, "authorized requests still validate input");
      }
    }

    for (const [role, status] of [[null, 401], ["unknown", 403]]) {
      for (const [route, method] of [["/images", "POST"], ["/regions", "POST"], ["/categories", "POST"], ["/images/1", "DELETE"], ["/import", "POST"]]) {
        assert.equal((await request(route, role, { method })).status, status);
      }
    }
    for (const role of ["operator", "designer", "reviewer"]) {
      assert.equal((await request("/import", role)).status, 403, `${role} cannot import the library`);
    }
    console.log(JSON.stringify({ ok: true, imageAndCategoryRoles: ["admin", "operator", "designer", "reviewer"], importAdminOnly: true }, null, 2));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
