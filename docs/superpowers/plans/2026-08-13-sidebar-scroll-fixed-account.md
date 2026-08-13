# Sidebar Scroll With Fixed Account Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make all sidebar content above the current-account card scroll within the viewport while the account card remains fixed and visible at the bottom.

**Architecture:** Add one layout-only `.sidebar-scroll-area` inside `.sidebar`, wrapping the existing brand, workspace card, navigation, and sidebar tip. Keep `.user-card` as its sibling and use flex sizing plus `overflow-y: auto` on the new wrapper; do not alter the task-list-specific overflow rules.

**Tech Stack:** Static HTML, CSS flex layout, Node.js `assert`, headless Edge/Chrome computed-style verification.

## Global Constraints

- The account card must remain outside the scroll area and visible at the bottom.
- Brand, task groups, and ordinary navigation items must scroll together.
- Existing `.generation-task-list` internal scrolling must remain unchanged.
- Existing desktop temporary expansion and mobile collapsed-sidebar behavior must remain unchanged.
- Make only changes traceable to the sidebar overflow defect.

## File Structure

- Modify `index.html`: add the layout-only `.sidebar-scroll-area` wrapper above `.user-card`.
- Modify `styles.css`: define the scroll boundary and fixed account footer without changing task-list overflow.
- Create `server/scripts/verifySidebarScrollLayout.js`: verify DOM ownership and computed layout at a constrained viewport.
- Modify `package.json`: expose the focused verification as `verify:sidebar-scroll-layout`.

---

### Task 1: Sidebar scroll boundary and fixed account footer

**Files:**
- Create: `server/scripts/verifySidebarScrollLayout.js`
- Modify: `package.json`
- Modify: `index.html:11-89`
- Modify: `styles.css:384-403, 596-657, 9958-10042`

**Interfaces:**
- Consumes: existing `.sidebar`, `.brand`, `.nav-list`, `.generation-task-list`, and `.user-card` DOM and CSS contracts.
- Produces: `.sidebar-scroll-area`, a layout-only element whose direct sibling is `.user-card`.

- [ ] **Step 1: Write the failing structural and browser-layout verification**

Create `server/scripts/verifySidebarScrollLayout.js` with this behavior:

```js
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
    } catch {}
  }
  throw new Error("Chrome or Edge is required for sidebar layout verification");
}

async function main() {
  const html = await fs.readFile(path.join(projectRoot, "index.html"), "utf8");
  const styles = await fs.readFile(path.join(projectRoot, "styles.css"), "utf8");
  assert.match(html, /<aside class="sidebar">\s*<div class="sidebar-scroll-area">/);
  assert.match(html, /<\/div>\s*<div class="user-card">/);
  assert.match(styles, /\.sidebar-scroll-area\s*\{[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto;/s);
  assert.match(styles, /\.user-card\s*\{[^}]*flex-shrink:\s*0;/s);
  assert.match(styles, /\.generation-nav-group\.show-all \.generation-task-list\s*\{[^}]*overflow:\s*auto;/s);

  const browser = await findBrowser();
  const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), "frame-sidebar-scroll-"));
  try {
    const fixture = path.join(temporaryRoot, "fixture.html");
    const stylesheet = pathToFileURL(path.join(projectRoot, "styles.css")).href;
    const repeatedItems = Array.from({ length: 18 }, (_, index) =>
      `<button class="nav-item"><span class="nav-label">Item ${index + 1}</span></button>`
    ).join("");
    await fs.writeFile(fixture, `<!doctype html><html data-theme="day"><head><meta charset="utf-8"><link rel="stylesheet" href="${stylesheet}"><style>.app-shell{display:block}.sidebar{width:234px}.sidebar-scroll-area{scrollbar-gutter:stable}</style></head><body><div class="app-shell"><aside class="sidebar"><div class="sidebar-scroll-area"><div class="brand"><span class="brand-mark">F</span><span>FRAME</span></div><nav class="nav-list">${repeatedItems}</nav></div><div class="user-card"><span class="avatar">访</span><span><strong>当前账号</strong><small>成员</small></span><button>退出</button></div></aside></div><pre id="result"></pre><script>const sidebar=document.querySelector('.sidebar');const scroll=document.querySelector('.sidebar-scroll-area');const account=document.querySelector('.user-card');document.querySelector('#result').textContent=JSON.stringify({scrollOverflowY:getComputedStyle(scroll).overflowY,scrollIsScrollable:scroll.scrollHeight>scroll.clientHeight,accountVisible:account.getBoundingClientRect().bottom<=sidebar.getBoundingClientRect().bottom,accountOutsideScroll:account.parentElement===sidebar});</script></body></html>`, "utf8");
    const result = spawnSync(browser, ["--headless=new", "--disable-gpu", "--no-first-run", "--allow-file-access-from-files", `--user-data-dir=${path.join(temporaryRoot, "profile")}`, "--window-size=320,560", "--dump-dom", pathToFileURL(fixture).href], { encoding: "utf8", timeout: 30000 });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(result.stderr || `Browser exited with ${result.status}`);
    const match = result.stdout.match(/<pre id="result">([^<]+)<\/pre>/);
    if (!match) throw new Error("Computed sidebar layout result was not rendered");
    assert.deepEqual(JSON.parse(match[1].replaceAll("&quot;", '"')), { scrollOverflowY: "auto", scrollIsScrollable: true, accountVisible: true, accountOutsideScroll: true });
  } finally {
    await fs.rm(temporaryRoot, { recursive: true, force: true });
  }
  process.stdout.write(`${JSON.stringify({ ok: true })}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
