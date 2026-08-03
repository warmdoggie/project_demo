const path = require("path");
const { spawn } = require("child_process");

const commands = [
  "verify:visual-ontology-catalog",
  "verify:visual-annotation-schema",
  "verify:visual-fabe-registry",
  "verify:visual-sample-manifest",
  "verify:visual-annotation-agreement",
  "verify:visual-pattern-catalog",
  "verify:visual-constraint-compiler",
  "verify:prompt-visual-constraints",
  "verify:visual-pilot-evaluator",
  "verify:visual-pilot-experiment",
  "verify:visual-ontology-integration"
];

const root = path.resolve(__dirname, "..", "..");

function run(command) {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve({ command, stdout, stderr, ...result });
    };

    let child;
    try {
      child = process.platform === "win32"
        ? spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `npm.cmd run --silent ${command}`], { cwd: root, shell: false, stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
        : spawn("npm", ["run", "--silent", command], { cwd: root, shell: false, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      finish({ status: null, signal: null, spawnError: { code: error.code, message: error.message } });
      return;
    }

    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", (error) => finish({ status: null, signal: null, spawnError: { code: error.code, message: error.message } }));
    child.on("close", (status, signal) => finish({ status, signal, spawnError: null }));
  });
}

function getFailure(result) {
  if (result.spawnError) return "spawn_error";
  if (result.signal) return "signal";
  if (result.status !== 0) return "status";
  if (result.stderr.trim()) return "stderr";
  try {
    result.result = JSON.parse(result.stdout);
  } catch (error) {
    result.parseError = error.message;
    return "stdout_json";
  }
  return null;
}

async function main() {
  const results = [];
  for (const command of commands) {
    const result = await run(command);
    results.push(result);
    const failure = getFailure(result);
    if (failure) {
      console.error(JSON.stringify({ ok: false, commands, results, failed: { command, failure } }, null, 2));
      process.exitCode = 1;
      return;
    }
  }
  console.log(JSON.stringify({ ok: true, commands, results }, null, 2));
}

main().catch((error) => {
  console.error(JSON.stringify({ ok: false, commands, results: [], error: { message: error.message } }, null, 2));
  process.exitCode = 1;
});
