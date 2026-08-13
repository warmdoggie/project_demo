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
  throw new Error("Chrome or Edge is required for sidebar layout verification");
}

async function main() {
  const browser = await findBrowser();
  const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "frame-sidebar-scroll-"));
  try {
    const fixture = path.join(temporaryRoot, "fixture.html");
    const stylesheet = pathToFileURL(path.join(projectRoot, "styles.css")).href;
    const sourceHtml = await fs.readFile(path.join(projectRoot, "index.html"), "utf8");
    const withoutScripts = sourceHtml.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
    const withStylesheet = withoutScripts.replace('href="styles.css"', `href="${stylesheet}"`);
    const inspection = `<style>
      .app-shell { display: block !important; padding: 0 !important; }
      .sidebar { width: 234px !important; }
      .sidebar-scroll-area { scrollbar-gutter: stable; }
    </style><pre id="sidebarScrollResult"></pre><script>
      const nav = document.querySelector('.nav-list');
      for (let index = 0; index < 18; index += 1) {
        const item = document.createElement('button');
        item.className = 'nav-item';
        item.textContent = 'Overflow item ' + (index + 1);
        nav.append(item);
      }
      const sidebar = document.querySelector('.sidebar');
      const scrollArea = document.querySelector('.sidebar-scroll-area');
      const account = document.querySelector('.user-card');
      document.querySelector('#sidebarScrollResult').textContent = JSON.stringify({
        scrollAreaExists: Boolean(scrollArea),
        scrollOverflowY: scrollArea ? getComputedStyle(scrollArea).overflowY : null,
        scrollIsScrollable: scrollArea ? scrollArea.scrollHeight > scrollArea.clientHeight : false,
        accountVisible: account.getBoundingClientRect().bottom <= sidebar.getBoundingClientRect().bottom,
        accountOutsideScroll: account.parentElement === sidebar,
        accountDoesNotShrink: getComputedStyle(account).flexShrink === '0'
      });
    </script>`;
    await fs.writeFile(fixture, withStylesheet.replace("</body>", `${inspection}</body>`), "utf8");

    const result = spawnSync(browser, [
      "--headless=new", "--disable-gpu", "--no-first-run", "--allow-file-access-from-files",
      `--user-data-dir=${path.join(temporaryRoot, "profile")}`, "--window-size=800,560",
      "--dump-dom", pathToFileURL(fixture).href
    ], { encoding: "utf8", timeout: 30000 });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(result.stderr || `Browser exited with ${result.status}`);
    const match = result.stdout.match(/<pre id="sidebarScrollResult">([^<]+)<\/pre>/);
    if (!match) throw new Error("Computed sidebar layout result was not rendered");
    assert.deepEqual(JSON.parse(match[1].replaceAll("&quot;", '"')), {
      scrollAreaExists: true,
      scrollOverflowY: "auto",
      scrollIsScrollable: true,
      accountVisible: true,
      accountOutsideScroll: true,
      accountDoesNotShrink: true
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
