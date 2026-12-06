#!/bin/bash
# Tests openbot-fork-switch against a fake OpenBot: a fake HOME, fake AppImages, and stub
# systemctl, openbot-daemon, sqlite3, pgrep, pkill and installer. It touches nothing real.
# Usage: scripts/hosting/openbot-fork-switch-test.sh
set -uo pipefail

SWITCH=$(cd "$(dirname "$0")" && pwd)/openbot-fork-switch
ROOT=$(mktemp -d)
trap 'rm -rf "$ROOT"' EXIT
passed=0
failed=0

check() { # description, then a command that must succeed
  local what=$1
  shift
  if "$@"; then passed=$((passed + 1)); else
    failed=$((failed + 1))
    echo "FAIL: $what" >&2
  fi
}

make_stubs() {
  local bin=$1
  mkdir -p "$bin"
  cat >"$bin/systemctl" <<'EOF'
#!/bin/bash
[ "$1" = --user ] && shift
S=$FAKE/svc
bin_of() { cat "$HOME/.config/openbot-user-daemon/binary"; }
field() { sed -n "s/^$1=//p" "$(bin_of)"; }
case "$1" in
  start)
    [ "$(field MODE)" = nostart ] && { echo 0 >"$S/active"; exit 1; }
    echo 1 >"$S/active"; echo $((RANDOM + 100)) >"$S/pid"; echo 0 >"$S/restarts"
    field VERSION >"$S/version"; field MODE >"$S/mode"
    field VERSION >"$FAKE_DATA/schema"   # the new version upgrades the data
    ;;
  stop) echo 0 >"$S/active" ;;
  restart) "$0" stop; "$0" start ;;
  is-active) [ "$(cat "$S/active" 2>/dev/null)" = 1 ] ;;
  show)
    what=$3
    mode=$(cat "$S/mode" 2>/dev/null)
    if [ "$what" = MainPID ]; then
      [ "$mode" = crash ] && echo $(($(cat "$S/pid") + 1)) >"$S/pid"
      cat "$S/pid"
    else
      [ "$mode" = crash ] && echo $(($(cat "$S/restarts") + 1)) >"$S/restarts"
      cat "$S/restarts"
    fi
    ;;
  *) ;;
esac
EOF
  cat >"$bin/openbot-daemon" <<'EOF'
#!/bin/bash
S=$FAKE/svc
[ "$(cat "$S/active" 2>/dev/null)" = 1 ] || exit 1
mode=$(cat "$S/mode")
[ "$mode" = noanswer ] && exit 1
echo "version=$(cat "$S/version")"
if [ "$mode" = offline ]; then echo server=connecting; else echo server=online; fi
EOF
  printf '#!/bin/bash\ncat "$FAKE/busy" 2>/dev/null || echo 0\n' >"$bin/sqlite3"
  printf '#!/bin/bash\n[ -e "$FAKE/stuck" ]\n' >"$bin/pgrep"
  printf '#!/bin/bash\nexit 0\n' >"$bin/pkill"
  printf '#!/bin/bash\necho "$*" >>"$FAKE/notifications"\n' >"$bin/omarchy"
  cat >"$bin/installer" <<'EOF'
