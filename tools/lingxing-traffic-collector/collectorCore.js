const { extractTrafficRows, isEligibleJsonResponse, safeReportUrl } = require("./lingxingResponse");

function createResponseAccumulator() {
  const rows = new Map();
  let inspectedResponses = 0;

  return {
    inspect({ url, contentType, payload }) {
      if (!isEligibleJsonResponse(url, contentType)) return false;
      inspectedResponses += 1;
      for (const row of extractTrafficRows(payload)) {
        const key = `${row.providerStoreId}\u0000${row.siteCode}\u0000${row.platformSpu}\u0000${row.sourceDate}`;
        rows.set(key, row);
      }
      return true;
    },
    snapshot({ sourcePageUrl, capturedAt = new Date().toISOString() }) {
      const sanitizedSourcePageUrl = safeReportUrl(sourcePageUrl);
      return {
        sourcePageUrl: sanitizedSourcePageUrl,
        capturedAt,
        inspectedResponses,
        rows: [...rows.values()]
      };
    }
  };
}

function safeCaptureErrorCode(error) {
  const code = String(error?.code || "");
  return code.startsWith("LINGXING_") ? code : "LINGXING_CAPTURE_FAILED";
}

async function runCollectorCycle({ collectorId, frameClient, browserCollector }) {
  const request = await frameClient.claim({ collectorId });
  if (!request) return { type: "idle" };

  let batch;
  try {
    const preview = await browserCollector.capture({
      platformSpus: request.platformSpus || [],
      requestedFrom: request.requestedFrom || null,
      requestedTo: request.requestedTo || null
    });
    const sourcePageUrl = safeReportUrl(preview?.sourcePageUrl);
    if (!sourcePageUrl || !preview?.rows?.length) {
      const error = new Error("No importable Lingxing traffic rows were captured");
      error.code = "LINGXING_PAGE_DATA_UNAVAILABLE";
      throw error;
    }
    batch = {
      sourcePageUrl,
      capturedAt: preview.capturedAt,
      rows: preview.rows
    };
  } catch (error) {
    const errorCode = safeCaptureErrorCode(error);
    await frameClient.fail({ requestId: request.id, collectorId, errorCode });
    return { type: "failed", errorCode };
  }

  try {
    const result = await frameClient.importClaimed({
      requestId: request.id,
      collectorId,
      batch
    });
    return { type: "imported", result };
  } catch (error) {
    await frameClient.fail({
      requestId: request.id,
      collectorId,
      errorCode: "FRAME_IMPORT_FAILED"
    });
    return { type: "failed", errorCode: "FRAME_IMPORT_FAILED" };
  }
}

module.exports = { createResponseAccumulator, runCollectorCycle };
