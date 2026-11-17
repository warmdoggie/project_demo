const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const temporaryStorage = fs.mkdtempSync(path.join(os.tmpdir(), "suite-name-visibility-"));
process.env.STORAGE_DRIVER = "json";
process.env.STORAGE_DIR = temporaryStorage;
const studio = require("../../suiteStudio");
const { buildSuiteProductFacts, validateSuiteGenerationInput, generateSuiteFromInput } = require("../services/suiteOntologyPipelineService");
const { buildSlotRoleCards } = require("../visualOntology/slotRoleCards");
const { buildDefaultSuiteStyleContract } = require("../visualOntology/suiteStyleContract");
const { compileSlotPrompt } = require("../visualOntology/promptSegmentCompiler");
const { buildSlotCreativeTask } = require("../visualOntology/slotCreativePlan");

async function main() {
  const packagingOnly = await buildSuiteProductFacts({ factsSnapshot: { showBrand: false, showProductName: false, packageText: ["Original packaging print"] } });
  assert.equal(packagingOnly.identityLocks.includes("brand_name"), true, "Disabling extra branding must preserve the product's printed brand");
  assert.equal(packagingOnly.facts.find(fact => fact.type === "packaging_text")?.value, "Original packaging print");
  for (const showBrand of [true, false]) {
    for (const showProductName of [true, false]) {
      const input = { taskId: "visibility", showBrand, showProductName,
        brand: showBrand ? "Example Brand" : "", productName: showProductName ? "Travel Brush" : "",
        brief: "模特展示与产品排版", claims: ["Portable Design"], productAssetIds: ["p1"] };
      const payload = studio.buildSuiteGeneratePayload(input);
      assert.equal(payload.showBrand, showBrand);
      assert.equal(payload.showProductName, showProductName);
      assert.deepEqual(payload.claims, ["Portable Design"]);
      const facts = await buildSuiteProductFacts({ factsSnapshot: { ...input, brand: "Example Brand", productName: "Travel Brush", packageText: ["Example Brand", "Travel Brush"] } });
      assert.equal(facts.facts.some((fact) => fact.type === "brand"), showBrand);
      assert.equal(facts.mustAppear.some((line) => line.includes("Example Brand")), showBrand);
      assert.equal(Boolean(facts.productName), showProductName);
      assert.equal(facts.identityLocks.includes("brand_name"), true, "Brand-copy selection must never remove product identity preservation");
      assert.equal(facts.identityLocks.includes("packaging_text"), true);
      assert.equal(facts.facts.find(fact => fact.type === "packaging_text")?.value, "Example Brand; Travel Brush");
      const card = buildSlotRoleCards({}).hero;
      const prompt = compileSlotPrompt({ card, contract: buildDefaultSuiteStyleContract({}), productFacts: facts,
        plan: { slotId: "hero", locked: [], variations: [], expressions: null } });
      assert.match(prompt.imagePrompt, /Preserve all existing product and packaging print exactly/i);
      assert.match(prompt.imagePrompt, /Set no added text in this frame/i,
        "An empty copy layer must not turn the photographed packaging into a blank label");
      assert.match(prompt.imagePrompt, /Added overlay copy must be in English; existing product and packaging print retains its original wording and language/i);
      assert.doesNotMatch(prompt.imagePrompt, /overrides printed-detail preservation|Do not display .*anywhere/i);
      if (!showBrand) assert.match(prompt.imagePrompt, /Do not add extra brand names, logos or wordmarks outside the product/i);
      if (!showProductName) assert.match(prompt.imagePrompt, /Do not add an extra product name outside the product/i);
      const task = buildSlotCreativeTask([], {}, { productFacts: facts });
      assert.equal(task.productContext.showBrand, showBrand);
      assert.equal(task.productContext.showProductName, showProductName);
      // Reach task lookup rather than fail name validation; no model call or image is created.
      await assert.rejects(generateSuiteFromInput({ input: { ...payload, taskId: "missing-visibility-task" }, actorInput: { id: "visibility-test", role: "designer" } }),
        (error) => error.status === 404);
    }
  }
  for (const field of ["showBrand", "showProductName"]) {
    assert.throws(() => validateSuiteGenerationInput({ [field]: "false" }), (error) => error.code === "VALIDATION_ERROR");
  }
  const state = studio.createSuiteStudioState();
  state.createTask("draft");
  state.selectMode("draft", "single");
  state.addImages("draft", "product", [new File(["image"], "product.png", { type: "image/png" })]);
  state.setDeliveryField("draft", "showBrand", false);
  state.setDeliveryField("draft", "showProductName", false);
  assert.equal(state.blockingReason(state.readTask("draft")), null);
  assert.equal(state.isBasicInfoReady(state.readTask("draft")), true);
  const snapshot = state.snapshotTask("draft");
  state.restoreTask("restored", snapshot);
  assert.equal(state.readDelivery("restored").showBrand, false);
  assert.equal(state.readDelivery("restored").showProductName, false);
  state.createTask("other");
  assert.equal(state.readDelivery("other").showBrand, true);
  state.restoreTask("legacy", { delivery: { productName: "Brush", brand: "TEST" } });
  assert.equal(state.readDelivery("legacy").showBrand, true);
  assert.equal(state.readDelivery("legacy").showProductName, true);
  const instruction = studio.buildSuiteRevisionInstruction({ userPrompt: "放大产品", brand: "Example Brand", productName: "Travel Brush", showBrand: false, showProductName: false });
  assert.doesNotMatch(instruction, /Example Brand|Travel Brush/);
  assert.match(instruction, /不额外添加品牌/);
  assert.match(instruction, /不额外添加产品名称/);
  assert.match(instruction, /保留产品及包装上的原有印刷/);
  assert.doesNotMatch(instruction, /不展示品牌|不展示产品名称|包括包装上的/);
  const policies = [
    require("../agents/suiteStyleContractAgent").STYLE_CONTRACT_POLICY,
    require("../visualOntology/slotCreativePlan").SLOT_CREATIVE_POLICY,
    require("../visualOntology/slotCopy").COPY_POLICY
  ];
  let reviewPolicy;
  await require("../services/suiteDesignReview").reviewSuiteDesign({ slotIds: ["hero"], prompts: [{ slotId: "hero", imagePrompt: "Preserve the printed label" }] }, {
    config: {}, requestCompletion: async messages => { reviewPolicy = messages[0].content; return { rawContent: JSON.stringify({ slots: [{ slotId: "hero", passed: true, issues: [] }] }) }; }
  });
  for (const policy of [...policies, reviewPolicy]) {
    assert.match(policy, /preserve existing product and packaging print/i,
      "All planning and review stages must distinguish packaging fidelity from added name copy");
    assert.doesNotMatch(policy, /omit that name everywhere|omit all brand names.*including packaging|excludes logos and wordmarks, including packaging/i);
  }
  await verifyBrowser();
  console.log(JSON.stringify({ ok: true, nameVisibilityCombinations: 4, draftRestore: true, revision: true }));
}

