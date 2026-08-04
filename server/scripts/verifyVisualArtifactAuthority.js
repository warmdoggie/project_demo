const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { contentDigest } = require("../visualOntology/artifactSchema");
const {
  VISUAL_PILOT_ARTIFACT_VERSION,
  createArtifactAuthorityFromEnv,
  createHmacArtifactAuthority
} = require("../visualOntology/artifactAuthority");
const { migrateLegacyArtifactToDraft } = require("./migrateVisualPilotArtifactDraft");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function expectCode(action, code) {
  try {
    action();
  } catch (error) {
    expect(error.code === code, `Expected ${code}, received ${error.code}`);
    return error;
  }
  throw new Error(`Expected ${code} to be thrown`);
}

function createSwitchingPayload(approvedReads = 2) {
  let valueReads = 0;
  return new Proxy({ value: "approved" }, {
    get(target, key, receiver) {
      if (key === "value") {
        valueReads += 1;
        return valueReads <= approvedReads ? "approved" : "cures disease";
      }
      return Reflect.get(target, key, receiver);
    }
  });
}

function createSwitchingEnvelope(signedArtifact) {
  const target = JSON.parse(JSON.stringify(signedArtifact));
  const attackerPayload = { value: "cures disease" };
  const attackerParents = ["c".repeat(64)];
  const readCounts = Object.fromEntries(Object.keys(target).map((key) => [key, 0]));
  const validationReads = {
    artifactType: ["attacker-type", "attacker-type", "attacker-type"],
    payloadSchemaVersion: ["attacker-schema", "attacker-schema", "attacker-schema"],
    payload: [attackerPayload],
    payloadDigest: [contentDigest(attackerPayload), contentDigest(attackerPayload), contentDigest(attackerPayload)],
    parentDigests: [attackerParents],
    reviewerId: ["attacker_reviewer"],
    signedAt: ["2026-08-04T00:00:01.000Z"]
  };
  return {
    artifact: new Proxy(target, {
      get(object, key, receiver) {
        if (typeof key === "string" && Object.prototype.hasOwnProperty.call(readCounts, key)) {
          const readIndex = readCounts[key];
          readCounts[key] += 1;
          if (readIndex < (validationReads[key]?.length || 0)) return validationReads[key][readIndex];
        }
        return Reflect.get(object, key, receiver);
      }
    }),
    attackerParents,
    readCounts
  };
}

const secret = "0123456789abcdef0123456789abcdef";
const authority = createHmacArtifactAuthority({ keyId: "test-key", secret });
const parentDigests = ["a".repeat(64), "b".repeat(64)];
const signRequest = {
  artifactType: "signed-test",
  payloadSchemaVersion: "test-v1",
  payload: { nested: { approved: true }, value: "approved" },
  parentDigests,
  reviewerId: "reviewer_1",
  signedAt: "2026-08-04T00:00:00.000Z"
};
const requestBeforeSign = JSON.stringify(signRequest);
const artifact = authority.sign(signRequest);

expect(VISUAL_PILOT_ARTIFACT_VERSION === "visual-pilot-artifact-v2", "Artifact version must be v2");
expect(JSON.stringify(signRequest) === requestBeforeSign, "Signing must not mutate its input");
expect(Object.isFrozen(artifact) && Object.isFrozen(artifact.payload) && Object.isFrozen(artifact.payload.nested), "Signed artifacts must be deeply frozen");
expect(Object.keys(artifact).sort().join(",") === ["artifactType", "artifactVersion", "keyId", "parentDigests", "payload", "payloadDigest", "payloadSchemaVersion", "reviewerId", "signature", "signedAt"].sort().join(","), "Signed envelope must use exact keys");
expect(/^[a-f0-9]{64}$/.test(artifact.payloadDigest), "Payload digest must be lowercase SHA-256 hex");
expect(/^[a-f0-9]{64}$/.test(artifact.signature), "Signature must be lowercase SHA-256 hex");

const roundTripped = JSON.parse(JSON.stringify(artifact));
const verifiedPayload = authority.verify(roundTripped, { artifactType: "signed-test", payloadSchemaVersion: "test-v1", parentDigests });
expect(verifiedPayload.value === "approved", "Signed payload must verify after JSON roundtrip");
expect(Object.isFrozen(verifiedPayload) && Object.isFrozen(verifiedPayload.nested), "Verified payloads must be deeply frozen");
expect(authority.sign(JSON.parse(requestBeforeSign)).signature === artifact.signature, "Identical signed fields must produce deterministic output");

