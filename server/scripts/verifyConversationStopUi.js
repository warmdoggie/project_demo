const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright-core");

async function main() {
  const projectRoot = path.resolve(__dirname, "../..");
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const html = fs.readFileSync(path.join(projectRoot, "index.html"), "utf8")
      .replace(/<script\b[\s\S]*?<\/script>/gi, "").replace(/<link\b[^>]*>/gi, "");
    await page.route("http://localhost:4179/**", (route) => route.fulfill({
      status: route.request().url() === "http://localhost:4179/" ? 200 : 404,
      contentType: "text/html", body: route.request().url() === "http://localhost:4179/" ? html : ""
    }));
    await page.goto("http://localhost:4179/");
    for (const file of ["styles.css", "assets/mint-ui/theme.css"]) await page.addStyleTag({ path: path.join(projectRoot, file) });
    for (const file of ["singleConversationContext.js", "precisionRegionSelection.js", "generationLifecycle.js", "singleConversationWorkspace.js"]) {
      await page.addScriptTag({ path: path.join(projectRoot, file) });
    }
    await page.evaluate(() => {
      document.documentElement.dataset.ui = "mint";
      document.querySelectorAll(".view").forEach((view) => { view.hidden = true; view.classList.remove("active"); });
      const root = document.querySelector("#singleConversationView");
      root.hidden = false;
      root.classList.add("active");
      document.querySelectorAll(".modal-backdrop, .auth-overlay").forEach((element) => element.remove());
      window.requests = [];
      window.polls = [];
      window.workspace = FrameSingleConversationWorkspace.mount({
        root,
        ensureDraft: async (projection, { signal } = {}) => {
          if (!window.releaseDraft) await new Promise((resolve) => { window.releaseDraft = resolve; });
          if (signal?.aborted) return;
          workspace.restoreDraft({ id: "draft_stop", formState: projection.formState });
        },
        request: async (url, options = {}) => {
          requests.push({ url, body: options.body });
          if (url === "/api/tasks") return { task: { id: "task_stop", workflowType: "single_conversation" } };
          if (url.endsWith("/generation-jobs")) return { job: { id: `job_${requests.length}` } };
          if (url.endsWith("/conversation-stop")) {
            if (window.delayNextStop) {
              window.delayNextStop = false;
              await new Promise((resolve) => { window.releaseStop = resolve; });
            }
            if (window.failNextStop) { window.failNextStop = false; throw new Error("offline"); }
            return { taskId: "task_stop" };
          }
          if (url === "/api/tasks/refresh_race") {
            window.refreshSignal = options.signal;
            return new Promise((resolve) => { window.releaseRefresh = resolve; });
          }
          throw new Error(`Unexpected request: ${url}`);
        },
        pollJob: ({ signal, onUpdate }) => new Promise((resolve) => { polls.push({ signal, onUpdate, resolve }); })
      });
    });
    const button = page.locator("#singleConversationSubmit");
    const stopButton = () => page.locator("#singleConversationThread [data-stop-turn]").last();
    const send = () => page.locator("#singleConversationForm").evaluate((form) => form.requestSubmit());
    const wait = (predicate) => page.waitForFunction(predicate, null, { timeout: 5000 });
    await page.locator("#singleConversationPrompt").fill("First turn");
    await send();
    assert.equal(await stopButton().isEnabled(), true, "Preparing a draft must still allow stopping from its waiting image");
    await stopButton().click();
    await wait(() => document.querySelectorAll("[data-stop-turn]").length === 0);
    assert.equal(await page.evaluate(() => requests.length), 0, "Stop during draft preparation must prevent task submission");

    await page.locator("#singleConversationPrompt").fill("Generate a product image");
    await send();
    await wait(() => polls.length === 1);
    await page.evaluate(() => releaseDraft());
    assert.equal(await button.isDisabled(), false);
    assert.equal(await button.getAttribute("type"), "submit");
    assert.equal(await page.locator("#singleConversationForm [data-stop-turn]").count(), 0, "Stopping must not occupy the composer send action");
    const style = await stopButton().evaluate((element) => {
      const square = getComputedStyle(element, "::before");
      return { mask: square.maskImage, width: square.width, height: square.height, background: getComputedStyle(element).backgroundColor };
    });
    assert.equal(style.mask, "none", "Stop must use a square in its waiting image");
    assert.equal(style.width, style.height);
    const artifactDir = path.join(projectRoot, ".local", "conversation-stop");
    fs.mkdirSync(artifactDir, { recursive: true });
    await stopButton().screenshot({ path: path.join(artifactDir, "stop-button.png") });
    await page.locator("#singleConversationPrompt").fill("");
    await page.locator("#singleConversationPrompt").press("Enter");
    assert.equal(await page.evaluate(() => workspace.getState().phase), "generating", "Enter must not accidentally stop a running task");
    await page.evaluate(() => { window.delayNextStop = true; });
    await stopButton().click();
    assert.equal(await page.evaluate(() => workspace.getState().phase), "stopped", "A slow stop response must not keep the composer waiting");
    assert.equal(await button.isDisabled(), false);
    assert.equal(await button.getAttribute("type"), "submit");
    assert.equal(await page.evaluate(() => polls[0].signal.aborted), true);
    await page.evaluate(() => {
      const key = requests.find((request) => request.url.endsWith("/generation-jobs")).body.idempotencyKey;
      window.staleDetail = {
        task: { id: "task_stop", workflowType: "single_conversation" }, assets: [],
        versions: [{ id: "late_from_storage", jobId: "stopped_job" }],
        jobs: [{ id: "stopped_job", idempotencyKey: key, status: "polling", slots: [{ status: "polling" }] }]
      };
      workspace.openServerTask(staleDetail);
    });
    assert.equal(await page.evaluate(() => workspace.getState().turns.length), 0, "Reopening must not retrieve a stopped turn from stored results");
    assert.equal(await page.evaluate(() => polls.length), 1, "Reopening must not restart the stopped task-ID query");
    await page.locator("#singleConversationPrompt").fill("Next turn");
    await send();
    await wait(() => polls.length === 2);
    await page.locator("#singleConversationPrompt").fill("Unsent follow-up");
    await page.evaluate(() => releaseStop({}));
    await new Promise(setImmediate);
    assert.equal(await stopButton().isVisible(), true);
    assert.equal(await page.locator("#singleConversationStatus").textContent().then((value) => value.includes("已停止")), false,
      "A late stop acknowledgement must not overwrite the next turn's status");
    assert.equal(await page.evaluate(() => requests.filter((request) => request.url === "/api/tasks").length), 1,
      "Resending after stop must continue in the same conversation task");
    await page.evaluate(() => {
      const late = { job: { status: "succeeded", requestedCount: 1 }, versions: [{ id: "late" }], assets: [] };
      polls[0].onUpdate(late);
      polls[0].resolve(late);
    });
    await wait(() => document.querySelectorAll("[data-stop-turn]").length === 1);
    assert.equal(await page.evaluate(() => workspace.getState().phase), "generating");
    assert.equal(await page.locator("#singleConversationPrompt").inputValue(), "Unsent follow-up");
    await page.evaluate(() => polls[1].resolve({
      job: { status: "succeeded" }, versions: [{ id: "new_version", assetId: "new_asset" }], assets: [{ id: "new_asset" }]
    }));
    await wait(() => workspace.getState().phase === "ready");
    assert.deepEqual(await page.evaluate(() => workspace.getState().turns.map((turn) => turn.version.id)), ["new_version"]);

    await page.evaluate(() => workspace.openServerTask({
      task: { id: "restored_task", workflowType: "single_conversation" }, assets: [], versions: [],
      jobs: [{ id: "restored_job", status: "polling", slots: [{ status: "polling" }] }]
    }));
    await wait(() => polls.length === 3);
    assert.equal(await stopButton().isVisible(), true);
    await page.evaluate(() => { window.failNextStop = true; });
    await stopButton().click();
    await wait(() => workspace.getState().phase === "stop_failed");
    assert.equal(await stopButton().isVisible(), true, "Failed cancellation must keep a retryable stop control");
    await stopButton().click();
    await wait(() => workspace.getState().phase === "stopped");
    assert.equal(await page.evaluate(() => requests.at(-1).body.jobId), "restored_job");
    await page.evaluate(() => polls[2].resolve({ job: { status: "succeeded" }, versions: [{ id: "restored_late" }], assets: [] }));
    assert.equal(await page.evaluate(() => workspace.getState().turns.length), 0, "Resumed polling must not restore a stopped result");
    await page.evaluate(() => workspace.openServerTask({
      task: { id: "refresh_race", workflowType: "single_conversation" }, assets: [], versions: [],
      jobs: [{ id: "refresh_job", status: "polling", slots: [{ status: "polling" }] }]
    }));
    await wait(() => polls.length === 4);
    await page.evaluate(() => polls[3].resolve({ job: { id: "refresh_job", status: "succeeded" }, versions: [], assets: [] }));
    await wait(() => Boolean(window.releaseRefresh));
    await stopButton().click();
    assert.equal(await page.evaluate(() => refreshSignal.aborted), true, "Stop must abort a task-detail lookup already in flight");
    await page.evaluate(() => releaseRefresh({
      task: { id: "refresh_race", workflowType: "single_conversation" },
      jobs: [{ id: "refresh_job", status: "succeeded" }], versions: [{ id: "storage_late", jobId: "refresh_job" }], assets: []
    }));
    await new Promise(setImmediate);
    assert.equal(await page.evaluate(() => workspace.getState().turns.length), 0);
    await page.evaluate(() => workspace.openServerTask({
      task: { id: "persisted_stop", workflowType: "single_conversation", stoppedGenerationKeys: ["cancelled-key"] },
      jobs: [{ id: "persisted_job", idempotencyKey: "cancelled-key", status: "polling" }],
      versions: [{ id: "hidden_output", jobId: "persisted_job" }, { id: "previous_output", jobId: "previous_job" }], assets: []
    }));
    assert.equal(await page.evaluate(() => polls.length), 4, "A fresh workspace must not resume a persisted stopped turn");
    assert.deepEqual(await page.evaluate(() => workspace.getState().turns.map((turn) => turn.version.id)), ["previous_output"],
      "Stored stopped outputs must remain hidden while earlier completed turns remain visible");
    console.log("Conversation stop browser verification passed");
  } finally {
    await browser.close();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
