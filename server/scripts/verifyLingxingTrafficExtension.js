const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const extractor = require("../../browser-extension/lingxing-traffic/extractor");
const capturePolicy = require("../../browser-extension/lingxing-traffic/capturePolicy");
const diagnostics = require("../../browser-extension/lingxing-traffic/diagnostics");
const diagnosticReport = require("../../browser-extension/lingxing-traffic/diagnosticReport");
const collectorWorkflow = require("../../browser-extension/lingxing-traffic/collectorWorkflow");
const popupBridge = require("../../browser-extension/lingxing-traffic/popupBridge");

async function main() {
  assert.deepEqual(extractor.resolveLeafHeaders([
    [
      { text: "店铺/区域", rowSpan: 2, colSpan: 1 },
      { text: "平台SPU", rowSpan: 2, colSpan: 1 },
      { text: "流量", rowSpan: 1, colSpan: 2 }
    ],
    [
      { text: "商品曝光量", rowSpan: 1, colSpan: 1 },
      { text: "商品点击量", rowSpan: 1, colSpan: 1 }
    ]
  ]), ["店铺/区域", "平台SPU", "商品曝光量", "商品点击量"],
  "multi-row Lingxing table headers must resolve to body-cell leaf columns");

  const rows = extractor.extractTrafficRows({
    data: {
      records: [{
        storeId: "store-semi-1",
        storeName: "Temu US",
        siteCode: "US",
        spuId: "spu-1001",
        productName: "Test product",
        statDate: "2026-08-19",
        goodsImpressionCnt: 1000,
        goodsClickCnt: 125,
        goodsVisitorCnt: 100,
        goodsCartUserCnt: 20,
        payOrderCnt: 8,
        payPieceCnt: null,
        payBuyerCnt: 10,
        detailPayBuyerCnt: 6
      }]
    }
  });
  assert.deepEqual(rows, [{
    providerStoreId: "store-semi-1",
    providerStoreName: "Temu US",
    siteCode: "US",
    platformSpu: "spu-1001",
    productTitle: "Test product",
    sourceDate: "2026-08-19",
    impressions: 1000,
    clicks: 125,
    visitors: 100,
    pageViews: null,
    addToCartUsers: 20,
    favoriteUsers: null,
    paidOrders: 8,
    paidUnits: null,
    allPaidBuyers: 10,
    detailPaidBuyers: 6
  }]);

  const chinese = extractor.extractTrafficRows([{
    "店铺ID": "store-semi-1",
    "站点": "DE",
    "平台SPU": "spu-2001",
    "日期": "2026/08/18",
    "商品曝光量": "1,200",
    "商品点击量": "0",
    "商品访客数": "0",
    "商品加购人数": "-"
  }]);
  assert.equal(chinese[0].sourceDate, "2026-08-18");
  assert.equal(chinese[0].impressions, 1200);
  assert.equal(chinese[0].clicks, 0);
  assert.equal(chinese[0].addToCartUsers, null);

  const visibleProductAnalysis = extractor.extractTrafficRows([{
    "店铺/区域": "示例店铺\n美国",
    "平台SPU": "spu-dom-1",
    "品名/SKU": "示例商品\nSKU-1",
    "统计时间": "2026-08-30",
    "商品曝光量": "2,000",
    "商品点击量": "120",
    "商品访客数": "90",
    "商品加购人数": "18",
    "全部支付买家数": "9"
  }]);
  assert.deepEqual(visibleProductAnalysis, [{
    providerStoreId: "page:示例店铺",
    providerStoreName: "示例店铺",
    siteCode: "美国",
    platformSpu: "spu-dom-1",
    productTitle: "示例商品\nSKU-1",
    sourceDate: "2026-08-30",
    impressions: 2000,
    clicks: 120,
    visitors: 90,
    pageViews: null,
    addToCartUsers: 18,
    favoriteUsers: null,
    paidOrders: null,
    paidUnits: null,
    allPaidBuyers: 9,
    detailPaidBuyers: null
  }], "visible Temu product analysis rows must normalize composite store/region and statistics time");

  const missingIdentity = extractor.extractTrafficRows([{ impressions: 100, clicks: 10 }]);
  assert.deepEqual(missingIdentity, [], "partial records must be rejected instead of guessed");

  const manifest = JSON.parse(fs.readFileSync(
    path.join(__dirname, "../../browser-extension/lingxing-traffic/manifest.json"),
    "utf8"
  ));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.permissions.includes("cookies"), false);
  assert.equal(manifest.permissions.includes("debugger"), false);
  assert.equal(manifest.permissions.includes("clipboardRead"), false);
  assert.equal(manifest.host_permissions.some((value) => value.includes("temu.com")), false);
  assert.equal(manifest.host_permissions.includes("https://frame.heciai.net/*"), true);
  assert.equal(manifest.permissions.includes("alarms"), true);
  assert.equal(manifest.background.service_worker, "collectorBackground.js");
  const frameBridge = manifest.content_scripts.find((script) => script.js.includes("frameBridge.js"));
  assert.equal(frameBridge.matches.includes("https://frame.heciai.net/*"), true);
  assert.equal(frameBridge.matches.some((value) => value === "https://*.heciai.net/*"), false);

  const popupHtml = fs.readFileSync(
    path.join(__dirname, "../../browser-extension/lingxing-traffic/popup.html"),
    "utf8"
  );
  assert.equal(popupHtml.includes('value="https://frame.heciai.net"'), true);

  assert.equal(capturePolicy.isEligibleJsonResponse(
    "https://erp.lingxing.com/api/report/list",
    "application/json;charset=UTF-8"
  ), true, "opaque Lingxing report endpoints must not be filtered out by guessed route names");
  assert.equal(capturePolicy.isEligibleJsonResponse(
    "https://gw.lingxingerp.com/api/report/list",
    "application/json;charset=UTF-8"
  ), true, "the Lingxing ERP web gateway must be inspected");
  assert.equal(capturePolicy.isEligibleJsonResponse(
    "https://seller.temu.com/api/report/list",
    "application/json"
  ), false);
  assert.equal(capturePolicy.isEligibleJsonResponse(
    "https://erp.lingxing.com/api/report/list",
    "text/html"
  ), false);
  assert.equal(capturePolicy.isEligibleJsonResponse(
    "https://erp.lingxing.com/api/report/list",
    "text/plain;charset=UTF-8"
  ), true, "Lingxing JSON transported as text/plain must still be inspected");
  assert.equal(
    capturePolicy.safeEndpoint("https://erp.lingxing.com/api/report/list?token=secret#part"),
    "https://erp.lingxing.com/api/report/list"
  );

  const diagnostic = diagnostics.describePayload({
    code: 0,
    data: {
      records: [{
        storeId: "secret-store-1001",
        spuId: "secret-spu-2001",
        exposureNum: 12345,
        token: "must-never-appear"
      }],
      total: 1
    }
  });
  assert.deepEqual(diagnostic, {
    type: "object",
    keys: ["code", "data"],
    children: {
      code: { type: "number" },
      data: {
        type: "object",
        keys: ["records", "total"],
        children: {
          records: {
            type: "array",
            lengthBucket: "1",
            item: {
              type: "object",
              keys: ["exposureNum", "spuId", "storeId", "token"]
            }
          },
          total: { type: "number" }
        }
      }
    }
  });
  const diagnosticText = JSON.stringify(diagnostic);
  assert.equal(diagnosticText.includes("secret-store-1001"), false);
  assert.equal(diagnosticText.includes("secret-spu-2001"), false);
  assert.equal(diagnosticText.includes("12345"), false);
  assert.equal(diagnosticText.includes("must-never-appear"), false);

  const report = diagnosticReport.buildDiagnosticReport({
    pageUrl: "https://erp.lingxing.com/erp/mmulti/TemuProductAnalysis?store=secret-store",
    inspectedResponses: 2,
    visibleTableHeaders: ["统计时间", "销量", "商品曝光量", "商品点击量"],
    inspections: [
      { endpoint: "https://erp.lingxing.com/api/report/list", diagnostic },
      { endpoint: "https://erp.lingxing.com/api/report/list", diagnostic }
    ]
  });
  assert.equal(report.pagePath, "/erp/mmulti/TemuProductAnalysis");
  assert.equal(report.inspections.length, 1, "identical response shapes must be deduplicated");
  assert.deepEqual(report.visibleTableHeaders, ["商品曝光量", "商品点击量", "统计时间", "销量"]);
  assert.equal(JSON.stringify(report).includes("secret-store"), false);

  assert.deepEqual(collectorWorkflow.nextAction({
    request: { id: "refresh-1", status: "claimed" },
    collectorId: "fixed-pc",
    lingxingTab: null,
    preview: null
  }), {
    type: "fail",
    requestId: "refresh-1",
    collectorId: "fixed-pc",
    errorCode: "LINGXING_TAB_UNAVAILABLE"
  });
  assert.deepEqual(collectorWorkflow.nextAction({
    request: { id: "refresh-1", status: "claimed" },
    collectorId: "fixed-pc",
    lingxingTab: { id: 7 },
    preview: {
      sourcePageUrl: "https://erp.lingxing.com/erp/mmulti/TemuProductAnalysis",
      capturedAt: "2026-08-31T10:00:00.000Z",
      rows
    }
  }), {
    type: "import",
    requestId: "refresh-1",
    collectorId: "fixed-pc",
    batch: {
      sourcePageUrl: "https://erp.lingxing.com/erp/mmulti/TemuProductAnalysis",
      capturedAt: "2026-08-31T10:00:00.000Z",
      rows
    }
  });
  assert.equal(collectorWorkflow.isLingxingReportUrl(
    "https://erp.lingxing.com/erp/mmulti/TemuProductAnalysis?store=1"
  ), true);
  assert.equal(collectorWorkflow.isLingxingReportUrl(
    "https://erp.lingxing.com/erp/orders"
  ), false);
  assert.deepEqual(collectorWorkflow.resumeAction({ request: { id: "refresh-1" } }), { type: "capture" });
  assert.deepEqual(collectorWorkflow.resumeAction(null), { type: "poll" });
  const reportTabs = [
    { id: 7, url: "https://erp.lingxing.com/erp/mmulti/TemuProductAnalysis?store=one" },
    { id: 8, url: "https://erp.lingxing.com/erp/mmulti/TemuProductAnalysis?store=two" }
  ];
  assert.equal(collectorWorkflow.claimedLingxingTab(reportTabs, 8).id, 8);
  assert.equal(collectorWorkflow.claimedLingxingTab(reportTabs, 9), null);
  assert.equal(collectorWorkflow.previewLingxingTab(
    { id: 1, url: "http://localhost:3000/" },
    reportTabs
  ).id, 7, "popup must find an open Lingxing report when the active tab is FRAME");
  assert.equal(collectorWorkflow.previewLingxingTab(reportTabs[1], reportTabs).id, 8,
    "popup must prefer the active Lingxing report tab");

  const popupEvents = [];
  let previewAttempt = 0;
  const recoveredPreview = await popupBridge.readPreview({
    async sendPreview() {
      previewAttempt += 1;
      popupEvents.push(`send-${previewAttempt}`);
      if (previewAttempt === 1) throw new Error("Could not establish connection. Receiving end does not exist.");
      return { ok: true, rows: [{ platformSpu: "spu-1" }] };
    },
    async injectScripts() { popupEvents.push("inject"); }
  });
  assert.deepEqual(popupEvents, ["send-1", "inject", "send-2"],
    "missing receiver must inject once before one retry");
  assert.equal(recoveredPreview.rows[0].platformSpu, "spu-1");

  console.log(JSON.stringify({ ok: true, cases: 48 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