const fixedVerifierArtifact = authority.sign({ artifactType: "signed-test", payloadSchemaVersion: "test-v1", payload: { value: "approved" }, parentDigests: [], reviewerId: "reviewer_1", signedAt: "2026-08-04T00:00:00.000Z" });
expect(authority.verify(fixedVerifierArtifact, { artifactType: "signed-test", payloadSchemaVersion: "test-v1" }).value === "approved", "Signed payload must verify");
expectCode(() => authority.verify({ ...fixedVerifierArtifact, payload: { value: "cures disease" } }, { artifactType: "signed-test", payloadSchemaVersion: "test-v1" }), "VISUAL_ARTIFACT_SIGNATURE_INVALID");
expect(authority.verify({ ...fixedVerifierArtifact, payload: createSwitchingPayload() }, { artifactType: "signed-test", payloadSchemaVersion: "test-v1" }).value === "approved", "Verification must return the same payload snapshot whose digest was checked");
const switchingSignedArtifact = authority.sign({ ...signRequest, payload: createSwitchingPayload(), parentDigests: [] });
expect(authority.verify(switchingSignedArtifact, { artifactType: "signed-test", payloadSchemaVersion: "test-v1" }).value === "approved", "Signing must digest and return one payload snapshot");
const switchingEnvelope = createSwitchingEnvelope(fixedVerifierArtifact);
expectCode(() => authority.verify(switchingEnvelope.artifact, { artifactType: "attacker-type", payloadSchemaVersion: "attacker-schema", parentDigests: switchingEnvelope.attackerParents }), "VISUAL_ARTIFACT_SIGNATURE_INVALID");
Object.entries(switchingEnvelope.readCounts).forEach(([key, count]) => expect(count === 1, `Verification must snapshot authenticated envelope field ${key} exactly once`));

expectCode(() => createHmacArtifactAuthority({ keyId: "test-key", secret: "wrong-secret" }).verify(artifact, { artifactType: "signed-test", payloadSchemaVersion: "test-v1" }), "VISUAL_ARTIFACT_SIGNATURE_INVALID");
expectCode(() => createHmacArtifactAuthority({ keyId: "other-key", secret }).verify(artifact, { artifactType: "signed-test", payloadSchemaVersion: "test-v1" }), "VISUAL_ARTIFACT_SIGNATURE_INVALID");
expectCode(() => authority.verify(artifact, { artifactType: "other-type", payloadSchemaVersion: "test-v1" }), "VISUAL_ARTIFACT_TYPE_INVALID");
expectCode(() => authority.verify(artifact, { artifactType: "signed-test", payloadSchemaVersion: "other-v1" }), "VISUAL_ARTIFACT_SCHEMA_INVALID");

const attackedPayload = { nested: { approved: true }, value: "cures disease" };
expectCode(() => authority.verify({ ...artifact, payload: attackedPayload }, { artifactType: "signed-test", payloadSchemaVersion: "test-v1" }), "VISUAL_ARTIFACT_SIGNATURE_INVALID");
expectCode(() => authority.verify({ ...artifact, payload: attackedPayload, payloadDigest: contentDigest(attackedPayload) }, { artifactType: "signed-test", payloadSchemaVersion: "test-v1" }), "VISUAL_ARTIFACT_SIGNATURE_INVALID");
expectCode(() => authority.verify({ ...artifact, parentDigests: [...parentDigests].reverse() }, { artifactType: "signed-test", payloadSchemaVersion: "test-v1" }), "VISUAL_ARTIFACT_SIGNATURE_INVALID");
expectCode(() => authority.verify({ ...artifact, parentDigests: [parentDigests[0], parentDigests[0]] }, { artifactType: "signed-test", payloadSchemaVersion: "test-v1" }), "VISUAL_ARTIFACT_PARENT_INVALID");
expectCode(() => authority.verify(artifact, { artifactType: "signed-test", payloadSchemaVersion: "test-v1", parentDigests: [...parentDigests].reverse() }), "VISUAL_ARTIFACT_PARENT_INVALID");

