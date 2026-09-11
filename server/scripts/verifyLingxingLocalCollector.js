const assert = require("node:assert/strict");
const path = require("node:path");
const {
  createResponseAccumulator,
  runCollectorCycle
} = require("../../tools/lingxing-traffic-collector/collectorCore");
const { createFrameClient } = require("../../tools/lingxing-traffic-collector/frameClient");
const {
  captureTrafficFromPage,
  buildTargetListRequest,
  findReportPage,
  selectListRows,
  LIST_PAGE_SIZE
} = require("../../tools/lingxing-traffic-collector/lingxingBrowser");
const {
  buildDetailRequest,
  collectDetailTargets,
  collectDetailTrafficRows,
  extractDetailTargets,
  DETAIL_PAGE_SIZE,
  DEFAULT_MAX_DETAIL_TARGETS
} = require("../../tools/lingxing-traffic-collector/lingxingDetail");
const {
  DEFAULT_MAX_PAGES,
  collectPages,
  readTotalCount
} = require("../../tools/lingxing-traffic-collector/lingxingPagination");
const { readCollectorConfig } = require("../../tools/lingxing-traffic-collector/config");

async function main() {
  const accumulator = createResponseAccumulator();
  accumulator.inspect({
    url: "https://gw.lingxingerp.com/api/temu/product-analysis",
    contentType: "application/json;charset=UTF-8",
    payload: {
      data: {
        records: [{
          storeId: "store-1",
          storeName: "Temu US",
          siteCode: "US",
          spuId: "spu-1",
          productName: "Product one",
          statDate: "2026-08-31",
          goodsImpressionCnt: 1200,
          goodsClickCnt: 80,
          goodsVisitorCnt: 70
        }]
      }
    }
  });
  assert.equal(accumulator.inspect({
    url: "https://erp.lingxing.com/api/account/profile",
    contentType: "application/json",
    payload: { data: { token: "must-not-be-read" } }
  }), false, "the standalone collector must only inspect the exact Lingxing ERP gateway host");
  const preview = accumulator.snapshot({
    sourcePageUrl: "https://erp.lingxing.com/erp/mmulti/TemuProductAnalysis",
    capturedAt: "2026-08-31T12:00:00.000Z"
  });
  assert.equal(preview.inspectedResponses, 1,
    "the standalone collector must inspect Lingxing's ERP gateway response");
  assert.equal(preview.rows.length, 1);
  assert.equal(preview.rows[0].platformSpu, "spu-1");

  const events = [];
  const imported = await runCollectorCycle({
    collectorId: "fixed-pc",
    frameClient: {
      async claim(input) {
        events.push(["claim", input]);
        return {
          id: "refresh-1",
          status: "claimed",
          platformSpus: ["SPU-TARGET"],
          requestedFrom: "2026-08-25",
          requestedTo: "2026-09-01"
        };
      },
      async importClaimed(input) {
        events.push(["import", input]);
        return { refreshRequest: { id: "refresh-1", status: "succeeded" } };
      },
      async fail() { throw new Error("fail must not be called"); }
    },
    browserCollector: {
      async capture(input) {
        events.push(["capture", input]);
        return {
          ...preview,
          sourcePageUrl: `${preview.sourcePageUrl}?token=must-not-leave-pc#secret`,
          inspectedResponses: 1,
          diagnosticReport: { secret: "must-not-leave-pc" }
        };
      }
    }
  });
  assert.equal(imported.type, "imported");
  assert.deepEqual(events.map(([type]) => type), ["claim", "capture", "import"]);
  assert.equal(events[2][1].requestId, "refresh-1");
  assert.deepEqual(events[1][1], {
    platformSpus: ["SPU-TARGET"],
    requestedFrom: "2026-08-25",
    requestedTo: "2026-09-01"
  }, "the claimed SPU/date scope must reach the Lingxing browser collector");
  assert.equal(events[2][1].batch.rows[0].providerStoreId, "store-1");
  assert.deepEqual(Object.keys(events[2][1].batch).sort(), ["capturedAt", "rows", "sourcePageUrl"]);
  assert.equal(events[2][1].batch.sourcePageUrl,
    "https://erp.lingxing.com/erp/mmulti/TemuProductAnalysis",
    "page query parameters and local diagnostics must never be sent to FRAME");

  let idleCaptureCalls = 0;
  const idle = await runCollectorCycle({
    collectorId: "fixed-pc",
    frameClient: {
      async claim() { return null; }
    },
    browserCollector: {
      async capture() { idleCaptureCalls += 1; }
    }
  });
  assert.deepEqual(idle, { type: "idle" });
  assert.equal(idleCaptureCalls, 0, "no Lingxing page work is allowed when FRAME has no queued request");

  const failures = [];
  const failed = await runCollectorCycle({
    collectorId: "fixed-pc",
    frameClient: {
      async claim() { return { id: "refresh-2", status: "claimed" }; },
      async fail(input) { failures.push(input); }
    },
    browserCollector: {
      async capture() {
        const error = new Error("raw browser detail must not be sent");
        error.code = "LINGXING_LOGIN_REQUIRED";
        throw error;
      }
    }
  });
  assert.deepEqual(failed, { type: "failed", errorCode: "LINGXING_LOGIN_REQUIRED" });
  assert.deepEqual(failures, [{
    requestId: "refresh-2",
    collectorId: "fixed-pc",
    errorCode: "LINGXING_LOGIN_REQUIRED"
  }]);

  function createTimerHarness() {
    const timers = [];
    return {
      timers,
      setIntervalImpl(callback, intervalMs) {
        const timer = {
          intervalMs,
          cleared: false,
          async fire() {
            callback();
            await new Promise((resolve) => setImmediate(resolve));
          }
        };
        timers.push(timer);
        return timer;
      },
      clearIntervalImpl(timer) { timer.cleared = true; }
    };
  }

  const heartbeatHarness = createTimerHarness();
  const heartbeatRenews = [];
  let captureSawTimer = 0;
  const heartbeatCycle = await runCollectorCycle({
    collectorId: "fixed-pc",
    renewMs: 60000,
    browserCollector: {
      async capture() {
        captureSawTimer = heartbeatHarness.timers.length;
        await heartbeatHarness.timers[0].fire();
        return preview;
      }
    },
    frameClient: {
      async claim() { return { id: "refresh-heartbeat", status: "claimed" }; },
      async renew(input) { heartbeatRenews.push(input); },
      async importClaimed() { return { refreshRequest: { id: "refresh-heartbeat", status: "succeeded" } }; },
      async fail() { throw new Error("fail must not be called"); }
    },
    setIntervalImpl: heartbeatHarness.setIntervalImpl,
    clearIntervalImpl: heartbeatHarness.clearIntervalImpl
  });
  assert.deepEqual(heartbeatCycle, {
    type: "imported",
    result: { refreshRequest: { id: "refresh-heartbeat", status: "succeeded" } }
  });
  assert.equal(captureSawTimer, 1, "the claim heartbeat must run while Lingxing is being collected");
  assert.equal(heartbeatHarness.timers[0].intervalMs, 60000);
  assert.deepEqual(heartbeatRenews, [{ requestId: "refresh-heartbeat", collectorId: "fixed-pc" }],
    "a long collection must renew its FRAME claim with the exact request and collector identity");
  assert.equal(heartbeatHarness.timers[0].cleared, true,
    "the claim heartbeat must be stopped before the import");

  const claimLossHarness = createTimerHarness();
  const claimLossFailures = [];
  let claimLossImports = 0;
  const claimLoss = await runCollectorCycle({
    collectorId: "fixed-pc",
    renewMs: 60000,
    browserCollector: {
      async capture() {
        await claimLossHarness.timers[0].fire();
        return preview;
      }
    },
    frameClient: {
      async claim() { return { id: "refresh-lost", status: "claimed" }; },
      async renew() {
        const error = new Error("Traffic refresh request is not claimed by this collector");
        error.code = "TRAFFIC_REFRESH_CLAIM_INVALID";
        throw error;
      },
      async importClaimed() { claimLossImports += 1; },
      async fail(input) { claimLossFailures.push(input); }
    },
    setIntervalImpl: claimLossHarness.setIntervalImpl,
    clearIntervalImpl: claimLossHarness.clearIntervalImpl
  });
  assert.deepEqual(claimLoss, { type: "failed", errorCode: "FRAME_CLAIM_RENEW_FAILED" },
    "losing the FRAME claim during collection must surface as its own error code");
  assert.equal(claimLossImports, 0,
    "a collection whose claim was lost must never be imported");
  assert.deepEqual(claimLossFailures, [{
    requestId: "refresh-lost",
    collectorId: "fixed-pc",
    errorCode: "FRAME_CLAIM_RENEW_FAILED"
  }]);

  const noRenewHarness = createTimerHarness();
  await runCollectorCycle({
    collectorId: "fixed-pc",
    browserCollector: { async capture() { return preview; } },
    frameClient: {
      async claim() { return { id: "refresh-no-renew", status: "claimed" }; },
      async importClaimed() { return { refreshRequest: { id: "refresh-no-renew", status: "succeeded" } }; },
      async fail() { throw new Error("fail must not be called"); }
    },
    setIntervalImpl: noRenewHarness.setIntervalImpl,
    clearIntervalImpl: noRenewHarness.clearIntervalImpl
  });
  assert.deepEqual(noRenewHarness.timers, [],
    "no claim heartbeat may be scheduled when the renewal interval is not configured");

  const requests = [];
  const frameClient = createFrameClient({
    baseUrl: "https://frame.example.test",
    collectorToken: "collector-secret",
    email: "collector@example.test",
    password: "frame-password",
    async fetchImpl(url, options) {
      requests.push({ url, options });
      if (url.endsWith("/api/auth/login")) {
        return new Response(JSON.stringify({ data: { user: { role: "operator" } } }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Set-Cookie": "frame.sid=session-value; Path=/; HttpOnly; SameSite=Lax"
          }
        });
      }
      return new Response(JSON.stringify({
        data: { refreshRequest: { id: "refresh-http-1", status: "claimed" } }
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
  });
  await frameClient.login();
  const claimed = await frameClient.claim({ collectorId: "fixed-pc" });
  assert.equal(claimed.id, "refresh-http-1");
  assert.equal(requests[1].options.headers.Cookie, "frame.sid=session-value",
    "the standalone collector must retain its authenticated FRAME session");
  assert.equal(requests[1].options.headers["X-Frame-Collector-Token"], "collector-secret");
  assert.deepEqual(JSON.parse(requests[1].options.body), { collectorId: "fixed-pc" });

  await frameClient.renew({ requestId: "refresh-http-1", collectorId: "fixed-pc" });
  assert.equal(requests[2].url, "https://frame.example.test/api/commerce/traffic-refresh-requests/refresh-http-1/renew");
  assert.deepEqual(JSON.parse(requests[2].options.body), { collectorId: "fixed-pc" });
  assert.equal(requests[2].options.headers["X-Frame-Collector-Token"], "collector-secret",
    "renewing a claim must carry the collector device token");

  let authenticated = false;
  let loginCount = 0;
  const renewingClient = createFrameClient({
    baseUrl: "https://frame.example.test",
    collectorToken: "collector-secret",
    email: "collector@example.test",
    password: "frame-password",
    async fetchImpl(url) {
      if (url.endsWith("/api/auth/login")) {
        loginCount += 1;
        authenticated = true;
        return new Response(JSON.stringify({ data: { user: { role: "operator" } } }), {
          status: 200,
          headers: { "Content-Type": "application/json", "Set-Cookie": `frame.sid=session-${loginCount}; Path=/` }
        });
      }
      if (!authenticated) {
        return new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Login is required" } }), {
          status: 401,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response(JSON.stringify({ data: { refreshRequest: null } }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }
  });
  await renewingClient.login();
  authenticated = false;
  assert.equal(await renewingClient.claim({ collectorId: "fixed-pc" }), null);
  assert.equal(loginCount, 2, "an expired FRAME session must be renewed once by the dedicated collector account");

  const detailTargets = extractDetailTargets({
    code: 1,
    data: {
      data: [{
        sid: "store-detail-1",
        spu_id: "spu-detail-1",
        currency_code: "USD",
        store_name: "Temu US",
        area: "US",
        platform_product_name: "Product detail one",
        activity_price: [{ seller_sku: "SKU-1", price: "19.99", currency_code: "USD" }],
        supply_price: [{ seller_sku: "SKU-1", price: "22.50", currency_code: "USD" }]
      }, {
        sid: "store-detail-2",
        spu_id: "spu-detail-2",
        currency_code: "EUR",
        store_name: "Temu DE",
        area: "DE",
        platform_product_name: "Product detail two"
      }]
    }
  }, {
    start_date: "2026-08-25",
    end_date: "2026-09-01",
    summary_field: 1
  });
  assert.deepEqual(detailTargets[0], {
    providerStoreId: "store-detail-1",
    providerStoreName: "Temu US",
    siteCode: "US",
    platformSpu: "spu-detail-1",
    productTitle: "Product detail one",
    currencyCode: "USD",
    activityPrice: "19.99",
    declaredPrice: "22.50",
    supplyPrice: null,
    priceCurrency: "USD",
    startDate: "2026-08-25",
    endDate: "2026-09-01",
    summaryField: 1
  });
  assert.deepEqual(buildDetailRequest(detailTargets[0]), {
    currency_code: "USD",
    spu_id: "spu-detail-1",
    sids: ["store-detail-1"],
    date_unit: 1,
    start_date: "2026-08-25",
    end_date: "2026-09-01",
    page_num: 1,
    page_size: 200,
    summary_field: 1
  });
  assert.deepEqual(buildTargetListRequest({
    areas: [],
    sids: [],
    search_field: 1,
    search_value: [],
    start_date: "2026-08-01",
    end_date: "2026-08-02",
    page_num: 3,
    page_size: 20,
    summary_field: 1
  }, {
    platformSpus: ["SPU-ONE", "SPU-TWO"],
    requestedFrom: "2026-08-25",
    requestedTo: "2026-09-01"
  }), {
    areas: [],
    sids: [],
    search_field: 4,
    search_value: ["SPU-ONE", "SPU-TWO"],
    start_date: "2026-08-25",
    end_date: "2026-09-01",
    page_num: 1,
    page_size: 20,
    summary_field: 1
  }, "targeted collection must use Lingxing's real platform-SPU search field");

  let clockMs = 0;
  let activeDetailRequests = 0;
  let maximumActiveDetailRequests = 0;
  const detailRequestStartedAt = [];
  const detailRows = await collectDetailTrafficRows({
    targets: detailTargets,
    minimumIntervalMs: 4000,
    now: () => clockMs,
    async wait(milliseconds) { clockMs += milliseconds; },
    async requestDetail(body) {
      detailRequestStartedAt.push(clockMs);
      activeDetailRequests += 1;
      maximumActiveDetailRequests = Math.max(maximumActiveDetailRequests, activeDetailRequests);
      clockMs += 100;
      activeDetailRequests -= 1;
      return {
        code: 1,
        msg: "success",
        data: {
          count: 1,
          data: [{
            date_time: body.spu_id === "spu-detail-1" ? "2026-08-25" : "2026-08-26",
            exposure_count: body.spu_id === "spu-detail-1" ? 1200 : 900,
            click_count: 80,
            product_visitor_count: 70,
            product_view_count: 95,
            add_cart_count: 8,
            favorite_count: 4,
            pay_order_count: 3,
            pay_item_count: 5,
            all_pay_buyer_count: 3,
            detail_pay_buyer_count: 2
          }]
        }
      };
    }
  });
  assert.deepEqual(detailRequestStartedAt, [0, 4000],
    "collector-started Lingxing detail requests must be separated by at least four seconds");
  assert.equal(maximumActiveDetailRequests, 1,
    "collector-started Lingxing detail requests must never overlap");
  assert.equal(detailRows.length, 2);
  assert.deepEqual(detailRows[0], {
    providerStoreId: "store-detail-1",
    providerStoreName: "Temu US",
    siteCode: "US",
    platformSpu: "spu-detail-1",
    productTitle: "Product detail one",
    sourceDate: "2026-08-25",
    impressions: 1200,
    clicks: 80,
    visitors: 70,
    pageViews: 95,
    addToCartUsers: 8,
    favoriteUsers: 4,
    paidOrders: 3,
    paidUnits: 5,
    allPaidBuyers: 3,
    detailPaidBuyers: 2,
    activityPrice: "19.99",
    declaredPrice: "22.50",
    supplyPrice: null,
    priceCurrency: "USD"
  });

  assert.equal(DEFAULT_MAX_PAGES, 200);
  assert.equal(DEFAULT_MAX_DETAIL_TARGETS, 200);
  assert.equal(DETAIL_PAGE_SIZE, 200);
  assert.equal(LIST_PAGE_SIZE, 20);
  assert.equal(buildDetailRequest(detailTargets[0], 3).page_num, 3,
    "detail requests must be able to ask for a specific page");
  assert.equal(buildDetailRequest(detailTargets[0]).page_num, 1);
  assert.equal(readTotalCount({ data: { count: 42 } }), 42);
  assert.equal(readTotalCount({ data: { data: [] } }), null,
    "a response without a total must not be read as an empty result set");

  const emptyPageNums = [];
  const emptyResult = await collectPages({
    pageSize: 2,
    maxPages: 10,
    requestPage: async (pageNum) => {
      emptyPageNums.push(pageNum);
      return { code: 1, data: { data: [] } };
    }
  });
  assert.deepEqual(emptyResult.rows, []);
  assert.deepEqual(emptyPageNums, [1],
    "an empty first page must stop pagination immediately");

  const fiveRows = [1, 2, 3, 4, 5].map((index) => ({ date_time: `2026-08-2${index}`, exposure_count: index }));
  const multiPage = await collectPages({
    pageSize: 2,
    maxPages: 10,
    requestPage: async (pageNum) => ({
      code: 1,
      data: { data: fiveRows.slice((pageNum - 1) * 2, pageNum * 2) }
    }),
    selectRows: (payload) => payload.data.data
  });
  assert.deepEqual(multiPage.rows, fiveRows,
    "pagination must return the full result set instead of the first page only");
  assert.equal(multiPage.pageCount, 3);
  assert.equal(multiPage.complete, true);

  const countedPages = [];
  const countedResult = await collectPages({
    pageSize: 2,
    maxPages: 10,
    requestPage: async (pageNum) => {
      countedPages.push(pageNum);
      return {
        code: 1,
        data: { count: 3, data: fiveRows.slice(0, 3).slice((pageNum - 1) * 2, pageNum * 2) }
      };
    },
    selectRows: (payload) => payload.data.data
  });
  assert.deepEqual(countedPages, [1, 2],
    "a server-reported total must stop pagination as soon as it is satisfied");
  assert.equal(countedResult.rows.length, 3);
  assert.equal(countedResult.total, 3);

  const truncated = await (async () => {
    let truncatedPageNum = 0;
    try {
      await collectPages({
        pageSize: 2,
        maxPages: 10,
        requestPage: async () => {
          truncatedPageNum += 1;
          return truncatedPageNum === 1
            ? { code: 1, data: { count: 5, data: [fiveRows[0], fiveRows[1]] } }
            : { code: 1, data: { count: 5, data: [fiveRows[2]] } };
        },
        selectRows: (payload) => payload.data.data
      });
      return null;
    } catch (error) {
      return error.code;
    }
  })();
  assert.equal(truncated, "LINGXING_INCOMPLETE_RESULT",
    "a short page while the server still reports more rows must fail instead of importing a partial result");

  const looseCount = await collectPages({
    pageSize: 20,
    maxPages: 10,
    requestPage: async () => ({ code: 1, data: { count: 5000, data: [fiveRows[0]] } }),
    selectRows: (payload) => payload.data.data
  });
  assert.equal(looseCount.pageCount, 1,
    "an unfiltered server total must not be mistaken for truncation when the only page was already partial");
  assert.equal(looseCount.total, null);
  assert.equal(looseCount.rows.length, 1);

  const repeatingPages = [];
  const repeated = await collectPages({
    pageSize: 2,
    maxPages: 50,
    requestPage: async (pageNum) => {
      repeatingPages.push(pageNum);
      return { code: 1, data: { data: [fiveRows[0], fiveRows[1]] } };
    },
    selectRows: (payload) => payload.data.data
  });
  assert.deepEqual(repeatingPages, [1, 2],
    "a server that ignores page_num must not be retried until the page limit");
  assert.equal(repeated.rows.length, 2,
    "repeated pages must not duplicate rows");
  assert.equal(repeated.complete, true);

  await assert.rejects(
    () => collectPages({
      pageSize: 1,
      maxPages: 3,
      requestPage: async (pageNum) => ({ code: 1, data: { data: [{ date_time: `2026-08-0${pageNum}` }] } }),
      selectRows: (payload) => payload.data.data
    }),
    (error) => error.code === "LINGXING_PAGE_LIMIT_EXCEEDED",
    "pagination must fail loudly instead of silently stopping at the page limit"
  );

  const detailPageRequests = [];
  let detailPageClock = 0;
  const pagedDetailRows = await collectDetailTrafficRows({
    targets: [detailTargets[0]],
    pageSize: 2,
    minimumIntervalMs: 4000,
    now: () => detailPageClock,
    async wait(milliseconds) { detailPageClock += milliseconds; },
    async requestDetail(body) {
      detailPageRequests.push({ pageNum: body.page_num, startedAt: detailPageClock });
      detailPageClock += 100;
      return {
        code: 1,
        data: { data: fiveRows.slice((body.page_num - 1) * 2, body.page_num * 2) }
      };
    }
  });
  assert.deepEqual(detailPageRequests.map((entry) => entry.pageNum), [1, 2, 3],
    "detail collection must walk every page of a single product");
  assert.deepEqual(detailPageRequests.map((entry) => entry.startedAt), [0, 4000, 8000],
    "every extra detail page must respect the Lingxing request gate");
  assert.equal(pagedDetailRows.length, 5,
    "multi-page detail collection must return rows from every page");

  const manyRecords = Array.from({ length: 25 }, (unused, index) => ({
    sid: "store-many",
    spu_id: `spu-many-${index}`,
    area: "US",
    store_name: "Temu many"
  }));
  assert.equal(extractDetailTargets({
    code: 1,
    data: { data: manyRecords }
  }, { start_date: "2026-08-25", end_date: "2026-09-01" }).length, 25,
  "the main list must not be truncated to its first twenty products any more");
  assert.throws(() => collectDetailTargets({
    pages: [{ code: 1, data: { data: manyRecords } }],
    listRequest: { start_date: "2026-08-25", end_date: "2026-09-01" },
    maxTargets: 10
  }), (error) => error.code === "LINGXING_TARGET_LIMIT_EXCEEDED",
  "exceeding the detail target limit must fail instead of dropping products");
  assert.equal(collectDetailTargets({
    pages: [
      { code: 1, data: { data: manyRecords.slice(0, 15) } },
      { code: 1, data: { data: manyRecords.slice(15) } }
    ],
    listRequest: { start_date: "2026-08-25", end_date: "2026-09-01" }
  }).targets.length, 25,
  "detail targets must be collected across every main-list page");
  assert.throws(() => selectListRows({ code: 0, msg: "failed" }),
    (error) => error.code === "LINGXING_LIST_REQUEST_FAILED",
    "a failed main-list page must never be treated as an empty page");

  const responseListeners = new Set();
  let nonGatewayJsonCalls = 0;
  const fakePage = {
    url() { return "https://erp.lingxing.com/erp/mmulti/TemuProductAnalysis"; },
    on(event, listener) { if (event === "response") responseListeners.add(listener); },
    off(event, listener) { if (event === "response") responseListeners.delete(listener); },
    async reload() {
      for (const listener of responseListeners) {
        await listener({
          url() { return "https://static.distributetop.com/erp/assets/app.js"; },
          headers() { return { "content-type": "application/javascript" }; },
          async json() { nonGatewayJsonCalls += 1; return {}; }
        });
        await listener({
          url() { return "https://gw.lingxingerp.com/api/temu/product-analysis"; },
          headers() { return { "content-type": "application/json" }; },
          async json() {
            return {
              data: {
                records: [{
                  storeId: "store-browser",
                  siteCode: "US",
                  spuId: "spu-browser",
                  statDate: "2026-08-31",
                  goodsImpressionCnt: 9,
                  goodsClickCnt: 2,
                  goodsVisitorCnt: 2
                }]
              }
            };
          }
        });
      }
    },
    async goto() { throw new Error("the existing report page must reload instead of navigating"); },
    async waitForTimeout() {}
  };
  const browserPreview = await captureTrafficFromPage({
    page: fakePage,
    reportUrl: "https://erp.lingxing.com/erp/mmulti/TemuProductAnalysis",
    captureWaitMs: 1
  });
  assert.equal(browserPreview.inspectedResponses, 1);
  assert.equal(browserPreview.rows[0].providerStoreId, "store-browser");
  assert.equal(nonGatewayJsonCalls, 0, "unrelated page assets must not be read into collector memory");
  assert.equal(responseListeners.size, 0, "response interception must be detached after each refresh");

  const listResponseListeners = new Set();
  const listRequestBody = {
    start_date: "2026-08-25",
    end_date: "2026-09-01",
    summary_field: 1
  };
  const listPage = {
    url() { return "https://erp.lingxing.com/erp/mmulti/TemuProductAnalysis"; },
    on(event, listener) { if (event === "response") listResponseListeners.add(listener); },
    off(event, listener) { if (event === "response") listResponseListeners.delete(listener); },
    async reload() {
      for (const listener of listResponseListeners) {
        await listener({
          url() { return "https://gw.lingxingerp.com/bd/bgMpProductAnalysis/api/temu/list"; },
          headers() { return { "content-type": "application/json" }; },
          request() {
            return {
              postDataJSON() { return listRequestBody; },
              async allHeaders() { return { "content-type": "application/json", "x-ak-company-id": "local-only" }; }
            };
          },
          async json() {
            return {
              code: 1,
              data: {
                data: [{
                  sid: "store-list-browser",
                  spu_id: "spu-list-browser",
                  currency_code: "USD",
                  store_name: "Temu browser",
                  area: "US",
                  platform_product_name: "Browser detail product"
                }]
              }
            };
          }
        });
      }
    },
    async waitForTimeout() {}
  };
  const detailBodies = [];
  const detailBrowserPreview = await captureTrafficFromPage({
    page: listPage,
    reportUrl: "https://erp.lingxing.com/erp/mmulti/TemuProductAnalysis",
    captureWaitMs: 1,
    async requestDetail(body) {
      detailBodies.push(body);
      return {
        code: 1,
        data: {
          data: [{
            date_time: "2026-08-25",
            exposure_count: 45,
            click_count: 6,
            product_visitor_count: 5
          }]
        }
      };
    }
  });
  assert.equal(detailBodies.length, 1,
    "a captured main-list product must trigger exactly one detail request");
  assert.equal(detailBodies[0].spu_id, "spu-list-browser");
  assert.equal(detailBrowserPreview.rows[0].impressions, 45,
    "the browser capture must return normalized detail traffic instead of an empty main-list result");
  assert.equal(listResponseListeners.size, 0,
    "main-list response interception must be detached after each manual refresh");

  let targetedClockMs = 0;
  const targetedStarts = [];
  const targetedPreview = await captureTrafficFromPage({
    page: listPage,
    reportUrl: "https://erp.lingxing.com/erp/mmulti/TemuProductAnalysis",
    captureWaitMs: 1,
    refreshRequest: {
      platformSpus: ["SPU-REQUESTED"],
      requestedFrom: "2026-08-25",
      requestedTo: "2026-09-01"
    },
    now: () => targetedClockMs,
    async wait(milliseconds) { targetedClockMs += milliseconds; },
    async requestList(body) {
      targetedStarts.push(["list", targetedClockMs, body.search_field, body.search_value]);
      return {
        code: 1,
        data: {
          data: [{
            sid: "store-requested",
            spu_id: "SPU-REQUESTED",
            currency_code: "USD",
            store_name: "Temu requested",
            area: "US",
            platform_product_name: "Requested product"
          }]
        }
      };
    },
    async requestDetail(body) {
      targetedStarts.push(["detail", targetedClockMs, body.spu_id]);
      return {
        code: 1,
        data: { data: [{ date_time: "2026-08-25", exposure_count: 88, click_count: 9 }] }
      };
    }
  });
  assert.deepEqual(targetedStarts, [
    ["list", 0, 4, ["SPU-REQUESTED"]],
    ["detail", 4000, "SPU-REQUESTED"]
  ], "the targeted list lookup and first detail request must share the four-second request gate");
  assert.equal(targetedPreview.rows[0].platformSpu, "SPU-REQUESTED");

  const listPageNums = [];
  const detailSpus = [];
  let listPageClock = 0;
  const listRows = Array.from({ length: 5 }, (unused, index) => ({
    sid: "store-paged",
    spu_id: `spu-paged-${index}`,
    currency_code: "USD",
    store_name: "Temu paged",
    area: "US",
    platform_product_name: `Paged product ${index}`
  }));
  const pagedListPreview = await captureTrafficFromPage({
    page: listPage,
    reportUrl: "https://erp.lingxing.com/erp/mmulti/TemuProductAnalysis",
    captureWaitMs: 1,
    listPageSize: 2,
    refreshRequest: {
      platformSpus: listRows.map((row) => row.spu_id),
      requestedFrom: "2026-08-25",
      requestedTo: "2026-09-01"
    },
    now: () => listPageClock,
    async wait(milliseconds) { listPageClock += milliseconds; },
    async requestList(body) {
      listPageNums.push(body.page_num);
      return {
        code: 1,
        data: { data: listRows.slice((body.page_num - 1) * 2, body.page_num * 2) }
      };
    },
    async requestDetail(body) {
      detailSpus.push(body.spu_id);
      return {
        code: 1,
        data: { data: [{ date_time: "2026-08-25", exposure_count: 12, click_count: 2 }] }
      };
    }
  });
  assert.deepEqual(listPageNums, [1, 2, 3],
    "the targeted main list must be walked page by page until the last partial page");
  assert.deepEqual(detailSpus, listRows.map((row) => row.spu_id),
    "every product found across all main-list pages must receive a detail request");
  assert.equal(pagedListPreview.rows.length, 5,
    "products on later main-list pages must not be dropped");

  const loginPage = { url: () => "https://erp.lingxing.com/login" };
  const reportPage = { url: () => "https://erp.lingxing.com/erp/mmulti/TemuProductAnalysis?store=1" };
  assert.equal(findReportPage([loginPage, reportPage]), reportPage,
    "login setup must validate the actual report tab when Lingxing opens a second tab");

  const config = readCollectorConfig({
    FRAME_BASE_URL: "http://127.0.0.1:3000/path",
    COMMERCE_TRAFFIC_COLLECTOR_TOKEN: " collector-token ",
    COMMERCE_TRAFFIC_COLLECTOR_ID: " fixed-pc ",
    FRAME_COLLECTOR_EMAIL: "operator@example.test",
    FRAME_COLLECTOR_PASSWORD: "frame-password",
    LINGXING_COLLECTOR_PROFILE_DIR: "C:/collector-profile",
    LINGXING_COLLECTOR_POLL_MS: "5000",
    LINGXING_CAPTURE_WAIT_MS: "7000"
  });
  assert.equal(config.frameBaseUrl, "http://127.0.0.1:3000");
  assert.equal(config.collectorToken, "collector-token");
  assert.equal(config.pollMs, 5000);
  assert.equal(config.captureWaitMs, 7000);
  assert.equal(config.maxPages, 200);
  assert.equal(config.maxDetailTargets, 200);
  assert.equal(config.refreshLeaseMs, 300000);
  assert.equal(config.renewMs, 150000,
    "the claim must be renewed on half of the FRAME lease interval by default");
  const shortLeaseConfig = readCollectorConfig({
    COMMERCE_TRAFFIC_COLLECTOR_TOKEN: "collector-token",
    COMMERCE_TRAFFIC_REFRESH_LEASE_MS: "40000"
  });
  assert.equal(shortLeaseConfig.refreshLeaseMs, 40000);
  assert.equal(shortLeaseConfig.renewMs, 30000,
    "the renewal interval must never fall below the minimum renewal interval");
  assert.throws(() => readCollectorConfig({
    COMMERCE_TRAFFIC_COLLECTOR_TOKEN: "collector-token",
    COMMERCE_TRAFFIC_REFRESH_LEASE_MS: "0"
  }), /COMMERCE_TRAFFIC_REFRESH_LEASE_MS must be a positive integer/,
  "the lease must match the server value instead of silently falling back");
  const limitedConfig = readCollectorConfig({
    COMMERCE_TRAFFIC_COLLECTOR_TOKEN: "collector-token",
    LINGXING_COLLECTOR_MAX_PAGES: "50",
    LINGXING_MAX_DETAIL_TARGETS: "7"
  });
  assert.equal(limitedConfig.maxPages, 50);
  assert.equal(limitedConfig.maxDetailTargets, 7);
  assert.throws(() => readCollectorConfig({
    COMMERCE_TRAFFIC_COLLECTOR_TOKEN: "collector-token",
    LINGXING_COLLECTOR_MAX_PAGES: "0"
  }), /LINGXING_COLLECTOR_MAX_PAGES must be a positive integer/,
  "pagination limits must be validated instead of silently falling back");
  assert.throws(() => readCollectorConfig({}), /COMMERCE_TRAFFIC_COLLECTOR_TOKEN/);
  assert.throws(() => readCollectorConfig({
    FRAME_BASE_URL: "http://10.0.0.8:3000",
    COMMERCE_TRAFFIC_COLLECTOR_TOKEN: "collector-token"
  }), /HTTPS or a loopback HTTP address/,
  "FRAME credentials and collector tokens must not cross plaintext remote HTTP");
  const defaultProfileConfig = readCollectorConfig({
    COMMERCE_TRAFFIC_COLLECTOR_TOKEN: "collector-token",
    LOCALAPPDATA: "C:/Users/collector/AppData/Local"
  });
  assert.equal(defaultProfileConfig.profileDir,
    path.resolve("C:/Users/collector/AppData/Local/FRAME/lingxing-collector-profile"),
    "the persistent Lingxing login profile must default outside the Git repository");

  console.log(JSON.stringify({ ok: true, cases: 102 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
