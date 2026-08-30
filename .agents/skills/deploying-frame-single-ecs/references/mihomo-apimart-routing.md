# Mihomo Routing for APIMart

## Fixed artifact

Use only the official Mihomo release artifact below. `latest`, mirrors without independent provenance, containers, and mutable package channels are not substitutes.

| Item | Pinned value |
| --- | --- |
| Version | `v1.19.29` |
| Official asset | `mihomo-linux-amd64-compatible-v1.19.29.gz` |
| Exact bytes | `17881563` |
| SHA-256 | `5612e698e96c8b8ad15abc4c0a4f098eba9234354b4f248cb97f2528e215b094` |

Verify the byte count and SHA-256 on the trusted workstation and again on the ECS before installation. A failed or unavailable verification is a stop condition.

## Independent authorization gates

Stage A and Stage B are separate operations with separate approvals:

- **Stage A installation** approval names the target and authorizes installing the pinned binary, root-owned unit, protected provider configuration, and local-only non-billed connectivity checks. It does not authorize TUN, automatic routing, or starting Mihomo at boot.
- **Stage B TUN routing** approval names the target and explicitly accepts the host network impact. It is required before enabling TUN, automatic routes, or the routing unit. Stage A approval does not imply Stage B approval.
- **Stage B configuration update** approval names the target, immutable operations snapshot SHA, `mihomo-stage-b-update` action, and accepted brief Mihomo/TUN/DNS restart. It applies only when a manifest-validated historical Stage B config is already active; it does not authorize first-time TUN enablement. The same operation also requires the timer/service gate to name `frame-mihomo-rollback.timer` and its temporary transaction-scoped `enable` then `disable` lifecycle.
- A **paid provider request** separately names APIMart, the exact smoke request, the cost-bearing action, and the cost owner. Neither Stage A nor Stage B authorizes a billed request.

Absent the applicable gate, stop after read-only evidence. Do not infer approval from the earlier failed smoke, urgency, or successful non-billed TLS.

## Repository-owned execution boundary

Complete the repository Stage A implementation plan and its verification before requesting installation. Root execution must use an immutable, manifest-validated operations snapshot and the exact launcher verb `frame-operations mihomo-stage-a`; never run `deploy/scripts/mihomo-stage-a.sh` from a mutable checkout. The launcher binds the execution to the current snapshot SHA and its manifest authorization, clears the inherited environment except for a fixed system `PATH`, and preserves the terminal descriptors required for hidden subscription input.

The only optional Stage A launcher argument is `--asset <path>`, where the installer independently requires a root-owned regular file below the fixed Mihomo staging root. Do not pass the subscription URL, provider credentials, an alternate snapshot SHA, or any environment override through the command line.

## Subscription and credential boundary

The subscription URL and all provider node credentials are secrets. Enter the subscription URL only through hidden input in the protected ECS session during Stage A. Store the URL or generated provider configuration only in a real `root:root 0600` file; keep provider caches in a real `root:root 0700` directory.

Never place a subscription URL, node URI, controller secret, APIMart key, Qwen key, or rendered provider entry in chat, the repository, shell history, process arguments, logs, evidence, or command output. Evidence records only generic presence/count markers, file ownership/mode, pinned artifact identity, rule selection class, and pass/fail categories. Do not print or copy environment values.

Mihomo must expose no public mixed, SOCKS, HTTP, DNS, TUN-control, or external-controller listener. Any local diagnostic listener binds only to `127.0.0.1` and is disabled after Stage A.

The subscription provider continuously probes the non-billed `https://api.apimart.ai/v1` route every 300 seconds with a 5000 millisecond timeout, `lazy: false`, and expected status `200-499`. The cadence deliberately retains the established probe budget across every subscription node. The `APIMart Stable` fallback uses the same probe contract, sets Mihomo's minimum forced-refresh threshold for repeated live failures, and ends with `REJECT` both when every provider node is unhealthy and when the provider is empty. A generic Internet-connectivity endpoint is not acceptable evidence of APIMart reachability.

## APIMart-only, fail-closed policy

Rules are ordered and narrow. The reviewed configuration must preserve this security shape (provider and node identifiers remain in the protected file):

```yaml
proxy-groups:
  - name: APIMart Stable
    type: fallback
    use:
      - protected-subscription-provider
    proxies:
      - REJECT

rules:
  - DOMAIN,api.apimart.ai,APIMart Stable
  - DOMAIN-SUFFIX,apimart.ai,APIMart Stable
  - DOMAIN-SUFFIX,dashscope.aliyuncs.com,DIRECT
  - DOMAIN-SUFFIX,aliyuncs.com,DIRECT
  - IP-CIDR,10.0.0.0/8,DIRECT,no-resolve
  - IP-CIDR,172.16.0.0/12,DIRECT,no-resolve
  - IP-CIDR,192.168.0.0/16,DIRECT,no-resolve
  - IP-CIDR,127.0.0.0/8,DIRECT,no-resolve
  - IP-CIDR6,::1/128,DIRECT,no-resolve
  - IP-CIDR6,fc00::/7,DIRECT,no-resolve
  - MATCH,DIRECT
```

