const fs = require("node:fs/promises");
const path = require("node:path");
require("../config/env");
const { formatErrorReport, listErrorEvents } = require("../services/errorEventService");

const ARGUMENTS = Object.freeze({
  "--source": "source",
  "--severity": "severity",
  "--error-code": "errorCode",
  "--failure-category": "failureCategory",
  "--provider": "provider",
  "--task-id": "taskId",
  "--job-id": "jobId",
  "--slot-id": "slotId",
  "--upstream-task-id": "upstreamTaskId",
  "--fingerprint": "fingerprint",
  "--limit": "limit",
  "--output": "output"
});

function parseArguments(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = ARGUMENTS[argv[index]];
    if (!key || index + 1 >= argv.length) throw new Error(`Unknown or incomplete argument: ${argv[index]}`);
    result[key] = argv[index + 1];
    index += 1;
  }
  return result;
}

function defaultOutputPath(filters) {
  const identity = filters.taskId || filters.jobId || filters.upstreamTaskId || "all";
  const safeIdentity = String(identity).replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 100) || "all";
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  return path.join(process.cwd(), ".local", "error-reports", `${timestamp}-${safeIdentity}.md`);
}

async function main() {
  const argumentsMap = parseArguments(process.argv.slice(2));
  const outputPath = path.resolve(argumentsMap.output || defaultOutputPath(argumentsMap));
  const { output, ...filters } = argumentsMap;
  const events = await listErrorEvents(filters);
  const report = formatErrorReport(events, filters);
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, report, { encoding: "utf8", mode: 0o600 });
  process.stdout.write(`${outputPath}\n`);
  if (String(process.env.STORAGE_DRIVER || "").toLowerCase() === "postgres") {
    await require("../repositories/postgresRepository").getPool().end();
  }
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
