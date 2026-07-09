const { createHttpError } = require("../utils/errors");

function attachCurrentUser(req, res, next) {
  req.currentUser = req.session?.user || null;
  next();
}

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
  if (req.currentUser) {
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

module.exports = {
  attachCurrentUser,
  isAuthRequired,
  requireAuth,
  requireAuthAlways,
  requireRole,
  requireRoleAlways
};