The APIMart domain rules precede every resolved-IP `DIRECT` rule. Every IP/CIDR `DIRECT` rule also carries `no-resolve`, so a resolved APIMart address cannot bypass its domain rule. Alibaba Cloud OSS and DashScope/Qwen domain rules remain `DIRECT`. An APIMart download hostname may join the APIMart group only after failed-request evidence identifies the exact hostname and the application download safety review accepts it. The terminal `MATCH,DIRECT` prevents global proxying.

The APIMart group may use only subscription nodes that pass the non-billed Stage A probe. Its terminal fallback is rejection, not `DIRECT`: when every eligible node fails, APIMart traffic must fail closed. Do not add `APIMART_PROXY_URL`; explicit application proxying changes the existing generated-image download safety boundary.

Qwen Prompt Agent traffic to DashScope always stays direct. Route evidence must show APIMart selecting the APIMart group while DashScope/Qwen, OSS, GitLab, Docker, SSH, and ordinary controls select `DIRECT`.

## Stage A: install without route takeover

1. Confirm the Stage A gate, target, and immutable operations snapshot; record only the snapshot SHA, pinned version, asset name, bytes, and digest.
2. Verify the artifact twice, install root-owned files, and keep the unit disabled and stopped.
3. Enter and validate the secret subscription without displaying it. Require the exact expected key/provider counts and safe ownership/modes.
4. Validate Mihomo configuration syntax without TUN or automatic routing.
5. Use a loopback-only diagnostic proxy to prove at least one eligible node can complete APIMart DNS/TLS without an APIMart key or image request.
6. Stop the diagnostic listener and confirm the baseline route, listener, FRAME, GitLab, Docker, OSS, and Qwen checks are unchanged.

Any uncertainty stops Stage A. Preserve sanitized evidence; do not change Docker daemon settings, restart Docker or GitLab, edit the production environment, or open a security-group port.

## Stage B: gated TUN routing

1. Confirm the separate Stage B gate and capture sanitized pre-change route, rule, listener, and service baselines.
2. Arm the systemd rollback watchdog before enabling Mihomo. The watchdog remains armed until every acceptance check passes and an operator explicitly disarms it.
3. Enable the reviewed TUN/rule configuration without restarting Docker, GitLab, PostgreSQL, FRAME, or Nginx.
4. Prove host and `frame-app` non-billed APIMart TLS, APIMart-group selection, Qwen direct routing, OSS direct routing, exact FRAME SHA/health, GitLab health, ingress, timers, backup freshness, and listener ownership.
5. Disarm the watchdog only after all checks pass. Then request the independent paid-smoke gate if a billed APIMart request is still needed.

## Watchdog rollback

The watchdog stops Mihomo when its deadline expires or any Stage B acceptance check fails. After stop, verify that Mihomo-owned TUN devices, policy rules, routes, and firewall entries are gone and rerun the full pre-change baseline.

Remove only objects proven to have been created by this Mihomo start. Never restore an entire nftables snapshot over current Docker rules, restart unrelated services, or guess ownership. If cleanup ownership or the restored baseline cannot be proven, leave the watchdog result in place, report a sanitized failure category, and request manual review.

## Updating an active Stage B configuration

After the separately approved exact snapshot is installed as the current root operations snapshot, consume the Stage B configuration-update gate and run only `sudo /usr/local/sbin/frame-operations mihomo-stage-b-update`. The updater accepts no operator-supplied SHA or path. It requires the live config to byte-match a manifest-validated historical Stage B snapshot, validates the current candidate and its dedicated authorization envelope, pauses subscription refresh under the shared mutation lock, and validates the candidate before publication.

The updater saves the previous config and snapshot identity under the root-only Stage B update evidence directory, arms the existing persistent Stage B rollback watchdog, atomically installs the candidate, and restarts only `mihomo.service`. It then proves the active candidate, TUN, exact loopback listener set, host and `frame-app` non-billed APIMart TLS, real-address Qwen TLS, FRAME/PostgreSQL health, GitLab health, and Nginx health. If publication, restart, or acceptance fails, it restores the saved config, restarts Mihomo, applies the same full acceptance contract to the prior manifest-bound Stage B runtime, restores the refresh timer state, and emits fixed sanitized recovery fields. The watchdog is disarmed only after acceptance; if the updater is killed or the host restarts, it remains enabled and invokes the established safe Stage A rollback, and it also remains armed when synchronous old-Stage-B recovery cannot be proven. Never hand-copy `config.stage-b.yaml` into `/etc/mihomo`, and never use this command to repair an unrecognized or manually edited active config.

## Paid-smoke gate

Non-billed DNS, TCP, TLS, rule-selection, and health checks do not authorize model inference. After Stage B is stable, one paid APIMart smoke may run only with explicit paid-provider approval naming the request and cost owner. Run exactly the approved attempt; do not retry automatically. Record only its generic result, exact running SHA, route class, and evidence location—never the prompt, generated URL, object key, credential, subscription data, or public ECS IP.
