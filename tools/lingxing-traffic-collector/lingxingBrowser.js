const { createResponseAccumulator } = require("./collectorCore");
const { isEligibleJsonResponse, safeReportUrl } = require("./lingxingResponse");
const {
  collectDetailTrafficRows,
  createSerialRequestGate,
  extractDetailTargets
} = require("./lingxingDetail");

const LIST_ENDPOINT = "https://gw.lingxingerp.com/bd/bgMpProductAnalysis/api/temu/list";
const DETAIL_ENDPOINT = "https://gw.lingxingerp.com/bd/bgMpProductAnalysis/api/temu/detail";

function buildTargetListRequest(baseRequest, options = {}) {
  return {
    ...baseRequest,
    search_field: 4,
    search_value: [...new Set((options.platformSpus || []).map((value) => String(value).trim()).filter(Boolean))],
    start_date: options.requestedFrom || baseRequest.start_date,
    end_date: options.requestedTo || baseRequest.end_date,
    page_num: 1,
    page_size: 20
  };
}

function findReportPage(pages) {
  return (pages || []).find((page) => safeReportUrl(page.url())) || null;
}

function detailRequestHeaders(headers = {}) {
  const blocked = /^(?:accept-encoding|connection|content-length|cookie|host|origin|referer|sec-|user-agent)/i;
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !blocked.test(name)));
}

function createPageRequester(page, requestHeaders, endpoint) {
  const headers = detailRequestHeaders(requestHeaders);
  return (body) => page.evaluate(async ({ endpoint, headers: sourceHeaders, requestBody }) => {
    const response = await fetch(endpoint, {
      method: "POST",
      credentials: "include",
      headers: { ...sourceHeaders, "content-type": "application/json" },
      body: JSON.stringify(requestBody)
    });
    const payload = await response.json();
    if (!response.ok) {
      const error = new Error(`Lingxing detail HTTP ${response.status}`);
      error.code = "LINGXING_DETAIL_REQUEST_FAILED";
      throw error;
    }
    return payload;
  }, { endpoint, headers, requestBody: body });
}

function createPageDetailRequester(page, requestHeaders) {
  return createPageRequester(page, requestHeaders, DETAIL_ENDPOINT);
}

async function captureTrafficFromPage({
  page,
  reportUrl,
  captureWaitMs = 10000,
  requestDetail,
  requestList,
  refreshRequest = {},
  now = Date.now,
  wait
}) {
  const accumulator = createResponseAccumulator();
  const pending = new Set();
  let listCapture = null;
  const inspectResponse = (response) => {
    const operation = (async () => {
      try {
        const headers = await response.headers();
        const contentType = headers["content-type"] || "";
        if (!isEligibleJsonResponse(response.url(), contentType)) return;
        const payload = await response.json();
        accumulator.inspect({
          url: response.url(),
          contentType,
          payload
        });
        if (response.url() === LIST_ENDPOINT) {
          const request = response.request();
          listCapture = {
            payload,
            requestBody: request.postDataJSON(),
            requestHeaders: await request.allHeaders()
          };
        }
      } catch {
        // Non-JSON and unreadable responses are outside this collector.
      }
    })();
    pending.add(operation);
    operation.finally(() => pending.delete(operation));
    return operation;
  };

  page.on("response", inspectResponse);
  try {
    if (safeReportUrl(page.url())) {
      await page.reload({ waitUntil: "domcontentloaded" });
    } else {
      await page.goto(reportUrl, { waitUntil: "domcontentloaded" });
    }
    await page.waitForTimeout(captureWaitMs);
    await Promise.all([...pending]);
    if (!safeReportUrl(page.url())) {
      const error = new Error("Lingxing login is required in the collector browser profile");
      error.code = "LINGXING_LOGIN_REQUIRED";
      throw error;
    }
    const snapshot = accumulator.snapshot({ sourcePageUrl: page.url() });
    if (snapshot.rows.length || !listCapture) return snapshot;
    const requestGate = createSerialRequestGate({ now, ...(wait ? { wait } : {}) });
    let targetCapture = listCapture;
    if (refreshRequest.platformSpus?.length) {
      const requestBody = buildTargetListRequest(listCapture.requestBody, refreshRequest);
      const payload = await requestGate.run(() => (
        requestList || createPageRequester(page, listCapture.requestHeaders, LIST_ENDPOINT)
      )(requestBody));
      targetCapture = { ...listCapture, payload, requestBody };
    }
    const requestedSpus = new Set(refreshRequest.platformSpus || []);
    const targets = extractDetailTargets(targetCapture.payload, targetCapture.requestBody)
      .filter((target) => !requestedSpus.size || requestedSpus.has(target.platformSpu));
    if (!targets.length) return snapshot;
    const rows = await collectDetailTrafficRows({
      targets,
      requestDetail: requestDetail || createPageDetailRequester(page, listCapture.requestHeaders),
      requestGate
    });
    return {
      ...snapshot,
      inspectedResponses: snapshot.inspectedResponses + targets.length,
      rows
    };
  } finally {
    page.off("response", inspectResponse);
  }
}

async function launchLingxingBrowser({ profileDir, reportUrl, executablePath, headless = false }) {
  const { chromium } = require("playwright-core");
  const context = await chromium.launchPersistentContext(profileDir, {
    headless,
    ...(executablePath ? { executablePath } : { channel: "chrome" })
  });
  const pages = context.pages();
  const page = findReportPage(pages)
    || pages[0]
    || await context.newPage();
  if (page.url() === "about:blank") {
    await page.goto(reportUrl, { waitUntil: "domcontentloaded" });
  }
  return { context, page };
}

async function createLingxingBrowserCollector(options) {
  const { context, page } = await launchLingxingBrowser(options);
  return {
    capture(refreshRequest) {
      return captureTrafficFromPage({
        page,
        reportUrl: options.reportUrl,
        captureWaitMs: options.captureWaitMs,
        refreshRequest
      });
    },
    close() {
      return context.close();
    }
  };
}

module.exports = {
  buildTargetListRequest,
  captureTrafficFromPage,
  createPageDetailRequester,
  createLingxingBrowserCollector,
  detailRequestHeaders,
  findReportPage,
  launchLingxingBrowser
};
