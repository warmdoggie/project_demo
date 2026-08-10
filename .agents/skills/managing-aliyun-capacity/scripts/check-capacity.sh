#!/usr/bin/env bash
set -euo pipefail

if [ "$(uname -s)" != "Linux" ]; then
  printf '%s\n' 'check-capacity.sh must run on the target Linux guest.' >&2
  exit 2
fi

printf '%s\n' '== CPU =='
nproc

printf '%s\n' '== Memory =='
awk '/^MemTotal:/ { print $1, $2, $3 }' /proc/meminfo

printf '%s\n' '== Root mount =='
findmnt -no SOURCE,FSTYPE,TARGET /

printf '%s\n' '== Block devices =='
lsblk -o NAME,PATH,TYPE,SIZE,FSTYPE,MOUNTPOINTS,PKNAME

printf '%s\n' '== Root filesystem capacity =='
df -hT /

if command -v pvs >/dev/null 2>&1; then
  printf '%s\n' '== LVM physical volumes =='
  pvs --noheadings -o pv_name,pv_size,pv_free 2>/dev/null || true
fi

if command -v lvs >/dev/null 2>&1; then
  printf '%s\n' '== LVM logical volumes =='
  lvs --noheadings -o lv_path,lv_size 2>/dev/null || true
fi

if command -v systemctl >/dev/null 2>&1; then
  printf '%s\n' '== Failed systemd units =='
  systemctl --failed --no-pager 2>/dev/null || true
fi
