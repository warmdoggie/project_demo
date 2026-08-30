#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const {
  assertExecutionAuthorized,
  FrameApiClient,
  prepareOutputDirectory,
  renderMarkdownReport,
  runSuiteLoadTest,
  validateConfig
} = require("./index");

function argumentsFrom(argv) {
  const values = { execute: false, configPath: "" };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--execute") values.execute = true;
    else if (argv[index] === "--config") values.configPath = argv[index += 1] || "";
    else throw new Error(`Unknown argument: ${argv[index]}`);
  }
  if (!values.configPath) throw new Error("Usage: node tools/suite-load-test/run.js --config <file> [--execute]");
  return values;
}

function timestampForFile(isoString) {
  return isoString.replace(/[:.]/g, "-");
}

async function main() {
  const args = argumentsFrom(process.argv.slice(2));
  const absoluteConfigPath = path.resolve(args.configPath);
  const rawConfig = JSON.parse(fs.readFileSync(absoluteConfigPath, "utf8"));
  const config = validateConfig(rawConfig);
  assertExecutionAuthorized({
    execute: args.execute,
    allowPaidTraffic: process.env.FRAME_LOAD_TEST_ALLOW_PAID === "true",
    executionConfirmed: config.executionConfirmed
  });

  if (!args.execute) {
    console.log(JSON.stringify({
      mode: "dry-run",
      baseUrl: config.baseUrl,
      concurrency: config.concurrency,
      durationMinutes: config.durationMinutes,
      drainMinutes: config.drainMinutes,
      includePromptGeneration: config.includePromptGeneration,
      plannedSuiteStarts: config.maxSuiteStarts,
      planCount: config.planIds.length,
      message: "No network requests were sent. Add --execute only after reviewing the config."
    }, null, 2));
    return;
  }

  const email = String(process.env.FRAME_LOAD_TEST_EMAIL || "").trim();
  const password = String(process.env.FRAME_LOAD_TEST_PASSWORD || "");
  if (!email || !password) {
    throw new Error("FRAME_LOAD_TEST_EMAIL and FRAME_LOAD_TEST_PASSWORD are required for execution");
  }

  const configuredOutput = String(rawConfig.outputDirectory || "outputs/load-tests").trim();
  const outputDirectory = prepareOutputDirectory(
    path.resolve(path.dirname(absoluteConfigPath), configuredOutput)
  );

  const client = new FrameApiClient(config.baseUrl);
  await client.login(email, password);
  const report = await runSuiteLoadTest(config, {
    api: client,
    onEvent(event) {
      const at = new Date().toISOString();
      if (event.type === "suite_started") {
        console.error(`[${at}] 启动第 ${event.sequence} 套（${event.planId}）`);
      } else if (event.type === "suite_completed") {
        console.error(`[${at}] 第 ${event.sequence} 套结束：${event.status}`);
      } else if (event.type === "run_stopped") {
        console.error(`[${at}] 停止新增任务：${event.stopReason}`);
      }
    }
  });
  const baseName = `frame-suite-load-${timestampForFile(report.run.startedAt)}`;
  const jsonPath = path.join(outputDirectory, `${baseName}.json`);
  const markdownPath = path.join(outputDirectory, `${baseName}.md`);
  fs.writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx" });
  fs.writeFileSync(markdownPath, renderMarkdownReport(report), { flag: "wx" });
  console.log(JSON.stringify({ mode: "completed", jsonPath, markdownPath, summary: report.summary }, null, 2));
}

main().catch((error) => {
  console.error(error?.message || String(error));
  process.exitCode = 1;
});
