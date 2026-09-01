require("../../server/config/env");

const readline = require("node:readline/promises");
const { stdin, stdout } = require("node:process");
const { readCollectorConfig } = require("./config");
const { findReportPage, launchLingxingBrowser } = require("./lingxingBrowser");

function safePageLocation(page) {
  try {
    const url = new URL(page.url());
    return `${url.origin}${url.pathname}`;
  } catch {
    return "unknown";
  }
}

async function main() {
  const config = readCollectorConfig();
  const { context } = await launchLingxingBrowser({
    profileDir: config.profileDir,
    reportUrl: config.reportUrl,
    executablePath: config.executablePath
  });
  const prompt = readline.createInterface({ input: stdin, output: stdout });
  try {
    console.log("请在打开的 Chrome 中登录专用领星只读账号，并进入 Temu 产品表现页面。");
    await prompt.question("确认页面已显示数据后，按 Enter 保存此固定采集会话：");
    const reportPage = findReportPage(context.pages());
    if (!reportPage) {
      const locations = context.pages().map(safePageLocation).join(", ") || "none";
      const error = new Error(`未检测到当前采集窗口中的 Temu 产品表现页面；已检测页面：${locations}`);
      error.code = "LINGXING_LOGIN_NOT_CONFIRMED";
      throw error;
    }
    console.log(`领星会话已保存在：${config.profileDir}`);
    console.log(`当前页面：${reportPage.url()}`);
  } finally {
    prompt.close();
    await context.close();
  }
}

main().catch((error) => {
  console.error(`[lingxing-collector] login setup failed (${error.code || error.message})`);
  process.exit(1);
});
