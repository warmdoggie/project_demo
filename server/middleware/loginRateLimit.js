const { createHttpError } = require("../utils/errors");

const DEFAULT_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_MAX_ATTEMPTS = 20;
const DEFAULT_MAX_BUCKETS = 10_000;

function createLoginRateLimit({
  buckets = new Map(),
  clock = () => Date.now(),
  windowMs = DEFAULT_WINDOW_MS,
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
  maxBuckets = DEFAULT_MAX_BUCKETS
} = {}) {
  const bucketCapacity = Math.max(1, Number(maxBuckets) || DEFAULT_MAX_BUCKETS);

  function removeExpiredBuckets(now) {
    for (const [ip, bucket] of buckets) {
      if (now - bucket.windowStartedAt < windowMs) break;
      buckets.delete(ip);
    }
  }

  return function loginRateLimit(req, res, next) {
    const nowValue = clock();
    const now = nowValue instanceof Date ? nowValue.getTime() : Number(nowValue);
    const ip = String(req.ip || req.socket?.remoteAddress || "unknown");
    removeExpiredBuckets(now);
    const previous = buckets.get(ip);
    if (!previous && buckets.size >= bucketCapacity) {
      buckets.delete(buckets.keys().next().value);
    }
    const current = previous
      ? { ...previous, count: previous.count + 1 }
      : { count: 1, windowStartedAt: now };
    buckets.set(ip, current);

    if (current.count > maxAttempts) {
      next(createHttpError(429, "TOO_MANY_REQUESTS", "Invalid email or password"));
      return;
    }

    next();
  };
}

module.exports = { createLoginRateLimit };
