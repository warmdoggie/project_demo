const path = require("path");
const { spawnSync } = require("child_process");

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
  "verify:visual-ontology-integration",
  "verify:visual-artifact-authority",
  "verify:visual-signed-artifacts",
  "verify:visual-ontology-v2-integration"
];

const root = path.resolve(__dirname, "..", "..");

function failAggregate(command, result) {
  console.error(JSON.stringify({
    ok: false,
    command,
    error: result.error ? result.error.message : null,
    signal: result.signal || null,
    status: result.status,
    stdout: result.stdout || "",
    stderr: result.stderr || ""
  }, null, 2));
  process.exit(1);
}

const isWindows = process.platform === "win32";
const executable = isWindows ? process.env.ComSpec || "cmd.exe" : "npm";
const results = [];

for (const command of commands) {
  const args = isWindows
    ? ["/d", "/s", "/c", `npm.cmd run --silent ${command}`]
    : ["run", "--silent", command];
  const result = spawnSync(executable, args, {
    cwd: root,
    encoding: "utf8",
    shell: false,
    windowsHide: true
  });
  if (result.error || result.signal || result.status !== 0 || result.stderr) {
    failAggregate(command, result);
  }
  try {
    results.push({ command, output: JSON.parse(result.stdout) });
  } catch (error) {
    failAggregate(command, { ...result, error });
  }
}

console.log(JSON.stringify({ ok: true, commands, results }, null, 2));
