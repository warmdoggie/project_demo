function browserConnectOrigins(env = process.env) {
  const origins = new Set();
  for (const value of String(env.BROWSER_CONNECT_ORIGINS || "").split(",").map((item) => item.trim()).filter(Boolean)) {
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new Error("BROWSER_CONNECT_ORIGINS must contain only HTTP(S) origins");
    }
    if (!["http:", "https:"].includes(url.protocol)
      || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      throw new Error("BROWSER_CONNECT_ORIGINS must contain only HTTP(S) origins");
    }
    origins.add(url.origin);
  }
  return [...origins];
}

function contentSecurityPolicyDirectives(env = process.env) {
  return {
    connectSrc: ["'self'", ...browserConnectOrigins(env)],
    imgSrc: ["'self'", "data:", "blob:", "https://heci-002.oss-cn-heyuan.aliyuncs.com"]
  };
}

module.exports = {
  browserConnectOrigins,
  contentSecurityPolicyDirectives
};
