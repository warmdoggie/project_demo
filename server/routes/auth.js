const express = require("express");
const authService = require("../services/authService");
const { requireRoleAlways } = require("../middleware/auth");
const { sendSuccess } = require("../utils/response");

const router = express.Router();

router.post("/login", async (req, res, next) => {
  try {
    const user = await authService.login(req.body);
    req.session.user = user;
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

router.get("/me", (req, res) => {
  sendSuccess(res, { user: req.currentUser || null });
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
