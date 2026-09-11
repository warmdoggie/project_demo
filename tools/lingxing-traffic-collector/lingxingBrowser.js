const { createResponseAccumulator } = require("./collectorCore");
const { isEligibleJsonResponse, safeReportUrl } = require("./lingxingResponse");
const { DEFAULT_MAX_PAGES, collectPages } = require("./lingxingPagination");
const {
  DEFAULT_MAX_DETAIL_TARGETS,
  collectDetailTargets,
  collectDetailTrafficRows,
  createSerialRequestGate
} = require("./lingxingDetail");

const LIST_ENDPOINT = "https://gw.lingxingerp.com/bd/bgMpProductAnalysis/api/temu/list";
const DETAIL_ENDPOINT = "https://gw.lingxingerp.com/bd/bgMpProductAnalysis/api/temu/detail";
const LIST_PAGE_SIZE = 20;

function buildTargetListRequest(baseRequest, options = {}) {
  return {
    ...baseRequest,
    search_field: 4,
    search_value: [...new Set((options.platformSpus || []).map((value) => String(value).trim()).filter(Boolean))],
    start_date: options.requestedFrom || baseRequest.start_date,
    end_date: options.requestedTo || baseRequest.end_date,
    page_num: Math.max(1, Number(options.pageNum) || 1),
    page_size: Math.max(1, Number(options.pageSize) || LIST_PAGE_SIZE)
  };
}

function selectListRows(payload) {
  if (payload?.code !== 1 || !Array.isArray(payload?.data?.data)) {
    const error = new Error("Lingxing main-list request did not return a usable result");
    error.code = "LINGXING_LIST_REQUEST_FAILED";
    throw error;
  }
  return payload.data.data;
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
  maxPages = DEFAULT_MAX_PAGES,
  maxDetailTargets = DEFAULT_MAX_DETAIL_TARGETS,
  listPageSize = LIST_PAGE_SIZE,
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
    let listPayloads = [listCapture.payload];
    let targetListRequest = listCapture.requestBody;
    if (refreshRequest.platformSpus?.length) {
      targetListRequest = buildTargetListRequest(listCapture.requestBody, {
        ...refreshRequest,
        pageSize: listPageSize
      });
      const requestPage = requestList
        || createPageRequester(page, listCapture.requestHeaders, LIST_ENDPOINT);
      const collectedList = await collectPages({
        requestPage: (pageNum) => requestPage({ ...targetListRequest, page_num: pageNum }),
        selectRows: selectListRows,
        pageSize: listPageSize,
        maxPages,
        requestGate
      });
      listPayloads = collectedList.pages;
    }
    const requestedSpus = new Set(refreshRequest.platformSpus || []);
    const targets = collectDetailTargets({
      pages: listPayloads,
      listRequest: targetListRequest,
      maxTargets: maxDetailTargets
    }).targets.filter((target) => !requestedSpus.size || requestedSpus.has(target.platformSpu));
    if (!targets.length) return snapshot;
    const rows = await collectDetailTrafficRows({
      targets,
      requestDetail: requestDetail || createPageDetailRequester(page, listCapture.requestHeaders),
      requestGate,
      maxPages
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
        maxPages: options.maxPages,
        maxDetailTargets: options.maxDetailTargets,
        refreshRequest
      });
    },
    close() {
      return context.close();
    }
  };
}

module.exports = {
  LIST_PAGE_SIZE,
  buildTargetListRequest,
  captureTrafficFromPage,
  createPageDetailRequester,
  createLingxingBrowserCollector,
  detailRequestHeaders,
  findReportPage,
  launchLingxingBrowser,
  selectListRows
};