```

Add the focused script in `package.json` beside the other sidebar verifications:

```json
"verify:sidebar-scroll-layout": "node server/scripts/verifySidebarScrollLayout.js",
```

- [ ] **Step 2: Run the focused verification and confirm the expected failure**

Run: `npm run verify:sidebar-scroll-layout`

Expected: FAIL on the missing `<div class="sidebar-scroll-area">` assertion.

- [ ] **Step 3: Add the minimal sidebar wrapper**

In `index.html`, place the opening wrapper immediately after `<aside class="sidebar">`:

```html
      <div class="sidebar-scroll-area">
```

Place its closing tag after `.sidebar-tip` and before `.user-card`:

```html
      </div>

      <div class="user-card">
```

Do not move or rename any controls inside the wrapped content.

- [ ] **Step 4: Add the minimal layout CSS**

Add after the existing `.sidebar` rule in `styles.css`:

```css
.sidebar-scroll-area {
  min-height: 0;
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-gutter: stable;
}
```

Update the existing simplified hierarchy rules so spacing continues to work inside the new scroll boundary:

```css
.sidebar-tip {
  margin-top: auto;
}

.user-card {
  flex-shrink: 0;
  margin-top: 0;
  border-top: 1px solid var(--line);
  background: var(--sidebar);
}
```

Keep the existing `.generation-nav-group.show-all .generation-task-list { ... overflow: auto; }` block unchanged.

- [ ] **Step 5: Run the focused and related verifications**

Run: `npm run verify:sidebar-scroll-layout`

Expected: PASS with `{ "ok": true }`.

Run: `npm run verify:sidebar-task-visual`

Expected: PASS with `{ "ok": true, ... }`, proving task-list visuals and internal overflow-related styling remain valid.

Run: `npm run verify:multi-task-workspace-ui`

Expected: PASS with `{ "ok": true, "cases": 21 }` or the repository's current higher case count.

Run: `npm run encoding:check`

Expected: PASS with an encoding verification success message.

- [ ] **Step 6: Perform browser acceptance at the reported narrow height**

Start the app with `npm run dev`, open the local page in a browser at approximately `306 × 929`, sign in if the local fixture requires it, expand the AI suite group, and verify:

```text
1. The sidebar shows a vertical scrollbar when its content exceeds the viewport.
2. Scrolling moves brand, task groups, and ordinary menu items together.
3. The current-account card does not move and remains fully visible.
4. The task list's existing internal scrollbar still appears in “查看全部” state.
5. No menu or task row paints over the account card.
```

Capture a screenshot for visual evidence if the browser workflow supports it.

- [ ] **Step 7: Review the diff and commit**

Run: `git diff --check`

Expected: no output and exit code 0.

Run: `git diff -- index.html styles.css package.json server/scripts/verifySidebarScrollLayout.js`

Expected: only the wrapper, scroll/fixed-footer styles, focused verification, and package script appear.

Commit only these files:

```bash
git add index.html styles.css package.json server/scripts/verifySidebarScrollLayout.js
git commit -m "fix: keep sidebar account visible while scrolling"
```
