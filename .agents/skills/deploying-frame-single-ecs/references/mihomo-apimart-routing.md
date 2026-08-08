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
- A **paid provider request** separately names APIMart, the exact smoke request, the cost-bearing action, and the cost owner. Neither Stage A nor Stage B authorizes a billed request.

Absent the applicable gate, stop after read-only evidence. Do not infer approval from the earlier failed smoke, urgency, or successful non-billed TLS.

## Subscription and credential boundary

The subscription URL and all provider node credentials are secrets. Enter the subscription URL only through hidden input in the protected ECS session during Stage A. Store the URL or generated provider configuration only in a real `root:root 0600` file; keep provider caches in a real `root:root 0700` directory.

Never place a subscription URL, node URI, controller secret, APIMart key, Qwen key, or rendered provider entry in chat, the repository, shell history, process arguments, logs, evidence, or command output. Evidence records only generic presence/count markers, file ownership/mode, pinned artifact identity, rule selection class, and pass/fail categories. Do not print or copy environment values.

Mihomo must expose no public mixed, SOCKS, HTTP, DNS, TUN-control, or external-controller listener. Any local diagnostic listener binds only to `127.0.0.1` and is disabled after Stage A.

## APIMart-only, fail-closed policy

Rules are ordered and narrow:

1. Private, loopback, link-local, SSH, GitLab, Docker, PostgreSQL, certificate, and host-management traffic remains `DIRECT`.
2. Alibaba Cloud OSS endpoints and DashScope/Qwen endpoints remain `DIRECT`.
3. `api.apimart.ai` and `DOMAIN-SUFFIX,apimart.ai` select the APIMart proxy group.
4. An APIMart download hostname may join that group only after failed-request evidence identifies the exact hostname and the application download safety review accepts it.
5. The terminal rule is `MATCH,DIRECT`; global proxying is forbidden.

The APIMart group may use only subscription nodes that pass the non-billed Stage A probe. Its terminal fallback is rejection, not `DIRECT`: when every eligible node fails, APIMart traffic must fail closed. Do not add `APIMART_PROXY_URL`; explicit application proxying changes the existing generated-image download safety boundary.

Qwen Prompt Agent traffic to DashScope always stays direct. Route evidence must show APIMart selecting the APIMart group while DashScope/Qwen, OSS, GitLab, Docker, SSH, and ordinary controls select `DIRECT`.

## Stage A: install without route takeover

1. Confirm the Stage A gate and target; record only the pinned version, asset name, bytes, and digest.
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

## Paid-smoke gate

Non-billed DNS, TCP, TLS, rule-selection, and health checks do not authorize model inference. After Stage B is stable, one paid APIMart smoke may run only with explicit paid-provider approval naming the request and cost owner. Run exactly the approved attempt; do not retry automatically. Record only its generic result, exact running SHA, route class, and evidence location—never the prompt, generated URL, object key, credential, subscription data, or public ECS IP.
