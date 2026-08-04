const assert = require("assert/strict");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..", "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

const compose = read("deploy/gitlab/compose.override.yml");
const ports = compose.match(/^    ports: !override\s*\r?\n((?:      - .*\r?\n?)*)/m);
assert(ports, "GitLab ports must use a Compose !override list");
const publishedPorts = [...ports[1].matchAll(/^      - ["']?([^"'\r\n]+)["']?\s*$/gm)]
  .map((match) => match[1]);
assert.deepEqual(publishedPorts, ["127.0.0.1:8181:80"]);
const loggingDriver = compose.match(/^      driver:\s*(\S+)\s*$/m);
assert(loggingDriver, "GitLab logging driver must be declared");
assert.equal(loggingDriver[1], "json-file");
assert.match(compose, /max-size:\s*["']?100m/);
assert.match(compose, /max-file:\s*["']?5/);

const proxy = read("deploy/gitlab/gitlab-proxy.rb");
assert.match(proxy, /nginx\['listen_port'\]\s*=\s*80/);
assert.match(proxy, /nginx\['listen_https'\]\s*=\s*false/);
assert.match(proxy, /letsencrypt\['enable'\]\s*=\s*false/);
assert.doesNotMatch(proxy, /external_url/);

for (const file of [
  "deploy/nginx/gitlab.heciai.net.bootstrap.conf",
  "deploy/nginx/gitlab.heciai.net.conf"
]) {
  const nginx = read(file);
  assert.match(nginx, /server_name gitlab\.heciai\.net;/);
  const proxyPasses = [...nginx.matchAll(/^\s*proxy_pass\s+([^;]+);/gm)]
    .map((match) => match[1]);
  assert.deepEqual(proxyPasses, ["http://127.0.0.1:8181"]);
}

const frameBootstrap = read("deploy/nginx/frame.heciai.net.bootstrap.conf");
assert.match(frameBootstrap, /server_name frame\.heciai\.net;/);
assert.match(frameBootstrap, /\/\.well-known\/acme-challenge\//);
assert.doesNotMatch(frameBootstrap, /listen 443|proxy_pass/);

console.log(JSON.stringify({ ok: true }, null, 2));
