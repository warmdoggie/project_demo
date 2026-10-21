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
  throw new Error("Chrome or Edge is required for dock layout verification");
}

async function main() {
  const browser = await findBrowser();
  const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "frame-dock-scroll-"));
  try {
    const fixture = path.join(temporaryRoot, "fixture.html");
    const stylesheet = pathToFileURL(path.join(projectRoot, "styles.css")).href;
    const sourceHtml = await fs.readFile(path.join(projectRoot, "index.html"), "utf8");
    const withoutScripts = sourceHtml.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
    const withStylesheet = withoutScripts.replace('href="styles.css"', `href="${stylesheet}"`);
    const inspection = `<pre id="dockScrollResult"></pre><script>
      const dock = document.querySelector('.app-dock');
      const nav = document.querySelector('.nav-list');
      const account = document.querySelector('.user-card');
      const dockRect = dock.getBoundingClientRect();
      const accountRect = account.getBoundingClientRect();
      const result = {
        sidebarRemoved: !document.querySelector('.sidebar'),
        dockFixed: getComputedStyle(dock).position === 'fixed',
        dockInsideViewport: dockRect.left >= 0 && dockRect.right <= innerWidth && dockRect.bottom <= innerHeight,
        navFitsOrScrollsHorizontally: nav.scrollWidth <= nav.clientWidth || getComputedStyle(nav).overflowX === 'auto',
        accountVisible: accountRect.width > 0 && accountRect.left >= dockRect.left && accountRect.right <= dockRect.right,
        pageDoesNotOverflowHorizontally: document.documentElement.scrollWidth <= innerWidth
      };
      document.body.dataset.view = 'singleConversation';
      const group = document.querySelector('[data-generation-task-group="single_conversation"]');
      const count = group.querySelector('[data-task-group-count]');
      count.hidden = false;
      count.textContent = '143';
      const header = group.querySelector('.generation-task-group-heading');
      const trash = group.querySelector('[data-task-group-delete-all]');
      result.mobileBulkHeaderFits = header.scrollWidth <= header.clientWidth;
      result.mobileBulkTrashInsideHeader = trash.getBoundingClientRect().right <= header.getBoundingClientRect().right;
      result.mobileBulkHeaderInsideTrack = header.getBoundingClientRect().width <= 132;
      const title = header.querySelector('strong').getBoundingClientRect();
      const icon = trash.getBoundingClientRect();
      result.mobileBulkTitleNotOverlappingTrash = title.right <= icon.left || title.bottom <= icon.top || title.top >= icon.bottom;
      const countRect = count.getBoundingClientRect();
      result.mobileBulkCountNotOverlappingTrash = countRect.right <= icon.left || countRect.bottom <= icon.top || countRect.top >= icon.bottom;
      document.querySelector('#dockScrollResult').textContent = JSON.stringify(result);
    </script>`;
    await fs.writeFile(fixture, withStylesheet.replace("</body>", `${inspection}</body>`), "utf8");

    const result = spawnSync(browser, [
      "--headless=new", "--disable-gpu", "--no-first-run", "--allow-file-access-from-files",
      `--user-data-dir=${path.join(temporaryRoot, "profile")}`, "--window-size=390,844",
      "--dump-dom", pathToFileURL(fixture).href
    ], { encoding: "utf8", timeout: 30000 });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(result.stderr || `Browser exited with ${result.status}`);
    const match = result.stdout.match(/<pre id="dockScrollResult">([^<]+)<\/pre>/);
    if (!match) throw new Error("Computed dock layout result was not rendered");
    assert.deepEqual(JSON.parse(match[1].replaceAll("&quot;", '"')), {
      sidebarRemoved: true,
      dockFixed: true,
      dockInsideViewport: true,
      navFitsOrScrollsHorizontally: true,
      accountVisible: true,
      pageDoesNotOverflowHorizontally: true,
      mobileBulkHeaderFits: true,
      mobileBulkTrashInsideHeader: true,
      mobileBulkHeaderInsideTrack: true,
      mobileBulkTitleNotOverlappingTrash: true,
      mobileBulkCountNotOverlappingTrash: true
    });
    process.stdout.write(`${JSON.stringify({ ok: true })}\n`);
  } finally {
    await fs.rm(temporaryRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
