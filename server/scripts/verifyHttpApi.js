const fs = require("fs/promises");
const net = require("net");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

async function waitForHealth(baseUrl, child) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Server exited before becoming ready (${child.exitCode})`);
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return response.json();
    } catch (_) {
      // The child may still be binding its port.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Server did not become healthy in time");
}

async function request(baseUrl, route, options = {}) {
  const response = await fetch(`${baseUrl}${route}`, options);
  const payload = await response.json().catch(() => null);
  return { response, payload };
}

async function main() {
  const port = await findFreePort();
  const storageDir = await fs.mkdtemp(path.join(os.tmpdir(), "frame-http-api-"));
  const email = "contract-admin@example.com";
  const password = "ContractPassword-2026!";
  let stderr = "";
  const child = spawn(process.execPath, [path.join(__dirname, "..", "index.js")], {
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: "development",
      STORAGE_DRIVER: "sqlite",
      STORAGE_DIR: storageDir,
      AUTH_REQUIRED: "true",
      AI_PROVIDER: "mock",
      SESSION_SECRET: "http-contract-session-secret",
      DEFAULT_ADMIN_EMAIL: email,
      DEFAULT_ADMIN_PASSWORD: password,
      DEFAULT_ADMIN_NAME: "Contract Admin"
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });

  try {
    const baseUrl = `http://127.0.0.1:${port}`;
    const health = await waitForHealth(baseUrl, child);
    expect(health?.success === true && health?.data?.status === "ok", "Health endpoint should report ok");

    const unauthorized = await request(baseUrl, "/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Anonymous task", workflowType: "single" })
    });
    expect(unauthorized.response.status === 401, "Protected write API should reject an anonymous request");

    const login = await request(baseUrl, "/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password })
    });
    expect(login.response.ok, `Login should succeed: ${JSON.stringify(login.payload)}`);
    const cookie = login.response.headers.get("set-cookie")?.split(";")[0];
    expect(cookie?.startsWith("frame.sid="), "Login should issue the frame.sid cookie");

    const me = await request(baseUrl, "/api/auth/me", { headers: { Cookie: cookie } });
    expect(me.response.ok && me.payload?.data?.user?.email === email, "Authenticated session should resolve the current user");

    const tasks = await request(baseUrl, "/api/tasks", { headers: { Cookie: cookie } });
    expect(tasks.response.ok && Array.isArray(tasks.payload?.data?.tasks), "Authenticated user should be able to list tasks");

    console.log(JSON.stringify({ ok: true, cases: 4, storageDir }, null, 2));
  } finally {
    child.kill();
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once("exit", resolve);
      setTimeout(resolve, 2000);
    });
    if (stderr.trim()) process.stderr.write(stderr);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
