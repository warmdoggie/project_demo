const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const os = require("node:os");
const { chromium } = require("playwright-core");
const sharp = require("sharp");

const root = path.resolve(__dirname, "../..");
const templates = [
  { id: "a", title: "唇蜜素材", pages: ["/red.svg"], materials: [{ url: "/red.svg", sourceFile: "red.svg" }] },
  { id: "b", title: "眼影素材", pages: ["/blue.svg"], materials: [{ url: "/blue.svg", sourceFile: "blue.svg" }] }
];
const outputDir = process.env.CANVAS_QA_DIR || path.join(os.tmpdir(), "frame-independent-canvas-qa");
const previewMode = process.argv.includes("--preview");
const realLibrary = previewMode || process.argv.includes('--fonts');

async function run() {
  fs.mkdirSync(outputDir, { recursive: true });
  const servedTemplates = realLibrary
    ? require("../../templateApply.js").mergeTemplateLibraries(require("../../templateApply.js").templates, JSON.parse(fs.readFileSync(path.join(root, "assets/template-apply/library.json"), "utf8")).templates)
    : templates;
  const server = http.createServer((req, res) => {
    const name = new URL(req.url, "http://localhost").pathname;
    if (realLibrary && name.startsWith('/assets/template-apply/')) {
      const assetRoot = path.join(root, 'assets/template-apply');
      const file = path.resolve(root, '.' + decodeURIComponent(name));
      if (!file.startsWith(assetRoot + path.sep) || !fs.existsSync(file)) { res.statusCode = 404; return res.end(); }
      res.setHeader('Content-Type', { '.png': 'image/png', '.jpg': 'image/jpeg', '.avif': 'image/avif', '.webp': 'image/webp' }[path.extname(file)] || 'application/octet-stream');
      return fs.createReadStream(file).pipe(res);
    }
    if (name === "/red.svg" || name === "/blue.svg") {
      res.setHeader("Content-Type", "image/svg+xml");
      return res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="${name === "/red.svg" ? "red" : "blue"}"/></svg>`);
    }
    if (name === "/") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.end(`<!doctype html><html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/styles.css"></head><body data-view="templateApply"><script>
        const source = ${JSON.stringify(fs.readFileSync(path.join(root, "index.html"), "utf8")).replaceAll("<", "\\u003c")};
        const parsed = new DOMParser().parseFromString(source, 'text/html');
        document.body.append(parsed.querySelector('#templateApplyView'));
        document.querySelector('#templateApplyView').classList.add('active');
      </script><script src="/templateApply.js"></script><script>
        window.initialCanvasMarkup = document.querySelector('#templateApplyView').innerHTML;
        window.workspace = FrameTemplateApply.mount({root: document.querySelector('#templateApplyView'), templates: ${JSON.stringify(servedTemplates)}, ownerKey: ${JSON.stringify(previewMode ? 'local-canvas-preview' : 'canvas-browser-test')}});
        ${previewMode ? 'workspace.openTemplateWorkspace();' : ''}
      </script></body></html>`);
    }
    const files = { "/styles.css": "text/css", "/templateApply.js": "text/javascript" };
    if (!files[name]) { res.statusCode = 404; return res.end(); }
    res.setHeader("Content-Type", files[name] + "; charset=utf-8");
    res.end(fs.readFileSync(path.join(root, name.slice(1))));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  if (previewMode) {
    console.log(JSON.stringify({ preview: url, materials: servedTemplates.reduce((count, template) => count + (template.materials?.length || 0), 0) }));
    return;
  }
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const count = () => page.locator('#templateApplySetCanvasLayers [data-canvas-layer-id]:not(.is-background)').count();
  const open = (id) => page.evaluate((id) => workspace.openTemplateWorkspace(id), id);
  const selected = () => page.locator('#templateApplySetCanvasLayers .is-selected').getAttribute('data-canvas-layer-id');
  const copyPaste = (type) => page.evaluate((type) => document.querySelector('#templateApplySetCanvas').dispatchEvent(new ClipboardEvent(type, { bubbles: true, cancelable: true, clipboardData: new DataTransfer() })), type);
  try {
    await page.goto(url);
    if (process.argv.includes('--fonts')) {
      await require('./verifyTemplateTypography')(page, outputDir);
      assert.deepEqual(errors, [], 'font library must not raise browser exceptions');
      return;
    }
    if (process.argv.includes('--text')) {
      await require('./verifyCanvasText')(page, outputDir);
      assert.deepEqual(errors, [], 'text canvas must not raise browser exceptions');
      return;
    }
    await open("a");
    await page.locator('[data-template-material-index="0"]').click();
    assert.equal(await count(), 1);
    const originalId = await selected();
    await open("b");
    assert.equal(await count(), 1, "browsing another template must keep the independent composition");
    await page.locator('[data-template-material-index="0"]').click();
    assert.equal(await count(), 2, "materials from two templates can share a canvas");
    assert.equal(await page.locator('#templateApplySetCanvasLayers').evaluate((el) => Math.abs(el.clientWidth - el.clientHeight) < 1), true, 'canvas preview retains the exported square proportions');
    assert.equal(await page.locator('#templateApplySetCanvas').evaluate((el) => getComputedStyle(el).backgroundColor), "rgb(255, 255, 255)");
    await page.locator('#templateApplyCanvasCopy').click();
    await page.locator('#templateApplyCanvasPaste').click();
    assert.equal(await count(), 3, "pasting creates an independent layer");
    assert.notEqual(await selected(), originalId);
    await page.locator('[data-layer-delete]').click();
    await page.locator('#templateApplyCanvasPaste').click();
    assert.equal(await count(), 3, "deleting then pasting cannot reuse another layer's identity");
    assert.equal(await page.locator('#templateApplySetCanvasLayers [data-canvas-layer-id]').evaluateAll((nodes) => new Set(nodes.map((n) => n.dataset.canvasLayerId)).size), 4);
    await copyPaste("copy");
    await page.locator('#templateApplyCanvasNew').click();
    assert.equal(await count(), 0, "new canvas starts independently");
    await copyPaste("paste");
    assert.equal(await count(), 1, "clipboard carries materials across independent canvases");
    const canvasIds = await page.locator('#templateApplyCanvasSelect option').evaluateAll((nodes) => nodes.map((n) => n.value));
    assert.equal(canvasIds.length, 2);
    await page.locator('#templateApplyCanvasSelect').selectOption(canvasIds[0]);
    assert.equal(await count(), 3, "switching canvases restores the previous composition");
    await page.locator('#templateApplyMaterialSource').selectOption('all');
    assert.equal(await page.locator('[data-template-material-index]').count(), 2, "all template materials are available in a shared library");
    const transfer = await page.evaluateHandle(() => new DataTransfer());
    await page.locator('[data-template-material-index="0"]').dispatchEvent('dragstart', { dataTransfer: transfer });
    const box = await page.locator('#templateApplySetCanvas').boundingBox();
    await page.locator('#templateApplySetCanvas').dispatchEvent('drop', { dataTransfer: transfer, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 });
    assert.equal(await count(), 4, "dragging shared materials adds them at the canvas drop target");
    await page.locator('[data-layer-action="lock"]').last().click();
    assert.equal(await page.locator('#templateApplySetCanvasLayers .is-selected').evaluate((el) => el.classList.contains('is-fixed')), true);
    await page.locator('[data-layer-action="lock"]').last().click();
    await page.locator('[data-layer-action="visibility"]').last().click();
    assert.equal(await count(), 3, "hidden layers do not render");
    await page.locator('[data-layer-action="visibility"]').last().click();
    const beforeOrder = await selected();
    await page.locator('[data-layer-action="lower"]').last().click();
    assert.notEqual(await page.locator('#templateApplySetCanvasLayers [data-canvas-layer-id]').last().getAttribute('data-canvas-layer-id'), beforeOrder, "lowering changes stacking order");
    const png = await sharp({ create: { width: 80, height: 40, channels: 4, background: '#00ff00' } }).png().toBuffer();
    await page.locator('#templateApplyCanvasUpload').setInputFiles({ name: 'green.png', mimeType: 'image/png', buffer: png });
    await page.waitForFunction(() => document.querySelectorAll('#templateApplySetCanvasLayers [data-canvas-layer-id]:not(.is-background)').length === 5);
    const uploadedId = await selected();
    await page.waitForFunction((id) => document.querySelector(`[data-canvas-layer-id="${id}"]`).style.height === '20%', uploadedId);
    const originalGeometry = await page.locator(`[data-canvas-layer-id="${uploadedId}"]`).evaluate((el) => [el.style.left, el.style.top, el.style.width, el.style.height]);
    await page.locator('[data-layer-background]').click();
    await page.locator('[data-layer-background]').click();
    assert.deepEqual(await page.locator(`[data-canvas-layer-id="${uploadedId}"]`).evaluate((el) => [el.style.left, el.style.top, el.style.width, el.style.height]), originalGeometry, 'changing a background back to a material restores its placement and proportions');
    await page.locator('[data-layer-background]').click();
    assert.equal(await page.locator('#templateApplySetCanvasLayers .is-image-background').count(), 1);
    const download = page.waitForEvent('download');
    await page.locator('#templateApplySetExport').click();
    const file = await download;
    const { data, info } = await sharp(await file.path()).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([...data.subarray(0, 4)], [0, 255, 0, 255], "export fills the background to the canvas edge");
    assert.equal(info.width, 1024);
    await page.reload();
    await open("a");
    assert.equal(await count(), 5, "refresh restores the saved independent canvas including uploaded images");
    await page.locator('[data-layer-delete]').click();
    const whiteDownload = page.waitForEvent('download');
    await page.locator('#templateApplySetExport').click();
    const whiteFile = await whiteDownload;
    const white = await sharp(await whiteFile.path()).ensureAlpha().raw().toBuffer();
    assert.deepEqual([...white.subarray(0, 4)], [255, 255, 255, 255], "removing the image background restores opaque white export");
    const materialId = await selected();
    const material = page.locator(`[data-canvas-layer-id="${materialId}"]`);
    const beforeMove = await material.boundingBox();
    await page.mouse.move(beforeMove.x + 20, beforeMove.y + 15);
    await page.mouse.down();
    await page.mouse.move(beforeMove.x + 50, beforeMove.y + 35, { steps: 4 });
    await page.mouse.up();
    const afterMove = await material.boundingBox();
    assert.ok(afterMove.x > beforeMove.x + 20 && afterMove.y > beforeMove.y + 10, "pointer dragging moves the selected material");
    const handle = await page.locator(`[data-canvas-selection-id="${materialId}"] [data-layer-resize-handle="se"]`).boundingBox();
    assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x + 5, y + 5)?.dataset.layerResizeHandle, handle), 'se', 'selected layer resize handles must remain reachable over overlapping materials');
    await page.mouse.move(handle.x + 5, handle.y + 5);
    await page.mouse.down();
    await page.mouse.move(handle.x + 25, handle.y + 15, { steps: 4 });
    await page.mouse.up();
    assert.ok((await material.boundingBox()).width > afterMove.width + 10, "corner handles resize material proportionally");
    await page.locator('[data-layer-scale]').fill('150');
    assert.deepEqual(await page.evaluate((id) => {
      const material = document.querySelector(`[data-canvas-layer-id="${id}"]`);
      const overlay = document.querySelector(`[data-canvas-selection-id="${id}"]`);
      return ['left', 'top', 'width', 'height'].map((key) => overlay.style[key] === material.style[key]);
    }, materialId), [true, true, true, true], 'scale slider keeps selection handles aligned with the material');
    await page.locator('[data-layer-prompt]').fill('copy this text');
    await page.locator('[data-layer-prompt]').evaluate((el) => {
      const data = new DataTransfer();
      data.setData('text/plain', 'unrelated text');
      const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data });
      el.dispatchEvent(event);
      if (event.defaultPrevented) throw new Error('canvas clipboard intercepted text editing');
    });
    for (const width of [1440, 768, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({ path: path.join(outputDir, `canvas-${width}.png`), fullPage: true });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `no horizontal overflow at ${width}px`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate((templates) => {
      workspace.destroy();
      document.querySelector('#templateApplyView').innerHTML = initialCanvasMarkup;
      workspace = FrameTemplateApply.mount({ root: document.querySelector('#templateApplyView'), templates, ownerKey: 'async-canvas-test', generationApi: {
        createTask: async () => ({ id: 'task-1' }),
        createAssets: async () => [],
        createGeneration: async () => ({ job: { id: 'job-1' } }),
        pollJob: () => new Promise((resolve) => { window.finishGeneration = resolve; })
      } });
      workspace.openTemplateWorkspace('a');
    }, templates);
    await page.locator('[data-template-material-index="0"]').click();
    await page.locator('[data-layer-prompt]').fill('change this material');
    await page.locator('[data-layer-generate]').click();
    await page.waitForFunction(() => typeof finishGeneration === 'function', null, { timeout: 10000 });
    const generatingCanvas = await page.locator('#templateApplyCanvasSelect').inputValue();
    await page.locator('#templateApplyCanvasNew').click();
    await page.evaluate(() => finishGeneration({ job: { status: 'succeeded' }, versions: [{ assetId: 'result-1' }], assets: [{ id: 'result-1', url: '/blue.svg' }] }));
    await page.waitForFunction((id) => workspace.getState().canvasLayers[id].some((layer) => layer.assetUrl === '/blue.svg'), generatingCanvas, { timeout: 10000 });
    assert.equal(await count(), 0, "async generation must not add content to the newly selected canvas");
    await page.locator('#templateApplyCanvasSelect').selectOption(generatingCanvas);
    assert.equal(await page.locator('#templateApplySetCanvasLayers img').getAttribute('src'), '/blue.svg', "async generation must update its original canvas after switching canvases");
    await page.locator('[data-layer-reference]').setInputFiles({ name: 'reference.png', mimeType: 'image/png', buffer: png });
    await page.evaluate(() => { window.finishGeneration = null; });
    await page.locator('[data-layer-generate]').click();
    await page.waitForFunction(() => typeof finishGeneration === 'function', null, { timeout: 10000 });
    await page.reload();
    await page.evaluate((templates) => {
      workspace.destroy();
      document.querySelector('#templateApplyView').innerHTML = initialCanvasMarkup;
      workspace = FrameTemplateApply.mount({ root: document.querySelector('#templateApplyView'), templates, ownerKey: 'async-canvas-test' });
      workspace.openTemplateWorkspace('a');
    }, templates);
    assert.equal(await page.locator('[data-layer-generate]').isDisabled(), false, 'refreshing a pending generation must allow a new attempt');
    assert.equal(await page.locator('[data-layer-reference] + b').textContent(), '上传或粘贴参考图', 'reference files unavailable after refresh must not be shown as attached');
    await page.evaluate((templates) => {
      workspace.destroy();
      const root = document.querySelector('#templateApplyView');
      root.innerHTML = initialCanvasMarkup;
      root.classList.remove('is-set-workspace');
      workspace = FrameTemplateApply.mount({ root, templates, ownerKey: 'another-canvas-owner' });
      workspace.openTemplateWorkspace();
    }, templates);
    assert.equal(await count(), 0, 'a different account cannot see the previous account canvas');
    assert.equal(await page.locator('[data-template-material-index]').count(), 2, 'a standalone canvas opens the shared library without choosing a template');
    await page.locator('[data-template-material-index="0"]').click();
    await page.locator('#templateApplySetCanvas').press('Backspace');
    assert.equal(await count(), 0, 'remounted canvas keyboard controls delete only its own selected layer');
    assert.deepEqual(errors, [], "editor must not raise browser exceptions");
    console.log(JSON.stringify({ ok: true, cases: 25, screenshots: outputDir }));
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}
run().catch((error) => { console.error(error); process.exitCode = 1; });
