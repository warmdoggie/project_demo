const assert = require("node:assert/strict");
const express = require("express");
const helmet = require("helmet");
const { contentSecurityPolicyDirectives } = require("../config/contentSecurityPolicy");

async function main() {
  const app = express();
  app.use(helmet({
    contentSecurityPolicy: {
      directives: contentSecurityPolicyDirectives({
        ALLOWED_ORIGINS: "https://frame-ui.test",
        BROWSER_CONNECT_ORIGINS: "https://frame-api.test, https://frame-api.test/"
      })
    }
  }));
  app.get("/", (_req, res) => res.send("ok"));
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/`);
    const policy = response.headers.get("content-security-policy") || "";
    const connectDirective = policy.split(";")
      .map((directive) => directive.trim())
      .find((directive) => directive.startsWith("connect-src ")) || "";
    assert.match(connectDirective, /https:\/\/frame-api\.test/,
      "CSP permits the explicitly approved browser API target");
    assert.doesNotMatch(connectDirective, /frame-ui\.test/,
      "inbound CORS origins are not confused with outbound browser connection targets");
    assert.equal((connectDirective.match(/https:\/\/frame-api\.test/g) || []).length, 1,
      "normalized browser connection origins are de-duplicated");
    assert.throws(
      () => contentSecurityPolicyDirectives({ BROWSER_CONNECT_ORIGINS: "file:///tmp/frame" }),
      /BROWSER_CONNECT_ORIGINS/,
      "non-HTTP browser connection origins fail closed"
    );
    console.log(JSON.stringify({ ok: true, cases: 4 }, null, 2));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
