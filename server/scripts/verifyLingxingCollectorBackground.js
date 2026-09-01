const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const workflow = require("../../browser-extension/lingxing-traffic/collectorWorkflow");

async function main() {
  const alarms = [];
  const alarmListeners = [];
  const storage = { collectorToken: "synthetic-fixed-collector-token-123456" };
  const reloaded = [];
  const imports = [];
  let reportOrder = [7, 8];
  const reportTabs = {
    7: { id: 7, url: "https://erp.lingxing.com/erp/mmulti/TemuProductAnalysis?store=one" },
    8: { id: 8, url: "https://erp.lingxing.com/erp/mmulti/TemuProductAnalysis?store=two" }
  };
  const chrome = {
    alarms: {
      create(name) { alarms.push(name); },
      onAlarm: { addListener(listener) { alarmListeners.push(listener); } }
    },
    runtime: {
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} }
    },
    storage: {
      local: {
        async get(keys) {
          if (typeof keys === "string") return { [keys]: storage[keys] };
          return { ...storage };
        },
        async set(value) { Object.assign(storage, value); },
        async remove(key) { delete storage[key]; }
      }
    },
    tabs: {
      async query({ url }) {
        if (url.includes("https://erp.lingxing.com/*")) return reportOrder.map((id) => reportTabs[id]);
        return [{ id: 1, url: "https://frame.heciai.net/" }];
      },
      async get(id) { return reportTabs[id]; },
      async reload(id) { reloaded.push(id); reportOrder = [8, 7]; },
      async sendMessage(id, message) {
        if (message.type === "FRAME_TRAFFIC_REFRESH_CLAIM") {
          return { ok: true, refreshRequest: { id: "refresh-1", status: "claimed" } };
        }
        if (message.type === "FRAME_TRAFFIC_PREVIEW") {
          return {
            ok: true,
            sourcePageUrl: reportTabs[id].url,
            capturedAt: "2026-08-31T10:00:00.000Z",
            rows: [{ providerStoreId: `store-${id}`, siteCode: "US", platformSpu: `spu-${id}`, sourceDate: "2026-08-30", impressions: id }]
          };
        }
        if (message.type === "FRAME_TRAFFIC_REFRESH_IMPORT") {
          imports.push(message);
          return { ok: true };
        }
        return { ok: true };
      }
    }
  };
  const source = fs.readFileSync(
    path.join(__dirname, "../../browser-extension/lingxing-traffic/collectorBackground.js"),
    "utf8"
  );
  const context = {
    chrome,
    console,
    crypto: require("node:crypto").webcrypto,
    FrameLingxingCollectorWorkflow: workflow,
    importScripts() {}
  };
  context.globalThis = context;
  vm.runInNewContext(source, context, { filename: "collectorBackground.js" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(reloaded, [7], "claim must reload the initially selected report tab");
  assert.equal(storage.activeTrafficRefresh.lingxingTabId, 7);

  const onAlarm = alarmListeners[0];
  onAlarm({ name: "frame-lingxing-collector-capture" });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(imports.length, 1);
  assert.equal(imports[0].batch.rows[0].providerStoreId, "store-7",
    "capture must remain bound to the claimed report tab when tab order changes");
  assert.equal(storage.activeTrafficRefresh, undefined);

  console.log(JSON.stringify({ ok: true, cases: 5 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
