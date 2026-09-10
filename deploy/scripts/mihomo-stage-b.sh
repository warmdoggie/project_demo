#!/usr/bin/env bash
set -Eeuo pipefail

PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 077

OPERATIONS_ROOT=/usr/local/lib/frame-operations/releases
AUTHORIZATION_ENVELOPE=/usr/local/lib/frame-operations/authorizations/mihomo-stage-b
STAGE_A_EVIDENCE=/srv/frame/releases/mihomo-routing/stage-a/latest.json
EVIDENCE_DIRECTORY=/srv/frame/releases/mihomo-routing/stage-b
RESOLVED_DROPIN_DIRECTORY=/etc/systemd/resolved.conf.d
RESOLVED_DROPIN_PATH=$RESOLVED_DROPIN_DIRECTORY/frame-mihomo.conf
RESOLVED_BASELINE_DIRECTORY=$EVIDENCE_DIRECTORY/resolved-baseline
CONFIG_PATH=/etc/mihomo/config.yaml
STAGED_CONFIG=/etc/mihomo/config.stage-b.yaml
ROLLBACK_PATH=/usr/local/libexec/frame-mihomo-rollback
SYSTEMD_DIRECTORY=/etc/systemd/system
SNAPSHOT=""
SNAPSHOT_SHA=""
ROUTE4_BASELINE=""
ROUTE6_BASELINE=""
RULE_BASELINE=""
CURRENT_STAGE=entry

write_failure_evidence() {
  local temporary
  case "$CURRENT_STAGE" in
    entry|snapshot|stage-a-evidence|baseline|resolved-baseline|install-artifacts|config|resolved-install|watchdog|apply|mihomo-dns-listener|resolved-activate|resolved-verify|tun|listeners|dns-apimart-fake|dns-direct-real|loopback-apimart-tls|host-apimart-tls|host-download-tls|host-qwen-tls|container-apimart-tls|health|disarm|evidence) ;;
    *) CURRENT_STAGE=unknown ;;
  esac
  install -d -o root -g root -m 0700 "$EVIDENCE_DIRECTORY" 2>/dev/null || return 1
  temporary="$(mktemp "$EVIDENCE_DIRECTORY/.stage-b-failure.XXXXXX")" || return 1
  printf '{"status":"failed","failureStage":"%s"}\n' "$CURRENT_STAGE" > "$temporary"
  chown root:root "$temporary" && chmod 0600 "$temporary" && mv -T -- "$temporary" "$EVIDENCE_DIRECTORY/last-failure.json"
}

fail() { write_failure_evidence >/dev/null 2>&1 || true; printf 'MIHOMO_STAGE_B_FAILED\n' >&2; exit 1; }

require_root_regular() {
  [[ -f "$1" && ! -L "$1" && "$(stat -c '%u:%g:%a' "$1")" == "0:0:$2" ]]
}

atomic_install() {
  local source="$1" target="$2" mode="$3" temporary
  [[ ! -L "$target" ]] || return 1
  install -d -o root -g root -m 0755 "$(dirname -- "$target")" || return 1
  temporary="$(mktemp "$(dirname -- "$target")/.mihomo-stage-b.XXXXXX")" || return 1
  install -o root -g root -m "$mode" "$source" "$temporary" &&
    cmp -s -- "$source" "$temporary" && mv -T -- "$temporary" "$target" || {
      rm -f -- "$temporary"
      return 1
    }
}

hash_command() {
  local output
  output="$("$@" 2>/dev/null)" || return 1
  printf '%s\n' "$output" | sha256sum | awk '{print $1}'
}

validate_snapshot() {
  local manifest_digest required
  [[ "$SNAPSHOT_SHA" =~ ^[a-f0-9]{40}$ ]] || return 1
  SNAPSHOT="$OPERATIONS_ROOT/$SNAPSHOT_SHA"
  require_root_regular "$AUTHORIZATION_ENVELOPE/snapshot-sha" 444 || return 1
  require_root_regular "$AUTHORIZATION_ENVELOPE/manifest.sha256" 444 || return 1
  grep -Fqx "$SNAPSHOT_SHA" "$AUTHORIZATION_ENVELOPE/snapshot-sha" || return 1
  require_root_regular "$SNAPSHOT/manifest.sha256" 444 || return 1
  manifest_digest="$(sha256sum "$SNAPSHOT/manifest.sha256" | awk '{print $1}')" || return 1
  grep -Fqx "$manifest_digest  $SNAPSHOT_SHA/manifest.sha256" "$AUTHORIZATION_ENVELOPE/manifest.sha256" || return 1
  (cd "$SNAPSHOT" && sha256sum --check --strict manifest.sha256 >/dev/null) || return 1
  for required in deploy/mihomo/config.stage-a.yaml deploy/mihomo/config.stage-b.yaml deploy/scripts/mihomo-stage-b.sh deploy/scripts/frame-mihomo-rollback.sh deploy/systemd/frame-mihomo-rollback.service deploy/systemd/frame-mihomo-rollback.timer deploy/systemd/resolved-frame-mihomo.conf; do
    [[ -f "$SNAPSHOT/$required" && ! -L "$SNAPSHOT/$required" ]] || return 1
  done
}

