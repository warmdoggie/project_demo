importScripts("collectorWorkflow.js");

const POLL_ALARM = "frame-lingxing-collector-poll";
const CAPTURE_ALARM = "frame-lingxing-collector-capture";
const FRAME_URLS = [
  "https://frame.heciai.net/*",
  "http://localhost/*",
  "http://127.0.0.1/*"
];

async function collectorId() {
  const stored = await chrome.storage.local.get("collectorId");
  if (stored.collectorId) return stored.collectorId;
  const value = crypto.randomUUID();
  await chrome.storage.local.set({ collectorId: value });
  return value;
}

async function send(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    return null;
  }
}

async function frameTabs() {
  return chrome.tabs.query({ url: FRAME_URLS });
}

async function lingxingTab() {
  return (await chrome.tabs.query({ url: ["https://erp.lingxing.com/*"] }))
    .find((tab) => globalThis.FrameLingxingCollectorWorkflow.isLingxingReportUrl(tab.url)) || null;
}

async function clearActiveRefresh() {
  await chrome.storage.local.remove("activeTrafficRefresh");
}

async function failRefresh(active, errorCode) {
  const { collectorToken } = await chrome.storage.local.get("collectorToken");
  for (const tab of await frameTabs()) {
    const result = await send(tab.id, {
      type: "FRAME_TRAFFIC_REFRESH_FAIL",
      requestId: active.request.id,
      collectorId: active.collectorId,
      errorCode,
      collectorToken
    });
    if (result?.ok) break;
  }
  await clearActiveRefresh();
}

async function poll() {
  const stored = await chrome.storage.local.get("activeTrafficRefresh");
  if (globalThis.FrameLingxingCollectorWorkflow.resumeAction(stored.activeTrafficRefresh).type === "capture") {
    chrome.alarms.create(CAPTURE_ALARM, { delayInMinutes: 0.1 });
    return;
  }
  const { collectorToken } = await chrome.storage.local.get("collectorToken");
  if (!collectorToken) return;
  const id = await collectorId();
  let claimed = null;
  let targetFrameTab = null;
  for (const tab of await frameTabs()) {
    const result = await send(tab.id, {
      type: "FRAME_TRAFFIC_REFRESH_CLAIM",
      collectorId: id,
      collectorToken
    });
    if (result?.ok) {
      claimed = result;
      targetFrameTab = tab;
      break;
    }
  }
  if (!targetFrameTab) return;
  if (!claimed?.ok || !claimed.refreshRequest) return;
  const targetLingxingTab = await lingxingTab();
  const action = globalThis.FrameLingxingCollectorWorkflow.nextAction({
    request: claimed.refreshRequest,
    collectorId: id,
    lingxingTab: targetLingxingTab,
    preview: null
  });
  if (action.type === "fail") {
    await send(targetFrameTab.id, {
      type: "FRAME_TRAFFIC_REFRESH_FAIL",
      requestId: action.requestId,
      collectorId: action.collectorId,
      errorCode: action.errorCode,
      collectorToken
    });
    return;
  }
  await chrome.storage.local.set({
    activeTrafficRefresh: {
      request: claimed.refreshRequest,
      collectorId: id,
      lingxingTabId: targetLingxingTab.id,
      attempts: 0
    }
  });
  await chrome.tabs.reload(targetLingxingTab.id);
  chrome.alarms.create(CAPTURE_ALARM, { delayInMinutes: 0.15 });
}

async function capture() {
  const stored = await chrome.storage.local.get("activeTrafficRefresh");
  const active = stored.activeTrafficRefresh;
  if (!active) return;
  let currentClaimedTab = null;
  try {
    currentClaimedTab = await chrome.tabs.get(active.lingxingTabId);
  } catch {
    currentClaimedTab = null;
  }
  const targetLingxingTab = globalThis.FrameLingxingCollectorWorkflow.claimedLingxingTab(
    currentClaimedTab ? [currentClaimedTab] : [],
    active.lingxingTabId
  );
  if (!targetLingxingTab) {
    await failRefresh(active, "LINGXING_TAB_UNAVAILABLE");
    return;
  }
  const preview = await send(targetLingxingTab.id, { type: "FRAME_TRAFFIC_PREVIEW" });
  const action = globalThis.FrameLingxingCollectorWorkflow.nextAction({
    request: active.request,
    collectorId: active.collectorId,
    lingxingTab: { id: active.lingxingTabId },
    preview: preview?.ok ? preview : null
  });
  if (action.type === "wait" && active.attempts < 2) {
    active.attempts += 1;
    await chrome.storage.local.set({ activeTrafficRefresh: active });
    chrome.alarms.create(CAPTURE_ALARM, { delayInMinutes: 0.15 });
    return;
  }
  if (action.type !== "import") {
    await failRefresh(active, "LINGXING_PAGE_DATA_UNAVAILABLE");
    return;
  }
  const { collectorToken } = await chrome.storage.local.get("collectorToken");
  let result = null;
  for (const tab of await frameTabs()) {
    const candidate = await send(tab.id, {
      type: "FRAME_TRAFFIC_REFRESH_IMPORT",
      requestId: action.requestId,
      collectorId: action.collectorId,
      batch: action.batch,
      collectorToken
    });
    if (candidate?.ok) {
      result = candidate;
      break;
    }
  }
  if (!result?.ok) {
    await failRefresh(active, "FRAME_IMPORT_FAILED");
    return;
  }
  await clearActiveRefresh();
}

function ensurePollAlarm() {
  chrome.alarms.create(POLL_ALARM, { periodInMinutes: 1 });
}

chrome.runtime.onInstalled.addListener(ensurePollAlarm);
chrome.runtime.onStartup.addListener(() => {
  ensurePollAlarm();
  void poll();
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === POLL_ALARM) void poll();
  if (alarm.name === CAPTURE_ALARM) void capture();
});

ensurePollAlarm();
void poll();
