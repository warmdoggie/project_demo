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
    const page = await fs.readFile(path.join(projectRoot, "index.html"), "utf8");
    const conversationHeader = page.match(/data-generation-task-group="single_conversation">\s*(<div class="generation-task-group-heading">[^\n]+<\/div>)/)?.[1]
      .replace('data-task-group-count hidden>0', 'data-task-group-count>143').replace(' disabled>', '>');
    assert(conversationHeader, "Conversation tasks must expose a real bulk-delete header");
    const html = `<!doctype html><html data-theme="day"><head><meta charset="utf-8"><link rel="stylesheet" href="${stylesheet}"><style>body{margin:0}.fixture{width:214px}.generation-task-group-panel{padding-left:8px}.generation-task-entry{transition:none}</style></head><body>
    <div class="fixture generation-nav-group expanded" data-generation-task-group="sku_image">
      <button class="nav-item" data-task-workflow="sku_image"><span class="nav-label">AI SKU 图</span><b class="generation-task-count">2</b></button>
      <section class="generation-task-group-panel">
      <button class="generation-task-new">＋ 新建 SKU 图</button>
      <article class="generation-task-entry" data-state="generating" data-sku-task>
        <button class="generation-task-entry-copy"><strong>EYEBROW 美妆夏日场景与资产统一超长标题</strong><small>生成中 42% · 等待预览</small></button>
        <button class="generation-task-delete"><svg viewBox="0 0 24 24"><path d="M4 7h16"></path></svg></button>
      </article>
      <article class="generation-task-entry" data-state="completed">
        <button class="generation-task-entry-copy"><strong>Normal task</strong><small>Completed</small></button>
        <button class="generation-task-delete" aria-label="Delete normal task"></button>
      </article>
      <article class="generation-task-entry" data-state="failed">
        <button class="generation-task-entry-copy"><strong>Failed task</strong><small>Failed</small></button>
        <button class="generation-task-delete" aria-label="Delete failed task"></button>
      </article>
      <article class="generation-task-entry is-active" data-state="completed">
        <button class="generation-task-entry-copy" aria-current="true"><strong>Active task</strong><small>Completed</small></button>
        <button class="generation-task-delete" aria-label="Delete active task"></button>
      </article>
      <button class="generation-task-all">查看全部 18 个任务</button>
      </section>
    </div>
    <div id="bulk-header-fixture" style="width:214px">${conversationHeader}</div>
    <dialog class="generation-task-delete-dialog">
      <form method="dialog">
        <div class="generation-task-delete-heading">
          <span class="generation-task-delete-icon"><svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5"></path></svg></span>
          <h2>Delete this task?</h2>
        </div>
        <p class="generation-task-delete-copy"><strong class="generation-task-delete-name">Untitled suite</strong><span>Task will be removed from the list. This action cannot be undone.</span></p>
        <div class="generation-task-delete-actions">
          <button type="submit" value="cancel" data-cancel-task-delete>Cancel</button>
          <button type="button" class="danger-button" data-confirm-task-delete>Delete task</button>
        </div>
        <p class="generation-task-delete-feedback" aria-live="polite"></p>
      </form>
    </dialog>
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
      const normalRow = style('.generation-task-entry[data-state="completed"]');
      const failedRow = style('.generation-task-entry[data-state="failed"]');
      const activeRow = style('.generation-task-entry.is-active');
      const normalRowBackgroundColor = normalRow.backgroundColor;
      const normalRowBorderColor = normalRow.borderTopColor;
      const normalRowBoxShadow = normalRow.boxShadow;
      const generatingBorderDiffersFromNormal = row.borderTopColor !== normalRow.borderTopColor;
      const failedBorderDiffersFromNormal = failedRow.borderTopColor !== normalRow.borderTopColor;
      const activeBackgroundDiffersFromNormal = activeRow.backgroundColor !== normalRow.backgroundColor;
      const activeBorderDiffersFromNormal = activeRow.borderTopColor !== normalRow.borderTopColor;
      const activeShadowDiffersFromNormal = activeRow.boxShadow !== normalRow.boxShadow;
      const fixture = document.querySelector('.fixture');
      const rowElement = document.querySelector('.generation-task-entry');
      const titleElement = document.querySelector('.generation-task-entry strong');
      const copyElement = document.querySelector('.generation-task-entry-copy');
      const trashElement = document.querySelector('.generation-task-delete');
      const defaultTrashBackground = trash.backgroundColor;
      const defaultTrashColor = trash.color;
      trashElement.focus();
      const focusedTrash = style('.generation-task-delete');
      const focusedTrashBackground = focusedTrash.backgroundColor;
      const focusedTrashColor = focusedTrash.color;
      const dialogElement = document.querySelector('.generation-task-delete-dialog');
      dialogElement.showModal();
      const dialog = style('.generation-task-delete-dialog');
      const dialogName = style('.generation-task-delete-name');
      const dialogActions = style('.generation-task-delete-actions');
      const cancelAction = style('.generation-task-delete-actions button:first-child');
      const dangerAction = style('.generation-task-delete-actions .danger-button');
      const dialogBounds = dialogElement.getBoundingClientRect();
      const cancelElement = document.querySelector('.generation-task-delete-actions button:first-child');
      const dangerElement = document.querySelector('.generation-task-delete-actions .danger-button');
      cancelElement.focus();
      const focusedCancel = style('.generation-task-delete-actions button:first-child');
      document.documentElement.dataset.theme = 'dark';
      const darkCopy = style('.generation-task-entry-copy');
      const darkNormalRowBackgroundColor = style('.generation-task-entry[data-state="completed"]').backgroundColor;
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
        normalRowBackgroundColor,
        normalRowBorderColor,
        normalRowBoxShadow,
        generatingBorderDiffersFromNormal,
        failedBorderDiffersFromNormal,
        activeBackgroundDiffersFromNormal,
        activeBorderDiffersFromNormal,
        activeShadowDiffersFromNormal,
        fixtureOverflowX: fixture.scrollWidth > fixture.clientWidth,
        titleOverflows: titleElement.scrollWidth > titleElement.clientWidth,
        rowWithinFixture: rowElement.getBoundingClientRect().right <= fixture.getBoundingClientRect().right,
        focusBackgroundChanged: focusedTrashBackground !== defaultTrashBackground,
        focusColorChanged: focusedTrashColor !== defaultTrashColor,
        dialogWidth: dialog.width,
        dialogRadius: dialog.borderRadius,
        dialogPadding: dialog.paddingTop,
        dialogBackdropFilter: dialog.backdropFilter,
        dialogSurfaceIsOpaque: dialog.backgroundColor !== 'rgba(0, 0, 0, 0)',
        dialogActionsAlignment: dialogActions.justifyContent,
        dialogNameHasSurface: dialogName.backgroundColor !== 'rgba(0, 0, 0, 0)',
        dangerActionIsFilled: dangerAction.backgroundColor !== cancelAction.backgroundColor,
        actionGap: dialogActions.gap,
        cancelHeight: cancelAction.height,
        cancelRadius: cancelAction.borderRadius,
        cancelHasSurface: cancelAction.backgroundColor !== 'rgba(0, 0, 0, 0)',
        dangerHeight: dangerAction.height,
        dangerRadius: dangerAction.borderRadius,
        dangerTextIsWhite: dangerAction.color === 'rgb(255, 255, 255)',
        dangerHasShadow: dangerAction.boxShadow !== 'none',
        cancelFocusOutlineWidth: focusedCancel.outlineWidth,
        cancelFocusOutlineOffset: focusedCancel.outlineOffset,
        dialogWithinViewport: dialogBounds.left >= 16 && dialogBounds.right <= innerWidth - 16,
        narrowActionsEqual: innerWidth > 520 ? null : Math.abs(cancelElement.getBoundingClientRect().width - dangerElement.getBoundingClientRect().width) < 1,
        darkCopyBackgroundColor: darkCopy.backgroundColor,
        darkNormalRowBackgroundColor,
        darkDialogSurfaceIsOpaque: style('.generation-task-delete-dialog').backgroundColor !== 'rgba(0, 0, 0, 0)',
        darkFixtureOverflowX: fixture.scrollWidth > fixture.clientWidth,
        darkRowWithinFixture: rowElement.getBoundingClientRect().right <= fixture.getBoundingClientRect().right,
        skuGroupVisible: document.querySelector('[data-generation-task-group="sku_image"]').getBoundingClientRect().height > 0,
        skuTaskVisible: document.querySelector('[data-sku-task]').getBoundingClientRect().height > 0,
        skuTaskOverlapsDelete: copyElement.getBoundingClientRect().right > trashElement.getBoundingClientRect().left,
        bulkHeaderFits: document.querySelector('#bulk-header-fixture').scrollWidth <= 214,
        bulkTrashVisible: document.querySelector('[data-task-group-delete-all]').getBoundingClientRect().width >= 26,
        bulkTitleFits: document.querySelector('#bulk-header-fixture strong').getBoundingClientRect().right <= document.querySelector('[data-task-group-delete-all]').getBoundingClientRect().left
      });
    </script>
  </body></html>`;
    await fs.writeFile(fixture, html, "utf8");
    const renderFixture = (width) => spawnSync(browser, [
      "--headless=new", "--disable-gpu", "--no-first-run", "--allow-file-access-from-files",
      `--user-data-dir=${profile}-${width}`, `--window-size=${width},720`, "--dump-dom", pathToFileURL(fixture).href
    ], { encoding: "utf8", timeout: 30000 });
    const result = renderFixture(800);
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
      normalRowBackgroundColor: "rgb(255, 255, 255)",
      normalRowBorderColor: "rgba(213, 222, 236, 0.88)",
      normalRowBoxShadow: "rgba(59, 76, 108, 0.08) 0px 5px 14px 0px",
      generatingBorderDiffersFromNormal: true,
      failedBorderDiffersFromNormal: true,
      activeBackgroundDiffersFromNormal: true,
      activeBorderDiffersFromNormal: true,
      activeShadowDiffersFromNormal: true,
      fixtureOverflowX: false,
      titleOverflows: true,
      rowWithinFixture: true,
      focusBackgroundChanged: true,
      focusColorChanged: true,
      dialogWidth: "440px",
      dialogRadius: "20px",
      dialogPadding: "26px",
      dialogBackdropFilter: "blur(18px) saturate(1.25)",
      dialogSurfaceIsOpaque: true,
      dialogActionsAlignment: "flex-end",
      dialogNameHasSurface: true,
      dangerActionIsFilled: true,
      actionGap: "12px",
      cancelHeight: "40px",
      cancelRadius: "12px",
      cancelHasSurface: true,
      dangerHeight: "40px",
      dangerRadius: "12px",
      dangerTextIsWhite: true,
      dangerHasShadow: true,
      cancelFocusOutlineWidth: "3px",
      cancelFocusOutlineOffset: "2px",
      dialogWithinViewport: true,
      narrowActionsEqual: null,
      darkCopyBackgroundColor: "rgba(0, 0, 0, 0)",
      darkNormalRowBackgroundColor: "rgba(30, 30, 35, 0.72)",
      darkDialogSurfaceIsOpaque: true,
      darkFixtureOverflowX: false,
      darkRowWithinFixture: true,
      skuGroupVisible: true,
      skuTaskVisible: true,
      skuTaskOverlapsDelete: false,
      bulkHeaderFits: true,
      bulkTrashVisible: true,
      bulkTitleFits: true
    });
    const narrowResult = renderFixture(480);
    if (narrowResult.error) throw narrowResult.error;
    if (narrowResult.status !== 0) throw new Error(narrowResult.stderr || `Browser exited with ${narrowResult.status}`);
    const narrowMatch = narrowResult.stdout.match(/<pre id="result">([^<]+)<\/pre>/);
    if (!narrowMatch) throw new Error("Narrow computed style result was not rendered");
    const narrowVisual = JSON.parse(narrowMatch[1].replaceAll("&quot;", '"'));
    assert.equal(narrowVisual.dialogWithinViewport, true);
    assert.equal(narrowVisual.narrowActionsEqual, true);
    assert.equal(narrowVisual.bulkHeaderFits, true);
    assert.equal(narrowVisual.bulkTitleFits, true);
    process.stdout.write(`${JSON.stringify({ ok: true, taskVisual }, null, 2)}\n`);
  } finally {
    await fs.rm(temporaryRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
