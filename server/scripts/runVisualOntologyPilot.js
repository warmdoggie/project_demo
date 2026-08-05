const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { createArtifactAuthorityFromEnv } = require("../visualOntology/artifactAuthority");
const { createAnnotationAgreementArtifact, createAnnotationBatchArtifact, createResolvedAnnotationBatchArtifact } = require("../visualOntology/annotationSchema");
const { VISUAL_CONSTRAINT_COMPILER_VERSION, VISUAL_CONSTRAINT_PACK_SCHEMA_VERSION, compileVisualConstraintPack } = require("../visualOntology/constraintCompiler");
const { contentDigest } = require("../visualOntology/artifactSchema");
const { evaluateCandidate } = require("../visualOntology/pilotEvaluator");
const { buildExperimentMatrix, calculateExperimentOutcome, createRatingsArtifact } = require("../visualOntology/pilotExperiment");
const { VISUAL_ONTOLOGY_VERSION } = require("../visualOntology/ontologyCatalog");
const { VISUAL_PATTERN_VERSION } = require("../visualOntology/patternCatalog");
const { createPreparedManifestArtifact } = require("../visualOntology/sampleManifest");
const { validateTaskBatchArtifact } = require("../visualOntology/taskBatch");
const { compilePromptItem } = require("../services/promptCompiler");
const { PROMPT_COMPILER_VERSION } = require("../services/promptExecutionPackage");

const COMMAND_FLAGS = {
  prepare: ["manifest", "out"],
  agreement: ["left", "right", "approval", "out"],
  compile: ["task", "out"],
  report: ["public-matrix", "private-matrix", "ratings", "evaluations", "out"]
};
const DIRECTORY_OUTPUTS = new Set(["prepare", "compile"]);
const OUTPUT_FILES = { prepare: "prepared-manifest.json", compile: "compiled-constraints.json" };
const VERSIONS = Object.freeze({
  ontology: VISUAL_ONTOLOGY_VERSION,
  pattern: VISUAL_PATTERN_VERSION,
  promptCompiler: PROMPT_COMPILER_VERSION,
  visualConstraintCompiler: VISUAL_CONSTRAINT_COMPILER_VERSION,
  visualConstraintSchema: VISUAL_CONSTRAINT_PACK_SCHEMA_VERSION,
  datasetPilot: "visual-ontology-pilot-v0.2"
});
const HELP = [
  "Usage: visual-pilot <command> [flags]",
  "prepare --manifest <path> --out <dir>",
  "agreement --left <path> --right <path> --approval <path> --out <path>",
  "compile --task <path> --out <dir>",
  "report --public-matrix <path> --private-matrix <path> --ratings <path> --evaluations <path> --out <path>"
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

function assertSafeOutputPath(filePath, inputs, trustedParent, allowExistingTarget = false) {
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
    if (!allowExistingTarget) fail("PILOT_OUTPUT_EXISTS", `Output file already exists: ${targetPath}`);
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
    const afterRename = assertSafeOutputPath(filePath, inputs, initial.trustedParent, true);
    const canonicalTarget = nativeRealpath(afterRename.targetPath, "PILOT_OUTPUT_PATH_SAFETY_INVALID", "Output file disappeared after rename");
    if (!isInside(initial.trustedParent, canonicalTarget)) fail("PILOT_OUTPUT_PATH_SAFETY_INVALID", "Output file escaped the trusted parent");
    return afterRename.targetPath;
  } finally {
    if (handle !== undefined && handle !== null) fs.closeSync(handle);
    if (!renamed) cleanupTemporary(temporaryPath, initial.trustedParent);
  }
}

