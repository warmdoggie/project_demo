const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { validateSampleManifest, summarizeManifest, partitionByListing } = require("../visualOntology/sampleManifest");
const { compareAnnotationPair, summarizeAgreement } = require("../visualOntology/annotationAgreement");
const { compileVisualConstraintPack } = require("../visualOntology/constraintCompiler");
const { calculateExperimentOutcome } = require("../visualOntology/pilotExperiment");
const { VISUAL_ONTOLOGY_VERSION } = require("../visualOntology/ontologyCatalog");
const { VISUAL_PATTERN_VERSION } = require("../visualOntology/patternCatalog");

const COMMAND_FLAGS = {
  prepare: ["manifest", "out"],
  agreement: ["left", "right", "out"],
  compile: ["task", "out"],
  report: ["matrix", "ratings", "out"]
};
const DIRECTORY_OUTPUTS = new Set(["prepare", "compile"]);
const OUTPUT_FILES = { prepare: "prepared-manifest.json", compile: "compiled-constraints.json" };
const VERSIONS = Object.freeze({
  ontology: VISUAL_ONTOLOGY_VERSION,
  pattern: VISUAL_PATTERN_VERSION,
  promptCompiler: "visual-constraint-compiler-v0.1",
  datasetPilot: "visual-ontology-pilot-v0.1"
});
const HELP = [
  "Usage: visual-pilot <command> [flags]",
  "prepare --manifest <path> --out <dir>",
  "agreement --left <path> --right <path> --out <path>",
  "compile --task <path> --out <dir>",
  "report --matrix <path> --ratings <path> --out <path>"
].join("\n") + "\n";

class PilotError extends Error {
  constructor(code, message, exitCode = 1) {
    super(message);
    this.code = code;
    this.exitCode = exitCode;
  }
}

