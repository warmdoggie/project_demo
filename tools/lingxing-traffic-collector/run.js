require("../../server/config/env");

const { readCollectorConfig } = require("./config");
const { runCollectorCycle } = require("./collectorCore");
const { createFrameClient } = require("./frameClient");
const { createLingxingBrowserCollector } = require("./lingxingBrowser");

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function main() {
  const config = readCollectorConfig();
  const frameClient = createFrameClient({
    baseUrl: config.frameBaseUrl,
    collectorToken: config.collectorToken,
    email: config.email,
    password: config.password
  });
  await frameClient.login();
  const browserCollector = await createLingxingBrowserCollector({
    profileDir: config.profileDir,
    reportUrl: config.reportUrl,
    executablePath: config.executablePath,
    captureWaitMs: config.captureWaitMs,
    maxPages: config.maxPages,
    maxDetailTargets: config.maxDetailTargets
  });

  let stopping = false;
  process.once("SIGINT", () => { stopping = true; });
  process.once("SIGTERM", () => { stopping = true; });
  console.log(`[lingxing-collector] running as ${config.collectorId}; FRAME=${config.frameBaseUrl}`);

  try {
    while (!stopping) {
      try {
        const result = await runCollectorCycle({
          collectorId: config.collectorId,
          frameClient,
          browserCollector,
          renewMs: config.renewMs
        });
        if (result.type !== "idle") {
          console.log(`[lingxing-collector] ${result.type}${result.errorCode ? ` (${result.errorCode})` : ""}`);
        }
      } catch (error) {
        console.error(`[lingxing-collector] cycle failed (${error.code || "FRAME_REQUEST_FAILED"})`);
      }
      if (!stopping) await delay(config.pollMs);
    }
  } finally {
    await browserCollector.close();
  }
}

main().catch((error) => {
  console.error(`[lingxing-collector] startup failed (${error.code || error.message})`);
  process.exit(1);
});