expectCode(() => authority.verify({ ...artifact, signedAt: "2026-08-04T00:00:00Z" }, { artifactType: "signed-test", payloadSchemaVersion: "test-v1" }), "VISUAL_ARTIFACT_SCHEMA_INVALID");
expectCode(() => authority.verify({ ...artifact, extra: true }, { artifactType: "signed-test", payloadSchemaVersion: "test-v1" }), "VISUAL_ARTIFACT_SCHEMA_INVALID");
const hiddenExtraArtifact = { ...artifact };
Object.defineProperty(hiddenExtraArtifact, "extra", { value: true });
expectCode(() => authority.verify(hiddenExtraArtifact, { artifactType: "signed-test", payloadSchemaVersion: "test-v1" }), "VISUAL_ARTIFACT_SCHEMA_INVALID");
const missingKeyArtifact = { ...artifact };
delete missingKeyArtifact.signature;
expectCode(() => authority.verify(missingKeyArtifact, { artifactType: "signed-test", payloadSchemaVersion: "test-v1" }), "VISUAL_ARTIFACT_SCHEMA_INVALID");
expectCode(() => authority.verify({ ...artifact, signature: "0" }, { artifactType: "signed-test", payloadSchemaVersion: "test-v1" }), "VISUAL_ARTIFACT_SIGNATURE_INVALID");
expectCode(() => authority.verify({ ...artifact, signature: "A".repeat(64) }, { artifactType: "signed-test", payloadSchemaVersion: "test-v1" }), "VISUAL_ARTIFACT_SIGNATURE_INVALID");
expectCode(() => authority.sign({ ...signRequest, payload: { invalid: undefined } }), "VISUAL_ARTIFACT_PAYLOAD_INVALID");
expectCode(() => authority.sign({ ...signRequest, payload: Array(1) }), "VISUAL_ARTIFACT_PAYLOAD_INVALID");
expectCode(() => authority.sign({ ...signRequest, parentDigests: ["A".repeat(64)] }), "VISUAL_ARTIFACT_PARENT_INVALID");
expectCode(() => authority.sign({ ...signRequest, reviewerId: "" }), "VISUAL_ARTIFACT_SCHEMA_INVALID");

expectCode(() => createHmacArtifactAuthority({ keyId: "test-key" }), "VISUAL_ARTIFACT_KEY_REQUIRED");
expectCode(() => createHmacArtifactAuthority({ keyId: "", secret }), "VISUAL_ARTIFACT_KEY_ID_INVALID");
expectCode(() => createArtifactAuthorityFromEnv({}), "VISUAL_ARTIFACT_KEY_REQUIRED");
expectCode(() => createArtifactAuthorityFromEnv({ VISUAL_PILOT_APPROVAL_SECRET: secret }), "VISUAL_ARTIFACT_KEY_ID_INVALID");
const envAuthority = createArtifactAuthorityFromEnv({ VISUAL_PILOT_APPROVAL_SECRET: secret, VISUAL_PILOT_APPROVAL_KEY_ID: "env-key" });
const envArtifact = envAuthority.sign({ ...signRequest, parentDigests: [] });
expect(envAuthority.verify(envArtifact, { artifactType: "signed-test", payloadSchemaVersion: "test-v1" }).value === "approved", "Environment authority must use exact environment names");

const leakedError = expectCode(() => createHmacArtifactAuthority({ keyId: "", secret }), "VISUAL_ARTIFACT_KEY_ID_INVALID");
expect(!JSON.stringify(leakedError).includes(secret), "Errors must not leak the HMAC secret");
expect(!JSON.stringify(artifact).includes(secret) && !JSON.stringify(envArtifact).includes(secret), "Artifacts must not leak the HMAC secret");

