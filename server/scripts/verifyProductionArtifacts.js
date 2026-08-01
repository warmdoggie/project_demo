const assert = require("assert/strict");
const fs = require("fs");
const path = require("path");

const projectRoot = path.join(__dirname, "..", "..");

function readRequired(relativePath) {
  const absolutePath = path.join(projectRoot, relativePath);
  assert(fs.existsSync(absolutePath), `${relativePath} must exist`);
  return fs.readFileSync(absolutePath, "utf8");
}

function parseEnvironmentFile(source) {
  return Object.fromEntries(source.split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => {
      const separator = line.indexOf("=");
      assert(separator > 0, `Invalid environment assignment: ${line}`);
      return [line.slice(0, separator), line.slice(separator + 1)];
    }));
}

function parseScalar(value) {
  const trimmed = value.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^-?\d+$/.test(trimmed)) return Number(trimmed);
  return trimmed;
}

function parseComposeYaml(source) {
  const lines = source.split(/\r?\n/)
    .map((line) => ({ indent: line.match(/^\s*/)[0].length, text: line.trim() }))
    .filter((line) => line.text && !line.text.startsWith("#"));

  function parseBlock(start, indent) {
    const isList = lines[start]?.indent === indent && lines[start].text.startsWith("- ");
    const result = isList ? [] : {};
    let index = start;
    while (index < lines.length && lines[index].indent === indent) {
      const line = lines[index];
      if (isList) {
        assert(line.text.startsWith("- "), "Compose YAML cannot mix list and mapping entries");
        result.push(parseScalar(line.text.slice(2)));
        index += 1;
        continue;
      }

      assert(!line.text.startsWith("- "), "Compose YAML cannot mix mapping and list entries");
      const separator = line.text.indexOf(":");
      assert(separator > 0, `Invalid Compose mapping: ${line.text}`);
      const key = line.text.slice(0, separator).trim();
      const value = line.text.slice(separator + 1).trim();
      index += 1;
      if (value) {
        result[key] = parseScalar(value);
      } else if (index < lines.length && lines[index].indent > indent) {
        [result[key], index] = parseBlock(index, lines[index].indent);
      } else {
        result[key] = null;
      }
    }
    return [result, index];
  }

  const [compose] = parseBlock(0, 0);
  return compose;
}

function dockerInstructions(source) {
  const logicalLines = source.replace(/\\\r?\n\s*/g, " ").split(/\r?\n/);
  return logicalLines
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => {
      const [instruction, ...argumentsList] = line.split(/\s+/);
      return { instruction: instruction.toUpperCase(), value: argumentsList.join(" ") };
    });
}

