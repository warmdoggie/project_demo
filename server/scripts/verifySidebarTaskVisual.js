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
  throw new Error("Chrome or Edge is required for sidebar visual verification");
}

async function main() {
  const browser = await findBrowser();
  const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "frame-sidebar-task-visual-"));
  try {
    const profile = path.join(temporaryRoot, "profile");
    const fixture = path.join(temporaryRoot, "fixture.html");
    const stylesheet = pathToFileURL(path.join(projectRoot, "styles.css")).href;
    const html = `<!doctype html><html data-theme="day"><head><meta charset="utf-8"><link rel="stylesheet" href="${stylesheet}"><style>body{margin:0}.fixture{width:214px}.generation-task-group-panel{padding-left:8px}</style></head><body>
    <div class="fixture generation-task-group-panel">
      <button class="generation-task-new">＋ 新建套图</button>
      <article class="generation-task-entry" data-state="generating">
        <button class="generation-task-entry-copy"><strong>EYEBROW 美妆夏日场景与资产统一超长标题</strong><small>生成中 42% · 等待预览</small></button>
        <button class="generation-task-delete"><svg viewBox="0 0 24 24"><path d="M4 7h16"></path></svg></button>
      </article>
      <button class="generation-task-all">查看全部 18 个任务</button>
    </div>
    <pre id="result"></pre>
    <script>
      const style = (selector) => getComputedStyle(document.querySelector(selector));
      const row = style('.generation-task-entry');
      const copy = style('.generation-task-entry-copy');
      const title = style('.generation-task-entry strong');
      const status = style('.generation-task-entry small');
      const trash = style('.generation-task-delete');
      const trashIcon = style('.generation-task-delete svg');
      const newTask = style('.generation-task-new');
      const all = style('.generation-task-all');
      const fixture = document.querySelector('.fixture');
      const rowElement = document.querySelector('.generation-task-entry');
      const titleElement = document.querySelector('.generation-task-entry strong');
      const trashElement = document.querySelector('.generation-task-delete');
      const defaultTrashBackground = trash.backgroundColor;
      const defaultTrashColor = trash.color;
      trashElement.focus();
      const focusedTrash = style('.generation-task-delete');
      const focusedTrashBackground = focusedTrash.backgroundColor;
      const focusedTrashColor = focusedTrash.color;
      document.documentElement.dataset.theme = 'dark';
      const darkCopy = style('.generation-task-entry-copy');
      document.querySelector('#result').textContent = JSON.stringify({
        rowMinHeight: row.minHeight,
        rowPaddingTop: row.paddingTop,
        rowPaddingBottom: row.paddingBottom,
        copyBorderTopWidth: copy.borderTopWidth,
        copyBackgroundColor: copy.backgroundColor,
        copyBoxShadow: copy.boxShadow,
        copyPaddingTop: copy.paddingTop,
        titleFontSize: title.fontSize,
        titleFontWeight: title.fontWeight,
        statusFontSize: status.fontSize,
        statusFontWeight: status.fontWeight,
        trashWidth: trash.width,
        trashIconWidth: trashIcon.width,
        newTaskHeight: newTask.height,
        newTaskFontSize: newTask.fontSize,
        viewAllPaddingTop: all.paddingTop,
        viewAllPaddingRight: all.paddingRight,
        rowBorderTopWidth: row.borderTopWidth,
        fixtureOverflowX: fixture.scrollWidth > fixture.clientWidth,
        titleOverflows: titleElement.scrollWidth > titleElement.clientWidth,
        rowWithinFixture: rowElement.getBoundingClientRect().right <= fixture.getBoundingClientRect().right,
        focusBackgroundChanged: focusedTrashBackground !== defaultTrashBackground,
        focusColorChanged: focusedTrashColor !== defaultTrashColor,
        darkCopyBackgroundColor: darkCopy.backgroundColor,
        darkFixtureOverflowX: fixture.scrollWidth > fixture.clientWidth,
        darkRowWithinFixture: rowElement.getBoundingClientRect().right <= fixture.getBoundingClientRect().right
      });
    </script>
  </body></html>`;
    await fs.writeFile(fixture, html, "utf8");
    const result = spawnSync(browser, [
      "--headless=new", "--disable-gpu", "--no-first-run", "--allow-file-access-from-files",
      `--user-data-dir=${profile}`, "--dump-dom", pathToFileURL(fixture).href
    ], { encoding: "utf8", timeout: 30000 });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(result.stderr || `Browser exited with ${result.status}`);
    const match = result.stdout.match(/<pre id="result">([^<]+)<\/pre>/);
    if (!match) throw new Error("Computed style result was not rendered");
    const taskVisual = JSON.parse(match[1].replaceAll("&quot;", '"'));
    assert.deepEqual(taskVisual, {
      rowMinHeight: "48px",
      rowPaddingTop: "6px",
      rowPaddingBottom: "6px",
      copyBorderTopWidth: "0px",
      copyBackgroundColor: "rgba(0, 0, 0, 0)",
      copyBoxShadow: "none",
      copyPaddingTop: "0px",
      titleFontSize: "13px",
      titleFontWeight: "500",
      statusFontSize: "12px",
      statusFontWeight: "400",
      trashWidth: "26px",
      trashIconWidth: "14px",
      newTaskHeight: "30px",
      newTaskFontSize: "12px",
      viewAllPaddingTop: "7px",
      viewAllPaddingRight: "5px",
      rowBorderTopWidth: "1px",
      fixtureOverflowX: false,
      titleOverflows: true,
      rowWithinFixture: true,
      focusBackgroundChanged: true,
      focusColorChanged: true,
      darkCopyBackgroundColor: "rgba(0, 0, 0, 0)",
      darkFixtureOverflowX: false,
      darkRowWithinFixture: true
    });
    process.stdout.write(`${JSON.stringify({ ok: true, taskVisual }, null, 2)}\n`);
  } finally {
    await fs.rm(temporaryRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