function writeJsonSetAtomic(entries, options) {
  const targets = entries.map(({ output }) => path.resolve(output.filePath));
  if (new Set(targets.map(comparePath)).size !== targets.length) fail("PILOT_OUTPUT_PATH_INVALID", "Output set targets must be unique");
  entries.forEach(({ output }) => assertSafeOutputPath(output.filePath, output.inputs));
  const written = [];
  try {
    entries.forEach(({ output, value }) => {
      writeJsonAtomic(output, value, options);
      written.push(path.resolve(output.filePath));
    });
  } catch (error) {
    let rollbackError;
    written.reverse().forEach((filePath) => {
      try {
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      } catch (caught) {
        rollbackError = caught;
      }
    });
    if (rollbackError) fail("PILOT_OUTPUT_ROLLBACK_FAILED", "Failed to remove a partially published output set");
    throw error;
  }
  return entries.map(({ output }) => output.filePath);
}

function provenance(inputs) {
  return {
    inputs: inputs.map((input) => ({ path: input.filePath, sha256: input.sha256 }))
  };
}

function withMetadata(inputs, body) {
  return { versions: { ...VERSIONS }, provenance: provenance(inputs), ...body };
}

function withPublicMetadata(lineage, body) {
  return { versions: { ...VERSIONS }, provenance: { publicArtifactDigests: { ...lineage } }, ...body };
}

function copyJson(value) { return JSON.parse(JSON.stringify(value)); }

