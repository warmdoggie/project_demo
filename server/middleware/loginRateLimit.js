const { createHttpError } = require("../utils/errors");

const DEFAULT_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_MAX_ATTEMPTS = 20;

function createLoginRateLimit({
  clock = () => Date.now(),
  windowMs = DEFAULT_WINDOW_MS,
  maxAttempts = DEFAULT_MAX_ATTEMPTS
} = {}) {
  const attemptsByIp = new Map();

  return function loginRateLimit(req, res, next) {
    const nowValue = clock();
    const now = nowValue instanceof Date ? nowValue.getTime() : Number(nowValue);
    const ip = String(req.ip || req.socket?.remoteAddress || "unknown");
    const previous = attemptsByIp.get(ip);
    const current = !previous || now - previous.windowStartedAt >= windowMs
      ? { count: 1, windowStartedAt: now }
      : { ...previous, count: previous.count + 1 };
    attemptsByIp.set(ip, current);

    if (current.count > maxAttempts) {
      next(createHttpError(429, "TOO_MANY_REQUESTS", "Invalid email or password"));
      return;
    }

    next();
  };
}

module.exports = { createLoginRateLimit };
