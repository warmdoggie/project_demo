const { createHttpError } = require("../utils/errors");
const authService = require("../services/authService");
const { sessionVersionOf } = require("../services/sessionService");

function destroySession(req) {
  return new Promise((resolve, reject) => {
    if (!req.session?.destroy) {
      resolve();
      return;
    }
    req.session.destroy((error) => error ? reject(error) : resolve());
  });
}

function createAttachCurrentUser({
  findUserById = authService.findUserById,
  publicUser = authService.publicUser
} = {}) {
  return async function attach(req, res, next) {
    req.currentUser = null;
    const userId = req.session?.userId;
    if (!userId) {
      if (!isAuthRequired()) {
        req.currentUser = {
          id: "local-user",
          role: "admin",
          name: "Local Demo",
          email: "",
          isLocalDemo: true
        };
      }
      next();
      return;
    }

    try {
      const user = await findUserById(userId);
      const isCurrent = user
        && user.status === "active"
        && req.session.sessionVersion === sessionVersionOf(user);
      if (!isCurrent) {
        await destroySession(req);
        next();
        return;
      }

      req.currentUser = publicUser(user);
      next();
    } catch (error) {
      next(error);
    }
  };
}

const attachCurrentUser = createAttachCurrentUser();

function isAuthRequired() {
  return String(process.env.AUTH_REQUIRED || "").toLowerCase() === "true";
}

function requireAuth(req, res, next) {
  if (!isAuthRequired() || req.currentUser) {
    next();
    return;
  }

  next(createHttpError(401, "UNAUTHORIZED", "Login is required"));
}

function requireAuthAlways(req, res, next) {
  if (req.currentUser && !req.currentUser.isLocalDemo) {
    next();
    return;
  }

  next(createHttpError(401, "UNAUTHORIZED", "Login is required"));
}

function requireRole(roles) {
  const allowedRoles = new Set(Array.isArray(roles) ? roles : [roles]);

  return (req, res, next) => {
    if (!isAuthRequired()) {
      next();
      return;
    }

    if (!req.currentUser) {
      next(createHttpError(401, "UNAUTHORIZED", "Login is required"));
      return;
    }

    if (!allowedRoles.has(req.currentUser.role)) {
      next(createHttpError(403, "FORBIDDEN", "You do not have permission for this action"));
      return;
    }

    next();
  };
}

function requireRoleAlways(roles) {
  const allowedRoles = new Set(Array.isArray(roles) ? roles : [roles]);

  return (req, res, next) => {
    if (!req.currentUser || req.currentUser.isLocalDemo) {
      next(createHttpError(401, "UNAUTHORIZED", "Login is required"));
      return;
    }

    if (!allowedRoles.has(req.currentUser.role)) {
      next(createHttpError(403, "FORBIDDEN", "You do not have permission for this action"));
      return;
    }

    next();
  };
}

module.exports = {
  attachCurrentUser,
  createAttachCurrentUser,
  isAuthRequired,
  requireAuth,
  requireAuthAlways,
  requireRole,
  requireRoleAlways
};
