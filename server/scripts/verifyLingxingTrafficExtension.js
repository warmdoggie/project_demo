const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const extractor = require("../../browser-extension/lingxing-traffic/extractor");
const capturePolicy = require("../../browser-extension/lingxing-traffic/capturePolicy");
const diagnostics = require("../../browser-extension/lingxing-traffic/diagnostics");
const diagnosticReport = require("../../browser-extension/lingxing-traffic/diagnosticReport");

async function main() {
  const rows = extractor.extractTrafficRows({
    data: {
      records: [{
        storeId: "store-semi-1",
        siteCode: "US",
        spuId: "spu-1001",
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
    siteCode: "US",
    platformSpu: "spu-1001",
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

  console.log(JSON.stringify({ ok: true, cases: 29 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
