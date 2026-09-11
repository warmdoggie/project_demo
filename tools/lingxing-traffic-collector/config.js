const path = require("node:path");
const os = require("node:os");

const MINIMUM_RENEW_MS = 30000;
const DEFAULT_REFRESH_LEASE_MS = 300000;

function required(env, key) {
  const value = String(env[key] || "").trim();
  if (!value) throw new Error(`${key} is required`);
  return value;
}

function positiveInteger(value, fallback, key) {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(`${key} must be a positive integer`);
  return parsed;
}

function readCollectorConfig(env = process.env) {
  const email = String(env.FRAME_COLLECTOR_EMAIL || "").trim();
  const password = String(env.FRAME_COLLECTOR_PASSWORD || "");
  if (Boolean(email) !== Boolean(password)) {
    throw new Error("FRAME_COLLECTOR_EMAIL and FRAME_COLLECTOR_PASSWORD must be configured together");
  }
  const frameUrl = new URL(String(env.FRAME_BASE_URL || "http://127.0.0.1:3000"));
  const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);
  if (frameUrl.protocol !== "https:" && !(frameUrl.protocol === "http:" && loopback.has(frameUrl.hostname))) {
    throw new Error("FRAME_BASE_URL must use HTTPS or a loopback HTTP address");
  }
  const userDataRoot = String(env.LOCALAPPDATA || env.XDG_DATA_HOME || path.join(os.homedir(), ".frame-data"));
  const refreshLeaseMs = positiveInteger(
    env.COMMERCE_TRAFFIC_REFRESH_LEASE_MS,
    DEFAULT_REFRESH_LEASE_MS,
    "COMMERCE_TRAFFIC_REFRESH_LEASE_MS"
  );
  return {
    frameBaseUrl: frameUrl.origin,
    collectorToken: required(env, "COMMERCE_TRAFFIC_COLLECTOR_TOKEN"),
    collectorId: String(env.COMMERCE_TRAFFIC_COLLECTOR_ID || `lingxing-${os.hostname()}`).trim(),
    email,
    password,
    profileDir: path.resolve(String(
      env.LINGXING_COLLECTOR_PROFILE_DIR || path.join(userDataRoot, "FRAME", "lingxing-collector-profile")
    )),
    executablePath: String(env.LINGXING_CHROME_EXECUTABLE_PATH || "").trim() || undefined,
    reportUrl: "https://erp.lingxing.com/erp/mmulti/TemuProductAnalysis",
    pollMs: positiveInteger(env.LINGXING_COLLECTOR_POLL_MS, 15000, "LINGXING_COLLECTOR_POLL_MS"),
    captureWaitMs: positiveInteger(env.LINGXING_CAPTURE_WAIT_MS, 10000, "LINGXING_CAPTURE_WAIT_MS"),
    maxPages: positiveInteger(env.LINGXING_COLLECTOR_MAX_PAGES, 200, "LINGXING_COLLECTOR_MAX_PAGES"),
    maxDetailTargets: positiveInteger(env.LINGXING_MAX_DETAIL_TARGETS, 200, "LINGXING_MAX_DETAIL_TARGETS"),
    refreshLeaseMs,
    renewMs: Math.max(MINIMUM_RENEW_MS, Math.floor(refreshLeaseMs / 2))
  };
}

module.exports = { DEFAULT_REFRESH_LEASE_MS, MINIMUM_RENEW_MS, readCollectorConfig };
