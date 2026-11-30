const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright-core");

async function main() {
  const projectRoot = path.resolve(__dirname, "../..");
  const mobile = process.argv.includes("--mobile");
  const classic = process.argv.includes("--classic");
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const page = await browser.newPage({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const html = fs.readFileSync(path.join(projectRoot, "index.html"), "utf8")
      .replace(/<script\b[\s\S]*?<\/script>/gi, "").replace(/<link\b[^>]*>/gi, "");
    await page.route("http://localhost:4179/**", (route) => route.fulfill({
      status: 200,
      contentType: route.request().url().includes("/image-") ? "image/svg+xml" : "text/html",
      body: route.request().url().includes("/image-")
        ? '<svg xmlns="http://www.w3.org/2000/svg" width="460" height="360"><rect width="460" height="360" fill="#c5e9dc"/></svg>' : html
    }));
    await page.goto("http://localhost:4179/");
    for (const file of ["styles.css", "assets/mint-ui/theme.css"]) await page.addStyleTag({ path: path.join(projectRoot, file) });
    for (const file of ["singleConversationContext.js", "precisionRegionSelection.js", "generationLifecycle.js", "singleConversationWorkspace.js"]) {
      await page.addScriptTag({ path: path.join(projectRoot, file) });
    }
    await page.evaluate((classic) => {
      document.documentElement.dataset.ui = classic ? "classic" : "mint";
      document.body.dataset.view = "singleConversation";
      document.querySelectorAll(".view").forEach((view) => { view.hidden = true; view.classList.remove("active"); });
      document.querySelectorAll(".auth-overlay").forEach((element) => element.remove());
      const root = document.querySelector("#singleConversationView");
      root.hidden = false;
      root.classList.add("active");
      window.workspace = FrameSingleConversationWorkspace.mount({
        root,
        request: async () => ({ job: { id: "new_job" } }),
        pollJob: () => new Promise((resolve) => { window.finishGeneration = resolve; })
      });
      window.historyDetail = {
        task: { id: "search_task", workflowType: "single_conversation" },
        jobs: Array.from({ length: 9 }, (_, i) => ({
          id: `job_${i}`, status: "succeeded",
          prompt: { userPrompt: i === 0 ? "圣诞背景，保留产品位置" : i === 3 ? "调整光线。".repeat(60) + "圣诞背景不要抢主体" : i === 6 ? "圣诞背景，再加圣诞装饰" : `产品图 ${i + 1} GPT <背景> [细节]` }
        })),
        versions: Array.from({ length: 9 }, (_, i) => ({ id: `v_${i}`, jobId: `job_${i}`, assetId: `a_${i}`, versionNumber: i + 1 })),
        assets: Array.from({ length: 9 }, (_, i) => ({ id: `a_${i}`, type: "generated_output", url: `/image-${i}.svg` }))
      };
      workspace.openServerTask(historyDetail);
    }, classic);
    if (!classic) await page.addScriptTag({ path: path.join(projectRoot, "assets/mint-ui/interface.js") });
    await page.waitForFunction(() => [...document.querySelectorAll("#singleConversationThread img")].every((image) => image.complete && image.naturalWidth));
    const search = page.getByRole("searchbox", { name: "搜索当前对话提示词" });
    assert.equal(await search.count(), 1, "The conversation must expose a prompt search field");
    const results = page.locator("#singleConversationSearchResults button");
    const thread = page.locator("#singleConversationThread");
    const scrollTop = () => thread.evaluate((element) => element.scrollTop);
    const frame = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const beforeSearch = await scrollTop();
    await search.fill(" 圣诞 ");
    assert.equal(await results.count(), 3, "Every matching prompt must be listed once, including matches beyond the preview length");
    assert.deepEqual(await results.locator("small").allTextContents(), ["第 1 轮", "第 4 轮", "第 7 轮"]);
    assert.deepEqual(await results.locator("mark").allTextContents(), ["圣诞", "圣诞", "圣诞"]);
    assert.equal(await scrollTop(), beforeSearch, "Typing a query must not move the conversation");
    for (let i = 0; i < 3; i += 1) {
      await results.nth(i).click();
      await frame();
      const match = page.locator("#singleConversationThread .is-search-current");
      assert.equal(await match.count(), 1);
      assert.equal(await match.locator("small").textContent(), ["第 1 轮", "第 4 轮", "第 7 轮"][i]);
      const visible = await match.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const container = element.closest("#singleConversationThread").getBoundingClientRect();
        return rect.top >= container.top - 1 && rect.top < container.bottom && rect.top < innerHeight;
      });
      assert.equal(visible, true, `Match ${i + 1} must scroll into the visible conversation`);
      assert.equal(await results.nth(i).getAttribute("aria-current"), "true");
    }
    await page.getByRole("button", { name: "下一个匹配" }).click();
    assert.equal(await results.first().getAttribute("aria-current"), "true", "Next must wrap to the first result");
    await page.getByRole("button", { name: "上一个匹配" }).click();
    assert.equal(await results.last().getAttribute("aria-current"), "true");
    await search.press("Enter");
    assert.equal(await results.first().getAttribute("aria-current"), "true");
    await search.press("Shift+Enter");
    assert.equal(await results.last().getAttribute("aria-current"), "true");

    const artifactDir = path.join(projectRoot, ".local", "conversation-search");
    fs.mkdirSync(artifactDir, { recursive: true });
    await page.screenshot({ path: path.join(artifactDir, `${classic ? "classic" : "mint"}-${mobile ? "mobile" : "desktop"}.png`) });
    const panelBox = await page.locator("#singleConversationSearch").boundingBox();
    const threadBox = await thread.boundingBox();
    if (!mobile) assert.ok(panelBox.x + panelBox.width <= threadBox.x, "Desktop search belongs to the left of the conversation");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "Search must not create horizontal page overflow");

    await page.evaluate(() => workspace.openServerTask(historyDetail));
    assert.equal(await search.inputValue(), " 圣诞 ", "Refreshing the same conversation must preserve its query");
    assert.equal(await results.last().getAttribute("aria-current"), "true");
    await search.fill("gPt");
    assert.equal(await results.count(), 6, "Latin searches must ignore case");
    await search.fill("[细节]");
    assert.equal(await results.count(), 6, "Search treats regex punctuation literally");
    await search.fill("<背景>");
    assert.equal(await results.count(), 6);
    assert.equal(await results.first().locator("mark").textContent(), "<背景>", "Prompt content must remain text");
    await search.fill("没有这个关键词");
    assert.equal(await results.count(), 0);
    assert.match(await page.locator("#singleConversationSearchStatus").textContent(), /未找到/);
    assert.equal(await page.getByRole("button", { name: "下一个匹配" }).isDisabled(), true);
    await search.fill("   ");
    assert.equal(await results.count(), 0, "Whitespace must not match the entire conversation");

    await page.locator("#singleConversationPrompt").fill("圣诞，新生成的一轮");
    await page.locator("#singleConversationForm").evaluate((form) => form.requestSubmit());
    await page.waitForFunction(() => Boolean(window.finishGeneration));
    await search.fill("圣诞");
    assert.equal(await results.count(), 4, "A newly sent prompt joins search results while generation is pending");
    await results.first().click();
    const beforeCompletion = await scrollTop();
    await page.evaluate(() => finishGeneration({
      versions: [{ id: "new_v", jobId: "new_job", assetId: "new_a" }],
      assets: [{ id: "new_a", url: "/image-new.svg" }]
    }));
    await page.waitForFunction(() => workspace.getState().phase === "ready");
    await page.waitForFunction(() => [...document.querySelectorAll("#singleConversationThread img")].every((image) => image.complete && image.naturalWidth));
    await frame();
    assert.ok(Math.abs(await scrollTop() - beforeCompletion) < 3, "Finishing generation must not pull a searched historical prompt to the bottom");
    assert.equal(await results.count(), 4);
    assert.equal(await page.locator("#singleConversationThread .is-search-current small").textContent(), "第 1 轮");
    await page.getByRole("button", { name: "清空搜索" }).click();
    assert.equal(await search.inputValue(), "");
    assert.equal(await results.count(), 0);
    assert.equal(await page.locator("#singleConversationThread .is-search-current").count(), 0);
    await search.fill("圣诞");
    await page.evaluate(() => workspace.restoreDraft({ id: "other_conversation", formState: {} }));
    assert.equal(await search.inputValue(), "", "Changing conversations must clear stale search results");
    assert.equal(await results.count(), 0);
    let releaseImage;
    await page.route("http://localhost:4179/image-delayed.svg", (route) => {
      releaseImage = () => route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="460" height="900"><rect width="460" height="900" fill="#c5e9dc"/></svg>'
      });
    });
    await page.evaluate(() => workspace.openServerTask({
      ...historyDetail,
      task: { ...historyDetail.task, id: "delayed_images" },
      assets: historyDetail.assets.map((asset, index) => index === 0 ? { ...asset, url: "/image-delayed.svg" } : asset)
    }));
    await search.fill("圣诞");
    await results.last().click();
    await releaseImage();
    await page.waitForFunction(() => [...document.querySelectorAll("#singleConversationThread img")].every((image) => image.complete && image.naturalWidth));
    await frame();
    assert.equal(await page.locator("#singleConversationThread .is-search-current").evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const container = element.closest("#singleConversationThread").getBoundingClientRect();
      return rect.top >= container.top - 1 && rect.top < container.bottom;
    }), true, "Images loading above a selected result must keep that prompt visible");
    assert.deepEqual(errors, []);
    console.log(`Conversation prompt search UI passed (${classic ? "classic" : "mint"}, ${mobile ? "mobile" : "desktop"}).`);
  } finally {
    await browser.close();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