function exactKeys(value, keys) {
  return isPlainObject(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function canonicalTimestamp(value) {
  return typeof value === "string" && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value;
}

function validateSigningReview(review, code, label) {
  if (!exactKeys(review, ["reviewerId", "signedAt"]) || typeof review.reviewerId !== "string" || !review.reviewerId.trim() || !canonicalTimestamp(review.signedAt)) {
    fail(code, `${label} requires canonical reviewer metadata`);
  }
  return { reviewerId: review.reviewerId.trim(), signedAt: review.signedAt };
}

function prepare(flags, options) {
  const manifestInput = readJson(flags.manifest);
  const source = requireExactKeys(manifestInput.value, ["manifest", "splitAssignments", "review"], "Prepare input");
  const preparedManifestArtifact = createPreparedManifestArtifact(source.manifest, source.splitAssignments, source.review, options.authority);
  const output = withPublicMetadata({ preparedManifest: preparedManifestArtifact.payloadDigest }, {
    schemaVersion: "visual-pilot-prepared-output-v2",
    preparedManifestArtifact,
    preparedManifestDigest: preparedManifestArtifact.payloadDigest,
    summary: preparedManifestArtifact.payload.summary,
    partitionCounts: preparedManifestArtifact.payload.partitionCounts
  });
  return writeJsonAtomic(outputFile("prepare", flags.out, [manifestInput]), output, options);
}

function agreement(flags, options) {
  const left = readJson(flags.left);
  const right = readJson(flags.right);
  const approval = readJson(flags.approval);
  const approvalValue = requireExactKeys(approval.value, ["preparedManifestArtifact", "leftReview", "rightReview", "agreementReview", "adjudication"], "Agreement approval");
  const agreementReview = validateSigningReview(approvalValue.agreementReview, "VISUAL_AGREEMENT_REVIEW_INVALID", "Gate 2 signing");
  const leftAnnotationArtifact = createAnnotationBatchArtifact(left.value, approvalValue.leftReview, approvalValue.preparedManifestArtifact, options.authority);
  const rightAnnotationArtifact = createAnnotationBatchArtifact(right.value, approvalValue.rightReview, approvalValue.preparedManifestArtifact, options.authority);
  const gate2Input = {
    preparedManifestArtifact: approvalValue.preparedManifestArtifact,
    leftAnnotationArtifact,
    rightAnnotationArtifact,
    adjudication: approvalValue.adjudication
  };
  const agreementArtifact = createAnnotationAgreementArtifact(gate2Input, agreementReview, options.authority);
  const resolvedAnnotationArtifact = createResolvedAnnotationBatchArtifact({
    preparedManifestArtifact: approvalValue.preparedManifestArtifact,
    leftAnnotationArtifact,
    rightAnnotationArtifact,
    agreementArtifact
  }, options.authority);
  const inputs = [left, right, approval];
  const comparison = agreementArtifact.payload.comparison;
  const summary = comparison.summary;
  const publicArtifact = (artifact, includeDigest = false) => ({
    artifactType: artifact.artifactType,
    payloadSchemaVersion: artifact.payloadSchemaVersion,
    ...(includeDigest ? { payloadDigest: artifact.payloadDigest } : {}),
    keyId: artifact.keyId,
    reviewerId: artifact.reviewerId,
    signedAt: artifact.signedAt
  });
  const output = withPublicMetadata({
    preparedManifest: approvalValue.preparedManifestArtifact.payloadDigest
  }, {
    schemaVersion: "visual-pilot-agreement-output-v2",
    gate2Summary: {
      sampleCount: comparison.reports.length,
      sampleCoverage: summary.sampleCoverage,
      annotationCoverage: summary.annotationCoverage,
      categoricalAgreement: summary.categoricalAgreement,
      numericToleranceAgreement: summary.numericToleranceAgreement,
      stateAgreement: summary.stateAgreement,
      denominators: summary.denominators,
      disagreementCount: summary.fieldDisagreements.length,
      adjudicationCount: summary.adjudicationQueue.length,
      medianReviewMinutes: summary.medianReviewMinutes
    },
    artifacts: {
      preparedManifest: publicArtifact(approvalValue.preparedManifestArtifact, true),
      leftAnnotation: publicArtifact(leftAnnotationArtifact),
      rightAnnotation: publicArtifact(rightAnnotationArtifact),
      agreement: publicArtifact(agreementArtifact),
      resolvedAnnotation: publicArtifact(resolvedAnnotationArtifact)
    }
  });
  const custody = withMetadata(inputs, {
    schemaVersion: "visual-pilot-agreement-artifact-custody-v2",
    preparedManifestArtifact: approvalValue.preparedManifestArtifact,
    leftAnnotationArtifact,
    rightAnnotationArtifact,
    agreementArtifact,
    resolvedAnnotationArtifact
  });
  const publicTarget = outputFile("agreement", flags.out, inputs);
  const custodyTarget = { filePath: reportArtifactPath(publicTarget.filePath), inputs };
  writeJsonSetAtomic([
    { output: publicTarget, value: output },
    { output: custodyTarget, value: custody }
  ], options);
  return publicTarget.filePath;
}

function validateMatrixDraft(options) {
  const keys = ["candidatesPerArm", "secret", "reviewerId", "signedAt"];
  if (!exactKeys(options, keys) || !Number.isInteger(options.candidatesPerArm) || options.candidatesPerArm < 3
    || typeof options.secret !== "string" || !options.secret || typeof options.reviewerId !== "string" || !options.reviewerId.trim()
    || !canonicalTimestamp(options.signedAt)) {
    fail("VISUAL_PILOT_OPTIONS_INVALID", `Compile matrix options must contain exactly: ${keys.join(", ")}`);
  }
  return { ...options, reviewerId: options.reviewerId.trim() };
}

function compileTaskBatch(bundle, authority) {
  const source = requireExactKeys(bundle, ["taskBatchArtifact", "taskBatchParents", "matrixOptions"], "Compile input");
  if (source.taskBatchParents?.annotationBatchArtifact?.artifactType !== "signed-resolved-annotation-batch-v2") {
    fail("VISUAL_PILOT_RESOLVED_ANNOTATION_REQUIRED", "Real pilot compilation requires the resolved Gate 2 annotation artifact");
  }
  const taskBatchPayload = validateTaskBatchArtifact(source.taskBatchArtifact, source.taskBatchParents, authority);
  const matrixDraft = validateMatrixDraft(source.matrixOptions);
  const tasks = taskBatchPayload.tasks.map((task) => {
    if (Object.hasOwn(task.baselineInput.constraints, "visualConstraintPack")) {
      fail("VISUAL_PILOT_PROMPT_INVARIANT_INVALID", `Task ${task.taskId} baseline already contains a visualConstraintPack`);
    }
    const dependencies = {
      taskId: task.taskId,
      factRegistry: task.baselineInput.registry,
      preparedManifestArtifact: source.taskBatchParents.preparedManifestArtifact,
      fabeApprovalArtifacts: source.taskBatchParents.fabeApprovalArtifacts,
      annotationBatchArtifact: source.taskBatchParents.annotationBatchArtifact,
      taskBatchArtifact: source.taskBatchArtifact,
      patternSelectionArtifacts: source.taskBatchParents.patternSelectionArtifacts,
      annotationSourceArtifacts: source.taskBatchParents.annotationSourceArtifacts,
      annotationAgreementArtifact: source.taskBatchParents.annotationAgreementArtifact
    };
    const packArtifact = compileVisualConstraintPack(dependencies, authority);
    const baselineInput = copyJson(task.baselineInput);
    const optimizedComparable = copyJson(task.baselineInput);
    optimizedComparable.constraints.visualConstraintPack = { artifact: packArtifact };
    const withoutPack = copyJson(optimizedComparable);
    delete withoutPack.constraints.visualConstraintPack;
    if (!isDeepStrictEqual(baselineInput, withoutPack)) {
      fail("VISUAL_PILOT_PROMPT_INVARIANT_INVALID", `Task ${task.taskId} arms differ outside visualConstraintPack`);
    }
    const optimizedInput = copyJson(task.baselineInput);
    optimizedInput.constraints.visualConstraintPack = { artifact: packArtifact, dependencies, authority };
    const baselineExecutionPackage = compilePromptItem(baselineInput);
    const optimizedExecutionPackage = compilePromptItem(optimizedInput);
    return {
      taskId: task.taskId,
      category: task.category,
      slotId: task.slotId,
      sampleId: task.sampleId,
      taskInputDigest: contentDigest(task),
      artifactHashes: {
        taskBatch: source.taskBatchArtifact.payloadDigest,
        preparedManifest: task.preparedManifestDigest,
        fabeApprovals: task.fabeApprovalDigests,
        annotationBatch: task.annotationBatchDigest,
        patternSelection: task.patternSelectionDigest,
        constraintPack: packArtifact.payloadDigest
      },
      versions: {
        ontology: VISUAL_ONTOLOGY_VERSION,
        pattern: VISUAL_PATTERN_VERSION,
        visualConstraintCompiler: VISUAL_CONSTRAINT_COMPILER_VERSION,
        visualConstraintSchema: VISUAL_CONSTRAINT_PACK_SCHEMA_VERSION,
        promptCompiler: baselineExecutionPackage.versions.compilerVersion
      },
      packArtifact,
      baseline: { fingerprint: baselineExecutionPackage.inputFingerprint, executionPackage: baselineExecutionPackage },
      optimized: { fingerprint: optimizedExecutionPackage.inputFingerprint, executionPackage: optimizedExecutionPackage }
    };
  });
  const matrixOptions = { ...matrixDraft, taskBatchParents: source.taskBatchParents };
  const matrices = buildExperimentMatrix(source.taskBatchArtifact, matrixOptions, authority);
  const blindReviewArtifact = authority.sign({
    artifactType: "signed-blind-review-matrix-v2",
    payloadSchemaVersion: "visual-pilot-blind-review-matrix-v2",
    payload: { cells: matrices.publicArtifact.payload.cells, pairs: matrices.publicArtifact.payload.pairs },
    parentDigests: [source.taskBatchArtifact.payloadDigest],
    reviewerId: matrixDraft.reviewerId,
    signedAt: matrixDraft.signedAt
  });
  return { source, taskBatchPayload, tasks, matrixOptions, blindReviewArtifact, ...matrices };
}

function compile(flags, options) {
  const task = readJson(flags.task);
  const compiled = compileTaskBatch(task.value, options.authority);
  const outputRoot = path.resolve(flags.out);
  const compiledTarget = outputFile("compile", outputRoot, [task]);
  const publicTarget = { filePath: path.join(outputRoot, "public-matrix.json"), inputs: [task] };
  const privateTarget = { filePath: path.join(outputRoot, "private-matrix.json"), inputs: [task] };
  const publicOutput = withPublicMetadata({
    taskBatch: compiled.source.taskBatchArtifact.payloadDigest,
    preparedManifest: compiled.source.taskBatchParents.preparedManifestArtifact.payloadDigest,
    blindReviewMatrix: compiled.blindReviewArtifact.payloadDigest
  }, {
    schemaVersion: "visual-pilot-compiled-batch-v2",
    taskBatchDigest: compiled.source.taskBatchArtifact.payloadDigest,
    preparedManifestDigest: compiled.source.taskBatchParents.preparedManifestArtifact.payloadDigest,
    taskCount: compiled.tasks.length,
    categories: [...new Set(compiled.tasks.map((entry) => entry.category))].sort(),
    blindReviewMatrixDigest: compiled.blindReviewArtifact.payloadDigest,
    tasks: compiled.tasks
  });
  const privateOutput = {
    schemaVersion: "visual-pilot-private-matrix-custody-v2",
    publicArtifact: compiled.publicArtifact,
    privateArtifact: compiled.privateArtifact,
    taskBatchArtifact: compiled.source.taskBatchArtifact,
    matrixOptions: compiled.matrixOptions
  };
  writeJsonSetAtomic([
    { output: compiledTarget, value: publicOutput },
    { output: publicTarget, value: compiled.blindReviewArtifact },
    { output: privateTarget, value: privateOutput }
  ], options);
  return compiledTarget.filePath;
}

function validatePrivateCustody(value) {
  if (!exactKeys(value, ["schemaVersion", "publicArtifact", "privateArtifact", "taskBatchArtifact", "matrixOptions"])
    || value.schemaVersion !== "visual-pilot-private-matrix-custody-v2"
    || !exactKeys(value.matrixOptions, ["candidatesPerArm", "secret", "reviewerId", "signedAt", "taskBatchParents"])) {
    fail("VISUAL_PILOT_PRIVATE_CUSTODY_INVALID", "Private matrix custody must contain the signed matrix and exact Task 4 revalidation context");
  }
  return value;
}

function validateBlindReviewArtifact(artifact, privateCustody, authority) {
  const payload = authority.verify(artifact, {
    artifactType: "signed-blind-review-matrix-v2",
    payloadSchemaVersion: "visual-pilot-blind-review-matrix-v2",
    parentDigests: [privateCustody.taskBatchArtifact.payloadDigest]
  });
  if (!exactKeys(payload, ["cells", "pairs"]) || !Array.isArray(payload.cells) || !Array.isArray(payload.pairs)
    || artifact.reviewerId !== privateCustody.matrixOptions.reviewerId || artifact.signedAt !== privateCustody.matrixOptions.signedAt
    || !isDeepStrictEqual(payload.cells, privateCustody.publicArtifact?.payload?.cells)
    || !isDeepStrictEqual(payload.pairs, privateCustody.publicArtifact?.payload?.pairs)) {
    fail("VISUAL_PILOT_PUBLIC_MATRIX_INVALID", "Blind review matrix does not match the restricted signed Task 5 public matrix");
  }
  return payload;
}

function publicOutcome(outcome) {
  return {
    ...outcome,
    evidenceRefs: [...new Set(outcome.evidenceRefs.map((entry) => entry.evidenceRef))].sort(),
    failureLocations: [...new Set(outcome.failureLocations.map((entry) => entry.failureLocation))].sort()
  };
}

function reportArtifactPath(reportPath) {
  const extension = path.extname(reportPath);
  const stem = path.basename(reportPath, extension);
  return path.join(path.dirname(reportPath), `${stem}-artifacts${extension || ".json"}`);
}

function report(flags, options) {
  const publicMatrix = readJson(flags["public-matrix"]);
  const privateMatrix = readJson(flags["private-matrix"]);
  const ratings = readJson(flags.ratings);
  const evaluations = readJson(flags.evaluations);
  const privateCustody = validatePrivateCustody(privateMatrix.value);
  validateBlindReviewArtifact(publicMatrix.value, privateCustody, options.authority);
  const signedPublicArtifact = privateCustody.publicArtifact;
  const evaluationDrafts = requireExactKeys(evaluations.value, ["evaluations"], "Evaluation drafts").evaluations;
  if (!Array.isArray(evaluationDrafts)) fail("VISUAL_EVALUATION_INPUT_INVALID", "Evaluation drafts must be an array");
  const evaluationKeys = ["candidateId", "publicLabel", "fidelityFindings", "scores", "evidenceRefs", "evaluatorId", "evaluatedAt"];
  const evaluationArtifacts = evaluationDrafts.map((draft) => {
    if (!exactKeys(draft, evaluationKeys)) {
      fail("VISUAL_EVALUATION_INPUT_INVALID", `Raw evaluation drafts must contain exactly: ${evaluationKeys.join(", ")}`);
    }
    return evaluateCandidate({ ...draft, publicArtifact: signedPublicArtifact }, options.authority);
  });
  const ratingDraft = requireExactKeys(ratings.value, ["ratings", "raterId", "completedAt"], "Ratings draft");
  const ratingsArtifact = createRatingsArtifact({
    publicArtifact: signedPublicArtifact,
    evaluationArtifacts,
    ratings: ratingDraft.ratings,
    raterId: ratingDraft.raterId,
    completedAt: ratingDraft.completedAt
  }, options.authority);
  const outcome = calculateExperimentOutcome({
    publicArtifact: signedPublicArtifact,
    privateArtifact: privateCustody.privateArtifact,
    ratingsArtifact,
    evaluationArtifacts,
    taskBatchArtifact: privateCustody.taskBatchArtifact,
    matrixOptions: privateCustody.matrixOptions
  }, options.authority);
  const inputs = [publicMatrix, privateMatrix, ratings, evaluations];
  const artifactCustody = withMetadata(inputs, {
    schemaVersion: "visual-pilot-report-artifact-custody-v2",
    evaluationArtifacts,
    ratingsArtifact
  });
  const output = withPublicMetadata({
    taskBatch: privateCustody.taskBatchArtifact.payloadDigest,
    blindReviewMatrix: publicMatrix.value.payloadDigest
  }, {
    schemaVersion: "visual-pilot-report-v2",
    inputArtifactDigests: {
      taskBatch: privateCustody.taskBatchArtifact.payloadDigest,
      blindReviewMatrix: publicMatrix.value.payloadDigest
    },
    signedArtifactSummary: {
      evaluationCount: evaluationArtifacts.length,
      evaluationBatchDigest: ratingsArtifact.payload.evaluationBatchDigest
    },
    outcome: publicOutcome(outcome)
  });
  const reportTarget = outputFile("report", flags.out, inputs);
  const artifactTarget = { filePath: reportArtifactPath(reportTarget.filePath), inputs };
  writeJsonSetAtomic([
    { output: reportTarget, value: output },
    { output: artifactTarget, value: artifactCustody }
  ], options);
  return reportTarget.filePath;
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
    const authority = options?.authority || createArtifactAuthorityFromEnv(options?.env || process.env);
    const target = execute(parsed.command, parsed.flags, { ...options, authority });
    io.stdout.write(`Wrote ${target}\n`);
    return 0;
  } catch (error) {
    const code = error && error.code ? error.code : "PILOT_OPERATION_FAILED";
    io.stderr.write(`${code}: ${error.message}\n`);
    return error && Number.isInteger(error.exitCode) ? error.exitCode : 1;
  }
}

if (require.main === module) process.exitCode = main();

module.exports = { HELP, compileTaskBatch, main, parseArguments };