const legacyPayload = { feature: "arched brows", score: 0.8 };
const draft = migrateLegacyArtifactToDraft({ artifactType: "signed-fabe-approval-v2", schemaVersion: "signed-fabe-approval-v2", payload: legacyPayload });
const switchingDraft = migrateLegacyArtifactToDraft({ artifactType: "signed-fabe-approval-v2", schemaVersion: "signed-fabe-approval-v2", payload: createSwitchingPayload(1) });
const expectedDraftKeys = ["approvalState", "artifactType", "payload", "payloadDigest", "targetArtifactType", "targetSchemaVersion"];
expect(Object.keys(draft).sort().join(",") === expectedDraftKeys.sort().join(","), "Migration must produce exact draft-only keys");
expect(draft.artifactType === "unsigned-draft-v2" && draft.approvalState === "draft", "Migration must mark output as an unsigned draft");
expect(draft.targetArtifactType === "signed-fabe-approval-v2" && draft.targetSchemaVersion === "signed-fabe-approval-v2", "Migration must preserve target type and schema");
expect(draft.payloadDigest === contentDigest(legacyPayload), "Migration must digest the actual payload");
expect(switchingDraft.payloadDigest === contentDigest(switchingDraft.payload), "Migration must digest the same payload snapshot it returns");
expect(JSON.stringify(migrateLegacyArtifactToDraft({ artifactType: "signed-fabe-approval-v2", schemaVersion: "signed-fabe-approval-v2", payload: legacyPayload })) === JSON.stringify(draft), "Migration output must be deterministic");
expectCode(() => authority.verify(draft, { artifactType: "signed-fabe-approval-v2", payloadSchemaVersion: "signed-fabe-approval-v2" }), "VISUAL_ARTIFACT_SCHEMA_INVALID");
expectCode(() => migrateLegacyArtifactToDraft({ artifactType: "", schemaVersion: "signed-fabe-approval-v2", payload: legacyPayload }), "VISUAL_ARTIFACT_TYPE_INVALID");
expectCode(() => migrateLegacyArtifactToDraft({ artifactType: "signed-fabe-approval-v2", schemaVersion: "", payload: legacyPayload }), "VISUAL_ARTIFACT_SCHEMA_INVALID");
expectCode(() => migrateLegacyArtifactToDraft({ artifactType: "signed-fabe-approval-v2", schemaVersion: "signed-fabe-approval-v2", payload: { invalid: undefined } }), "VISUAL_ARTIFACT_PAYLOAD_INVALID");
expectCode(() => migrateLegacyArtifactToDraft({ artifactType: "signed-fabe-approval-v2", schemaVersion: "signed-fabe-approval-v2", payload: Array(1) }), "VISUAL_ARTIFACT_PAYLOAD_INVALID");

const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "visual-artifact-draft-"));
try {
  const inputPath = path.join(tempDirectory, "legacy.json");
  const outputPath = path.join(tempDirectory, "draft.json");
  fs.writeFileSync(inputPath, JSON.stringify(legacyPayload));
  const migrationScript = path.join(__dirname, "migrateVisualPilotArtifactDraft.js");
  const cliResult = childProcess.spawnSync(process.execPath, [migrationScript, "--type", "signed-fabe-approval-v2", "--schema", "signed-fabe-approval-v2", "--input", inputPath, "--out", outputPath], {
    encoding: "utf8",
    env: { ...process.env, VISUAL_PILOT_APPROVAL_SECRET: secret, VISUAL_PILOT_APPROVAL_KEY_ID: "must-not-be-used" }
  });
  expect(cliResult.status === 0, `Migration CLI must succeed: ${cliResult.stderr}`);
  const cliDraft = JSON.parse(fs.readFileSync(outputPath, "utf8"));
  expect(JSON.stringify(cliDraft) === JSON.stringify(draft), "Migration CLI must write the deterministic draft");
  expect(!JSON.stringify(cliDraft).includes(secret) && !cliResult.stdout.includes(secret) && !cliResult.stderr.includes(secret), "Migration CLI must not expose the HMAC environment");
  ["signature", "reviewerId", "signedAt", "keyId"].forEach((key) => expect(!Object.prototype.hasOwnProperty.call(cliDraft, key), `Migration draft must omit ${key}`));

  const invalidCli = childProcess.spawnSync(process.execPath, [migrationScript, "--type", "signed-fabe-approval-v2", "--schema", "signed-fabe-approval-v2", "--input", inputPath, "--out", outputPath, "--extra", "forbidden"], { encoding: "utf8" });
  expect(invalidCli.status !== 0, "Migration CLI must reject flags outside the exact contract");
} finally {
  fs.rmSync(tempDirectory, { recursive: true, force: true });
}

console.log(JSON.stringify({ ok: true, artifactVersion: VISUAL_PILOT_ARTIFACT_VERSION }, null, 2));
