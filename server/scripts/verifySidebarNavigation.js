const assert = require("assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { pathToFileURL } = require("url");

const projectRoot = path.join(__dirname, "..", "..");
const browserCandidates = [
  process.env.CHROME_PATH,
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe"
].filter(Boolean);

async function findBrowser() {
  for (const candidate of browserCandidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch { /* try the next installed browser */ }
  }
  throw new Error("Chrome or Edge is required for sidebar navigation verification");
}

async function main() {
  const browser = await findBrowser();
  const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "frame-sidebar-navigation-"));
  try {
    const fixture = path.join(temporaryRoot, "fixture.html");
    const sourceHtml = await fs.readFile(path.join(projectRoot, "index.html"), "utf8");
    const withoutScripts = sourceHtml.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
    const inspection = `<pre id="sidebarNavigationResult"></pre><script>
      const labels = [...document.querySelectorAll('.nav-list .nav-item')]
        .filter((item) => !item.hidden)
        .map((item) => item.getAttribute('aria-label'));
      document.querySelector('#sidebarNavigationResult').textContent = JSON.stringify(labels);
    </script>`;
    await fs.writeFile(fixture, withoutScripts.replace("</body>", `${inspection}</body>`), "utf8");

    const result = spawnSync(browser, [
      "--headless=new", "--disable-gpu", "--no-first-run",
      `--user-data-dir=${path.join(temporaryRoot, "profile")}`,
      "--dump-dom", pathToFileURL(fixture).href
    ], { encoding: "utf8", timeout: 30000 });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(result.stderr || `Browser exited with ${result.status}`);

    const match = result.stdout.match(/<pre id="sidebarNavigationResult">([^<]+)<\/pre>/);
    if (!match) throw new Error("Rendered sidebar navigation result was not found");
    const labels = JSON.parse(match[1].replaceAll("&quot;", '"'));
    assert(labels.includes("AI 视觉研究"), "Sidebar should retain AI 视觉研究");
    assert(labels.includes("保存历史"), "Sidebar should retain 保存历史");
    assert(labels.includes("美工工作台"), "Sidebar should retain 美工工作台");
    assert(!labels.some((label) => label?.includes("严格标注模式")), "Sidebar should not expose 严格标注模式");
    assert(!labels.includes("审核返修"), "Sidebar should not expose 审核返修");
    process.stdout.write(`${JSON.stringify({ ok: true })}\n`);
  } finally {
    await fs.rm(temporaryRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
