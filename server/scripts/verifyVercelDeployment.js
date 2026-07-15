const fs = require("fs");
const os = require("os");
const path = require("path");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function main() {
  const projectRoot = path.join(__dirname, "..", "..");
  const vercelConfigPath = path.join(projectRoot, "vercel.json");
  const apiEntryPath = path.join(projectRoot, "api", "index.js");
  const serverEntryPath = path.join(projectRoot, "server", "index.js");

  expect(fs.existsSync(vercelConfigPath), "vercel.json should exist so Vercel routes requests to the Express backend");
  expect(fs.existsSync(apiEntryPath), "api/index.js should exist as the Vercel serverless entrypoint");

  const config = readJson(vercelConfigPath);
  const rewrites = Array.isArray(config.rewrites) ? config.rewrites : [];
  expect(
    rewrites.some((rewrite) => rewrite.source === "/(.*)" && rewrite.destination === "/api/index.js"),
    "vercel.json should rewrite all routes to /api/index.js"
  );

  const apiEntry = fs.readFileSync(apiEntryPath, "utf8");
  expect(apiEntry.includes("ready"), "api/index.js should wait for backend initialization before handling requests");
  expect(apiEntry.includes("app(req, res)"), "api/index.js should delegate requests to the Express app");

  const serverEntry = fs.readFileSync(serverEntryPath, "utf8");
  expect(serverEntry.includes("module.exports"), "server/index.js should export the Express app for serverless deployment");
  expect(serverEntry.includes("require.main === module"), "server/index.js should only listen when run directly");

  const storageModulePath = path.join(projectRoot, "server", "config", "storagePaths.js");
  delete require.cache[require.resolve(storageModulePath)];
  process.env.VERCEL = "1";
  delete process.env.STORAGE_DIR;
  const { storageDir } = require(storageModulePath);
  expect(
    storageDir.startsWith(path.join(os.tmpdir(), "frame-storage")),
    "Vercel deployments should default STORAGE_DIR to a writable tmp location"
  );

  console.log(JSON.stringify({ ok: true, cases: 7 }, null, 2));
}

main();
