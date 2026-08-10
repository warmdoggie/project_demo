const assert = require("assert/strict");
const fs = require("fs");
const path = require("path");

const projectRoot = path.join(__dirname, "..", "..");

function readRequired(relativePath) {
  const absolutePath = path.join(projectRoot, relativePath);
  assert(fs.existsSync(absolutePath), `${relativePath} must exist`);
  return fs.readFileSync(absolutePath, "utf8");
}

function requireOrdered(source, snippets, message) {
  let previous = -1;
  for (const snippet of snippets) {
    const index = source.indexOf(snippet);
    assert(index > previous, `${message}: missing or out of order: ${snippet}`);
    previous = index;
  }
}

function verifyConfig() {
  const source = readRequired("deploy/mihomo/config.stage-b.yaml");
  for (const line of [
    "mixed-port: 7890",
    "allow-lan: false",
    "bind-address: 127.0.0.1",
    "  enable: true",
    "  stack: mixed",
    "  auto-route: true",
    "  auto-redirect: true",
    "  auto-detect-interface: true",
    "  strict-route: true",
    "  override-destination: true",
    "  enhanced-mode: fake-ip",
    "  fake-ip-range: 198.18.0.1/16",
    "  fake-ip-filter-mode: whitelist",
    "    - +.apimart.ai",
    "  dns-hijack:",
    "    - any:53",
    "    - tcp://any:53",
    "  - DOMAIN-SUFFIX,apimart.ai,APIMart Stable",
    "  - DOMAIN-SUFFIX,getapib.org,APIMart Stable",
    "  - MATCH,DIRECT"
  ]) assert(source.includes(line), `Stage B config must contain ${line}`);
  assert(!/^\s*(?:external-controller|secret):/m.test(source), "Stage B must not expose a controller");
  assert(!/^\s*listen:/m.test(source), "Stage B must not expose a DNS listener");
  assert.match(source, /^dns:\s*\n\s+enable: true$/m, "Stage B must enable internal DNS for fake-IP routing");
  assert.match(source, /^\s+nameserver:\s*\n(?:\s+-\s+\d{1,3}(?:\.\d{1,3}){3}\s*\n){2}/m, "Stage B must use two fixed DNS resolvers");
  assert(!/APIMart Stable[\s\S]*?\n\s+- DIRECT\s*$/m.test(source), "APIMart fallback must fail closed");
  const rules = source.slice(source.indexOf("rules:"));
  requireOrdered(rules, [
    "DOMAIN-SUFFIX,apimart.ai,APIMart Stable",
    "DOMAIN-SUFFIX,getapib.org,APIMart Stable",
    "DOMAIN-SUFFIX,dashscope.aliyuncs.com,DIRECT",
    "DOMAIN-SUFFIX,aliyuncs.com,DIRECT",
    "IP-CIDR,127.0.0.0/8,DIRECT,no-resolve",
    "MATCH,DIRECT"
  ], "Stage B routing policy");
}

function verifyWatchdogUnits() {
  const service = readRequired("deploy/systemd/frame-mihomo-rollback.service");
  const timer = readRequired("deploy/systemd/frame-mihomo-rollback.timer");
  assert.match(service, /^Type=oneshot$/m);
  assert.match(service, /^ExecStart=\/usr\/local\/libexec\/frame-mihomo-rollback$/m);
  assert.match(timer, /^OnActiveSec=5min$/m);
  assert.match(timer, /^Unit=frame-mihomo-rollback.service$/m);
  assert.doesNotMatch(service + timer, /systemctl\s+(?:restart|stop)\s+(?:docker|gitlab|nginx|postgres|frame)/);
}

function verifyScripts() {
  const stageB = readRequired("deploy/scripts/mihomo-stage-b.sh");
  const rollback = readRequired("deploy/scripts/frame-mihomo-rollback.sh");
  requireOrdered(stageB, [
    "validate_stage_a_evidence",
    "capture_baseline",
    "arm_watchdog",
    "apply_stage_b",
    "verify_stage_b",
    "disarm_watchdog",
    "write_evidence accepted"
  ], "Stage B must arm rollback before routing and disarm only after acceptance");
  assert.match(stageB, /systemctl start frame-mihomo-rollback\.timer/);
  assert.match(stageB, /openssl s_client -4[^\n]*api\.apimart\.ai:443/);
  assert.match(stageB, /openssl s_client -proxy 127\.0\.0\.1:7890[^\n]*api\.apimart\.ai:443/);
  assert.match(stageB, /openssl s_client -4[^\n]*getapib\.org:443/);
  assert.match(stageB, /openssl s_client -4[^\n]*dashscope\.aliyuncs\.com:443/);
  assert.match(stageB, /docker exec frame-app node -e[^\n]*api\.apimart\.ai[^\n]*family:4/);
  assert.doesNotMatch(stageB, /APIMART_API_KEY|gpt-image|\/images\/generations|curl[^\n]*api\.apimart\.ai/);
  assert.match(stageB, /last-failure\.json/, "Stage B must preserve a sanitized failure-stage record across rollback");
  for (const stage of [
    "snapshot", "stage-a-evidence", "baseline", "install-artifacts", "config",
    "watchdog", "apply", "tun", "listeners", "dns-apimart-fake", "dns-direct-real", "loopback-apimart-tls", "host-apimart-tls", "host-download-tls",
    "host-qwen-tls", "container-apimart-tls", "health", "disarm", "evidence"
  ]) assert(stageB.includes(`CURRENT_STAGE=${stage}`), `Stage B must identify the sanitized ${stage} boundary`);
  assert.doesNotMatch(stageB, /failureStage[^\n]*(?:\$\(|`|journalctl|ss |ip |docker |openssl )/, "Failure evidence must contain only a fixed stage label");
  assert.match(rollback, /systemctl stop mihomo\.service/);
  assert.match(rollback, /config\.stage-a\.yaml/);
  assert.doesNotMatch(rollback, /nft\s+flush|iptables\s+-F|systemctl\s+(?:restart|stop)\s+(?:docker|gitlab|nginx|postgres|frame)/);
}

function verifyOperationsDispatch() {
  const operations = readRequired("deploy/scripts/frame-operations.sh");
  for (const asset of [
    "deploy/mihomo/config.stage-b.yaml",
    "deploy/scripts/mihomo-stage-b.sh",
    "deploy/scripts/frame-mihomo-rollback.sh",
    "deploy/systemd/frame-mihomo-rollback.service",
    "deploy/systemd/frame-mihomo-rollback.timer"
  ]) assert(operations.includes(`\"${asset}\"`), `Operations snapshot must include ${asset}`);
  assert.match(operations, /mihomo-stage-b\)/);
  assert.match(operations, /mihomo-stage-b\.sh/);
}

function verifyPackageScript() {
  const packageJson = JSON.parse(readRequired("package.json"));
  assert.equal(packageJson.scripts["verify:mihomo-stage-b-artifacts"], "node server/scripts/verifyMihomoStageBArtifacts.js");
  const chain = packageJson.scripts.verify.split(" && ");
  const stageA = chain.indexOf("npm run verify:mihomo-stage-a-artifacts");
  assert.equal(chain[stageA + 1], "npm run verify:mihomo-stage-b-artifacts");
}

function main() {
  verifyConfig();
  verifyWatchdogUnits();
  verifyScripts();
  verifyOperationsDispatch();
  verifyPackageScript();
  console.log(JSON.stringify({ ok: true, checks: 5 }, null, 2));
}

main();