function fail(code, message, exitCode) {
  throw new PilotError(code, message, exitCode);
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function requireExactKeys(value, keys, name) {
  if (!isPlainObject(value) || Object.keys(value).length !== keys.length || !keys.every((key) => Object.hasOwn(value, key))) {
    fail("PILOT_JSON_TYPE_INVALID", `${name} must be an object with exactly: ${keys.join(", ")}`);
  }
  return value;
}

function parseArguments(argv) {
  if (argv.length === 1 && argv[0] === "--help") return { help: true };
  const [command, ...tokens] = argv;
  if (!Object.hasOwn(COMMAND_FLAGS, command)) fail("PILOT_ARGUMENTS_INVALID", "Command must be prepare, agreement, compile, or report", 2);
  const allowed = new Set(COMMAND_FLAGS[command]);
  const flags = {};
  for (let index = 0; index < tokens.length; index += 2) {
    const flag = tokens[index];
    const value = tokens[index + 1];
    if (typeof flag !== "string" || !flag.startsWith("--") || !allowed.has(flag.slice(2)) || typeof value !== "string" || !value || value.startsWith("--")) {
      fail("PILOT_ARGUMENTS_INVALID", `Invalid flags for ${command}`, 2);
    }
    const name = flag.slice(2);
    if (Object.hasOwn(flags, name)) fail("PILOT_ARGUMENTS_INVALID", `Duplicate flag: ${flag}`, 2);
    flags[name] = value;
  }
  if (Object.keys(flags).length !== allowed.size || [...allowed].some((name) => !Object.hasOwn(flags, name))) {
    fail("PILOT_ARGUMENTS_INVALID", `Required flags: ${[...allowed].map((name) => `--${name}`).join(" ")}`, 2);
  }
  return { command, flags };
}

function resolveInput(rawPath) {
  if (typeof rawPath !== "string" || !rawPath) fail("PILOT_ARGUMENTS_INVALID", "Input path must be non-empty", 2);
  return path.resolve(rawPath);
}

function comparePath(pathValue) {
  return process.platform === "win32" ? pathValue.toLowerCase() : pathValue;
}

function existingPathComponents(filePath) {
  const parsed = path.parse(filePath);
  const components = [parsed.root];
  let current = parsed.root;
  filePath.slice(parsed.root.length).split(path.sep).filter(Boolean).forEach((part) => {
    current = path.join(current, part);
    components.push(current);
  });
  return components;
}

function nativeRealpath(filePath, code, message) {
  try {
    return comparePath(fs.realpathSync.native(filePath));
  } catch {
    fail(code, message);
  }
}

function readJson(rawPath) {
  const filePath = resolveInput(rawPath);
  let text;
  try {
    text = fs.readFileSync(filePath, "utf8");
  } catch {
    fail("PILOT_JSON_READ_INVALID", `Cannot read JSON input: ${filePath}`);
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    fail("PILOT_JSON_PARSE_INVALID", `Invalid JSON input: ${filePath}`);
  }
  return {
    filePath,
    canonicalPath: nativeRealpath(filePath, "PILOT_JSON_READ_INVALID", `Cannot resolve JSON input: ${filePath}`),
    value,
    sha256: crypto.createHash("sha256").update(text).digest("hex")
  };
}

function isInside(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative.length > 0 && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function assertSafeOutputPath(filePath, inputs, trustedParent) {
  existingPathComponents(filePath).forEach((component) => {
    let status;
    try {
      status = fs.lstatSync(component);
    } catch (error) {
      if (error && error.code === "ENOENT") return;
      fail("PILOT_OUTPUT_PATH_INVALID", `Cannot inspect output path: ${component}`);
    }
    if (status.isSymbolicLink()) fail("PILOT_OUTPUT_PATH_SYMLINK_FORBIDDEN", `Output path must not contain a symbolic link or junction: ${component}`);
  });
  const rawParent = path.dirname(filePath);
  if (!fs.existsSync(rawParent)) return { targetPath: filePath, trustedParent: null };
  const canonicalParent = nativeRealpath(rawParent, "PILOT_OUTPUT_PATH_INVALID", `Cannot resolve output parent: ${rawParent}`);
  if (trustedParent && canonicalParent !== trustedParent) fail("PILOT_OUTPUT_PATH_SAFETY_INVALID", "Output parent changed during write");
  const targetPath = path.join(canonicalParent, path.basename(filePath));
  if (fs.existsSync(targetPath)) {
    const canonicalTarget = nativeRealpath(targetPath, "PILOT_OUTPUT_PATH_INVALID", `Cannot resolve output path: ${targetPath}`);
    if (inputs.some((input) => input.canonicalPath === canonicalTarget)) {
      fail("PILOT_OUTPUT_OVERWRITE_FORBIDDEN", "Output file must not overwrite an input file");
    }
  }
  return { targetPath, trustedParent: canonicalParent };
}

function outputFile(command, rawOut, inputs) {
  const outputPath = path.resolve(rawOut);
  const target = DIRECTORY_OUTPUTS.has(command) ? path.resolve(outputPath, OUTPUT_FILES[command]) : outputPath;
  if (DIRECTORY_OUTPUTS.has(command)) {
    const relativeTarget = path.relative(outputPath, target);
    if (relativeTarget === ".." || relativeTarget.startsWith(`..${path.sep}`) || path.isAbsolute(relativeTarget)) {
      fail("PILOT_OUTPUT_PATH_INVALID", "Directory output must contain its generated file");
    }
  }
  assertSafeOutputPath(target, inputs);
  return { filePath: target, inputs };
}

function callWriteHook(options, stage, state) {
  if (options && typeof options.onWriteStage === "function") options.onWriteStage(stage, state);
}

function assertTemporaryPath(temporaryPath, trustedParent) {
  const canonicalTemporary = nativeRealpath(temporaryPath, "PILOT_OUTPUT_PATH_SAFETY_INVALID", "Temporary output file disappeared during write");
  if (!isInside(trustedParent, canonicalTemporary)) fail("PILOT_OUTPUT_PATH_SAFETY_INVALID", "Temporary output file escaped the trusted parent");
  return canonicalTemporary;
}

function cleanupTemporary(temporaryPath, trustedParent) {
  try {
    if (nativeRealpath(path.dirname(temporaryPath), "PILOT_OUTPUT_PATH_SAFETY_INVALID", "") !== trustedParent) return;
    if (fs.existsSync(temporaryPath) && isInside(trustedParent, nativeRealpath(temporaryPath, "PILOT_OUTPUT_PATH_SAFETY_INVALID", ""))) fs.unlinkSync(temporaryPath);
  } catch {
    // Best-effort cleanup must not follow a swapped output route.
  }
}

function writeAll(fileHandle, buffer) {
  let offset = 0;
  while (offset < buffer.length) offset += fs.writeSync(fileHandle, buffer, offset, buffer.length - offset);
}

function writeJsonAtomic(output, value, options) {
  const { filePath, inputs } = output;
  const parent = path.dirname(filePath);
  fs.mkdirSync(parent, { recursive: true });
  const initial = assertSafeOutputPath(filePath, inputs);
  if (!initial.trustedParent) fail("PILOT_OUTPUT_PATH_SAFETY_INVALID", "Output parent was not created");
  const temporaryPath = path.join(initial.trustedParent, `.${path.basename(initial.targetPath)}.${crypto.randomBytes(16).toString("hex")}.tmp`);
  const payload = Buffer.from(JSON.stringify(value, null, 2) + "\n", "utf8");
  const flags = fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (typeof fs.constants.O_NOFOLLOW === "number" ? fs.constants.O_NOFOLLOW : 0);
  let handle;
  let renamed = false;
  try {
    callWriteHook(options, "post-check/pre-open", { targetPath: initial.targetPath, trustedParent: initial.trustedParent });
    const preOpen = assertSafeOutputPath(filePath, inputs, initial.trustedParent);
    handle = fs.openSync(temporaryPath, flags, 0o600);
    const afterOpen = assertSafeOutputPath(filePath, inputs, initial.trustedParent);
    assertTemporaryPath(temporaryPath, afterOpen.trustedParent);
    writeAll(handle, payload);
    fs.fsyncSync(handle);
    fs.closeSync(handle);
    handle = null;
    callWriteHook(options, "pre-rename", { targetPath: afterOpen.targetPath, temporaryPath, trustedParent: initial.trustedParent });
    const preRename = assertSafeOutputPath(filePath, inputs, initial.trustedParent);
    assertTemporaryPath(temporaryPath, preRename.trustedParent);
    fs.renameSync(temporaryPath, preRename.targetPath);
    renamed = true;
    const afterRename = assertSafeOutputPath(filePath, inputs, initial.trustedParent);
    const canonicalTarget = nativeRealpath(afterRename.targetPath, "PILOT_OUTPUT_PATH_SAFETY_INVALID", "Output file disappeared after rename");
    if (!isInside(initial.trustedParent, canonicalTarget)) fail("PILOT_OUTPUT_PATH_SAFETY_INVALID", "Output file escaped the trusted parent");
    return afterRename.targetPath;
  } finally {
    if (handle !== undefined && handle !== null) fs.closeSync(handle);
    if (!renamed) cleanupTemporary(temporaryPath, initial.trustedParent);
  }
}

function provenance(inputs) {
  return {
    inputs: inputs.map((input) => ({ path: input.filePath, sha256: input.sha256 }))
  };
}

function withMetadata(inputs, body) {
  return { versions: { ...VERSIONS }, provenance: provenance(inputs), ...body };
}

function prepare(flags, options) {
  const manifestInput = readJson(flags.manifest);
  const source = requireExactKeys(manifestInput.value, ["manifest", "splitAssignments"], "Prepare input");
  const manifest = validateSampleManifest(source.manifest);
  const output = withMetadata([manifestInput], {
    manifest,
    summary: summarizeManifest(manifest),
    partitions: partitionByListing(manifest, source.splitAssignments)
  });
  const target = outputFile("prepare", flags.out, [manifestInput]);
  return writeJsonAtomic(target, output, options);
}

function agreement(flags, options) {
  const left = readJson(flags.left);
  const right = readJson(flags.right);
  if (!isPlainObject(left.value) || !isPlainObject(right.value)) fail("PILOT_JSON_TYPE_INVALID", "Agreement inputs must be plain objects");
  const report = compareAnnotationPair(left.value, right.value);
  const output = withMetadata([left, right], { report, summary: summarizeAgreement([report]) });
  const target = outputFile("agreement", flags.out, [left, right]);
  return writeJsonAtomic(target, output, options);
}

function compile(flags, options) {
  const task = readJson(flags.task);
  const source = requireExactKeys(task.value, ["taskId", "input"], "Compile task");
  if (typeof source.taskId !== "string" || !source.taskId.trim()) fail("PILOT_JSON_TYPE_INVALID", "Compile taskId must be a non-empty string");
  const pack = compileVisualConstraintPack(source.input);
  const output = withMetadata([task], { taskId: source.taskId, patternId: source.input.pattern.patternId, pack });
  const target = outputFile("compile", flags.out, [task]);
  return writeJsonAtomic(target, output, options);
}

function report(flags, options) {
  const matrix = readJson(flags.matrix);
  const ratings = readJson(flags.ratings);
  if (!isPlainObject(matrix.value) || !Array.isArray(ratings.value)) fail("PILOT_JSON_TYPE_INVALID", "Report requires a matrix object and ratings array");
  const output = withMetadata([matrix, ratings], { outcome: calculateExperimentOutcome(matrix.value, ratings.value) });
  const target = outputFile("report", flags.out, [matrix, ratings]);
  return writeJsonAtomic(target, output, options);
}

function execute(command, flags, options) {
  if (command === "prepare") return prepare(flags, options);
  if (command === "agreement") return agreement(flags, options);
  if (command === "compile") return compile(flags, options);
  return report(flags, options);
}

function main(argv = process.argv.slice(2), io = { stdout: process.stdout, stderr: process.stderr }, options) {
  try {
    const parsed = parseArguments(argv);
    if (parsed.help) {
      io.stdout.write(HELP);
      return 0;
    }
    const target = execute(parsed.command, parsed.flags, options);
    io.stdout.write(`Wrote ${target}\n`);
    return 0;
  } catch (error) {
    const code = error && error.code ? error.code : "PILOT_OPERATION_FAILED";
    io.stderr.write(`${code}: ${error.message}\n`);
    return error && Number.isInteger(error.exitCode) ? error.exitCode : 1;
  }
}

if (require.main === module) process.exitCode = main();

module.exports = { HELP, main, parseArguments };
