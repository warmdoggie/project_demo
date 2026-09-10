const assert = require("assert/strict");
const childProcess = require("child_process");
const fs = require("fs");
const path = require("path");

const projectRoot = path.join(__dirname, "..", "..");
const read = (relativePath) => fs.readFileSync(path.join(projectRoot, relativePath), "utf8");
const source = read("deploy/scripts/mihomo-fixed-socks5.sh");
const launcher = read("deploy/scripts/frame-operations.sh");
const packageJson = JSON.parse(read("package.json"));
const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "/usr/bin/bash";

const syntax = childProcess.spawnSync(bash, ["-n", path.join(projectRoot, "deploy/scripts/mihomo-fixed-socks5.sh")], { encoding: "utf8" });
assert.equal(syntax.status, 0, syntax.stderr);
assert.match(source, /printf 'SOCKS5 server: ' > \/dev\/tty/);
assert.match(source, /printf 'SOCKS5 password: ' > \/dev\/tty/);
assert.match(source, /type: socks5/);
assert.match(source, /udp: false/);
assert.match(source, /valid_server\(\)/);
assert.match(source, /mihomo_binary_real=.*realpath -e/);
const domainProbe = childProcess.spawnSync(
  bash,
  ["-c", `source "${path.join(projectRoot, "deploy/scripts/mihomo-fixed-socks5.sh")}"; valid_server hr.sunipip.com; rc=$?; trap - EXIT; exit $rc`],
  { encoding: "utf8" },
);
assert.equal(domainProbe.status, 0, "valid_server must accept a normal dotted hostname");
assert.match(source, /mv -T -- "\$PROVIDER_TEMP" "\$PROVIDER_CACHE"/);
assert.match(source, /mv -T -- "\$PROVIDER_BACKUP" "\$PROVIDER_CACHE"/);
assert.match(source, /timeout 30 openssl s_client -proxy 127\.0\.0\.1:7890/);
assert.doesNotMatch(source, /APIMART_API_KEY|curl .*api\.apimart\.ai|echo .*PASSWORD|logger .*PASSWORD/);
assert.match(launcher, /"deploy\/scripts\/mihomo-fixed-socks5\.sh"/);
assert.match(launcher, /mihomo-fixed-socks5\)/);
assert.match(launcher, /mihomo-fixed-socks5 accepts no arguments/);
assert.equal(packageJson.scripts["verify:mihomo-fixed-socks5"], "node server/scripts/verifyMihomoFixedSocks5.js");
console.log(JSON.stringify({ ok: true, checks: 8 }, null, 2));