validate_stage_a_evidence() {
  require_root_regular "$STAGE_A_EVIDENCE" 600 && grep -Fq '"status":"accepted"' "$STAGE_A_EVIDENCE" &&
    require_root_regular /var/lib/mihomo/providers/subscription.yaml 600 &&
    cmp -s -- "$SNAPSHOT/deploy/mihomo/config.stage-a.yaml" "$CONFIG_PATH"
}

validate_stage_b_config() {
  /usr/local/sbin/mihomo -t -d /var/lib/mihomo -f "$STAGED_CONFIG" >/dev/null 2>&1 || return 1
  grep -Fqx '  - DOMAIN-SUFFIX,apimart.ai,APIMart Stable' "$STAGED_CONFIG" || return 1
  grep -Fqx '  - DOMAIN-SUFFIX,getapib.org,APIMart Stable' "$STAGED_CONFIG" || return 1
  [[ "$(grep -Ec 'APIMart Stable$' "$STAGED_CONFIG")" == 4 ]] || return 1
  ! grep -Eq '^[[:space:]]*(external-controller|secret):' "$STAGED_CONFIG" &&
    awk '
      /^[^[:space:]#][^:]*:[[:space:]]*$/ { in_dns = ($0 ~ /^dns:[[:space:]]*$/) }
      in_dns && /^  listen:[[:space:]]+127[.]0[.]0[.]1:1053$/ { count += 1 }
      END { exit count == 1 ? 0 : 1 }
    ' "$STAGED_CONFIG" &&
    [[ "$(grep -Ec '^[[:space:]]*listen:' "$STAGED_CONFIG")" == 1 ]]
}

verify_health() {
  local frame_states gitlab_state
  frame_states="$(docker inspect --format '{{.Name}} {{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' frame-app frame-postgres 2>/dev/null)" || return 1
  [[ "$frame_states" == $'/frame-app healthy\n/frame-postgres healthy' ]] || return 1
  gitlab_state="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' gitlab 2>/dev/null)" || return 1
  [[ "$gitlab_state" == healthy ]] || return 1
  systemctl is-active --quiet nginx && nginx -t >/dev/null 2>&1
}

capture_baseline() {
  [[ "$(systemctl show --property=ActiveState --value mihomo.service)" == inactive ]] || return 1
  [[ -z "$(ip -o link show type tun 2>/dev/null || true)" ]] || return 1
  ROUTE4_BASELINE="$(hash_command ip -4 route show table all)" || return 1
  ROUTE6_BASELINE="$(hash_command ip -6 route show table all)" || return 1
  RULE_BASELINE="$(hash_command ip rule show)" || return 1
  verify_health
}

capture_resolved_baseline() {
  local digest_temporary
  install -d -o root -g root -m 0700 "$RESOLVED_BASELINE_DIRECTORY" || return 1
  if [[ -e "$RESOLVED_DROPIN_PATH" || -L "$RESOLVED_DROPIN_PATH" ]]; then
    require_root_regular "$RESOLVED_DROPIN_PATH" 644 || return 1
    atomic_install "$RESOLVED_DROPIN_PATH" "$RESOLVED_BASELINE_DIRECTORY/original.conf" 0600 || return 1
    printf 'present\n' > "$RESOLVED_BASELINE_DIRECTORY/state" || return 1
  else
    printf 'absent\n' > "$RESOLVED_BASELINE_DIRECTORY/state" || return 1
  fi
  chown root:root "$RESOLVED_BASELINE_DIRECTORY/state" || return 1
  chmod 0600 "$RESOLVED_BASELINE_DIRECTORY/state" || return 1
  [[ -L /etc/resolv.conf ]] || return 1
  digest_temporary="$(mktemp "$RESOLVED_BASELINE_DIRECTORY/.resolv-link.sha256.XXXXXX")" || return 1
  readlink -f /etc/resolv.conf | sha256sum | awk '{print $1}' > "$digest_temporary" || {
    rm -f -- "$digest_temporary"
    return 1
  }
  chown root:root "$digest_temporary" || {
    rm -f -- "$digest_temporary"
    return 1
  }
  chmod 0600 "$digest_temporary" || {
    rm -f -- "$digest_temporary"
    return 1
  }
  mv -f -- "$digest_temporary" "$RESOLVED_BASELINE_DIRECTORY/resolv-link.sha256" || {
    rm -f -- "$digest_temporary"
    return 1
  }
}

install_stage_b_artifacts() {
  atomic_install "$SNAPSHOT/deploy/mihomo/config.stage-b.yaml" "$STAGED_CONFIG" 0644 &&
    atomic_install "$SNAPSHOT/deploy/scripts/frame-mihomo-rollback.sh" "$ROLLBACK_PATH" 0755 &&
    atomic_install "$SNAPSHOT/deploy/systemd/frame-mihomo-rollback.service" "$SYSTEMD_DIRECTORY/frame-mihomo-rollback.service" 0644 &&
    atomic_install "$SNAPSHOT/deploy/systemd/frame-mihomo-rollback.timer" "$SYSTEMD_DIRECTORY/frame-mihomo-rollback.timer" 0644 &&
    systemctl daemon-reload
}

install_resolved_handoff() {
  install -d -o root -g root -m 0755 "$RESOLVED_DROPIN_DIRECTORY" || return 1
  atomic_install "$SNAPSHOT/deploy/systemd/resolved-frame-mihomo.conf" "$RESOLVED_DROPIN_PATH" 0644
}

arm_watchdog() {
  systemctl stop -- frame-mihomo-rollback.timer >/dev/null 2>&1 || true
  systemctl reset-failed frame-mihomo-rollback.service >/dev/null 2>&1 || true
  systemctl start frame-mihomo-rollback.timer
  systemctl is-active --quiet frame-mihomo-rollback.timer
}

apply_stage_b() {
  atomic_install "$STAGED_CONFIG" "$CONFIG_PATH" 0644 &&
    systemctl enable --now mihomo.service &&
    systemctl enable --now frame-mihomo-refresh.timer
}

verify_mihomo_dns_listener() {
  local protocol
  for protocol in -lunp -ltnp; do
    ss -H "$protocol" | awk '
      {
        endpoint = 0
        port = 0
        for (field = 1; field <= NF; field += 1) {
          if ($field == "127.0.0.1:1053") endpoint = 1
          if ($field ~ /:1053$/) port = 1
        }
        if (port) {
          relevant += 1
          owners = gsub(/\("/, "&", $0)
          if (endpoint && owners == 1 && /users:\(\("mihomo",/) approved += 1
        }
      }
      END { exit relevant == 1 && approved == 1 ? 0 : 1 }
    ' || return 1
  done
}

activate_resolved_handoff() {
  systemctl restart systemd-resolved.service &&
    systemctl is-active --quiet systemd-resolved.service &&
    resolvectl flush-caches
}

verify_resolved_handoff() {
  local address
  address="$(getent ahostsv4 api.apimart.ai 2>/dev/null | awk 'NR == 1 { print $1 }')" || return 1
  [[ "$address" == 198.18.* ]]
}

verify_mihomo_listeners() {
  local listeners line local_endpoint
  listeners="$(ss -lntup 2>/dev/null)" || return 1
  valid_tun_endpoint() {
    local endpoint="$1" port
    [[ "$endpoint" =~ ^(0[.]0[.]0[.]0|198[.]18[.]0[.]1):([0-9]+)$ ]] || return 1
    port="${BASH_REMATCH[2]}"
    ((port >= 32768 && port <= 65535))
  }
  while IFS= read -r line; do
    [[ "$line" == *mihomo* ]] || continue
    if [[ "$line" =~ ^(tcp[[:space:]]+)?LISTEN ]]; then
      local_endpoint="$(awk '{print ($1 == "tcp" ? $5 : $4)}' <<< "$line")"
      if [[ "$local_endpoint" != "127.0.0.1:7890" &&
        "$local_endpoint" != "127.0.0.1:1053" ]]; then
        valid_tun_endpoint "$local_endpoint" || return 1
      fi
    elif [[ "$line" =~ ^(udp[[:space:]]+)?UNCONN ]]; then
      local_endpoint="$(awk '{print ($1 == "udp" ? $5 : $4)}' <<< "$line")"
      [[ "$local_endpoint" == "127.0.0.1:7890" || "$local_endpoint" == "127.0.0.1:1053" ]] || return 1
    fi
  done <<< "$listeners"
}

verify_stage_b() {
  local listeners resolved_address
  CURRENT_STAGE=tun
  systemctl is-active --quiet mihomo.service || return 1
  [[ -n "$(ip -o link show type tun 2>/dev/null)" ]] || return 1
  CURRENT_STAGE=listeners
  verify_mihomo_listeners || return 1
  CURRENT_STAGE=dns-apimart-fake
  resolved_address="$(getent ahostsv4 api.apimart.ai 2>/dev/null | awk 'NR == 1 { print $1 }')" || return 1
  [[ "$resolved_address" == 198.18.* ]] || return 1
  CURRENT_STAGE=dns-direct-real
  resolved_address="$(getent ahostsv4 dashscope.aliyuncs.com 2>/dev/null | awk 'NR == 1 { print $1 }')" || return 1
  [[ "$resolved_address" =~ ^[0-9]+([.][0-9]+){3}$ && "$resolved_address" != 198.18.* && "$resolved_address" != 198.19.* ]] || return 1
  CURRENT_STAGE=loopback-apimart-tls
  timeout 30 openssl s_client -proxy 127.0.0.1:7890 -connect api.apimart.ai:443 -servername api.apimart.ai -verify_return_error </dev/null 2>/dev/null | grep -Fq 'Verification: OK' || return 1
  CURRENT_STAGE=host-apimart-tls
  timeout 30 openssl s_client -4 -connect api.apimart.ai:443 -servername api.apimart.ai -verify_return_error </dev/null 2>/dev/null | grep -Fq 'Verification: OK' || return 1
  CURRENT_STAGE=host-download-tls
  resolved_address="$(getent ahostsv4 getapib.org 2>/dev/null | awk 'NR == 1 { print $1 }')" || return 1
  [[ "$resolved_address" =~ ^[0-9]+([.][0-9]+){3}$ && "$resolved_address" != 198.18.* && "$resolved_address" != 198.19.* ]] || return 1
  timeout 30 openssl s_client -4 -connect getapib.org:443 -servername getapib.org -verify_return_error </dev/null 2>/dev/null | grep -Fq 'Verification: OK' || return 1
  CURRENT_STAGE=host-qwen-tls
  timeout 30 openssl s_client -4 -connect dashscope.aliyuncs.com:443 -servername dashscope.aliyuncs.com -verify_return_error </dev/null 2>/dev/null | grep -Fq 'Verification: OK' || return 1
  CURRENT_STAGE=container-apimart-tls
  docker exec frame-app node -e 'const tls=require("tls");const s=tls.connect({host:"api.apimart.ai",port:443,servername:"api.apimart.ai",family:4,rejectUnauthorized:true},()=>{s.end();process.exit(0)});s.setTimeout(30000,()=>s.destroy(new Error("timeout")));s.on("error",()=>process.exit(1));' || return 1
  CURRENT_STAGE=health
  verify_health
}

disarm_watchdog() {
  systemctl stop -- frame-mihomo-rollback.timer &&
    systemctl disable frame-mihomo-rollback.timer >/dev/null 2>&1 || true
  [[ "$(systemctl show --property=ActiveState --value frame-mihomo-rollback.timer)" == inactive ]]
}

write_evidence() {
  local status="$1" temporary
  install -d -o root -g root -m 0700 "$EVIDENCE_DIRECTORY" || return 1
  temporary="$(mktemp "$EVIDENCE_DIRECTORY/.stage-b.XXXXXX")" || return 1
  printf '{"status":"%s","route4Sha256":"%s","route6Sha256":"%s","rulesSha256":"%s"}\n' "$status" "$ROUTE4_BASELINE" "$ROUTE6_BASELINE" "$RULE_BASELINE" > "$temporary"
  chown root:root "$temporary" && chmod 0600 "$temporary" && mv -T -- "$temporary" "$EVIDENCE_DIRECTORY/latest.json"
}

main() {
  [[ "$(id -u)" == 0 && "$#" == 2 && "$1" == --snapshot-sha && "$2" =~ ^[a-f0-9]{40}$ ]] || fail
  SNAPSHOT_SHA="$2"
  CURRENT_STAGE=snapshot
  validate_snapshot || fail
  CURRENT_STAGE=stage-a-evidence
  validate_stage_a_evidence || fail
  CURRENT_STAGE=baseline
  capture_baseline || fail
  CURRENT_STAGE=resolved-baseline
  capture_resolved_baseline || fail
  CURRENT_STAGE=install-artifacts
  install_stage_b_artifacts || fail
  CURRENT_STAGE=config
  validate_stage_b_config || fail
  CURRENT_STAGE=watchdog
  arm_watchdog || fail
  CURRENT_STAGE=apply
  apply_stage_b || fail
  CURRENT_STAGE=mihomo-dns-listener
  verify_mihomo_dns_listener || fail
  CURRENT_STAGE=resolved-install
  install_resolved_handoff || fail
  CURRENT_STAGE=resolved-activate
  activate_resolved_handoff || fail
  CURRENT_STAGE=resolved-verify
  verify_resolved_handoff || fail
  verify_stage_b || fail
  CURRENT_STAGE=disarm
  disarm_watchdog || fail
  CURRENT_STAGE=evidence
  write_evidence accepted || fail
  printf 'MIHOMO_STAGE_B_PASS\n'
}

main "$@"