#!/bin/bash
mkdir -p "$HOME/.config/openbot-user-daemon" "$HOME/.local/libexec"
readlink -f "$2" >"$HOME/.config/openbot-user-daemon/binary"
echo "launcher for $(sed -n 's/^VERSION=//p' "$2")" >"$HOME/.local/libexec/openbot-user-daemon"
EOF
  chmod +x "$bin"/*
}

fake_appimage() { # path version mode
  printf '#!/bin/sh\nVERSION=%s\nMODE=%s\n' "$2" "$3" >"$1"
  chmod +x "$1"
}

# A fresh fake host that runs 0.84.0 from a single AppImage, as before the A/B change.
setup() {
  T=$ROOT/$1
  export HOME=$T/home FAKE=$T/fake
  export FAKE_DATA=$HOME/.config/OpenBot
  mkdir -p "$HOME/Applications" "$FAKE/svc" "$FAKE_DATA" "$HOME/.local/libexec" "$HOME/.config/openbot-user-daemon"
  make_stubs "$T/bin"
  export PATH="$T/bin:/usr/bin:/bin"
  export OPENBOT_FORK_INSTALLER=$T/bin/installer
  export OPENBOT_FORK_IDLE_INTERVAL=0.1 OPENBOT_FORK_IDLE_MAX=1 OPENBOT_FORK_HEALTH_START=2
  export OPENBOT_FORK_HEALTH_STABLE=1 OPENBOT_FORK_POLL=0.2 OPENBOT_FORK_STOP_WAIT=1
  fake_appimage "$HOME/Applications/OpenBot-kovaforge.AppImage" 0.84.0 good
  echo "$HOME/Applications/OpenBot-kovaforge.AppImage" >"$HOME/.config/openbot-user-daemon/binary"
  echo "launcher for 0.84.0" >"$HOME/.local/libexec/openbot-user-daemon"
  echo "user data" >"$FAKE_DATA/messages"
  systemctl --user start openbot.service
  STATE=$HOME/.local/state/openbot-fork-update
  NEW=$T/OpenBot-0.85.0-x86_64.AppImage
}

running() { [ "$(cat "$FAKE/svc/active")" = 1 ] && [ "$(cat "$FAKE/svc/version")" = "$1" ]; }
binary_is() { [ "$(cat "$HOME/.config/openbot-user-daemon/binary")" = "$HOME/Applications/OpenBot-kovaforge-$1.AppImage" ]; }
link_is() { [ "$(readlink "$HOME/Applications/OpenBot-kovaforge.AppImage")" = "$HOME/Applications/OpenBot-kovaforge-$1.AppImage" ]; }
schema_is() { [ "$(cat "$FAKE_DATA/schema")" = "$1" ]; }
exists() { [ -e "$1" ]; }
absent() { [ ! -e "$1" ]; }
eq() { [ "$1" = "$2" ]; }

echo "1. Good build: switches to slot B and keeps slot A and the data copy"
setup good
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 rev1 >/dev/null
check "running old version while staged" running 0.84.0
check "migrated to slot A" link_is A
"$SWITCH" switch >/dev/null
rc=$?
check "switch exit 0" eq "$rc" 0
check "runs 0.85.0" running 0.85.0
check "binary file points to B" binary_is B
check "link points to B" link_is B
check "current is B" eq "$(cat "$STATE/current")" B
check "deployed stamp" eq "$(cat "$STATE/deployed")" rev1
check "slot A kept" exists "$HOME/Applications/OpenBot-kovaforge-A.AppImage"
check "data copy kept" exists "$STATE/data-prev/messages"
check "no open switch" absent "$STATE/trial"
check "state folder private" eq "$(stat -c %a "$STATE")" 700
check "no notification on success" absent "$FAKE/notifications"

echo "2. Second update goes into slot A"
fake_appimage "$NEW" 0.86.0 good
"$SWITCH" stage "$NEW" 0.86.0 rev2 >/dev/null
"$SWITCH" switch >/dev/null
check "runs 0.86.0 from A" running 0.86.0
check "current is A" eq "$(cat "$STATE/current")" A

echo "3. Build that crash-loops: rolls back the app, the data and the launcher"
setup crash
fake_appimage "$NEW" 0.85.0 crash
"$SWITCH" stage "$NEW" 0.85.0 rev1 >/dev/null
echo "new message" >>"$FAKE_DATA/messages"
"$SWITCH" switch >/dev/null 2>&1
rc=$?
check "switch exit 1" eq "$rc" 1
check "runs 0.84.0 again" running 0.84.0
check "binary file back on A" binary_is A
check "link back on A" link_is A
check "current still A" eq "$(cat "$STATE/current")" A
check "data schema back to 0.84.0" schema_is 0.84.0
check "messages written before the switch kept" grep -q "new message" "$FAKE_DATA/messages"
check "failed data kept" compgen -G "$STATE/data-failed-*" >/dev/null
check "launcher restored" grep -q 0.84.0 "$HOME/.local/libexec/openbot-user-daemon"
check "staged build dropped" absent "$STATE/staged"
check "no open switch" absent "$STATE/trial"
check "no deployed stamp" absent "$STATE/deployed"
check "rollback notified" grep -q "rolled back" "$FAKE/notifications"

echo "4. Build that never answers: rolls back"
setup noanswer
fake_appimage "$NEW" 0.85.0 noanswer
"$SWITCH" stage "$NEW" 0.85.0 rev1 >/dev/null
"$SWITCH" switch >/dev/null 2>&1
check "switch exit 1" eq "$?" 1
check "runs 0.84.0 again" running 0.84.0

echo "5. Build that will not start: rolls back"
setup nostart
fake_appimage "$NEW" 0.85.0 nostart
"$SWITCH" stage "$NEW" 0.85.0 rev1 >/dev/null
"$SWITCH" switch >/dev/null 2>&1
check "switch exit 1" eq "$?" 1
check "runs 0.84.0 again" running 0.84.0

echo "6. Build that loses the connection the old one had: rolls back"
setup offline
fake_appimage "$NEW" 0.85.0 offline
"$SWITCH" stage "$NEW" 0.85.0 rev1 >/dev/null
"$SWITCH" switch >/dev/null 2>&1
check "switch exit 1" eq "$?" 1
check "runs 0.84.0 again" running 0.84.0

echo "7. Agents busy: waits, then defers without touching OpenBot"
setup busy
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 rev1 >/dev/null
echo 2 >"$FAKE/busy"
pid=$(cat "$FAKE/svc/pid")
"$SWITCH" switch >/dev/null
check "switch exit 3" eq "$?" 3
check "still 0.84.0, same process" eq "$(cat "$FAKE/svc/pid"):$(cat "$FAKE/svc/version")" "$pid:0.84.0"
check "build stays staged" exists "$STATE/staged"
check "wait notified" grep -q "waits" "$FAKE/notifications"
echo 0 >"$FAKE/busy"
"$SWITCH" switch >/dev/null
check "switches once agents stop" running 0.85.0

echo "8. Unreadable database counts as busy"
setup unreadable
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 rev1 >/dev/null
printf '#!/bin/bash\nexit 1\n' >"$T/bin/sqlite3"
"$SWITCH" switch >/dev/null
check "switch exit 3" eq "$?" 3
check "still 0.84.0" running 0.84.0

echo "9. --now skips the wait"
setup now
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 rev1 >/dev/null
echo 1 >"$FAKE/busy"
"$SWITCH" switch --now >/dev/null
check "runs 0.85.0" running 0.85.0

echo "10. OpenBot will not stop: nothing changes"
setup stuck
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 rev1 >/dev/null
touch "$FAKE/stuck"
"$SWITCH" switch >/dev/null 2>&1
check "switch exit 1" eq "$?" 1
check "runs 0.84.0" running 0.84.0
check "binary file on A" binary_is A
check "no open switch" absent "$STATE/trial"
check "build stays staged" exists "$STATE/staged"

echo "11. Cut off after the switch, new version healthy: recover keeps it"
setup cut-good
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 rev1 >/dev/null
# Act out a switch that a reboot cut off after the data copy and the slot change.
mkdir -p "$STATE/launchers-prev" && cp -a "$FAKE_DATA" "$STATE/data-prev"
printf 'slot=B\nprev=A\nversion=0.85.0\nprev_version=0.84.0\nrev=rev1\nwas_online=1\nphase=switched\n' >"$STATE/trial"
ln -sfn "$HOME/Applications/OpenBot-kovaforge-B.AppImage" "$HOME/Applications/OpenBot-kovaforge.AppImage"
echo "$HOME/Applications/OpenBot-kovaforge-B.AppImage" >"$HOME/.config/openbot-user-daemon/binary"
systemctl --user stop openbot.service
"$SWITCH" recover >/dev/null
check "recover exit 0" eq "$?" 0
check "runs 0.85.0" running 0.85.0
check "current is B" eq "$(cat "$STATE/current")" B
check "no open switch" absent "$STATE/trial"

echo "12. Cut off after the switch, new version broken: recover rolls back"
setup cut-bad
fake_appimage "$NEW" 0.85.0 crash
"$SWITCH" stage "$NEW" 0.85.0 rev1 >/dev/null
mkdir -p "$STATE/launchers-prev" && cp -a "$FAKE_DATA" "$STATE/data-prev"
printf 'slot=B\nprev=A\nversion=0.85.0\nprev_version=0.84.0\nrev=rev1\nwas_online=1\nphase=switched\n' >"$STATE/trial"
echo "$HOME/Applications/OpenBot-kovaforge-B.AppImage" >"$HOME/.config/openbot-user-daemon/binary"
systemctl --user restart openbot.service
"$SWITCH" recover >/dev/null 2>&1
check "recover exit 1" eq "$?" 1
check "runs 0.84.0" running 0.84.0
check "data schema 0.84.0" schema_is 0.84.0
check "binary file on A" binary_is A

echo "13. Cut off before the data copy: recover restarts the old version, data untouched"
setup cut-early
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 rev1 >/dev/null
mkdir -p "$STATE/data-prev" && echo "older snapshot" >"$STATE/data-prev/messages"
printf 'slot=B\nprev=A\nversion=0.85.0\nprev_version=0.84.0\nrev=rev1\nwas_online=1\nphase=stopping\n' >"$STATE/trial"
systemctl --user stop openbot.service
echo "latest" >>"$FAKE_DATA/messages"
"$SWITCH" recover >/dev/null 2>&1
check "runs 0.84.0" running 0.84.0
check "latest data kept" grep -q latest "$FAKE_DATA/messages"
check "no open switch" absent "$STATE/trial"

echo "14. Recover with nothing open does nothing"
setup idle
"$SWITCH" recover >/dev/null
check "recover exit 0" eq "$?" 0
check "still runs 0.84.0" running 0.84.0

echo
echo "$passed passed, $failed failed"
[ "$failed" -eq 0 ]
