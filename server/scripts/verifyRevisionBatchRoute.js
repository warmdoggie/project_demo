const express = require("express");
const { sendError } = require("../utils/response");

process.env.AUTH_REQUIRED = "true";

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

async function request(baseUrl, role) {
  const response = await fetch(`${baseUrl}/api/revision-batches`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-Role": role },
    body: JSON.stringify({ versionIds: ["version_owned"], instruction: "Reduce only the product size" })
  });
  return { response, payload: await response.json() };
}

async function main() {
  const revisionBatchService = require("../services/revisionBatchService");
  const generationRunner = require("../services/generationRunner");
  const originalCreateRevisionBatch = revisionBatchService.createRevisionBatch;
  const originalEnqueueGenerationJob = generationRunner.enqueueGenerationJob;
  revisionBatchService.createRevisionBatch = async (_input, actor) => ({
    batch: { id: "revision_batch_1", createdBy: actor.id },
    items: [{ originalVersionId: "version_owned", jobId: "job_revision_1" }],
    jobs: [{ id: "job_revision_1" }]
  });
  generationRunner.enqueueGenerationJob = () => {};

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const role = req.get("X-Test-Role");
    req.currentUser = role ? { id: `user_${role}`, role } : null;
    next();
  });
  app.use("/api/revision-batches", require("../routes/revisionBatches"));
  app.use((error, _req, res, _next) => {
    sendError(res, error.status || 500, error.code || "INTERNAL_ERROR", error.message);
  });

  const server = await new Promise((resolve) => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });

  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const operator = await request(baseUrl, "operator");
    expect(operator.response.status === 202 && operator.payload?.data?.batch?.createdBy === "user_operator",
      "An operator can submit a revision batch for an owned workspace");

    const reviewer = await request(baseUrl, "reviewer");
    expect(reviewer.response.status === 403 && reviewer.payload?.error?.code === "FORBIDDEN",
      "A reviewer cannot submit a suite revision batch");

    console.log(JSON.stringify({ ok: true, cases: 2 }, null, 2));
  } finally {
    revisionBatchService.createRevisionBatch = originalCreateRevisionBatch;
    generationRunner.enqueueGenerationJob = originalEnqueueGenerationJob;
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