async function verifyBrowser() {
  const { chromium } = require("playwright-core");
  const executablePath = [process.env.CHROME_PATH, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Google/Chrome/Application/chrome.exe"].find((candidate) => candidate && fs.existsSync(candidate));
  const projectRoot = path.resolve(__dirname, "../..");
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    for (const showBrand of [true, false]) for (const showProductName of [true, false]) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      await page.setContent('<div class="app-shell dock-layout"><main class="main"><section class="view suite-studio-view active" id="fixture"></section></main></div>');
      await page.addStyleTag({ path: path.join(projectRoot, "styles.css") });
      for (const script of ["uploadFileCollection.js", "generationLifecycle.js", "suiteStudio.js"]) await page.addScriptTag({ path: path.join(projectRoot, script) });
      await page.evaluate(() => {
        document.body.dataset.view = "suiteStudio";
        window.__calls = [];
        window.fetch = async (url, options) => {
          const body = typeof options.body === "string" ? JSON.parse(options.body) : null;
          window.__calls.push({ url, body });
          const data = url === "/api/tasks" ? { task: { id: "browser-task" } }
            : url.endsWith("/assets/upload") ? { assets: [{ id: "p1" }] }
              : { suite: {}, prompts: [], jobs: [], gate: { passed: 0, failed: 0 } };
          return { ok: true, json: async () => ({ success: true, data }) };
        };
        window.__studio = window.FrameSuiteStudio.mount({ root: document.querySelector("#fixture"), taskId: "browser-task" });
      });
      await page.getByRole("button", { name: "选择单色号模式" }).click();
      await page.locator('[data-suite-identity="brand"]').fill("Example Brand");
      await page.locator('[data-suite-identity="productName"]').fill("Travel Brush");
      await page.locator('[data-suite-visibility="showBrand"]').setChecked(showBrand);
      await page.locator('[data-suite-visibility="showProductName"]').setChecked(showProductName);
      assert.match(await page.locator('[data-suite-visibility="showBrand"]').locator('..').innerText(), /额外添加品牌/);
      assert.match(await page.locator('[data-suite-visibility="showProductName"]').locator('..').innerText(), /额外添加产品名称/);
      assert.match(await page.locator('.suite-studio-field-hint').allTextContents().then(lines => lines.join(' ')), /包装原有印刷始终保留/);
      assert.equal(await page.locator('[data-suite-identity="brand"]').isDisabled(), !showBrand);
      assert.equal(await page.locator('[data-suite-identity="productName"]').isDisabled(), !showProductName);
      await page.locator("[data-suite-brief]").fill("产品排版、模特展示，保留卖点");
      await page.setInputFiles('[data-suite-image-input="product"]', { name: "product.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==", "base64") });
      const next = page.getByRole("button", { name: /保存并进入下一步/ });
      assert.equal(await next.isEnabled(), true);
      if (!showBrand && !showProductName) {
        for (const width of [1280, 768, 390]) {
          await page.setViewportSize({ width, height: 1000 });
          await page.screenshot({ path: path.join(projectRoot, "outputs", `suite-name-visibility-${width}.png`), fullPage: true });
          assert.equal(await page.locator("[data-suite-visibility]").evaluateAll((controls) => controls.every((control) => {
            const bounds = control.parentElement.getBoundingClientRect();
            return bounds.left >= 0 && bounds.right <= window.innerWidth;
          })), true, `Name visibility controls fit at ${width}px`);
        }
      }
      await next.click();
      await page.locator("[data-suite-generate]").click();
      await page.waitForFunction(() => window.__calls.some((call) => call.url === "/api/suite-studio/generate"));
      const payload = await page.evaluate(() => window.__calls.find((call) => call.url === "/api/suite-studio/generate").body);
      assert.equal(payload.showBrand, showBrand);
      assert.equal(payload.showProductName, showProductName);
      await page.evaluate(() => window.__studio.destroy());
      await page.close();
    }
  } finally { await browser.close(); }
}
main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => {
  if (path.dirname(temporaryStorage) === os.tmpdir() && path.basename(temporaryStorage).startsWith("suite-name-visibility-")) fs.rmSync(temporaryStorage, { recursive: true, force: true });
});
