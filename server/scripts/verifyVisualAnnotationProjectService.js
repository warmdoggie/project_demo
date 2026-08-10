const assert = require("node:assert/strict");
const { createVisualAnnotationProjectService } = require("../services/visualAnnotationProjectService");

const users = [
  { id: "admin_1", role: "admin", status: "active" },
  { id: "user_a", role: "operator", status: "active" },
  { id: "user_b", role: "designer", status: "active" },
  { id: "reviewer_1", role: "reviewer", status: "active" },
  { id: "outsider_1", role: "operator", status: "active" }
];
const service = createVisualAnnotationProjectService({
  readDatabase: async () => db,
  updateDatabase: async (update) => { db = await update(db); return db; },
  createId: (prefix) => `${prefix}_1`,
  clock: () => new Date("2026-08-07T00:00:00.000Z")
});
let db = { users, visualAnnotationProjects: [], auditLogs: [] };

async function verify() {
  const project = await service.createProject({
    name: "TEMU pilot",
    annotatorAId: "user_a",
    annotatorBId: "user_b",
    adjudicatorId: "reviewer_1"
  }, users[0]);
  assert.equal(project.status, "draft");
  assert.deepEqual(project.roles, {
    annotatorAId: "user_a",
    annotatorBId: "user_b",
    adjudicatorId: "reviewer_1"
  });
  assert.equal((await service.getProject(project.id, users[1])).projectRole, "annotator_a");
  await assert.rejects(
    () => service.getProject(project.id, users[4]),
    (error) => error.code === "VISUAL_ANNOTATION_PROJECT_FORBIDDEN"
  );
  assert.equal((await service.listProjects(users[0])).length, 1);
}
verify().then(() => console.log(JSON.stringify({ ok: true }, null, 2))).catch((error) => { console.error(error); process.exit(1); });
