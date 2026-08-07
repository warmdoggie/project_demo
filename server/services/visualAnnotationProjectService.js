const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function projectRole(project, actor) {
  const role = Object.entries(project.roles).find(([, userId]) => userId === actor?.id)?.[0];
  return role === "annotatorAId" ? "annotator_a"
    : role === "annotatorBId" ? "annotator_b"
      : role === "adjudicatorId" ? "adjudicator" : "";
}

function assertProjectRole(project, actor, allowed) {
  if (actor?.role === "admin") return "admin";
  const normalized = projectRole(project, actor);
  if (!allowed.includes(normalized)) {
    throw createHttpError(403, "VISUAL_ANNOTATION_PROJECT_FORBIDDEN", "Project access is not allowed");
  }
  return normalized;
}

function participantSummary(user, role) {
  return { id: user.id, name: text(user.name), projectRole: role };
}

function addProjectRole(project, actor) {
  return { ...project, projectRole: assertProjectRole(project, actor, ["annotator_a", "annotator_b", "adjudicator"]) };
}

function requireAdministrator(actor) {
  if (actor?.role !== "admin") {
    throw createHttpError(403, "VISUAL_ANNOTATION_PROJECT_FORBIDDEN", "Project access is not allowed");
  }
}

function clockDate(clock) {
  const value = clock();
  return value instanceof Date ? new Date(value.getTime()) : new Date(value);
}

function createVisualAnnotationProjectService({
  readDatabase: read = readDatabase,
  updateDatabase: update = updateDatabase,
  appendAuditLog: append = appendAuditLog,
  createId: id = createId,
  clock = () => new Date()
} = {}) {
  async function createProject(input, actor) {
    requireAdministrator(actor);
    const name = text(input?.name);
    const roles = {
      annotatorAId: text(input?.annotatorAId),
      annotatorBId: text(input?.annotatorBId),
      adjudicatorId: text(input?.adjudicatorId)
    };
    const participantIds = Object.values(roles);
    if (!name || participantIds.some((userId) => !userId) || new Set(participantIds).size !== participantIds.length) {
      throw createHttpError(400, "VISUAL_ANNOTATION_PROJECT_PARTICIPANTS_INVALID", "Project name and distinct active participants are required");
    }

    let project;
    await update((db) => {
      const participants = participantIds.map((userId) => (db.users || []).find((user) => user.id === userId));
      if (participants.some((user) => user?.status !== "active")) {
        throw createHttpError(400, "VISUAL_ANNOTATION_PROJECT_PARTICIPANTS_INVALID", "Project name and distinct active participants are required");
      }
      const now = clockDate(clock).toISOString();
      project = {
        id: id("visual_annotation_project"),
        name,
        status: "draft",
        roles,
        participants: {
          annotatorA: participantSummary(participants[0], "annotator_a"),
          annotatorB: participantSummary(participants[1], "annotator_b"),
          adjudicator: participantSummary(participants[2], "adjudicator")
        },
        createdBy: actor.id,
        createdAt: now,
        updatedAt: now
      };
      return append({
        ...db,
        visualAnnotationProjects: [project, ...(db.visualAnnotationProjects || [])]
      }, {
        actorId: actor.id,
        action: "visual_annotation_project.created",
        entityType: "visualAnnotationProject",
        entityId: project.id,
        metadata: { roles },
        createdAt: now
      });
    });
    return project;
  }

  async function listProjects(actor) {
    const db = await read();
    return (db.visualAnnotationProjects || [])
      .filter((project) => actor?.role === "admin" || projectRole(project, actor))
      .map((project) => addProjectRole(project, actor));
  }

  async function getProject(projectId, actor) {
    const db = await read();
    const project = (db.visualAnnotationProjects || []).find((item) => item.id === text(projectId));
    if (!project) throw createHttpError(404, "NOT_FOUND", "Visual annotation project was not found");
    return addProjectRole(project, actor);
  }

  return { createProject, listProjects, getProject, assertProjectRole };
}

module.exports = {
  assertProjectRole,
  createVisualAnnotationProjectService
};
