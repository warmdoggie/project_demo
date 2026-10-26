const assert = require("assert/strict");
const fs = require("fs/promises");
const path = require("path");
const { pathToFileURL } = require("url");
const { chromium } = require("playwright-core");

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
  throw new Error("Chrome or Edge is required for suite studio verification");
}

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64"
);

function imageFile(name, lastModified = 1, padding = 0) {
  return new File([PNG_1X1, Buffer.alloc(padding)], name, { type: "image/png", lastModified });
}

function textFile(name) {
  return new File(["not an image"], name, { type: "text/plain", lastModified: 1 });
}

function identityOf(file) {
  return `${file.name}::${file.size}::${file.lastModified}`;
}

async function main() {
  const serverSource = await fs.readFile(path.join(projectRoot, "server", "index.js"), "utf8");
  assert.match(serverSource, /app\.get\(\[[^\]]*"\/suiteStudio\.js"/s,
    "The full FRAME server must serve the standalone suite studio module");

  const studio = require(path.join(projectRoot, "suiteStudio"));
  const state = studio.createSuiteStudioState();
  const purposeState = studio.createSuiteStudioState();
  purposeState.createTask("purpose");
  const stepFile = imageFile("steps.png");
  purposeState.addImages("purpose", "reference", [stepFile]);
  assert.deepEqual(purposeState.readTask("purpose").stepReferenceIdentities, []);
  const payloadBase = { taskId: "purpose", productName: "Brush", brand: "TEST", brief: "白底", productAssetIds: ["p1"], referenceAssetIds: ["r1"] };
  assert.deepEqual(studio.buildSuiteGeneratePayload({ ...payloadBase, stepReferenceAssetIds: ["r1"] }).stepReferenceAssetIds, ["r1"]);
  assert.equal(studio.buildSuiteGeneratePayload(payloadBase).stepReferenceAssetIds, undefined);
  assert.throws(() => studio.buildSuiteGeneratePayload({ ...payloadBase, stepReferenceAssetIds: ["p1"] }), /步骤参考/);
  purposeState.setStepReference("purpose", identityOf(stepFile), true);
  assert.deepEqual(purposeState.readTask("purpose").stepReferenceIdentities, [identityOf(stepFile)]);
  const purposeSnapshot = purposeState.snapshotTask("purpose");
  purposeState.restoreTask("restored-purpose", purposeSnapshot);
  assert.deepEqual(purposeState.readTask("restored-purpose").stepReferenceIdentities, [identityOf(stepFile)]);
  purposeState.removeImage("purpose", "reference", identityOf(stepFile));
  assert.deepEqual(purposeState.readTask("purpose").stepReferenceIdentities, []);

  const firstTask = state.createTask("task-a");
  const secondTask = state.createTask("task-b");
  assert.equal(firstTask.mode, null);
  assert.equal(secondTask.mode, null);

  state.selectMode("task-a", "single");
  state.selectMode("task-b", "multi");
  assert.deepEqual(state.readTask("task-a"), {
    id: "task-a", mode: "single", currentStep: 1, totalSteps: 2, productImages: [], referenceImages: [], stepReferenceIdentities: [], prompt: ""
  });
  assert.deepEqual(state.readTask("task-b"), {
    id: "task-b", mode: "multi", currentStep: 1, totalSteps: 3, productImages: [], referenceImages: [], stepReferenceIdentities: [], prompt: ""
  });
  assert.equal(state.removeTask("task-b").id, "task-b", "A suite task can be removed from local state");
  assert.equal(state.readTask("task-b"), null, "Removed suite tasks are no longer readable");
  state.createTask("task-b");
  state.selectMode("task-b", "multi");
  assert.throws(() => state.selectMode("task-a", "multi"), /已锁定/);

  assert.equal(state.isBasicInfoReady(state.readTask("task-a")), false, "基础资料 needs product identity and product images");
  assert.throws(() => state.nextStep("task-a"), /产品图/, "产品图 is required before leaving 基础资料");
  assert.equal(state.readTask("task-a").currentStep, 1, "a blocked advance must not move the step cursor");

  const firstImage = imageFile("a.png", 1);
  const firstAdd = state.addImages("task-a", "product", [firstImage, textFile("notes.txt")]);
  assert.equal(firstAdd.addedCount, 1, "non-image files must never reach a paste window");
  assert.equal(state.isBasicInfoReady(state.readTask("task-a")), false, "基础资料 still needs product identity");
  assert.throws(() => state.nextStep("task-a"), /产品名称/, "the product name is required");
  state.setDeliveryField("task-a", "productName", "产品 A");
  assert.throws(() => state.nextStep("task-a"), /品牌/, "the brand is required");
  state.setDeliveryField("task-a", "brand", "品牌 A");
  assert.equal(state.isBasicInfoReady(state.readTask("task-a")), true, "product identity plus product images unlocks the step");
  assert.equal(state.readTask("task-b").productImages.length, 0, "product images stay inside their own task");

  const duplicateAdd = state.addImages("task-a", "product", [firstImage]);
  assert.equal(duplicateAdd.addedCount, 0);
  assert.equal(duplicateAdd.duplicateCount, 1, "identical product images must be deduplicated");
  assert.equal(state.readTask("task-a").productImages.length, 1);

  const extras = Array.from({ length: 10 }, (_, index) => imageFile(`extra-${index}.png`, index + 2));
  const overflowAdd = state.addImages("task-a", "product", extras);
  assert.equal(state.readTask("task-a").productImages.length, studio.IMAGE_LIMITS.product);
  assert.equal(overflowAdd.overflowCount, 3, "images past the limit must be reported instead of silently dropped");
  assert.equal(state.removeImage("task-a", "product", identityOf(extras[0])).length, 1);
  assert.equal(state.readTask("task-a").productImages.length, studio.IMAGE_LIMITS.product - 1);
  assert.equal(state.readTask("task-a").productImages.some((file) => identityOf(file) === identityOf(extras[0])), false);

  const referenceFiles = Array.from({ length: 6 }, (_, index) => imageFile(`ref-${index}.png`, index + 40));
  const referenceAdd = state.addImages("task-a", "reference", referenceFiles);
  assert.equal(state.readTask("task-a").referenceImages.length, studio.IMAGE_LIMITS.reference,
    "参考图 keeps its own budget");
  assert.equal(referenceAdd.overflowCount, 2);
  assert.equal(state.readTask("task-a").productImages.length, studio.IMAGE_LIMITS.product - 1,
    "参考图 must not consume the 产品图 budget");
  assert.equal(studio.IMAGE_LIMITS.reference < studio.IMAGE_LIMITS.product, true);
  assert.throws(() => state.addImages("task-a", "style", [firstImage]), /图片字段无效/);
  assert.equal(state.addImages("task-a", "product", []).addedCount, 0, "an empty selection is a no-op");

  assert.equal(state.setPrompt("task-a", "legacy prompt"), "legacy prompt", "legacy prompt state remains readable for old drafts");
  assert.equal(state.isBasicInfoReady(state.readTask("task-a")), true, "legacy prompt text does not affect readiness");
  assert.equal(state.blockingReason(state.readTask("task-a")), null);

  state.nextStep("task-a");
  assert.equal(state.readTask("task-a").currentStep, 2);
  assert.equal(state.readTask("task-b").currentStep, 1);

  state.previousStep("task-a");
  assert.equal(state.readTask("task-a").currentStep, 1);
  state.previousStep("task-a");
  assert.equal(state.readTask("task-a").currentStep, 1, "Rolling back on the first step must clamp instead of underflowing");
  assert.equal(state.readTask("task-b").currentStep, 1, "Rolling back one task must not touch its sibling tasks");
  state.nextStep("task-a");
  state.nextStep("task-a");
  state.nextStep("task-a");
  assert.equal(state.readTask("task-a").currentStep, 2);

  const browser = await chromium.launch({ executablePath: await findBrowser(), headless: true });
  try {
    const page = await browser.newPage();
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.setContent('<div class="app-shell dock-layout"><main class="main" style="height:240px;overflow:auto"><div style="height:120px"></div><section class="view suite-studio-view active" id="fixture"></section></main></div>');
    await page.addStyleTag({ path: path.join(projectRoot, "styles.css") });
    await page.addScriptTag({ path: path.join(projectRoot, "uploadFileCollection.js") });
    await page.addScriptTag({ path: path.join(projectRoot, "generationLifecycle.js") });
    await page.addScriptTag({ path: path.join(projectRoot, "suiteStudio.js") });
    await page.evaluate(() => { document.body.dataset.view = "suiteStudio"; });
    await page.evaluate(() => window.FrameSuiteStudio.mount({
      root: document.querySelector("#fixture"), taskId: "browser-task", confirmDelete: () => true
    }));
    await page.waitForTimeout(300);

    assert.equal(await page.locator(".suite-studio-task-rail").evaluate((element) => getComputedStyle(element).position), "fixed");
    assert.equal(Math.round(await page.locator(".suite-studio-task-rail").evaluate((element) => element.getBoundingClientRect().left)), 0,
      "The suite task rail must align with the viewport edge, not the centered view");
    assert.equal(await page.locator(".suite-studio-shell").evaluate((element) => getComputedStyle(element).borderTopWidth), "0px");
    assert.equal(await page.locator(".suite-studio-main").evaluate((element) => getComputedStyle(element).borderTopWidth), "0px",
      "The suite workspace must not render the large outer border");
    assert.equal(await page.locator(".suite-studio-main").evaluate((element) => getComputedStyle(element).outlineStyle), "none",
      "The suite workspace must not render an outline");
    assert.equal(await page.locator(".suite-studio-main").evaluate((element) => getComputedStyle(element).backgroundImage), "none",
      "The suite workspace must not render a separate rounded background surface");
    assert.equal(await page.locator(".suite-studio-main").evaluate((element) => getComputedStyle(element).borderTopLeftRadius), "0px",
      "The suite workspace must not clip the page background into a rounded frame");
    assert.equal(await page.locator(".suite-studio-main").evaluate((element) => getComputedStyle(element).boxShadow), "none",
      "The suite workspace must not render an outer-frame shadow");
    assert.equal(await page.locator("main.main").evaluate((element) => getComputedStyle(element).borderTopWidth), "0px",
      "The suite page glass surface edge must not change the layout geometry");
    assert.notEqual(await page.locator("main.main").evaluate((element) => getComputedStyle(element).borderTopLeftRadius), "0px",
      "The suite page glass surface should have rounded corners");
    assert.doesNotMatch(await page.locator("main.main").evaluate((element) => getComputedStyle(element).boxShadow), /^none$/,
      "The suite page glass surface should expose a subtle outer edge and shadow");
    assert.notEqual(await page.locator("main.main").evaluate((element) => getComputedStyle(element, "::before").backdropFilter), "none",
      "The suite page glass surface should blur the background behind it");
    assert.equal(Math.round(await page.locator(".suite-studio-task-rail").evaluate((element) => element.getBoundingClientRect().width)), 68);
    assert.equal(await page.locator(".suite-studio-task-peek").isVisible(), true);
    assert.equal(await page.locator("[data-suite-task-delete]").count(), 1,
      "The new suite task rail exposes a delete button for each task");
    const collapsedGeometry = await page.locator(".suite-studio-task-rail").evaluate((rail) => {
      const main = document.querySelector(".suite-studio-main");
      return { railRight: rail.getBoundingClientRect().right, mainLeft: main.getBoundingClientRect().left, mainTop: main.getBoundingClientRect().top };
    });
    assert.equal(Math.round(collapsedGeometry.mainLeft - collapsedGeometry.railRight), 24,
      "The main workspace must start 24px after the collapsed rail");
    await page.locator(".suite-studio-task-rail").hover();
    await page.waitForTimeout(300);
    assert.equal(Math.round(await page.locator(".suite-studio-task-rail").evaluate((element) => element.getBoundingClientRect().width)), 220);
    const expandedGeometry = await page.locator(".suite-studio-task-rail").evaluate((rail) => {
      const main = document.querySelector(".suite-studio-main");
      return { railLeft: rail.getBoundingClientRect().left, railRight: rail.getBoundingClientRect().right, mainLeft: main.getBoundingClientRect().left, mainTop: main.getBoundingClientRect().top };
    });
    assert.equal(Math.round(expandedGeometry.railLeft), 0, "The expanded rail must keep its viewport-left edge");
    assert.equal(Math.round(expandedGeometry.mainLeft - expandedGeometry.railRight), 24,
      "The main workspace must start 24px after the expanded rail");
    assert.equal(Math.round(expandedGeometry.mainTop), Math.round(collapsedGeometry.mainTop),
      "Expanding the rail must not move the workspace vertically");
    assert.equal(await page.getByRole("button", { name: "＋ 新建套图" }).isVisible(), true);
    await page.mouse.move(700, 10);
    await page.waitForTimeout(300);
    assert.equal(Math.round(await page.locator(".suite-studio-task-rail").evaluate((element) => element.getBoundingClientRect().width)), 68);
    const collapsedAgain = await page.locator(".suite-studio-task-rail").evaluate((rail) => {
      const main = document.querySelector(".suite-studio-main");
      return { railLeft: rail.getBoundingClientRect().left, railRight: rail.getBoundingClientRect().right, mainLeft: main.getBoundingClientRect().left };
    });
    assert.equal(Math.round(collapsedAgain.railLeft), 0, "The collapsed rail must keep its viewport-left edge");
    assert.equal(Math.round(collapsedAgain.mainLeft - collapsedAgain.railRight), 24,
      "The main workspace must follow the collapsed rail");

    await page.setViewportSize({ width: 640, height: 720 });
    assert.equal(await page.locator(".suite-studio-task-rail").evaluate((element) => getComputedStyle(element).position), "fixed",
      "The task rail must remain an independent floating sidebar on narrow screens");
    await page.setViewportSize({ width: 1280, height: 720 });

    await page.evaluate(() => { document.querySelector(".main").scrollTop = 120; });
    assert.equal(await page.getByRole("button", { name: "返回上一步" }).count(), 0,
      "Mode selection has no previous step, so the rollback control must stay hidden");
    await page.getByRole("button", { name: "选择单色号模式" }).click();
    assert.equal(await page.locator("[data-suite-step]").count(), 0);
    assert.equal(await page.locator(".suite-studio-stepper").count(), 0);
    assert.equal(await page.locator("[data-suite-mode-picker]").count(), 0);
    assert.match(await page.locator("[data-suite-mode-lock]").innerText(), /模式已锁定/);
    assert.equal(await page.locator(".main").evaluate((element) => element.scrollTop), 0);

    const backButton = page.getByRole("button", { name: "返回上一步" });
    assert.equal(await backButton.isVisible(), true, "The rollback control must be visible inside the workflow");
    assert.equal(await backButton.isDisabled(), true, "The first step has nothing to roll back to");
    const backBox = await backButton.boundingBox();
    const viewport = page.viewportSize();
    assert.ok(backBox.x < viewport.width / 3 && backBox.y + backBox.height > viewport.height * 0.75,
      `The rollback control must sit in the bottom-left corner, got ${JSON.stringify(backBox)}`);
    assert.equal(await page.locator(".suite-studio-back").evaluate((element) => getComputedStyle(element).position), "fixed");

    // Step 01 · 基础资料：产品身份 + 产品图 + 参考图。
    const nextButton = page.getByRole("button", { name: /保存并进入下一步/ });
    assert.equal(await page.locator("[data-suite-image-zone]").count(), 2, "基础资料 keeps exactly two paste windows");
    assert.equal(await page.locator('[data-suite-image-zone="product"]').count(), 1);
    assert.equal(await page.locator('[data-suite-image-zone="reference"]').count(), 1);
    assert.equal(await page.locator(".suite-studio-dropzone-empty").count(), 2);
    assert.equal(await page.locator("[data-suite-image-thumb]").count(), 0);
    assert.equal(await page.locator('[data-suite-image-count="product"]').innerText(), "已添加 0 / 8 张");
    assert.equal(await page.locator('[data-suite-image-count="reference"]').innerText(), "已添加 0 / 4 张");
    assert.match(await page.locator('[data-suite-image-field="product"] h3').innerText(), /产品图[\s\S]*必填/);
    assert.match(await page.locator('[data-suite-image-field="reference"] h3').innerText(), /参考图[\s\S]*选填/);
    assert.equal(await page.locator(".suite-studio-badge.is-required").count(), 4,
      "产品名称、品牌、产品图 and 风格简报 are required");
    assert.equal(await page.locator("[data-suite-prompt]").count(), 0, "基础资料 no longer has a separate supplementary prompt field");
    assert.equal(await page.locator("[data-suite-brief]").count(), 1, "基础资料 carries the style brief field");
    assert.equal(await page.locator("[data-suite-basic-identity-row]").count(), 1,
      "基础资料 keeps the three identity fields in one dense row");
    assert.equal(await page.locator("[data-suite-basic-media-row]").count(), 1,
      "基础资料 keeps the two image windows in one media row");
    assert.equal(await page.locator("[data-suite-basic-supplement]").count(), 1,
      "基础资料 exposes one full-width supplementary input");
    assert.equal(await page.locator('[data-suite-basic-column="identity"] [data-suite-identity]').count(), 3,
      "基础资料 carries all three product identity fields");
    assert.equal(await nextButton.isDisabled(), true, "基础资料 is incomplete while empty");

    const productEmptyBox = await page.locator('[data-suite-image-zone="product"]').boundingBox();
    assert.ok(productEmptyBox.height <= 140,
      `The 产品图 window must stay compact in the left-half layout, got ${productEmptyBox.height}px`);
    // 产品身份先压成一行，两个图片窗口并排呈现，底部再保留整行补充要求。
    assert.equal(await page.locator('[data-suite-basic-column="media"] [data-suite-image-zone]').count(), 2,
      "both paste windows belong to the media column");
    assert.equal(await page.locator('[data-suite-basic-column="identity"] [data-suite-identity]').count(), 3,
      "the identity column owns product name, brand and volume");
    const referenceEmptyBox = await page.locator('[data-suite-image-zone="reference"]').boundingBox();
    assert.ok(Math.abs(referenceEmptyBox.y - productEmptyBox.y) < 1,
      "参考图必须和产品图处在同一行");
    assert.ok(referenceEmptyBox.x > productEmptyBox.x, "参考图必须排在产品图右侧");
    const cardBox = await page.locator(".suite-studio-stage-card").boundingBox();
    assert.ok(cardBox.width >= 900, `宽屏下基础资料卡片必须用上横向空间, got ${cardBox.width}px`);

    // 粘贴框按输入框来用：点进框内只聚焦，不弹选择文件的窗口。
    let unexpectedChoosers = 0;
    page.on("filechooser", () => { unexpectedChoosers += 1; });
    const productWell = page.locator('[data-suite-image-zone="product"]');
    await productWell.click({ position: { x: 6, y: 6 } });
    assert.equal(await productWell.evaluate((element) => element === document.activeElement), true,
      "点进框内必须把焦点交给这个框");
    assert.equal(unexpectedChoosers, 0, "点进框内不应该弹出选择文件的窗口");
    assert.equal(await productWell.evaluate((element) => element.classList.contains("is-focused")), true);
    assert.match(await page.locator('[data-suite-image-hint="product"]').innerText(), /已聚焦产品图/);
    assert.equal(await page.locator('[data-suite-image-field="product"] .suite-studio-copy-focused').isVisible(), true,
      "聚焦后框内文案要换成粘贴提示");
    assert.equal(await page.locator('[data-suite-image-field="product"] .suite-studio-copy-idle').isVisible(), false);
    const wellDepth = await productWell.boundingBox();
    assert.ok(wellDepth.height >= 100, `粘贴框要像输入框一样有进深, got ${wellDepth.height}px`);
    assert.equal(await productWell.evaluate((element) => getComputedStyle(element).cursor), "text",
      "粘贴框的指针应该是输入框那种");

    // 选择图片 opens a multi-select picker for its own window and makes that window the paste target.
    const [productChooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.locator('[data-suite-image-add="product"]').click()
    ]);
    assert.equal(productChooser.isMultiple(), true, "the product image window accepts several images at once");

    await page.setInputFiles('[data-suite-image-input="product"]', [
      { name: "front.png", mimeType: "image/png", buffer: PNG_1X1 },
      { name: "opened.png", mimeType: "image/png", buffer: Buffer.concat([PNG_1X1, Buffer.alloc(3)]) }
    ]);
    assert.equal(await page.locator('[data-suite-image-thumb="product"]').count(), 2, "every picked image becomes a thumbnail");
    assert.equal(await page.locator(".suite-studio-dropzone-empty").count(), 1, "the 参考图 window stays empty");
    assert.equal(await page.locator('[data-suite-image-count="product"]').innerText(), "已添加 2 / 8 张");
    assert.equal(await page.locator('[data-suite-image-thumb="product"] > span').first().innerText(), "P1");
    assert.equal((await page.locator('[data-suite-image-thumb="product"] img').first().getAttribute("src"))?.startsWith("blob:"), true);
    assert.equal(await nextButton.isDisabled(), true, "产品图 alone must not unlock the step");
    const productFilledBox = await page.locator('[data-suite-image-zone="product"]').boundingBox();
    assert.ok(productFilledBox.height <= 190,
      `A few 产品图 thumbnails must stay on one compact row, got ${productFilledBox.height}px`);

    const pasteOnce = (name, lastModified) => page.evaluate(([fileName, stamp]) => {
      const bytes = Uint8Array.from(
        atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=="),
        (char) => char.charCodeAt(0)
      );
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], fileName, { type: "image/png", lastModified: stamp }));
      document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
    }, [name, lastModified]);

    await pasteOnce("pasted.png", 7);
    assert.equal(await page.locator('[data-suite-image-thumb="product"]').count(), 3,
      "pasting joins the window the user last opened");
    assert.equal(await page.locator('[data-suite-image-note="product"]').innerText(), "1 张图片已加入产品图");

    const [referenceChooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.locator('[data-suite-image-add="reference"]').click()
    ]);
    assert.equal(referenceChooser.isMultiple(), true);
    await pasteOnce("style-ref.png", 8);
    assert.equal(await page.locator('[data-suite-image-thumb="reference"]').count(), 1,
      "opening 参考图 makes it the paste target");
    assert.equal(await page.locator('[data-suite-image-count="reference"]').innerText(), "已添加 1 / 4 张");
    assert.equal(await page.locator('[data-suite-image-thumb="reference"] > span').first().innerText(), "R1");
    assert.equal(await page.locator('[data-suite-image-note="reference"]').innerText(), "1 张图片已加入参考图");
    const stepReference = page.locator("[data-suite-step-reference]");
    assert.equal(await stepReference.count(), 1);
    assert.equal(await stepReference.isChecked(), false, "Ordinary reference uploads must not silently authorize steps");
    await stepReference.check();
    assert.equal(await stepReference.isChecked(), true);
    const stepReferenceBox = await stepReference.boundingBox();
    assert.ok(stepReferenceBox.width <= 18 && stepReferenceBox.height <= 18, "Step evidence uses a compact checkbox, not the global text-input sizing");
    await page.screenshot({ path: path.join(projectRoot, ".local", "suite-step-reference-preview.png") });
    assert.equal(await page.locator('[data-suite-image-thumb="product"]').count(), 3,
      "参考图 must not absorb 产品图");

    // 粘贴跟着「当前聚焦的框」走：点回产品图，之后 Ctrl+V 就进产品图。
    await page.locator('[data-suite-image-zone="product"]').click({ position: { x: 6, y: 6 } });
    assert.match(await page.locator('[data-suite-image-hint="reference"]').innerText(), /^已添加 1 张参考图/,
      "焦点移走后另一个框的提示要复原");
    await pasteOnce("focus-route.png", 11);
    assert.equal(await page.locator('[data-suite-image-thumb="product"]').count(), 4,
      "粘贴必须跟着当前聚焦的框走");
    assert.equal(await page.locator('[data-suite-image-thumb="reference"]').count(), 1,
      "参考图不该被这次粘贴影响");

    await page.locator('[data-suite-identity="productName"]').fill("产品 A");
    await page.locator('[data-suite-identity="brand"]').fill("品牌 A");
    assert.equal(await nextButton.isDisabled(), true, "产品图 + 产品身份 still needs a style brief");
    await page.locator("[data-suite-brief]").fill("高级简洁的产品视觉，突出包装质感和材质细节。");
    assert.equal(await nextButton.isDisabled(), false, "产品图 + 产品身份 + 风格简报 satisfies 基础资料");

    const thumbBox = await page.locator('[data-suite-image-thumb="product"]').first().boundingBox();
    assert.ok(thumbBox.width <= 72, `The 产品图 thumbnails must stay small, got ${thumbBox.width}px`);

    await page.locator('[data-suite-image-thumb="product"]').first().hover();
    await page.locator('[data-suite-image-remove="product"]').first().click();
    assert.equal(await page.locator('[data-suite-image-thumb="product"]').count(), 3);
    assert.equal(await page.locator('[data-suite-image-count="product"]').innerText(), "已添加 3 / 8 张");

    await nextButton.click();
    assert.equal(await page.locator("[data-suite-step]").count(), 0);
    assert.equal(await page.locator("[data-suite-generate]").count(), 1);

    assert.equal(await backButton.isDisabled(), false, "Rollback must be available from the second step onward");
    await backButton.click();
    assert.equal(await page.locator("[data-suite-generate]").count(), 1,
      "Clicking the rollback control must return to basic info with its generate action");
    assert.equal(await backButton.isDisabled(), true);
    assert.equal(await page.locator('[data-suite-image-thumb="product"]').count(), 3, "产品图 must survive a step rollback");
    assert.equal(await page.locator('[data-suite-image-thumb="reference"]').count(), 1, "参考图 must survive a step rollback");
    assert.equal(await page.locator("[data-suite-step-reference]").isChecked(), true, "Step reference intent must survive page rerender and step rollback");
    assert.equal(await page.locator('[data-suite-image-zone="product"]').evaluate((element) => element.classList.contains("is-focused")), false,
      "重新渲染后不应残留聚焦态");
    await page.getByRole("button", { name: /保存并进入下一步/ }).click();
    assert.equal(await page.locator("[data-suite-generate]").count(), 1);

    await page.locator(".suite-studio-task-rail").hover();
    await page.getByRole("button", { name: "＋ 新建套图" }).click();
    await page.getByRole("button", { name: "选择多色号模式" }).click();
    assert.equal(await page.locator("[data-suite-step]").count(), 0);
    assert.equal(await page.locator("[data-suite-task-delete]").count(), 2);
    await page.locator(".suite-studio-task-rail").hover();
    await page.locator("[data-suite-task]").nth(1).click();
    assert.equal(await page.locator("[data-suite-step]").count(), 0);
    await page.locator(".suite-studio-task-rail").hover();
    await page.locator("[data-suite-task-delete]").nth(1).click();
    assert.equal(await page.locator("[data-suite-task]").count(), 1,
      "Deleting a suite task removes it from the task rail");

    const integrationPage = await browser.newPage();
    const indexUrl = pathToFileURL(path.join(projectRoot, "index.html"));
    await integrationPage.goto(indexUrl.href);
    await integrationPage.addStyleTag({ content: ".app-dock { transform: translate(-50%, -12px) !important; } #authModal { display: none !important; }" });
    assert.equal(await integrationPage.locator('[data-view="promptOptimization"]').getAttribute("hidden"), null);
    await integrationPage.locator('[data-view="promptOptimization"]').click();
    assert.equal(await integrationPage.locator("#promptOptimizationView.active").count(), 1);
    await integrationPage.locator('[data-view="suiteStudio"]').click();
    assert.equal(await integrationPage.locator("#suiteStudioView.active").count(), 1);
    assert.equal(await integrationPage.locator("#promptOptimizationView.active").count(), 0);
    await integrationPage.waitForSelector("[data-suite-mode-picker]");
    assert.equal(await integrationPage.getByRole("button", { name: "选择单色号模式" }).count(), 1);
    await integrationPage.getByRole("button", { name: "选择单色号模式" }).click();
    await integrationPage.locator('[data-suite-identity="productName"]').fill("产品 A");
    await integrationPage.locator('[data-suite-identity="brand"]').fill("品牌 A");
    assert.equal(await integrationPage.locator("[data-suite-image-zone]").count(), 2,
      "基础资料 must render inside the real app shell");
    assert.equal(await integrationPage.locator('[data-suite-image-count="product"]').innerText(), "已添加 0 / 8 张");
    assert.equal(await integrationPage.locator('[data-suite-image-count="reference"]').innerText(), "已添加 0 / 4 张");
    assert.equal(await integrationPage.locator("[data-suite-prompt]").count(), 0);
    assert.equal(await integrationPage.locator("[data-suite-brief]").count(), 1);
    assert.equal(await integrationPage.getByRole("button", { name: /保存并进入下一步/ }).isDisabled(), true);

    // 真实 1440 视口下：卡片用满横向空间，基础资料左栏与规划字段右栏并排。
    const wideCard = await integrationPage.locator(".suite-studio-stage-card").boundingBox();
    assert.ok(wideCard.width >= 900, `基础资料卡片必须用上横向空间, got ${wideCard.width}px`);
    const basicLayout = await integrationPage.locator("[data-suite-basic-layout]").boundingBox();
    assert.ok(basicLayout.width >= wideCard.width * 0.9,
      `基础资料左右两栏必须用上卡片横向空间, got ${basicLayout.width}px of ${wideCard.width}px`);
    const columns = await integrationPage.evaluate(() => {
      const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
      const media = rect('[data-suite-image-zone="product"]');
      const reference = rect('[data-suite-image-zone="reference"]');
      const identity = rect('[data-suite-basic-column="identity"]');
      const planning = rect('[data-suite-basic-planning-fields]');
      return {
        mediaRight: media.right, mediaTop: media.top, mediaBottom: media.bottom,
        referenceTop: reference.top, referenceBottom: reference.bottom, referenceRight: reference.right,
        identityLeft: identity.left, identityTop: identity.top, identityBottom: identity.bottom, identityRight: identity.right,
        planningLeft: planning.left, planningTop: planning.top, planningRight: planning.right
      };
    });
    assert.ok(columns.planningLeft > columns.identityRight,
      "基础资料的卖点与禁止字段必须位于产品信息右侧");
    assert.ok(columns.identityTop < columns.mediaTop, "产品身份行必须位于素材行上方");
    assert.ok(columns.identityRight <= columns.referenceRight + 1, "基础资料字段必须停留在左侧布局内");
    assert.ok(Math.abs(columns.referenceTop - columns.mediaTop) < 1, "参考图必须与产品图处在同一行");

    // `body[data-view="suiteStudio"] { overflow: hidden }` needs a bounded height chain, otherwise
    // the module grows the page past the viewport and the wheel ends up with nothing to scroll.
    await integrationPage.setInputFiles('[data-suite-image-input="product"]',
      Array.from({ length: 8 }, (_, index) => ({ name: `shot-${index}.png`, mimeType: "image/png", buffer: PNG_1X1 })));
    const bounds = await integrationPage.evaluate(() => {
      const scroller = document.querySelector(".suite-studio-main");
      return {
        pageOverflow: document.scrollingElement.scrollHeight - innerHeight,
        bodyOverflowY: getComputedStyle(document.body).overflowY,
        clientH: scroller.clientHeight,
        scrollH: scroller.scrollHeight
      };
    });
    assert.ok(bounds.pageOverflow <= 1,
      `The suite workspace must stay inside the viewport, page overflows by ${bounds.pageOverflow}px`);
    assert.equal(bounds.bodyOverflowY, "hidden");
    assert.ok(bounds.scrollH > bounds.clientH, "The step surface itself must be the scroll container");

    await integrationPage.mouse.move(900, 400);
    await integrationPage.mouse.wheel(0, 600);
    await integrationPage.waitForTimeout(250);
    const wheelDelta = await integrationPage.evaluate(() => document.querySelector(".suite-studio-main").scrollTop);
    assert.ok(wheelDelta > 0, `The wheel must scroll the suite workspace, moved ${wheelDelta}px`);

    const playhead = async (action) => {
      await integrationPage.evaluate(action);
      await integrationPage.waitForTimeout(150);
      return integrationPage.evaluate(() => {
        const box = (selector) => document.querySelector(selector).getBoundingClientRect();
        const scroller = box(".suite-studio-main");
        return {
          scrollerTop: scroller.top,
          scrollerBottom: scroller.bottom,
          cardTop: box(".suite-studio-stage-card").top,
          nextBottom: box("[data-suite-next]").bottom,
          backTop: box(".suite-studio-back").top,
          backBottom: box(".suite-studio-back").bottom,
          viewport: innerHeight
        };
      });
    };

    const atBottom = await playhead(() => {
      const scroller = document.querySelector(".suite-studio-main");
      scroller.scrollTop = scroller.scrollHeight;
    });
    assert.ok(atBottom.nextBottom <= atBottom.scrollerBottom + 1,
      "The advance button must be reachable once the surface is scrolled to the end");
    assert.ok(atBottom.backTop >= 0 && atBottom.backBottom <= atBottom.viewport + 1,
      `The rollback control must stay pinned inside the viewport while the step scrolls, got ${atBottom.backTop}-${atBottom.backBottom}`);

    const atTop = await playhead(() => { document.querySelector(".suite-studio-main").scrollTop = 0; });
    assert.ok(atTop.cardTop >= atTop.scrollerTop - 1,
      "Centering the step card must not push its top out of reach");

    // 窄屏必须退回单栏：素材堆到产品身份下面。
    await integrationPage.setViewportSize({ width: 820, height: 900 });
    await integrationPage.waitForTimeout(150);
    const narrow = await integrationPage.evaluate(() => {
      const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
      return {
        referenceBottom: rect('[data-suite-image-zone="reference"]').bottom,
        identityBottom: rect('[data-suite-basic-column="identity"]').bottom,
        mediaTop: rect('[data-suite-basic-column="media"]').top,
        cardWidth: rect(".suite-studio-stage-card").width
      };
    });
    assert.ok(narrow.mediaTop >= narrow.identityBottom - 1,
      "窄屏必须把素材堆到产品身份下面，而不是并排");
    await integrationPage.setViewportSize({ width: 1280, height: 720 });
  } finally {
    await browser.close();
  }

  process.stdout.write(`${JSON.stringify({ ok: true, cases: 126 })}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
