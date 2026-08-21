const statusNode = document.querySelector("#status");
const syncButton = document.querySelector("#sync");
const copyDiagnosticButton = document.querySelector("#copyDiagnostic");
const frameUrlInput = document.querySelector("#frameUrl");
let preview = null;

function setStatus(text, type) {
  statusNode.textContent = text;
  statusNode.className = type || "";
}

async function activeTab() {
  return (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
}

async function loadPreview() {
  const saved = await chrome.storage.local.get("frameUrl");
  if (saved.frameUrl) frameUrlInput.value = saved.frameUrl;
  const tab = await activeTab();
  if (!tab?.url?.startsWith("https://erp.lingxing.com/")) {
    throw new Error("请先打开领星 ERP 的 Temu 产品表现页面，再点击插件。");
  }
  preview = await chrome.tabs.sendMessage(tab.id, { type: "FRAME_TRAFFIC_PREVIEW" });
  if (!preview?.ok) throw new Error("无法读取当前领星页面，请刷新页面后重试。");
  const rows = preview.rows || [];
  const dates = rows.map((row) => row.sourceDate).sort();
  document.querySelector("#rowCount").textContent = String(rows.length);
  document.querySelector("#spuCount").textContent = String(new Set(rows.map((row) => row.platformSpu)).size);
  document.querySelector("#dateRange").textContent = dates.length ? `${dates[0]} ～ ${dates.at(-1)}` : "—";
  document.querySelector("#responseCount").textContent = String(preview.inspectedResponses || 0);
  copyDiagnosticButton.disabled = !preview.diagnosticReport;
  if (!rows.length) {
    if (preview.inspectedResponses > 0) {
      throw new Error(`已扫描 ${preview.inspectedResponses} 个领星 JSON 响应，但字段尚未匹配。请截图此窗口和产品表现表格。`);
    }
    throw new Error("未扫描到领星 JSON 响应。请进入产品表现的流量明细，并刷新页面让数据重新加载。");
  }
  syncButton.disabled = false;
  setStatus("数据已在本机预览，确认后才会写入 FRAME。", "success");
}

async function sync() {
  syncButton.disabled = true;
  setStatus("正在导入…");
  const frameOrigin = new URL(frameUrlInput.value).origin;
  await chrome.storage.local.set({ frameUrl: frameOrigin });
  const tabs = await chrome.tabs.query({});
  const frameTab = tabs.find((tab) => {
    try { return new URL(tab.url).origin === frameOrigin; } catch { return false; }
  });
  if (!frameTab) throw new Error(`请先打开并登录 FRAME：${frameOrigin}`);
  const result = await chrome.tabs.sendMessage(frameTab.id, {
    type: "FRAME_TRAFFIC_IMPORT",
    batch: preview
  });
  if (!result?.ok) throw new Error(result?.error || "FRAME 导入失败");
  setStatus(`导入完成：更新 ${result.batch.importedCount} 条，未变化 ${result.batch.unchangedCount} 条。`, "success");
}

syncButton.addEventListener("click", () => sync().catch((error) => {
  setStatus(error.message, "error");
  syncButton.disabled = false;
}));

copyDiagnosticButton.addEventListener("click", async () => {
  if (!preview?.diagnosticReport) return;
  try {
    await navigator.clipboard.writeText(JSON.stringify(preview.diagnosticReport, null, 2));
    setStatus("脱敏诊断已复制，可直接发送给开发人员。", "success");
  } catch {
    setStatus("复制失败，请重新打开插件后重试。", "error");
  }
});

loadPreview().catch((error) => setStatus(error.message, "error"));
