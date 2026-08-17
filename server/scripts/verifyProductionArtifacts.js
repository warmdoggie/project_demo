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
    const originalRule = negated ? rawRule.slice(1) : rawRule;
    const anchored = originalRule.startsWith("/");
    const rule = originalRule.replace(/^\/+|\/+$/g, "");
    const expression = rule
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*\*/g, ".*")
      .replace(/\*/g, "[^/]*")
      .replace(/\?/g, "[^/]");
    const matches = anchored || rule.includes("/")
      ? new RegExp(`^${expression}(?:/|$)`).test(relativePath)
      : new RegExp(`(?:^|/)${expression}(?:/|$)`).test(relativePath);
    if (matches) ignored = !negated;
  }
  return ignored;
}

function verifyDockerfile() {
  const source = readRequired("Dockerfile");
  const packageJson = JSON.parse(readRequired("package.json"));
  const instructions = dockerInstructions(source);
  const from = instructions.filter((entry) => entry.instruction === "FROM");
  assert(from.length >= 2, "Dockerfile must use a multi-stage build");
  assert(from.every((entry) => entry.value.startsWith("node:22-bookworm-slim")), "Every image stage must use node:22-bookworm-slim");
  assert.equal(packageJson.engines?.node, ">=22.19.0", "Package metadata must satisfy the Undici runtime floor");
  assert(instructions.some((entry) => entry.instruction === "RUN" && /\bnpm ci --omit=dev --engine-strict\b/.test(entry.value)), "Image dependencies must enforce the declared Node engine during npm ci");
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
  for (const requiredFile of ["package.json", "package-lock.json", "index.html", "app.js", "server/index.js", "deploy/docker-compose.production.yml", "deploy/env/production.env.example", "server/storage/uploads/.gitkeep", "fixtures/production.env"]) {
    assert.equal(isIgnored(requiredFile, rules), false, `.dockerignore must include ${requiredFile} in the image build context`);
  }
  for (const excludedFile of [".git/config", ".worktrees/example", "node_modules/express/index.js", ".env", ".env.production", "production.env", "a.md", "baozhen.md", "prompt.md", ".superpowers/scratch.md", "services/background-removal/Dockerfile", ".planning/notes.md", "server/storage/uploads/asset.png", "server/storage/app.sqlite", "server/storage/app.sqlite-wal", "server/storage/db.json", "logs/app.log", "backups/postgres.sql.gz", "checkpoints/run.json"]) {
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
  assert.equal(app.env_file, "/etc/frame/production.env", "App must read the root-ancestry production environment file");
  assert.deepEqual(app.environment, {
    UPLOAD_MAX_TOTAL_SIZE: "${UPLOAD_MAX_TOTAL_SIZE:?UPLOAD_MAX_TOTAL_SIZE must be set}",
    UPLOAD_MAX_TOTAL_PIXELS: "${UPLOAD_MAX_TOTAL_PIXELS:?UPLOAD_MAX_TOTAL_PIXELS must be set}",
    UPLOAD_MAX_TOTAL_PAGES: "${UPLOAD_MAX_TOTAL_PAGES:?UPLOAD_MAX_TOTAL_PAGES must be set}"
  }, "App must receive all aggregate upload limits from the reviewed production environment");
  assert.equal(Object.hasOwn(postgres, "env_file"), false, "Postgres must not receive the application secret environment file");
  assert.deepEqual(Object.keys(postgres.environment || {}).sort(), ["POSTGRES_DB", "POSTGRES_PASSWORD", "POSTGRES_USER"], "Postgres must receive only its three bootstrap values");
  assert.equal(postgres.environment.POSTGRES_USER, "${POSTGRES_USER:?POSTGRES_USER must be set}");
  assert.equal(postgres.environment.POSTGRES_DB, "${POSTGRES_DB:?POSTGRES_DB must be set}");
  assert.equal(postgres.environment.POSTGRES_PASSWORD, "${POSTGRES_PASSWORD:?POSTGRES_PASSWORD must be set}");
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
  assert.equal(environment.UPLOAD_MAX_TOTAL_SIZE, "26214400", "Production uploads must cap aggregate request bytes");
  assert.equal(environment.UPLOAD_MAX_TOTAL_PIXELS, "40000000", "Production uploads must cap aggregate decoded pixels");
  assert.equal(environment.UPLOAD_MAX_TOTAL_PAGES, "100", "Production uploads must cap aggregate decoded pages");
  for (const key of ["AI_PROVIDER", "PROMPT_AGENT_PROVIDER", "FIDELITY_PROVIDER", "PRECISION_FIDELITY_PROVIDER"]) {
    if (Object.hasOwn(environment, key)) assert.equal(environment[key], "mock", `${key} must not default to a billed Provider`);
  }
  for (const key of ["DEFAULT_ADMIN_EMAIL", "DEFAULT_ADMIN_NAME", "DEFAULT_ADMIN_PASSWORD"]) {
    assert.equal(environment[key], "<set-on-ecs>", `${key} must be an explicit deployment-time bootstrap placeholder`);
  }
}

function parseNginx(source) {
  const tokens = source
    .replace(/#.*/g, "")
    .match(/"(?:\\.|[^"\\])*"|[^\s{};]+|[{};]/g) || [];
  const root = { header: [], directives: [], blocks: [] };
  const stack = [root];
  let statement = [];

  for (const token of tokens) {
    if (token === ";") {
      assert(statement.length, "Nginx directive must have a name");
      stack.at(-1).directives.push({ name: statement[0], args: statement.slice(1) });
      statement = [];
    } else if (token === "{") {
      assert(statement.length, "Nginx block must have a header");
      const block = { header: statement, directives: [], blocks: [] };
      stack.at(-1).blocks.push(block);
      stack.push(block);
      statement = [];
    } else if (token === "}") {
      assert.equal(statement.length, 0, "Nginx block cannot end mid-directive");
      assert(stack.length > 1, "Nginx configuration has an unmatched closing brace");
      stack.pop();
    } else {
      statement.push(token.replace(/^"|"$/g, ""));
    }
  }

  assert.equal(statement.length, 0, "Nginx configuration cannot end mid-directive");
  assert.equal(stack.length, 1, "Nginx configuration has an unclosed block");
  return root;
}

function directiveValues(block, name) {
  return block.directives
    .filter((directive) => directive.name === name)
    .map((directive) => directive.args.join(" "));
}

function requireDirective(block, name, value, message) {
  assert(directiveValues(block, name).includes(value), message);
}

function findBlocks(block, name) {
  return block.blocks.filter((child) => child.header[0] === name);
}

function findLocation(server, modifier, uri) {
  return findBlocks(server, "location").find((location) =>
    location.header.slice(1).join(" ") === `${modifier} ${uri}`.trim()
  );
}

function matchesRegexLocation(location, requestPath) {
  const [, modifier, pattern] = location.header;
  assert.equal(modifier, "~*", "Login rate limit must use a case-insensitive regex location");
  return new RegExp(pattern, "i").test(requestPath);
}

function effectiveDirectives(server, location, name) {
  return [...directiveValues(server, name), ...directiveValues(location, name)];
}

function verifyNginx() {
  const source = readRequired("deploy/nginx/frame.heciai.net.conf");
  const nginx = parseNginx(source);
  const servers = findBlocks(nginx, "server");
  const http = servers.find((server) => directiveValues(server, "listen").includes("80") && directiveValues(server, "server_name").includes("frame.heciai.net"));
  const https = servers.find((server) => directiveValues(server, "listen").includes("443 ssl http2") && directiveValues(server, "server_name").includes("frame.heciai.net"));
  const defaultHttp = servers.find((server) => directiveValues(server, "listen").includes("80 default_server"));
  const defaultHttps = servers.find((server) => directiveValues(server, "listen").includes("443 ssl http2 default_server"));

  assert.equal(servers.length, 4, "Nginx artifact must define named and rejecting default HTTP/HTTPS servers");
  assert(http, "Nginx artifact must define an HTTP server on port 80");
  assert(https, "Nginx artifact must define an HTTPS server on port 443 with SSL");
  assert(defaultHttp, "Nginx must reject unknown HTTP hosts in an explicit default server");
  assert(defaultHttps, "Nginx must reject unknown HTTPS hosts before proxying");
  assert.deepEqual(directiveValues(defaultHttp, "server_name"), ["_"]);
  requireDirective(defaultHttp, "return", "444", "Unknown HTTP hosts must be dropped");
  assert.deepEqual(directiveValues(defaultHttps, "server_name"), ["_"]);
  requireDirective(defaultHttps, "ssl_reject_handshake", "on", "Unknown HTTPS hosts must reject the TLS handshake");

  const challenge = findLocation(http, "^~", "/.well-known/acme-challenge/");
  const redirect = findLocation(http, "", "/");
  assert(challenge, "HTTP server must reserve the ACME challenge location");
  requireDirective(challenge, "root", "/var/www/certbot", "ACME challenge must use the dedicated Certbot webroot");
  requireDirective(challenge, "try_files", "$uri =404", "ACME challenge must serve only existing challenge files");
  assert.equal(directiveValues(challenge, "return").length, 0, "ACME challenge must not redirect");
  assert.equal(directiveValues(challenge, "proxy_pass").length, 0, "ACME challenge must not proxy to the app");
  assert(redirect, "HTTP server must define the catch-all redirect location");
  requireDirective(redirect, "return", "301 https://frame.heciai.net$request_uri", "HTTP requests outside ACME must redirect only to the approved hostname");

  requireDirective(https, "ssl_certificate", "/etc/letsencrypt/live/frame.heciai.net/fullchain.pem", "HTTPS server must use the Certbot full chain");
  requireDirective(https, "ssl_certificate_key", "/etc/letsencrypt/live/frame.heciai.net/privkey.pem", "HTTPS server must use the Certbot private key");
  requireDirective(https, "include", "/etc/nginx/snippets/frame-shared-tls.conf", "HTTPS server must include the reviewed shared TLS policy");
  assert.equal(directiveValues(https, "ssl_dhparam").length, 0, "HTTPS server must not depend on a generated DH parameter file");
  requireDirective(https, "access_log", "/var/log/nginx/frame.heciai.net.access.log", "HTTPS server must use a dedicated access log");
  requireDirective(https, "error_log", "/var/log/nginx/frame.heciai.net.error.log warn", "HTTPS server must use a dedicated error log");
  requireDirective(https, "client_max_body_size", "90m", "HTTPS server must allow 90 MiB request bodies");
  requireDirective(https, "proxy_connect_timeout", "10s", "HTTPS server must bound upstream connection time");
  requireDirective(https, "proxy_send_timeout", "360s", "HTTPS server must allow long upstream sends");
  requireDirective(https, "proxy_read_timeout", "360s", "HTTPS server must allow long provider responses");
  requireDirective(https, "proxy_hide_header", "Strict-Transport-Security", "Nginx must own the single HSTS response header");
  requireDirective(https, "add_header", "Strict-Transport-Security max-age=31536000; includeSubDomains always", "HTTPS server must set HSTS");

  const app = findLocation(https, "", "/");
  const login = findLocation(https, "~*", "^/api/auth/login/?$");
  assert(app, "HTTPS server must proxy the application location");
  assert(login, "HTTPS server must isolate canonical, trailing-slash, and case-variant logins for rate limiting");
  assert.equal(findLocation(https, "=", "/api/auth/login"), undefined, "Login rate limit must not use the bypassable exact-match location");
  assert.deepEqual(
    ["/api/auth/login", "/api/auth/login/", "/api/auth/Login", "/api/Auth/LOGIN/"].map((requestPath) => matchesRegexLocation(login, requestPath)),
    [true, true, true, true],
    "Login rate-limit regex must cover Express case and optional-trailing-slash variants"
  );
  assert.equal(matchesRegexLocation(login, "/api/auth/login/extra"), false, "Login rate-limit regex must not capture additional paths");
  for (const location of [app, login]) {
    assert(effectiveDirectives(https, location, "proxy_pass").includes("http://127.0.0.1:3000"), "HTTPS app locations must proxy only to loopback port 3000");
    assert(effectiveDirectives(https, location, "proxy_set_header").includes("Host $host"), "HTTPS app locations must forward Host");
    assert(effectiveDirectives(https, location, "proxy_set_header").includes("X-Real-IP $remote_addr"), "HTTPS app locations must forward the client IP");
    assert(effectiveDirectives(https, location, "proxy_set_header").includes("X-Forwarded-For $proxy_add_x_forwarded_for"), "HTTPS app locations must forward the proxy chain");
    assert(effectiveDirectives(https, location, "proxy_set_header").includes("X-Forwarded-Proto $scheme"), "HTTPS app locations must forward the original protocol");
  }
  requireDirective(login, "limit_req", "zone=frame_login burst=5 nodelay", "Login must use the dedicated rate-limit zone");
  requireDirective(nginx, "limit_req_zone", "$binary_remote_addr zone=frame_login:10m rate=10r/m", "Rate-limit zone must be defined at Nginx HTTP scope");
  assert.equal(servers.flatMap((server) => directiveValues(server, "limit_req_zone")).length, 0, "Rate-limit zone must not be declared inside a server block");
  assert(!/(?:password|api[_-]?key|access[_-]?key|secret)/i.test(source), "Nginx artifact must not contain secrets");
  assert(!/(?:\b10\.|\b172\.(?:1[6-9]|2\d|3[01])\.|\b192\.168\.)/.test(source), "Nginx artifact must not contain RFC1918 addresses");
  assert(!/proxy_pass\s+https?:\/\/(?!127\.0\.0\.1:3000\b)/.test(source), "Nginx artifact must not proxy to a non-loopback upstream");
  assert.doesNotMatch(source, /options-ssl-nginx|ssl-dhparams\.pem/, "Final FRAME Nginx must not depend on Certbot-generated helper files");

  const sharedTlsSource = readRequired("deploy/nginx/shared-tls.conf");
  const sharedTls = parseNginx(sharedTlsSource);
  requireDirective(sharedTls, "ssl_protocols", "TLSv1.2 TLSv1.3", "Shared TLS policy must permit only TLS 1.2 and 1.3");
  requireDirective(sharedTls, "ssl_session_timeout", "1d", "Shared TLS policy must bound session lifetime");
  requireDirective(sharedTls, "ssl_session_cache", "shared:FRAME_SHARED_TLS:10m", "Shared TLS policy must use one reviewed shared cache");
  requireDirective(sharedTls, "ssl_session_tickets", "off", "Shared TLS policy must disable session tickets");
  assert.equal(findBlocks(sharedTls, "server").length, 0, "Shared TLS policy must remain a reusable directive snippet");
  assert.doesNotMatch(sharedTlsSource, /ssl_dhparam|options-ssl-nginx|ssl-dhparams\.pem/, "Shared TLS policy must be self-contained without generated helpers");

  const defaultRejectSource = readRequired("deploy/nginx/shared-ingress-default-reject.conf");
  const defaultRejectServers = findBlocks(parseNginx(defaultRejectSource), "server");
  const bootstrapDefaultHttp = defaultRejectServers.find((server) => directiveValues(server, "listen").includes("80 default_server"));
  const bootstrapDefaultHttps = defaultRejectServers.find((server) => directiveValues(server, "listen").includes("443 ssl http2 default_server"));
  assert.equal(defaultRejectServers.length, 2, "Bootstrap default-reject artifact must contain only HTTP and HTTPS reject servers");
  assert(bootstrapDefaultHttp, "Bootstrap default-reject artifact must own the HTTP default server");
  assert(bootstrapDefaultHttps, "Bootstrap default-reject artifact must own the HTTPS default server");
  requireDirective(bootstrapDefaultHttp, "return", "444", "Bootstrap unknown HTTP hosts must be dropped");
  requireDirective(bootstrapDefaultHttps, "ssl_reject_handshake", "on", "Bootstrap unknown HTTPS hosts must reject the TLS handshake");
  assert.doesNotMatch(defaultRejectSource, /proxy_pass|(?:gitlab|frame)\.heciai\.net/, "Bootstrap default reject must not route a named host or upstream");
}

function splitAggregateCommands(source) {
  return source.split(/\s*&&\s*/).map((command) => command.trim()).filter(Boolean);
}

function npmScriptReferences(command) {
  return [...command.matchAll(/\bnpm(?:\.cmd)?\s+run\s+([A-Za-z0-9:_-]+)/g)].map((match) => match[1]);
}

function verifyScriptGraph(scripts, entryName) {
  const visited = new Set();
  const visiting = [];

  function visit(name) {
    if (visiting.includes(name)) {
      throw new assert.AssertionError({ message: `npm script graph cycle: ${[...visiting, name].join(" -> ")}` });
    }
    if (visited.has(name)) return;
    const command = scripts[name];
    assert.equal(typeof command, "string", `Referenced npm script ${name} must exist`);
    assert(!/(?:smoke|provider)-[^&\s]*live|verifyPromptAgentLive|smokeProviderLive|smokePrecisionProviderLive/i.test(command), `${name} must not run a live provider smoke test`);
    assert(!/(?:better-sqlite3|migrateSqlite|verifyPostgresStorage|verify:postgres\b)/i.test(command), `${name} must not introduce the legacy SQLite migration verifier`);

    visiting.push(name);
    for (const reference of npmScriptReferences(command)) visit(reference);
    visiting.pop();
    visited.add(name);
  }

  visit(entryName);
}

function verifyProductionAggregate() {
  const packageJson = JSON.parse(readRequired("package.json"));
  const scripts = packageJson.scripts || {};
  const workspaceCommands = [
    "npm run verify:workspace-policy",
    "npm run verify:workspace-roots",
    "npm run verify:workspace-reads",
    "npm run verify:workspace-writes",
    "npm run verify:workspace-secondary",
    "npm run verify:workspace-ui",
    "npm run verify:workspace-migration",
    "npm run verify:workspace-http"
  ];
  const expectedCommands = [
    "npm run verify",
    "npm run verify:workspace-isolation",
    "node server/scripts/verifyObjectKeys.js",
    "node server/scripts/verifyObjectStorage.js",
    "node server/scripts/verifyStoredImageUpload.js",
    "node server/scripts/verifyPrivateObjectHttp.js",
    "node server/scripts/verifyGeneratedObjectPersistence.js",
    "node server/scripts/verifyPrivateImageConsumers.js",
    "node server/scripts/verifyImageStorageMigration.js",
    "node server/scripts/verifyPostgresSessions.js",
    "node server/scripts/verifyProductionSecurity.js",
    "node server/scripts/verifyProductionArtifacts.js",
    "node server/scripts/verifyOperationsArtifacts.js",
    "npm run verify:cohost-ingress"
  ];

  assert.equal(scripts["verify:workspace-http"], "node server/scripts/verifyWorkspaceIsolationHttp.js");
  assert.equal(typeof scripts["verify:workspace-isolation"], "string", "package.json must define verify:workspace-isolation");
  assert.deepEqual(splitAggregateCommands(scripts["verify:workspace-isolation"]), workspaceCommands);
  assert(splitAggregateCommands(scripts.verify).includes("npm run verify:workspace-isolation"), "verify must include the workspace isolation aggregate");
  assert.equal(typeof scripts["verify:production"], "string", "package.json must define verify:production");
  assert.deepEqual(
    splitAggregateCommands(scripts["verify:production"]),
    expectedCommands,
    "verify:production must run every non-billed production verification in the approved order"
  );
  verifyScriptGraph(scripts, "verify:production");
  const indirectLiveMutation = { ...scripts, "verify:providers": "npm run verify:prompt-agent-live" };
  assert.throws(
    () => verifyScriptGraph(indirectLiveMutation, "verify:production"),
    /live provider smoke test/,
    "Production script graph must reject an indirect live-provider command"
  );
  const indirectLegacyMutation = { ...scripts, "verify:providers": "npm run verify:postgres" };
  assert.throws(
    () => verifyScriptGraph(indirectLegacyMutation, "verify:production"),
    /legacy SQLite migration verifier/,
    "Production script graph must reject an indirect verify:postgres command"
  );
  const indirectDependencyMutation = { ...scripts, "verify:providers": "node -e better-sqlite3" };
  assert.throws(
    () => verifyScriptGraph(indirectDependencyMutation, "verify:production"),
    /legacy SQLite migration verifier/,
    "Production script graph must reject an indirect better-sqlite3 command"
  );
  const cycleMutation = { ...scripts, "verify:providers": "npm run verify" };
  assert.throws(
    () => verifyScriptGraph(cycleMutation, "verify:production"),
    /npm script graph cycle/,
    "Production script graph must reject cycles"
  );
  assert.equal(Object.hasOwn(packageJson.dependencies || {}, "better-sqlite3"), false, "Production dependencies must remain PostgreSQL-only");
}

function verifyWorkspaceStaticDependencies() {
  const html = readRequired("index.html");
  const server = readRequired("server/index.js");
  const dependencies = ["singleOutputState.js", "workspaceResultReadStore.js"];

  for (const file of dependencies) {
    assert(html.includes(`<script src="${file}"></script>`), `${file} must remain loaded by index.html`);
    assert(server.includes(`"/${file}"`), `${file} must be served by the explicit frontend route`);
  }
}

function parseChecklistTable(source) {
  const rows = source.split(/\r?\n/)
    .filter((line) => /^\|\s*[A-Z]{2}-\d{2}\s*\|/.test(line))
    .map((line) => line.slice(1, -1).split("|").map((cell) => cell.trim()));
  return rows.map(([id, criterion, status, releaseSha, tester, timestamp, evidence]) => ({
    id,
    criterion,
    status,
    releaseSha,
    tester,
    timestamp,
    evidence
  }));
}

function checklistMetadata(source, label, allowedValues) {
  const match = source.match(new RegExp("^- " + label + ": `([^`]+)`$", "m"));
  assert(match, `Checklist must record ${label}`);
  assert(allowedValues.includes(match[1]), `Checklist ${label} must be one of ${allowedValues.join(", ")}`);
  return match[1];
}

function updateChecklistRow(source, id, updates) {
  return source.split(/\r?\n/).map((line) => {
    if (!line.startsWith(`| ${id} |`)) return line;
    const cells = line.slice(1, -1).split("|").map((cell) => cell.trim());
    const indexes = { status: 2, releaseSha: 3, tester: 4, timestamp: 5, evidence: 6 };
    for (const [field, value] of Object.entries(updates)) cells[indexes[field]] = value;
    return `| ${cells.join(" | ")} |`;
  }).join("\n");
}

function verifyAcceptanceChecklistSource(source) {
  assert.match(source, /This record does not claim that staging, public rollout, or pilot acceptance is complete\./, "Checklist must disclaim deployment completion");
  assert.match(source, /\| ID \| Acceptance criterion \| Status \| Release SHA \| Tester \| Timestamp \(UTC\) \| Evidence \/ prerequisite \|/, "Checklist must define the executable evidence columns");
  assert.match(source, /frame_image_migration_38520_1785576972576.*cleanup completed/i, "Checklist must disclose the cleaned-up image-migration loopback database");
  assert.match(source, /frame_image_http_<process-id>_<timestamp>.*finally cleanup completed/i, "Checklist must disclose the image-HTTP loopback database cleanup");

  const authority = checklistMetadata(source, "Acceptance authority", ["NOT GRANTED", "GRANTED"]);
  const candidateReleaseSha = checklistMetadata(source, "Candidate release SHA", ["UNASSIGNED", ...[...source.matchAll(/\b[0-9a-f]{40}\b/g)].map((match) => match[0])]);
  const closureStatus = checklistMetadata(source, "Closure status", ["OPEN", "CLOSED"]);

  const requiredCriteria = new Map([
    ["FG-01", /container label.*\/api\/health.*immutable Git SHA/i],
    ["FG-02", /valid HTTPS.*HTTP redirects/i],
    ["FG-03", /3000.*5432.*unreachable publicly/i],
    ["FG-04", /storageType=oss.*bucket=heci-002.*immutable `frame\/` ObjectKey/i],
    ["FG-05", /authenticated application URLs.*signed URLs expire within 300 seconds/i],
    ["FG-06", /PostgreSQL.*session.*restart.*password-reset invalidation/i],
    ["FG-07", /database backup.*OSS.*isolated restore/i],
    ["FG-08", /Docker.*Nginx log rotation.*disk alerts.*certificate checks.*backup-failure notification/i],
    ["FG-09", /background-removal.*Python.*product-standardization/i],
    ["FG-10", /administrator.*designer.*reviewer.*pilot/i],
    ["WS-01", /A cannot.*list.*read.*B.*tasks.*history.*assets.*references.*jobs.*versions.*private images/i],
    ["WS-02", /B cannot.*list.*read.*A.*workspace data/i],
    ["WS-03", /A\/B cross-owner writes.*retries.*deletes.*guessed IDs.*no side effects/i],
    ["WS-04", /admin reads A\/B.*legacy-unowned.*foreign business writes.*READ_ONLY_ADMIN_ACCESS/i],
    ["WS-05", /ownership migration counts.*checkpoint.*exact candidate SHA/i],
    ["WS-06", /simultaneous A\/B generation.*distinct task\/job\/slot\/version ObjectKeys.*no cross-overwrite/i],
    ["TA-01", /source upload.*private OSS/i],
    ["TA-02", /suite.*distinct job\/slot\/version keys/i],
    ["TA-03", /generated result.*history.*prompt analysis.*fidelity image/i],
    ["TA-04", /unauthorized private image.*401/i],
    ["TA-05", /expired signed URL.*fails/i],
    ["PL-01", /2.*3 day pilot.*administrator.*first/i],
    ["PL-02", /designer.*uploads sources.*multi-slot suite.*revises one result.*reopens history/i],
    ["PL-03", /reviewer.*completes review/i],
    ["PL-04", /docker stats.*disk.*Nginx 5xx.*resource peaks/i],
    ["PL-05", /duplicate billing\/job incidents.*blocking defects/i],
    ["PL-06", /remaining accounts.*no data-loss\/security blocker.*backup\/restore evidence/i],
    ["MW-01", /two local drafts.*A→B→A.*field.*Blob crossover/i],
    ["MW-02", /queued task.*browser close.*another device/i],
    ["MW-03", /eighteen queued slots.*global concurrency 12.*per-task concurrency 6.*queued overflow.*fair progress/i],
    ["MW-04", /clientSubmissionId.*one task.*one billed generation job/i],
    ["MW-05", /generated bytes.*OSS.*no ECS image-cache directory/i]
  ]);
  const rows = parseChecklistTable(source);
  assert.equal(rows.length, requiredCriteria.size, "Checklist must contain each required final, technical, and pilot gate exactly once");
  assert.equal(new Set(rows.map(({ id }) => id)).size, rows.length, "Checklist IDs must be unique");
  const fg01 = rows.find((row) => row.id === "FG-01");
  const workspaceRows = rows.filter((row) => row.id.startsWith("WS-"));
  assert.equal(workspaceRows.length, 6, "Checklist must define WS-01 through WS-06 exactly once");

  for (const row of rows) {
    const criterionPattern = requiredCriteria.get(row.id);
    assert(criterionPattern, `Unexpected checklist item ${row.id}`);
    assert.match(row.criterion, criterionPattern, `${row.id} must describe its complete acceptance criterion`);
    assert(["NOT RUN", "PASS", "FAIL", "BLOCKED"].includes(row.status), `${row.id} must use the status enum`);
    for (const field of ["releaseSha", "tester", "timestamp", "evidence"]) {
      assert(row[field], `${row.id} must record ${field}`);
    }

    if (row.status === "PASS") {
      assert.match(row.releaseSha, /^[0-9a-f]{40}$/, `${row.id} PASS must identify a full release SHA`);
      assert(!/^(?:UNASSIGNED|NOT RUN|N\/A|TBD|TODO)$/i.test(row.tester), `${row.id} PASS must identify the tester`);
      assert.match(row.timestamp, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, `${row.id} PASS must use an ISO UTC timestamp`);
      assert(!/(?:placeholder|example|not run|not collected|tbd|todo|fake|simulated)/i.test(row.evidence), `${row.id} PASS must cite real evidence`);
    }
  }

  for (const row of workspaceRows) {
    assert.equal(row.releaseSha, fg01.releaseSha, `${row.id} must use the same candidate SHA as FG-01`);
  }

  if (authority === "NOT GRANTED") {
    assert.equal(candidateReleaseSha, "UNASSIGNED", "Unauthorized acceptance must not claim a candidate release SHA");
    for (const row of rows) {
      assert.equal(row.status, "NOT RUN", `${row.id} must remain NOT RUN while acceptance authority is NOT GRANTED`);
      assert.equal(row.releaseSha, "UNASSIGNED", `${row.id} must not claim a release SHA before a candidate is selected`);
    }
    for (const row of workspaceRows) {
      assert.equal(row.tester, "UNASSIGNED", `${row.id} tester must remain UNASSIGNED before authorization`);
      assert.equal(row.timestamp, "NOT RUN", `${row.id} timestamp must remain NOT RUN before authorization`);
      assert.equal(row.evidence, "UNASSIGNED", `${row.id} evidence must remain UNASSIGNED before authorization`);
    }
  } else {
    assert.match(candidateReleaseSha, /^[0-9a-f]{40}$/, "Authorized acceptance must identify one full candidate release SHA");
    for (const row of rows) {
      assert.equal(row.releaseSha, candidateReleaseSha, `${row.id} must use the authorized candidate release SHA`);
    }
  }

  if (closureStatus === "CLOSED") {
    assert.equal(authority, "GRANTED", "Acceptance cannot close without granted authority");
    assert(rows.every((row) => row.status === "PASS"), "Acceptance can close only when all rows PASS");
  }
}

function verifyAcceptanceChecklist() {
  const source = readRequired("docs/operations/frame-acceptance-checklist.md");
  verifyAcceptanceChecklistSource(source);

  const testSha = "1234567890abcdef1234567890abcdef12345678";
  let inProgress = source
    .replace("Acceptance authority: `NOT GRANTED`", "Acceptance authority: `GRANTED`")
    .replace("Candidate release SHA: `UNASSIGNED`", `Candidate release SHA: \`${testSha}\``)
    .replace(/\| NOT RUN \| UNASSIGNED \|/g, `| NOT RUN | ${testSha} |`);
  inProgress = updateChecklistRow(inProgress, "FG-01", {
    status: "FAIL",
    tester: "acceptance-runner",
    timestamp: "2026-08-01T08:00:00Z",
    evidence: "evidence/fg-01.txt"
  });
  assert.doesNotThrow(
    () => verifyAcceptanceChecklistSource(inProgress),
    "Authorized acceptance must allow an evidence-backed intermediate FAIL"
  );
  assert.throws(
    () => verifyAcceptanceChecklistSource(inProgress.replace("Closure status: `OPEN`", "Closure status: `CLOSED`")),
    /only when all rows PASS/,
    "Acceptance must not close with an intermediate failure"
  );
  assert.throws(
    () => verifyAcceptanceChecklistSource(updateChecklistRow(inProgress, "FG-02", { releaseSha: "abcdef1234567890abcdef1234567890abcdef12" })),
    /authorized candidate release SHA/,
    "Authorized acceptance must use one immutable release SHA"
  );
}

function main() {
  verifyDockerfile();
  verifyDockerignore();
  verifyCompose();
  verifyProductionEnvironment();
  verifyNginx();
  verifyProductionAggregate();
  verifyWorkspaceStaticDependencies();
  verifyAcceptanceChecklist();
  console.log(JSON.stringify({ ok: true, checks: 63, contracts: 2 }, null, 2));
}

main();
