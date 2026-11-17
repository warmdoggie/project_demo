const express = require("express");
const authService = require("../services/authService");
const { requireAuthAlways, requireRoleAlways } = require("../middleware/auth");
const { createLoginRateLimit } = require("../middleware/loginRateLimit");
const { sendSuccess } = require("../utils/response");

const router = express.Router();
const loginRateLimit = createLoginRateLimit();

router.post("/login", loginRateLimit, async (req, res, next) => {
  try {
    const authenticatedUser = await authService.login(req.body, { ip: req.ip });
    await new Promise((resolve, reject) => {
      req.session.regenerate((error) => error ? reject(error) : resolve());
    });
    req.session.userId = authenticatedUser.id;
    req.session.sessionVersion = authenticatedUser.sessionVersion;
    const user = authService.publicUser(authenticatedUser);
    sendSuccess(res, { user });
  } catch (error) {
    next(error);
  }
});

router.post("/logout", (req, res, next) => {
  req.session.destroy((error) => {
    if (error) {
      next(error);
      return;
    }

    res.clearCookie("frame.sid");
    sendSuccess(res, { ok: true });
  });
});

router.get("/me", requireAuthAlways, (req, res) => {
  sendSuccess(res, { user: req.currentUser || null });
});

router.get("/users", requireRoleAlways("admin"), async (req, res, next) => {
  try {
    sendSuccess(res, { users: await authService.listUsers() });
  } catch (error) {
    next(error);
  }
});

router.patch("/users/:id/status", requireRoleAlways("admin"), async (req, res, next) => {
  try {
    const user = await authService.updateUserStatus(
      req.params.id,
      req.body?.status,
      req.currentUser.id
    );
    sendSuccess(res, { user });
  } catch (error) {
    next(error);
  }
});

router.post("/users", requireRoleAlways("admin"), async (req, res, next) => {
  try {
    const user = await authService.createUser({
      ...req.body,
      createdBy: req.currentUser?.id
    });
    sendSuccess(res, { user }, 201);
  } catch (error) {
    next(error);
  }
});

module.exports = router;