function parseAssignments(value) {
  return Object.fromEntries([...value.matchAll(/([A-Za-z0-9_.-]+)=((?:"[^"]*")|(?:'[^']*')|[^\s]+)/g)]
    .map((match) => [match[1], match[2].replace(/^(?:"|')|(?:"|')$/g, "")]));
}

function isIgnored(relativePath, rules) {
  let ignored = false;
  for (const rawRule of rules) {
    const negated = rawRule.startsWith("!");
    const rule = (negated ? rawRule.slice(1) : rawRule).replace(/^\/+|\/+$/g, "");
    const expression = rule
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*\*/g, ".*")
      .replace(/\*/g, "[^/]*")
      .replace(/\?/g, "[^/]");
    const matches = rule.includes("/")
      ? new RegExp(`^${expression}(?:/|$)`).test(relativePath)
      : new RegExp(`(?:^|/)${expression}(?:/|$)`).test(relativePath);
    if (matches) ignored = !negated;
  }
  return ignored;
}

function verifyDockerfile() {
  const source = readRequired("Dockerfile");
  const instructions = dockerInstructions(source);
  const from = instructions.filter((entry) => entry.instruction === "FROM");
  assert(from.length >= 2, "Dockerfile must use a multi-stage build");
  assert(from.every((entry) => entry.value.startsWith("node:22-bookworm-slim")), "Every image stage must use node:22-bookworm-slim");
  assert(instructions.some((entry) => entry.instruction === "RUN" && /\bnpm ci --omit=dev\b/.test(entry.value)), "Image dependencies must use npm ci --omit=dev");
  assert(instructions.some((entry) => entry.instruction === "ARG" && entry.value === "APP_VERSION"), "Dockerfile must accept APP_VERSION");
  assert(instructions.some((entry) => entry.instruction === "RUN" && /test -n ["']?\$APP_VERSION/.test(entry.value)), "Image builds must reject an empty APP_VERSION");

  const environment = Object.assign({}, ...instructions
    .filter((entry) => entry.instruction === "ENV")
    .map((entry) => parseAssignments(entry.value)));
  assert.equal(environment.NODE_ENV, "production", "Runtime must set NODE_ENV=production");
  assert.match(environment.APP_VERSION || "", /APP_VERSION/, "Runtime APP_VERSION must derive from the build argument");

  const labels = Object.assign({}, ...instructions
    .filter((entry) => entry.instruction === "LABEL")
    .map((entry) => parseAssignments(entry.value)));
  assert.match(labels["org.opencontainers.image.version"] || "", /APP_VERSION/, "OCI version label must derive from APP_VERSION");
  assert.match(labels["org.opencontainers.image.revision"] || "", /APP_VERSION/, "OCI revision label must derive from APP_VERSION");
  assert.equal(instructions.at(-1)?.instruction, "CMD", "Dockerfile must declare its runtime command");
  assert(instructions.some((entry) => entry.instruction === "USER" && entry.value !== "root"), "Runtime must not use root");
  assert(instructions.some((entry) => entry.instruction === "HEALTHCHECK" && entry.value.includes("/api/health")), "Image health check must probe /api/health");
  assert(!/\blatest\b/i.test(source), "Dockerfile must not use latest");
}

function verifyDockerignore() {
  const rules = readRequired(".dockerignore").split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  for (const requiredFile of ["package.json", "package-lock.json", "index.html", "app.js", "server/index.js", "deploy/docker-compose.production.yml", "deploy/env/production.env.example", "server/storage/uploads/.gitkeep"]) {
    assert.equal(isIgnored(requiredFile, rules), false, `.dockerignore must include ${requiredFile} in the image build context`);
  }
  for (const excludedFile of [".git/config", ".worktrees/example", "node_modules/express/index.js", ".env", ".env.production", "a.md", "baozhen.md", "prompt.md", ".superpowers/scratch.md", "services/background-removal/Dockerfile", ".planning/notes.md", "server/storage/uploads/asset.png", "server/storage/app.sqlite", "server/storage/app.sqlite-wal", "server/storage/db.json", "logs/app.log", "backups/postgres.sql.gz", "checkpoints/run.json"]) {
    assert.equal(isIgnored(excludedFile, rules), true, `.dockerignore must exclude ${excludedFile}`);
  }
}

function verifyCompose() {
  const source = readRequired("deploy/docker-compose.production.yml");
  assert(!/\blatest\b/i.test(source), "Compose must not use latest images");
  const compose = parseComposeYaml(source);
  assert.deepEqual(Object.keys(compose.services || {}).sort(), ["app", "postgres"], "Production Compose must contain exactly app and postgres services");
  const { app, postgres } = compose.services;
  assert.equal(app.container_name, "frame-app", "App container name must be frame-app");
  assert.equal(postgres.container_name, "frame-postgres", "Postgres container name must be frame-postgres");
  assert.equal(app.image, "frame-app:${IMAGE_TAG:?IMAGE_TAG must be set to a Git SHA or release tag}", "App image tag must require IMAGE_TAG without a fallback");
  assert.equal(app.restart, "unless-stopped", "App must restart unless stopped");
  assert.equal(postgres.restart, "unless-stopped", "Postgres must restart unless stopped");
  assert.deepEqual(app.ports, ["127.0.0.1:3000:3000"], "App must bind only to loopback port 3000");
  assert.equal(Object.hasOwn(postgres, "ports"), false, "Postgres must not publish a host port");
  assert.equal(postgres.image, "postgres:16-alpine", "Postgres image must be postgres:16-alpine");
  assert.equal(app.env_file, "/srv/frame/app/production.env", "App must read the production environment file");
  assert.equal(postgres.env_file, "/srv/frame/app/production.env", "Postgres must read the root-owned production environment file");
  assert.equal(Object.hasOwn(postgres, "environment"), false, "Postgres credentials must not be embedded in Compose");
  assert.deepEqual(app.volumes, ["/srv/frame/backups:/var/backups/frame"], "App must persist backup files");
  assert.deepEqual(postgres.volumes, ["/srv/frame/postgres:/var/lib/postgresql/data"], "Postgres must persist its data directory");
  assert.equal(app.depends_on.postgres.condition, "service_healthy", "App must wait for a healthy database");
  assert.equal(postgres.healthcheck.test, 'pg_isready -U "$$POSTGRES_USER" -d "$$POSTGRES_DB"', "Postgres health check must use the configured database credentials");
  assert.equal(compose.networks.frame.internal, true, "Production network must be internal");
  assert(Object.hasOwn(compose.networks, "egress"), "Production Compose must define an outbound egress network");
  assert.equal(compose.networks.egress.internal, false, "Application egress network must allow outbound connections");
  assert.deepEqual(app.networks, ["frame", "egress"], "App must use the private database network and outbound egress network");
  assert.deepEqual(postgres.networks, ["frame"], "Postgres must use the private frame network");
  for (const service of [app, postgres]) {
    assert.equal(service.logging.driver, "json-file", "Containers must use JSON logs");
    assert.equal(service.logging.options["max-size"], "10m", "Container logs must rotate at 10m");
    assert.equal(service.logging.options["max-file"], "5", "Container logs must retain five files");
  }
  assert(!JSON.stringify(compose).toLowerCase().includes("background-removal"), "Production Compose must exclude background removal");
  assert(!JSON.stringify(compose).toLowerCase().includes("python"), "Production Compose must exclude Python services");
}

function verifyProductionEnvironment() {
  const environment = parseEnvironmentFile(readRequired("deploy/env/production.env.example"));
  assert.equal(environment.POSTGRES_USER, "frame", "Production Postgres user must be frame");
  assert.equal(environment.POSTGRES_DB, "frame", "Production Postgres database must be frame");
  assert.equal(environment.POSTGRES_PASSWORD, "<set-on-ecs>", "Production Postgres password must be a deployment-time secret placeholder");
  assert.equal(environment.DATABASE_URL, "postgresql://frame:<set-on-ecs>@postgres:5432/frame", "Application DATABASE_URL must match the Postgres user, password placeholder, host, and database");
  assert.equal(environment.POSTGRES_PASSWORD.includes("password"), false, "Production environment example must not contain a plaintext Postgres password");
  assert.equal(environment.APIMART_DOWNLOAD_IMAGES, "true", "Production runtime configuration must download APIMart images into managed storage");
}

function main() {
  verifyDockerfile();
  verifyDockerignore();
  verifyCompose();
  verifyProductionEnvironment();
  console.log(JSON.stringify({ ok: true, checks: 38 }, null, 2));
}

main();
