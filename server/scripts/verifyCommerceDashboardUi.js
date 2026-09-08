const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const {
  apiRequestOptions,
  canRequestTrafficRefresh,
  canTriggerSync,
  createLatestRequestGate,
  formatMetric,
  priceLabel,
  shouldPollTrafficRefresh,
  statusCopy,
  trafficRefreshRequestOptions,
  trafficRefreshStatusPath
} = require("../../commerceDashboard");

assert.equal(typeof apiRequestOptions, "function",
  "commerce writes must expose one object-body request boundary");
assert.deepEqual(apiRequestOptions("POST", { platformSpus: ["SPU-1"] }), {
  method: "POST",
  body: { platformSpus: ["SPU-1"] }
}, "apiRequest must receive an object body so it serializes commerce writes exactly once");

assert.match(html, /data-view="commerce"/, "sidebar must link to the commerce dashboard");
assert.match(html, /id="commerceView"/, "commerce view landmark must exist");
for (const landmark of [
  "commerceStoreFilter",
  "commerceListingFilter",
  "commerceFromFilter",
  "commerceToFilter",
  "commerceSyncStatus",
  "commerceTrendChart",
  "commerceMainImageTimeline"
]) {
  assert.equal(html.includes(`id="${landmark}"`), true, `${landmark} must be present`);
}
for (const label of ["主图使用历史"]) {
  assert.equal(html.includes(label), true, `${label} must be visible`);
}
for (const label of ["当前供货价", "近 30 天销量", "订单量", "销售额"]) {
  assert.equal(html.includes(label), false, `${label} must stay hidden until its data source is connected`);
}
assert.equal(html.includes("自有店铺流量可通过只读采集插件导入"), true);
assert.equal(html.includes("测试数据"), true, "fixture mode needs an explicit test-data banner");
assert.equal(html.includes("已在 Temu 后台完成主图更换"), true, "deployment form needs explicit live confirmation");
assert.equal(formatMetric(null), "—");
assert.equal(formatMetric(0), "0");
assert.equal(statusCopy("permission_missing"), "缺少接口权限");
assert.equal(priceLabel({ metricDefinition: "temu_supply_price" }), "当前供货价");
assert.equal(canTriggerSync({ role: "designer" }), false);
assert.equal(canTriggerSync({ role: "admin" }), true);
assert.equal(canRequestTrafficRefresh({ role: "designer" }), true);
assert.equal(canRequestTrafficRefresh({ role: "reviewer" }), true);
assert.equal(canRequestTrafficRefresh(null), false);
assert.equal(statusCopy("queued"), "等待固定采集机");
assert.equal(statusCopy("claimed"), "固定采集机正在刷新");
assert.equal(statusCopy("succeeded"), "数据刷新成功");
assert.equal(shouldPollTrafficRefresh("queued"), true);
assert.equal(shouldPollTrafficRefresh("claimed"), true);
assert.equal(shouldPollTrafficRefresh("succeeded"), false);
assert.equal(shouldPollTrafficRefresh("failed"), false);
assert.equal(trafficRefreshStatusPath("refresh/one"), "/api/commerce/traffic-refresh-requests/refresh%2Fone");
assert.deepEqual(trafficRefreshRequestOptions(), { method: "POST", body: {} },
  "apiRequest must receive an object so it serializes the refresh body exactly once");

const gate = createLatestRequestGate();
const first = gate.next();
const second = gate.next();
assert.equal(gate.isCurrent(first), false, "older filter responses must be suppressed");
assert.equal(gate.isCurrent(second), true);

console.log(JSON.stringify({ ok: true, cases: 22 }, null, 2));
