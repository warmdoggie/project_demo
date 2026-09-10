#!/usr/bin/env bash
set -Eeuo pipefail

PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 077

AUTHORIZATION_ENVELOPE=/usr/local/lib/frame-operations/authorizations/mihomo-stage-b
OPERATIONS_ROOT=/usr/local/lib/frame-operations/releases
CONFIG_PATH=/etc/mihomo/config.yaml
EVIDENCE_DIRECTORY=/srv/frame/releases/mihomo-routing/stage-b
RESOLVED_DROPIN_DIRECTORY=/etc/systemd/resolved.conf.d
RESOLVED_DROPIN_PATH=$RESOLVED_DROPIN_DIRECTORY/frame-mihomo.conf
RESOLVED_BASELINE_DIRECTORY=$EVIDENCE_DIRECTORY/resolved-baseline

fail() { printf 'MIHOMO_STAGE_B_ROLLBACK_FAILED\n' >&2; exit 1; }

require_root_regular() {
  [[ -f "$1" && ! -L "$1" && "$(stat -c '%u:%g:%a' "$1")" == "0:0:$2" ]]
}

atomic_install() {
  local source="$1" target="$2" mode="$3" temporary
  [[ ! -L "$target" ]] || return 1
  temporary="$(mktemp "$(dirname -- "$target")/.mihomo-rollback.XXXXXX")" || return 1
  install -o root -g root -m "$mode" "$source" "$temporary" &&
    cmp -s -- "$source" "$temporary" && mv -T -- "$temporary" "$target" || {
      rm -f -- "$temporary"
      return 1
    }
}

verify_resolv_link_digest() {
  local expected_digest actual_digest
  require_root_regular "$RESOLVED_BASELINE_DIRECTORY/resolv-link.sha256" 600 || return 1
  [[ -L /etc/resolv.conf ]] || return 1
  IFS= read -r expected_digest < "$RESOLVED_BASELINE_DIRECTORY/resolv-link.sha256" || return 1
  actual_digest="$(readlink -f /etc/resolv.conf | sha256sum | awk '{print $1}')" || return 1
  [[ "$actual_digest" == "$expected_digest" ]]
}

preflight_resolved_baseline() {
  local state original
  state="$RESOLVED_BASELINE_DIRECTORY/state"
  original="$RESOLVED_BASELINE_DIRECTORY/original.conf"
  require_root_regular "$state" 600 || return 1
  case "$(<"$state")" in
    present)
      require_root_regular "$original" 600 || return 1
      ;;
    absent)
      ;;
    *) return 1 ;;
  esac
  [[ ! -L "$RESOLVED_DROPIN_PATH" ]] || return 1
  verify_resolv_link_digest
}

restore_resolved_baseline() {
  local state original
  preflight_resolved_baseline || return 1
  state="$RESOLVED_BASELINE_DIRECTORY/state"
  original="$RESOLVED_BASELINE_DIRECTORY/original.conf"
  case "$(<"$state")" in
    present) atomic_install "$original" "$RESOLVED_DROPIN_PATH" 0644 || return 1 ;;
    absent) rm -f -- "$RESOLVED_DROPIN_PATH" || return 1 ;;
    *) return 1 ;;
  esac
  systemctl restart systemd-resolved.service &&
    systemctl is-active --quiet systemd-resolved.service &&
    resolvectl flush-caches || return 1
  verify_resolv_link_digest
}

resolve_snapshot() {
  local sha manifest_digest snapshot
  require_root_regular "$AUTHORIZATION_ENVELOPE/snapshot-sha" 444 || return 1
  require_root_regular "$AUTHORIZATION_ENVELOPE/manifest.sha256" 444 || return 1
  IFS= read -r sha < "$AUTHORIZATION_ENVELOPE/snapshot-sha" || return 1
  [[ "$sha" =~ ^[a-f0-9]{40}$ ]] || return 1
  snapshot="$OPERATIONS_ROOT/$sha"
  [[ -d "$snapshot" && ! -L "$snapshot" ]] || return 1
  require_root_regular "$snapshot/manifest.sha256" 444 || return 1
  manifest_digest="$(sha256sum "$snapshot/manifest.sha256" | awk '{print $1}')" || return 1
  grep -Fqx "$manifest_digest  $sha/manifest.sha256" "$AUTHORIZATION_ENVELOPE/manifest.sha256" || return 1
  (cd "$snapshot" && sha256sum --check --strict manifest.sha256 >/dev/null) || return 1
  require_root_regular "$snapshot/deploy/mihomo/config.stage-a.yaml" 644 || return 1
  printf '%s\n' "$snapshot"
}

verify_health() {
  local frame_states gitlab_state
  frame_states="$(docker inspect --format '{{.Name}} {{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' frame-app frame-postgres 2>/dev/null)" || return 1
  [[ "$frame_states" == $'/frame-app healthy\n/frame-postgres healthy' ]] || return 1
  gitlab_state="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}missing{{end}}' gitlab 2>/dev/null)" || return 1
  [[ "$gitlab_state" == healthy ]] || return 1
  systemctl is-active --quiet nginx && nginx -t >/dev/null 2>&1
}

write_evidence() {
  local temporary
  install -d -o root -g root -m 0700 "$EVIDENCE_DIRECTORY"
  temporary="$(mktemp "$EVIDENCE_DIRECTORY/.rollback.XXXXXX")"
  printf '{"status":"rolled_back"}\n' > "$temporary"
  chown root:root "$temporary" && chmod 0600 "$temporary" && mv -T -- "$temporary" "$EVIDENCE_DIRECTORY/latest.json"
}

main() {
  [[ "$(id -u)" == 0 ]] || fail
  local snapshot tun_links
  snapshot="$(resolve_snapshot)" || fail
  preflight_resolved_baseline || fail
  systemctl stop frame-mihomo-refresh.timer || fail
  systemctl disable frame-mihomo-refresh.timer >/dev/null 2>&1 || fail
  systemctl stop mihomo.service || fail
  restore_resolved_baseline || fail
  systemctl disable mihomo.service >/dev/null 2>&1 || fail
  for _ in {1..20}; do
    tun_links="$(ip -o link show type tun 2>/dev/null || true)"
    [[ -z "$tun_links" ]] && break
    sleep 1
  done
  [[ -z "${tun_links:-}" ]] || fail
  atomic_install "$snapshot/deploy/mihomo/config.stage-a.yaml" "$CONFIG_PATH" 0644 || fail
  /usr/local/sbin/mihomo -t -d /var/lib/mihomo -f "$CONFIG_PATH" >/dev/null 2>&1 || fail
  [[ -z "$(ip -o link show type tun 2>/dev/null || true)" ]] || fail
  verify_health || fail
  write_evidence || fail
  printf 'MIHOMO_STAGE_B_ROLLED_BACK\n'
}

main "$@"
