const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright-core");

async function main() {
  const projectRoot = path.resolve(__dirname, "../..");
  const classic = process.argv.includes("--classic");
  const mobile = process.argv.includes("--mobile");
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const page = await browser.newPage({ viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 } });
    page.setDefaultTimeout(5000);
    const html = fs.readFileSync(path.join(projectRoot, "index.html"), "utf8")
      .replace(/<script\b[\s\S]*?<\/script>/gi, "").replace(/<link\b[^>]*>/gi, "");
    await page.route("http://localhost:4179/**", (route) => {
      const isImage = route.request().url().includes("/image-");
      return route.fulfill({
        status: 200,
        contentType: isImage ? "image/svg+xml" : "text/html",
        body: isImage ? '<svg xmlns="http://www.w3.org/2000/svg" width="460" height="360"><rect width="460" height="360" fill="#c5e9dc"/></svg>' : html
      });
    });
    await page.goto("http://localhost:4179/");
    for (const file of ["styles.css", "assets/mint-ui/theme.css"]) await page.addStyleTag({ path: path.join(projectRoot, file) });
    for (const file of ["singleConversationContext.js", "precisionRegionSelection.js", "generationLifecycle.js", "singleConversationWorkspace.js"]) {
      await page.addScriptTag({ path: path.join(projectRoot, file) });
    }
    const app = fs.readFileSync(path.join(projectRoot, "app.js"), "utf8");
    await page.addScriptTag({ content: app.slice(app.indexOf("let imageLightboxScale = 1;"), app.indexOf("function imageUrlFromAsset(")) });
    await page.evaluate((classic) => {
      document.documentElement.dataset.ui = classic ? "classic" : "mint";
      document.body.dataset.view = "singleConversation";
      document.querySelectorAll(".view").forEach((view) => { view.hidden = true; view.classList.remove("active"); });
      const root = document.querySelector("#singleConversationView");
      root.hidden = false;
      root.classList.add("active");
      document.querySelectorAll(".auth-overlay").forEach((element) => element.remove());
      window.polls = [];
      window.generationInputs = [];
      window.generationKeys = [];
      window.workspace = FrameSingleConversationWorkspace.mount({
        root,
        openImage: showImageLightbox,
        request: async (url, { body } = {}) => {
          if (url.endsWith("/assets/upload")) return { assets: [{ id: body.get("files").name }] };
          if (url.endsWith("/generation-jobs")) {
            generationInputs.push(body.inputAssetIds);
            generationKeys.push(body.idempotencyKey);
            return { job: { id: `new_job_${polls.length}` } };
          }
          if (url.endsWith("/conversation-stop")) return {};
          if (["/api/tasks/race_parallel", "/api/tasks/race_failure"].includes(url)) return new Promise((resolve) => { window.releaseParallelRefresh = resolve; });
          throw new Error(`Unexpected request: ${url}`);
        },
        pollJob: ({ signal }) => new Promise((resolve, reject) => { polls.push({ signal, resolve, reject }); })
      });
      window.historyDetail = {
        task: { id: "reading_task", workflowType: "single_conversation" },
        jobs: Array.from({ length: 8 }, (_, i) => ({ id: `job_${i}`, status: "succeeded", prompt: { userPrompt: `历史任务 ${i + 1}` } })),
        versions: Array.from({ length: 16 }, (_, i) => ({ id: `v_${i}`, jobId: `job_${Math.floor(i / 2)}`, assetId: `a_${i}`, versionNumber: i + 1 })),
        assets: Array.from({ length: 16 }, (_, i) => ({ id: `a_${i}`, type: "generated_output", url: `/image-${i}.svg` }))
      };
      workspace.openServerTask(historyDetail);
    }, classic);
    await page.addScriptTag({ path: path.join(projectRoot, "assets/mint-ui/interface.js") });
    const frame = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const thread = page.locator("#singleConversationThread");
    const prompt = page.locator("#singleConversationPrompt");
    const send = () => page.locator("#singleConversationForm").evaluate((form) => form.requestSubmit());
    const waitForPoll = (count) => page.waitForFunction((expected) => polls.length === expected, count);
    const scrollTop = () => thread.evaluate((element) => element.scrollTop);
    const atBottom = () => thread.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop < 3);
    await page.waitForFunction(() => [...document.querySelectorAll("#singleConversationThread img")].every((image) => image.complete && image.naturalWidth));
    await thread.hover();
    await page.mouse.wheel(0, -10000);
    await page.waitForFunction(() => document.querySelector("#singleConversationThread").scrollTop === 0);
    const historicalSlot = await page.locator(".single-conversation-result-slot").nth(1).boundingBox();
    const beforeSelection = await scrollTop();
    await page.mouse.click(historicalSlot.x + historicalSlot.width / 2, historicalSlot.y + historicalSlot.height / 2);
    await frame();
    const afterSelection = await scrollTop();
    assert.ok(Math.abs(afterSelection - beforeSelection) < 3, `Selecting a historical image must preserve the reading position (${beforeSelection} -> ${afterSelection})`);
    assert.equal(await page.evaluate(() => workspace.getState().selectedVersionId), "v_1", "The visible historical candidate must receive the click");
    await thread.evaluate((element) => { element.scrollTop = 150; });
    await frame();
    const beforeRefresh = await scrollTop();
    await page.evaluate(() => workspace.openServerTask(historyDetail));
    await frame();
    assert.ok(Math.abs(await scrollTop() - beforeRefresh) < 3, "Refreshing a task must preserve a nonzero history position");
    await thread.evaluate((element) => { element.scrollTop = 0; });
    await frame();
    const historicalImage = page.locator(".single-conversation-result-primary img").first();
    await historicalImage.scrollIntoViewIfNeeded();
    const beforeLightbox = await scrollTop();
    await historicalImage.click();
    assert.equal(await page.locator("#imageLightbox").isVisible(), true);
    await page.locator("#imageLightbox").click({ position: { x: 5, y: 5 } });
    assert.equal(await page.locator("#imageLightbox").isVisible(), false);
    assert.ok(Math.abs(await scrollTop() - beforeLightbox) < 3, "Opening and closing an old image must preserve the reading position");

    await page.locator("#singleConversationFiles").setInputFiles({ name: "first.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64") });
    await prompt.fill("生成新的商品图");
    await send();
    await waitForPoll(1);
    assert.equal(await page.locator(".single-conversation-message.user p").last().textContent(), "生成新的商品图", "The sent task must appear before generation completes");
    assert.equal(await page.locator("#singleConversationThread [aria-busy=true]").count(), 1, "A running task must have a waiting placeholder");
    assert.equal(await prompt.inputValue(), "", "Sending must free the composer immediately");
    assert.equal(await page.locator("#singleConversationContextList img").count(), 0, "Sending must free the attachment area for the next task");
    assert.equal(await page.locator("#singleConversationSubmit").getAttribute("type"), "submit", "The composer must keep its send action while another task is generating");
    assert.equal(await page.locator("#singleConversationThread [data-stop-turn]").count(), 1, "Stop belongs to the waiting image");
    await prompt.fill("下一条尚未发送的任务");
    await page.locator("#singleConversationFiles").setInputFiles({ name: "next-unsent.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64") });
    const artifactDir = path.join(projectRoot, ".local", "conversation-reading");
    fs.mkdirSync(artifactDir, { recursive: true });
    await page.screenshot({ path: path.join(artifactDir, `${classic ? "classic" : "mint"}-${mobile ? "mobile" : "desktop"}.png`) });
    if (!classic && !mobile) await page.locator("#singleConversationThread [aria-busy=true] .single-conversation-result-pending").screenshot({ path: path.join(artifactDir, "pending-preview.png") });
    await thread.hover();
    await page.mouse.wheel(0, -10000);
    await page.waitForFunction(() => document.querySelector("#singleConversationThread").scrollTop === 0);
    await page.evaluate(() => polls[0].resolve({
      job: { status: "succeeded" }, versions: [{ id: "new_v1", assetId: "new_a1" }],
      assets: [{ id: "new_a1", url: "/image-new.svg" }]
    }));
    await page.waitForFunction(() => workspace.getState().phase === "ready");
    await frame();
    assert.equal(await prompt.inputValue(), "下一条尚未发送的任务", "Completion must preserve the next unsent draft");
    assert.equal(await page.locator("#singleConversationContextList img").count(), 1, "Completion must preserve newly attached draft images");
    assert.ok(await scrollTop() < 3, "Completion must not pull a reader to the latest task");
    assert.equal(await page.locator("#singleConversationThread [aria-busy=true]").count(), 0);

    await send();
    await waitForPoll(2);
    await page.evaluate(() => polls[1].resolve({
      job: { status: "succeeded" }, versions: [{ id: "new_v2", assetId: "new_a2" }],
      assets: [{ id: "new_a2", url: "/image-new-2.svg" }]
    }));
    await page.waitForFunction(() => workspace.getState().phase === "ready");
    await page.waitForFunction(() => [...document.querySelectorAll("#singleConversationThread img")].every((image) => image.complete));
    await frame();
    assert.equal(await atBottom(), true, "A reader following the latest task must keep following after its image loads");

    await prompt.fill("会失败的任务");
    await send();
    await waitForPoll(3);
    await prompt.fill("失败期间的新草稿");
    await page.evaluate(() => polls[2].reject(new Error("Generation failed")));
    await page.waitForFunction(() => workspace.getState().phase === "error");
    assert.equal(await prompt.inputValue(), "失败期间的新草稿");
    assert.equal(await page.locator("#singleConversationThread [aria-busy=true]").count(), 0, "A failed task must not leave a waiting placeholder");
    await prompt.fill("离开后失败的任务");
    await send();
    await waitForPoll(4);
    await page.evaluate(() => workspace.restoreDraft({ id: "other_task", formState: { promptText: "另一条对话的草稿" } }));
    await page.evaluate(() => polls[3].reject(new Error("Background failure")));
    await frame();
    assert.equal(await prompt.inputValue(), "另一条对话的草稿", "A background failure must not overwrite the active workspace");
    await page.evaluate(() => workspace.openServerTask(historyDetail));
    assert.equal(await prompt.inputValue(), "离开后失败的任务", "A background failure must retain its submitted prompt for retry");
    await page.locator("#singleConversationFiles").setInputFiles({ name: "parallel-first.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64") });
    await prompt.fill("并行任务一");
    await prompt.press("Enter");
    await waitForPoll(5);
    await page.locator("#singleConversationFiles").setInputFiles({ name: "parallel-second.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64") });
    await prompt.fill("并行任务二");
    await prompt.press("Enter");
    await waitForPoll(6);
    assert.equal(await page.locator("#singleConversationThread [data-stop-turn]").count(), 2);
    assert.deepEqual(await page.evaluate(() => generationInputs.slice(-2)), [["parallel-first.png"], ["parallel-second.png"]],
      "Overlapping tasks must keep their own images");
    await prompt.fill("并行生成期间的新草稿");
    const parallelStops = page.locator("#singleConversationThread [data-stop-turn]");
    await parallelStops.first().click();
    assert.equal(await page.evaluate(() => polls[4].signal.aborted), true);
    assert.equal(await page.evaluate(() => polls[5].signal.aborted), false, "Stopping one image must keep the other generating");
    await page.evaluate(() => {
      polls[4].resolve({ versions: [{ id: "cancelled_late" }], assets: [] });
      polls[5].resolve({ versions: [{ id: "parallel_v2", assetId: "parallel_a2" }], assets: [{ id: "parallel_a2", url: "/image-parallel.svg" }] });
    });
    await page.waitForFunction(() => workspace.getState().phase === "ready");
    assert.equal(await prompt.inputValue(), "并行生成期间的新草稿");
    assert.equal(await page.locator("#singleConversationContextList img").count(), 0);
    await page.evaluate(() => workspace.openServerTask({
      task: { id: "partial_task", workflowType: "single_conversation" },
      jobs: [{ id: "partial_job", status: "running", requestedCount: 2, prompt: { userPrompt: "部分完成的任务" } }],
      versions: [{ id: "partial_v", jobId: "partial_job", assetId: "partial_a" }],
      assets: [{ id: "partial_a", type: "generated_output", url: "/image-partial.svg" }]
    }));
    assert.deepEqual(await page.locator(".single-conversation-message.user p").allTextContents(), ["部分完成的任务"],
      "A restored task with partial outputs must appear once");
    assert.equal(await page.locator("#singleConversationThread [aria-busy=true]").count(), 1);
    assert.equal(await page.locator(".single-conversation-result-primary img").count(), 1, "Partial outputs must remain visible while waiting");
    await page.locator("#singleConversationThread [data-stop-turn]").click();
    await page.evaluate(() => polls[6].resolve({ versions: [], assets: [] }));
    await page.evaluate(() => workspace.openServerTask({
      task: { id: "reload_parallel", workflowType: "single_conversation" }, versions: [],
      assets: [{ id: "old_source", type: "reference_layout", url: "/image-old-source.svg" }],
      jobs: [
        { id: "reload_1", status: "running", createdAt: "2026-11-16T01:00:00Z", prompt: { userPrompt: "恢复任务一" } },
        { id: "reload_2", status: "running", createdAt: "2026-11-16T01:00:01Z", prompt: { userPrompt: "恢复任务二" } }
      ]
    }));
    await waitForPoll(9);
    assert.equal(await page.locator("#singleConversationThread [data-stop-turn]").count(), 2, "Reopening must restore every running task");
    assert.equal(await page.locator("#singleConversationContextList img").count(), 0, "Submitted images must stay cleared after reopening");
    await page.locator("#singleConversationThread [data-stop-turn]").first().click();
    assert.equal(await page.evaluate(() => polls[7].signal.aborted), true);
    assert.equal(await page.evaluate(() => polls[8].signal.aborted), false);
    await prompt.fill("刷新期间的新任务");
    await prompt.press("Enter");
    await waitForPoll(10);
    await page.evaluate(() => polls[9].resolve({ versions: [{ id: "live_after_restore" }], assets: [] }));
    await page.waitForFunction(() => workspace.getState().turns.some((turn) => turn.version.id === "live_after_restore"));
    await page.evaluate(() => polls[8].resolve({
      job: { id: "reload_2", status: "succeeded" },
      versions: [{ id: "reloaded_result", jobId: "reload_2" }], assets: []
    }));
    await page.waitForFunction(() => workspace.getState().phase === "ready");
    assert.deepEqual(await page.locator(".single-conversation-message.user p").allTextContents(), ["恢复任务二", "刷新期间的新任务"],
      "Resumed and newly sent tasks must preserve their own prompts and submission order");
    await page.evaluate(() => workspace.openServerTask({
      task: { id: "race_parallel", workflowType: "single_conversation" }, versions: [], assets: [],
      jobs: [{ id: "race_old", status: "running", prompt: { userPrompt: "等待恢复的任务" } }]
    }));
    await waitForPoll(11);
    await prompt.fill("刷新返回前完成的新任务");
    await send();
    await waitForPoll(12);
    await page.evaluate(() => polls[10].resolve({ job: { id: "race_old", status: "succeeded" }, versions: [], assets: [] }));
    await page.waitForFunction(() => Boolean(window.releaseParallelRefresh));
    await page.evaluate(() => polls[11].resolve({
      job: { id: "new_job_11", status: "succeeded" }, versions: [{ id: "race_new_v", jobId: "new_job_11" }], assets: []
    }));
    await page.waitForFunction(() => workspace.getState().turns.some((turn) => turn.version.id === "race_new_v"));
    await page.evaluate(() => releaseParallelRefresh({
      task: { id: "race_parallel", workflowType: "single_conversation" }, assets: [],
      jobs: [
        { id: "race_old", status: "succeeded", prompt: { userPrompt: "等待恢复的任务" } },
        { id: "new_job_11", idempotencyKey: generationKeys.at(-1), status: "running", prompt: { userPrompt: "刷新返回前完成的新任务" } }
      ],
      versions: [{ id: "race_old_v", jobId: "race_old" }]
    }));
    await frame();
    assert.deepEqual(await page.evaluate(() => workspace.getState().turns.map((turn) => turn.version.id)), ["race_old_v", "race_new_v"],
      "An older refresh response must retain concurrently completed results");
    assert.deepEqual(await page.locator(".single-conversation-message.user p").allTextContents(), ["等待恢复的任务", "刷新返回前完成的新任务"],
      "An older refresh response must not erase a task that just completed");
    assert.equal(await page.locator("#singleConversationThread [data-stop-turn]").count(), 0, "An older refresh must not revive a completed waiting card");
    await page.evaluate(() => {
      window.releaseParallelRefresh = null;
      workspace.openServerTask({
        task: { id: "race_failure", workflowType: "single_conversation" }, versions: [], assets: [],
        jobs: [{ id: "failure_old", status: "running" }]
      });
    });
    await waitForPoll(13);
    await prompt.fill("刷新返回前失败的新任务");
    await send();
    await waitForPoll(14);
    await page.evaluate(() => polls[12].resolve({ job: { id: "failure_old", status: "succeeded" }, versions: [], assets: [] }));
    await page.waitForFunction(() => Boolean(window.releaseParallelRefresh));
    await page.evaluate(() => polls[13].reject(new Error("Concurrent failure")));
    await page.waitForFunction(() => workspace.getState().pendingTurns.length === 1);
    await page.evaluate(() => releaseParallelRefresh({
      task: { id: "race_failure", workflowType: "single_conversation" }, assets: [],
      jobs: [
        { id: "failure_old", status: "succeeded" },
        { id: "new_job_13", idempotencyKey: generationKeys.at(-1), status: "running" }
      ], versions: [{ id: "failure_old_v", jobId: "failure_old" }]
    }));
    await frame();
    assert.equal(await page.locator("#singleConversationThread [data-stop-turn]").count(), 0,
      "An older refresh must not revive a failed waiting card without a poll");
    assert.equal(await prompt.inputValue(), "刷新返回前失败的新任务");
    console.log(`Conversation reading browser verification passed (${classic ? "classic" : "mint"}, ${mobile ? "mobile" : "desktop"})`);
  } finally {
    await browser.close();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
