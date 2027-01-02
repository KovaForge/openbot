#!/bin/bash
set -uo pipefail

SWITCH=$(cd "$(dirname "$0")" && pwd)/openbot-fork-switch
ROOT=$(mktemp -d)
trap 'rm -rf "$ROOT"' EXIT
passed=0
failed=0
REV1=1111111aaaa
REV2=2222222bbbb

check() {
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
    field VERSION >"$FAKE_DATA/schema"
    case "$(field MODE)" in
      hang) touch "$FAKE/stuck" ;;
      hardhang) touch "$FAKE/stuck" "$FAKE/unkillable" ;;
    esac
    ;;
  stop) echo 0 >"$S/active" ;;
  restart) "$0" stop; "$0" start ;;
  is-active) [ "$(cat "$S/active" 2>/dev/null)" = 1 ] ;;
  show)
    what=$3
    mode=$(cat "$S/mode" 2>/dev/null)
    crashing=0
    case "$mode" in crash | hang | hardhang) crashing=1 ;; esac
    if [ "$what" = MainPID ]; then
      [ "$crashing" = 1 ] && echo $(($(cat "$S/pid") + 1)) >"$S/pid"
      cat "$S/pid"
    else
      [ "$crashing" = 1 ] && echo $(($(cat "$S/restarts") + 1)) >"$S/restarts"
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
if [ "$1" = hold ]; then
  echo "$*" >>"$FAKE/holds"
  [ "$2" = release ] && exit 0
  # hold_answer: what the daemon says. turn_ends: the running turn ends while new work is held.
  [ -e "$FAKE/turn_ends" ] && echo 0 >"$FAKE/busy"
  cat "$FAKE/hold_answer" 2>/dev/null || echo held=1
  exit 0
fi
[ -f "$FAKE_DATA/install-hold.json" ] && echo "$(cat "$S/version")" >>"$FAKE/held_starts"
[ "$mode" = noanswer ] && exit 1
echo "version=$(cat "$S/version")"
if [ "$mode" = signedout ]; then echo account=signed_out; else echo account=signed_in; fi
if [ "$mode" = offline ]; then echo server=connecting; else echo server=online; fi
EOF
  cat >"$bin/sqlite3" <<'EOF'
#!/bin/bash
case " $* " in *" -noheader "*) ;; *) echo "count(*)" ;; esac
cat "$FAKE/busy" 2>/dev/null || echo 0
EOF
  printf '#!/bin/bash\n[ -e "$FAKE/stuck" ]\n' >"$bin/pgrep"
  cat >"$bin/pkill" <<'EOF'
#!/bin/bash
case " $* " in *" -KILL "*) [ -e "$FAKE/unkillable" ] || rm -f "$FAKE/stuck" ;; esac
case " $* " in *" -TERM "*) [ -f "$FAKE/client.pid" ] && [ ! -e "$FAKE/client-stays" ] && kill "$(cat "$FAKE/client.pid")" 2>/dev/null ;; esac
exit 0
EOF
  cat >"$bin/omarchy" <<'EOF'
#!/bin/bash
echo "$*" >>"$FAKE/notifications"
case " $* " in
  *" -p "*) echo "${FAKE_NOTIF_ID:-42}" ;;
esac
EOF
  cat >"$bin/systemd-run" <<'EOF'
#!/bin/bash
echo "$*" >>"$FAKE/desktop"
[ -e "$FAKE/app-exits" ] && exit 0
[ -e "$FAKE/blood-fails" ] && [[ " $* " != *" --no-blood-mission "* ]] && exit 0
mkdir -p "$FAKE_DATA-client"
sleep 30 >/dev/null 2>&1 &
echo $! >"$FAKE/client.pid"
ln -sfn "$(uname -n)-$!" "$FAKE_DATA-client/SingletonLock"
EOF
  cat >"$bin/hyprctl" <<'EOF'
#!/bin/bash
[ -e "$FAKE/no-window" ] || printf '    "pid": %s,\n' "$(cat "$FAKE/client.pid" 2>/dev/null)"
EOF
  cat >"$bin/installer" <<'EOF'
#!/bin/bash
mkdir -p "$HOME/.config/openbot-user-daemon" "$HOME/.local/libexec"
readlink -f "$2" >"$HOME/.config/openbot-user-daemon/binary"
echo "launcher for $(sed -n 's/^VERSION=//p' "$2")" >"$HOME/.local/libexec/openbot-user-daemon"
EOF
  chmod +x "$bin"/*
}

fake_appimage() {
  printf '#!/bin/sh\nVERSION=%s\nMODE=%s\n' "$2" "$3" >"$1"
  chmod +x "$1"
}

setup() {
  T=$ROOT/$1
  export HOME=$T/home FAKE=$T/fake
  export FAKE_DATA=$HOME/.config/OpenBot
  mkdir -p "$HOME/Applications" "$FAKE/svc" "$FAKE_DATA" "$HOME/.local/libexec" "$HOME/.config/openbot-user-daemon"
  make_stubs "$T/bin"
  export PATH="$T/bin:/usr/bin:/bin"
  export OPENBOT_FORK_INSTALLER=$T/bin/installer
  export OPENBOT_FORK_IDLE_INTERVAL=0.1 OPENBOT_FORK_IDLE_MAX=1 OPENBOT_FORK_HEALTH_START=5
  export OPENBOT_FORK_HEALTH_STABLE=1 OPENBOT_FORK_POLL=0.2 OPENBOT_FORK_STOP_WAIT=1 OPENBOT_FORK_KILL_WAIT=1
  export OPENBOT_FORK_REOPEN_WAIT=2 OPENBOT_FORK_REOPEN_STABLE=0.2
  export OPENBOT_FORK_ONLINE_WAIT=1 OPENBOT_FORK_LOCK_WAIT=10 OPENBOT_FORK_COUNTDOWN=0
  fake_appimage "$HOME/Applications/OpenBot-kovaforge.AppImage" 0.84.0 good
  echo "$HOME/Applications/OpenBot-kovaforge.AppImage" >"$HOME/.config/openbot-user-daemon/binary"
  echo "launcher for 0.84.0" >"$HOME/.local/libexec/openbot-user-daemon"
  echo "user data" >"$FAKE_DATA/messages"
  echo "database" >"$FAKE_DATA/openbot.db"
  systemctl --user start openbot.service
  STATE=$HOME/.local/state/openbot-fork-update
  NEW=$T/OpenBot-0.85.0-x86_64.AppImage
}

open_trial() {
  printf 'slot=B\nprev=A\nversion=0.85.0\nprev_version=0.84.0\nrev=%s\nwas_online=1\nwas_signed_in=1\nswitched_at=%s\nphase=%s\n' \
    "$REV1" "$2" "$1" >"$STATE/trial"
}

running() { [ "$(cat "$FAKE/svc/active")" = 1 ] && [ "$(cat "$FAKE/svc/version")" = "$1" ]; }
binary_is() { [ "$(cat "$HOME/.config/openbot-user-daemon/binary")" = "$HOME/Applications/OpenBot-kovaforge-$1.AppImage" ]; }
link_is() { [ "$(readlink "$HOME/Applications/OpenBot-kovaforge.AppImage")" = "$HOME/Applications/OpenBot-kovaforge-$1.AppImage" ]; }
schema_is() { [ "$(cat "$FAKE_DATA/schema")" = "$1" ]; }
exists() { [ -e "$1" ]; }
absent() { [ ! -e "$1" ]; }
eq() { [ "$1" = "$2" ]; }
failed_dirs() { find "$STATE" -maxdepth 1 -name 'data-failed-*' -type d | wc -l; }

echo "1. Good build: switches to slot B and keeps slot A and the data copy"
setup good
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
check "running old version while staged" running 0.84.0
check "migrated to slot A" link_is A
"$SWITCH" switch >/dev/null
rc=$?
check "switch exit 0" eq "$rc" 0
check "runs 0.85.0" running 0.85.0
check "binary file points to B" binary_is B
check "link points to B" link_is B
check "current is B" eq "$(cat "$STATE/current")" B
check "deployed stamp" eq "$(cat "$STATE/deployed")" "$REV1"
check "slot A kept" exists "$HOME/Applications/OpenBot-kovaforge-A.AppImage"
check "data copy kept" exists "$STATE/data-prev/messages"
check "no open switch" absent "$STATE/trial"
check "state folder private" eq "$(stat -c %a "$STATE")" 700
check "no notification on success" absent "$FAKE/notifications"

echo "2. Second update goes into slot A"
fake_appimage "$NEW" 0.86.0 good
"$SWITCH" stage "$NEW" 0.86.0 "$REV2" >/dev/null
"$SWITCH" switch >/dev/null
check "runs 0.86.0 from A" running 0.86.0
check "current is A" eq "$(cat "$STATE/current")" A

echo "3. Build that crash-loops: rolls back the app, the data and the launcher"
setup crash
fake_appimage "$NEW" 0.85.0 crash
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
echo "new message" >>"$FAKE_DATA/messages"
"$SWITCH" switch >/dev/null 2>&1
rc=$?
check "switch exit 2 (rolled back)" eq "$rc" 2
check "runs 0.84.0 again" running 0.84.0
check "binary file back on A" binary_is A
check "link back on A" link_is A
check "current still A" eq "$(cat "$STATE/current")" A
check "data schema back to 0.84.0" schema_is 0.84.0
check "messages written before the switch kept" grep -q "new message" "$FAKE_DATA/messages"
check "failed data kept" eq "$(failed_dirs)" 1
check "failed data in its own folder" exists "$(find "$STATE" -maxdepth 1 -name 'data-failed-*' -type d)/OpenBot/schema"
check "launcher restored" grep -q 0.84.0 "$HOME/.local/libexec/openbot-user-daemon"
check "staged build dropped" absent "$STATE/staged"
check "no open switch" absent "$STATE/trial"
check "no deployed stamp" absent "$STATE/deployed"
check "rejected revision recorded" eq "$(cat "$STATE/rejected")" "$REV1"
check "rollback notified" grep -q "rolled back" "$FAKE/notifications"

echo "4. Build that never answers: rolls back"
setup noanswer
fake_appimage "$NEW" 0.85.0 noanswer
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
"$SWITCH" switch >/dev/null 2>&1
check "switch exit 2" eq "$?" 2
check "runs 0.84.0 again" running 0.84.0

echo "5. Build that will not start: rolls back"
setup nostart
fake_appimage "$NEW" 0.85.0 nostart
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
"$SWITCH" switch >/dev/null 2>&1
check "switch exit 2" eq "$?" 2
check "runs 0.84.0 again" running 0.84.0

echo "6. Build that loses the connection the old one had: rolls back"
setup offline
fake_appimage "$NEW" 0.85.0 offline
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
"$SWITCH" switch >/dev/null 2>&1
check "switch exit 2" eq "$?" 2
check "runs 0.84.0 again" running 0.84.0

echo "7. Agents busy: waits, then defers without touching OpenBot"
setup busy
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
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
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
printf '#!/bin/bash\nexit 1\n' >"$T/bin/sqlite3"
"$SWITCH" switch >/dev/null
check "switch exit 3" eq "$?" 3
check "still 0.84.0" running 0.84.0

echo "9. --now skips the wait"
setup now
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
echo 1 >"$FAKE/busy"
"$SWITCH" switch --now >/dev/null
check "runs 0.85.0" running 0.85.0

echo "10. OpenBot will not stop: nothing changes"
setup stuck
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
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
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
mkdir -p "$STATE/launchers-prev" && cp -a "$FAKE_DATA" "$STATE/data-prev"
open_trial switched "$(date +%s)"
ln -sfn "$HOME/Applications/OpenBot-kovaforge-B.AppImage" "$HOME/Applications/OpenBot-kovaforge.AppImage"
echo "$HOME/Applications/OpenBot-kovaforge-B.AppImage" >"$HOME/.config/openbot-user-daemon/binary"
systemctl --user stop openbot.service
"$SWITCH" recover >/dev/null
check "recover exit 0" eq "$?" 0
check "runs 0.85.0" running 0.85.0
check "current is B" eq "$(cat "$STATE/current")" B
check "no open switch" absent "$STATE/trial"

echo "12. Cut off right after the switch, new version broken: recover rolls back"
setup cut-bad
fake_appimage "$NEW" 0.85.0 crash
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
mkdir -p "$STATE/launchers-prev" && cp -a "$FAKE_DATA" "$STATE/data-prev"
open_trial switched "$(date +%s)"
echo "$HOME/Applications/OpenBot-kovaforge-B.AppImage" >"$HOME/.config/openbot-user-daemon/binary"
systemctl --user restart openbot.service
"$SWITCH" recover >/dev/null 2>&1
check "recover exit 0 after a clean rollback" eq "$?" 0
check "runs 0.84.0" running 0.84.0
check "data schema 0.84.0" schema_is 0.84.0
check "binary file on A" binary_is A

echo "13. Cut off before the data copy: recover restarts the old version, data and build untouched"
setup cut-early
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
mkdir -p "$STATE/data-prev" && echo "older snapshot" >"$STATE/data-prev/messages"
open_trial stopping ""
systemctl --user stop openbot.service
echo "latest" >>"$FAKE_DATA/messages"
"$SWITCH" recover >/dev/null 2>&1
check "runs 0.84.0" running 0.84.0
check "latest data kept" grep -q latest "$FAKE_DATA/messages"
check "no open switch" absent "$STATE/trial"
check "build stays staged" exists "$STATE/staged"

echo "14. Recover with nothing open does nothing"
setup idle
"$SWITCH" recover >/dev/null
check "recover exit 0" eq "$?" 0
check "still runs 0.84.0" running 0.84.0

echo "15. Late recover of a broken new version: no automatic data replacement"
setup late
fake_appimage "$NEW" 0.85.0 crash
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
mkdir -p "$STATE/launchers-prev" && cp -a "$FAKE_DATA" "$STATE/data-prev"
open_trial switched "$(($(date +%s) - 3600))"
echo "$HOME/Applications/OpenBot-kovaforge-B.AppImage" >"$HOME/.config/openbot-user-daemon/binary"
systemctl --user restart openbot.service
echo "two days of messages" >>"$FAKE_DATA/messages"
"$SWITCH" recover >/dev/null 2>&1
check "recover exit 1" eq "$?" 1
check "newer data not replaced" grep -q "two days of messages" "$FAKE_DATA/messages"
check "switch kept open for a person" exists "$STATE/trial"
check "person alerted" grep -q "needs a check" "$FAKE/notifications"

echo "16. Cut off before the start target moved: old version kept, no data replaced"
setup premature
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
mkdir -p "$STATE/launchers-prev" && cp -a "$FAKE_DATA" "$STATE/data-prev"
open_trial switching "$(date +%s)"
systemctl --user restart openbot.service
echo "live after boot" >>"$FAKE_DATA/messages"
"$SWITCH" recover >/dev/null 2>&1
check "recover exit 0" eq "$?" 0
check "runs 0.84.0" running 0.84.0
check "live data kept" grep -q "live after boot" "$FAKE_DATA/messages"
check "no open switch" absent "$STATE/trial"
check "build stays staged" exists "$STATE/staged"

echo "17. Cut off in the middle of a rollback, data folder gone: recover restores it"
setup mid-rollback
fake_appimage "$NEW" 0.85.0 crash
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
mkdir -p "$STATE/launchers-prev" && cp -a "$FAKE_DATA" "$STATE/data-prev"
open_trial rolling_back "$(date +%s)"
echo "$HOME/Applications/OpenBot-kovaforge-B.AppImage" >"$HOME/.config/openbot-user-daemon/binary"
systemctl --user stop openbot.service
rm -rf "$FAKE_DATA"
"$SWITCH" recover >/dev/null 2>&1
check "recover exit 0" eq "$?" 0
check "data restored" grep -q "user data" "$FAKE_DATA/messages"
check "runs 0.84.0" running 0.84.0
check "binary file on A" binary_is A

echo "18. --now during another run's idle wait: the waiting run does not switch again"
setup race
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
echo 1 >"$FAKE/busy"
OPENBOT_FORK_IDLE_MAX=20 "$SWITCH" switch >"$T/waiting.log" 2>&1 &
waiting=$!
sleep 0.5
"$SWITCH" switch --now >/dev/null
echo 0 >"$FAKE/busy"
wait "$waiting"
rc=$?
check "waiting run exit 0" eq "$rc" 0
check "waiting run saw the switch" grep -q "already switched" "$T/waiting.log"
check "runs 0.85.0" running 0.85.0
check "pre-upgrade data copy kept" eq "$(cat "$STATE/data-prev/schema")" 0.84.0

echo "19. Rollback must stop a hung new version: SIGKILL works"
setup hang
fake_appimage "$NEW" 0.85.0 hang
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
"$SWITCH" switch >/dev/null 2>&1
check "switch exit 2" eq "$?" 2
check "runs 0.84.0" running 0.84.0
check "data schema 0.84.0" schema_is 0.84.0

echo "20. Rollback cannot stop the new version: data untouched, switch kept open"
setup hardhang
fake_appimage "$NEW" 0.85.0 hardhang
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
"$SWITCH" switch >/dev/null 2>&1
check "switch exit 1" eq "$?" 1
check "data not swapped under a live process" schema_is 0.85.0
check "data copy still there" exists "$STATE/data-prev"
check "phase rolling_back" grep -q "phase=rolling_back" "$STATE/trial"
check "person alerted" grep -q "stuck" "$FAKE/notifications"

echo "21. New version loses the sign-in: rolls back"
setup signedout
fake_appimage "$NEW" 0.85.0 signedout
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
"$SWITCH" switch >/dev/null 2>&1
check "switch exit 2" eq "$?" 2
check "runs 0.84.0" running 0.84.0

echo "22. Failed data copies are pruned to the newest 2"
setup prune
for n in 1 2 3; do
  fake_appimage "$NEW" 0.85.$n crash
  "$SWITCH" stage "$NEW" 0.85.$n "$REV1" >/dev/null
  "$SWITCH" switch >/dev/null 2>&1
  sleep 0.05
done
check "two failed copies kept" eq "$(failed_dirs)" 2

echo "23. State folder is made private by every command"
setup private
mkdir -p "$STATE"
chmod 0755 "$STATE"
"$SWITCH" recover >/dev/null
check "recover makes it 700" eq "$(stat -c %a "$STATE")" 700

echo "24. sqlite3 prints no header, so a header in ~/.sqliterc does not block the switch"
setup header
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
"$SWITCH" switch >/dev/null
check "switch exit 0" eq "$?" 0

echo "25. Bad arguments are refused"
setup args
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" "" "$REV1" >/dev/null 2>&1
check "empty version refused" eq "$?" 1
"$SWITCH" stage "$NEW" 0.85.0 'rev;rm' >/dev/null 2>&1
check "bad revision refused" eq "$?" 1
"$SWITCH" switch --later >/dev/null 2>&1
check "unknown switch option refused" eq "$?" 1
check "nothing staged" absent "$STATE/staged"

open_client() {
  mkdir -p "$FAKE_DATA-client"
  sleep 600 &
  echo $! >"$FAKE/client.pid"
  ln -sfn "$(uname -n)-$!" "$FAKE_DATA-client/SingletonLock"
}
close_client() { kill "$(cat "$FAKE/client.pid")" 2>/dev/null || true; }

echo "26. Desktop app open: opened again after the switch, from the stable link"
setup desktop-good
open_client
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
"$SWITCH" switch >"$T/out.log"
check "switch exit 0" eq "$?" 0
check "runs 0.85.0" running 0.85.0
check "desktop app opened once" eq "$(wc -l <"$FAKE/desktop")" 1
check "opened from the stable link" grep -q -- "-- $HOME/Applications/OpenBot-kovaforge.AppImage\$" "$FAKE/desktop"
check "opened as a user app" grep -q -- "--user" "$FAKE/desktop"
check "log says so" grep -q "Opened the OpenBot desktop app again" "$T/out.log"
close_client

echo "27. Desktop app open and the new build rolls back: opened again on the old version"
setup desktop-rollback
open_client
fake_appimage "$NEW" 0.85.0 crash
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
"$SWITCH" switch >/dev/null 2>&1
check "switch exit 2" eq "$?" 2
check "runs 0.84.0" running 0.84.0
check "link on A" link_is A
check "desktop app opened once" eq "$(wc -l <"$FAKE/desktop")" 1
close_client

echo "28. Desktop app closed before the switch: not opened"
setup desktop-closed
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
"$SWITCH" switch >/dev/null
check "switch exit 0" eq "$?" 0
check "desktop app not opened" absent "$FAKE/desktop"

echo "29. Desktop app that kept running: not opened a second time"
setup desktop-stays
open_client
touch "$FAKE/client-stays"
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
"$SWITCH" switch >/dev/null
check "switch exit 0" eq "$?" 0
check "desktop app not opened again" absent "$FAKE/desktop"
close_client

echo "30. Cut off before the data copy with the desktop app open: recover opens it again"
setup desktop-recover
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
open_trial stopping ""
echo was_desktop=1 >>"$STATE/trial"
systemctl --user stop openbot.service
"$SWITCH" recover >/dev/null 2>&1
check "recover exit 0" eq "$?" 0
check "desktop app opened once" eq "$(wc -l <"$FAKE/desktop")" 1

for broken in app-exits no-window; do
  echo "30b. Desktop app started again without a window ($broken): not reported as opened"
  setup "desktop-$broken"
  open_client
  touch "$FAKE/$broken"
  fake_appimage "$NEW" 0.85.0 good
  "$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
  "$SWITCH" switch >"$T/out.log"
  check "switch exit 0" eq "$?" 0
  check "log says it could not open" grep -q "Could not open the OpenBot desktop app again" "$T/out.log"
  check "log does not claim a window" eq "$(grep -c "Opened the OpenBot desktop app again" "$T/out.log")" 0
  close_client
done

echo "30c. Blood marker: the desktop app opens again with the Blood window"
setup desktop-blood
open_client
touch "$FAKE_DATA/blood-mission-default"
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
"$SWITCH" switch >"$T/out.log"
check "switch exit 0" eq "$?" 0
check "desktop app opened once" eq "$(wc -l <"$FAKE/desktop")" 1
check "opened with the Blood window" grep -q -- "-- $HOME/Applications/OpenBot-kovaforge.AppImage --user-data-dir=$FAKE_DATA --connect-daemon --blood-mission\$" "$FAKE/desktop"
check "log says so" grep -q "with the Blood window" "$T/out.log"
close_client

echo "30d. Blood marker and the Blood start gives no window: the normal app is opened"
setup desktop-blood-fails
open_client
touch "$FAKE_DATA/blood-mission-default" "$FAKE/blood-fails"
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
"$SWITCH" switch >"$T/out.log"
check "switch exit 0" eq "$?" 0
check "two starts" eq "$(wc -l <"$FAKE/desktop")" 2
check "then with Blood turned off" grep -q -- "-- $HOME/Applications/OpenBot-kovaforge.AppImage --no-blood-mission\$" "$FAKE/desktop"
check "log says the Blood window did not open" grep -q "Could not open the Blood window" "$T/out.log"
check "log says the app opened" grep -q "Opened the OpenBot desktop app again\.$" "$T/out.log"
close_client

echo "31. Outside the switch window: the build stays staged, agents idle or not"
setup window-closed
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
OPENBOT_FORK_WINDOW=$(date -d '+2 hours' +%H:%M)-$(date -d '+3 hours' +%H:%M) "$SWITCH" switch >"$T/window.log"
check "switch exit 3" eq "$?" 3
check "still 0.84.0" running 0.84.0
check "build stays staged" exists "$STATE/staged"
check "says why" grep -q "outside the switch window" "$T/window.log"
OPENBOT_FORK_WINDOW=$(date -d '-1 hour' +%H:%M)-$(date -d '+1 hour' +%H:%M) "$SWITCH" switch >/dev/null
check "switches inside the window" running 0.85.0
OPENBOT_FORK_WINDOW=23-3 "$SWITCH" status >/dev/null 2>&1
check "refuses a malformed window" eq "$?" 1

wait_for_log() {
  local file=$1 pattern=$2 tries=50
  while [ "$tries" -gt 0 ]; do
    if [ -f "$file" ] && grep -q -- "$pattern" "$file"; then return 0; fi
    sleep 0.1
    tries=$((tries - 1))
  done
  return 1
}

echo "32. Countdown sends in-place notifications with actions before stopping OpenBot"
setup countdown
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
OPENBOT_FORK_COUNTDOWN=2 OPENBOT_FORK_COUNTDOWN_TICK=1 "$SWITCH" switch >"$T/out.log"
check "switch exit 0" eq "$?" 0
check "runs 0.85.0" running 0.85.0
check "initial countdown toast prints id with sticky transient" grep -q -- "-u normal --sticky --transient -p OpenBot reloading in 2s" "$FAKE/notifications"
check "includes delay action with absolute path" grep -q -- "--action Delay 5 min $SWITCH delay 300" "$FAKE/notifications"
check "includes proceed action with absolute path" grep -q -- "--action Reload now $SWITCH proceed" "$FAKE/notifications"
check "second tick replaces toast in place" grep -q -- "-u normal -r 42 --sticky --transient OpenBot reloading in 1s" "$FAKE/notifications"
check "final toast replaces in place and expires" grep -q -- "-u normal -r 42 --transient -t 4000 Reloading OpenBot..." "$FAKE/notifications"
check "logs countdown control hint" grep -q "Reloading OpenBot in 2s." "$T/out.log"

echo "33. proceed ends the countdown immediately and completes the switch"
setup countdown-proceed
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
start_ts=$(date +%s)
OPENBOT_FORK_COUNTDOWN=30 OPENBOT_FORK_COUNTDOWN_TICK=1 "$SWITCH" switch >"$T/out.log" 2>&1 &
sw_pid=$!
check "countdown started" wait_for_log "$FAKE/notifications" "OpenBot reloading in 30s"
"$SWITCH" proceed >/dev/null
check "proceed exit 0" eq "$?" 0
wait "$sw_pid"
check "switch exit 0" eq "$?" 0
elapsed=$(($(date +%s) - start_ts))
check "finished well before 30s" [ "$elapsed" -lt 15 ]
check "runs 0.85.0" running 0.85.0
check "proceed flag consumed" absent "$STATE/proceed"
check "toast updated to reloading" grep -q -- "-r 42 --transient -t 4000 Reloading OpenBot..." "$FAKE/notifications"

echo "34. delay cancels the countdown and postpones the switch until the delay passes"
setup countdown-delay
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
OPENBOT_FORK_COUNTDOWN=3 OPENBOT_FORK_COUNTDOWN_TICK=1 OPENBOT_FORK_IDLE_MAX=20 "$SWITCH" switch >"$T/out.log" 2>&1 &
sw_pid=$!
check "countdown started" wait_for_log "$FAKE/notifications" "OpenBot reloading in 3s"
"$SWITCH" delay 2 >/dev/null
check "delay exit 0" eq "$?" 0
check "delay_until written" exists "$STATE/delay_until"
check "delay notification sent" grep -q -- "--transient -t 4000 OpenBot reload delayed Delayed for 2s." "$FAKE/notifications"
check "countdown toast replaced with delayed" wait_for_log "$FAKE/notifications" "-r 42 --transient -t 4000 OpenBot reload delayed"
sleep 1
check "still running 0.84.0 during delay" running 0.84.0
wait "$sw_pid"
check "switch exit 0 after delay" eq "$?" 0
check "runs 0.85.0 after delay" running 0.85.0
check "delay_until cleared" absent "$STATE/delay_until"

echo "35. New activity during the countdown pauses the reload and waits for idle again"
setup countdown-busy
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
OPENBOT_FORK_COUNTDOWN=3 OPENBOT_FORK_COUNTDOWN_TICK=1 OPENBOT_FORK_IDLE_MAX=15 "$SWITCH" switch >"$T/out.log" 2>&1 &
sw_pid=$!
check "countdown started" wait_for_log "$FAKE/notifications" "OpenBot reloading in 3s"
echo 1 >"$FAKE/busy"
check "pause notification sent" wait_for_log "$FAKE/notifications" "-r 42 --transient -t 4000 OpenBot reload paused"
check "still running 0.84.0 while busy" running 0.84.0
echo 0 >"$FAKE/busy"
wait "$sw_pid"
check "switch exit 0 once idle again" eq "$?" 0
check "runs 0.85.0 once idle again" running 0.85.0

echo "36. --now skips the countdown and pending delay completely"
setup countdown-now
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
"$SWITCH" delay 300 >/dev/null
OPENBOT_FORK_COUNTDOWN=30 OPENBOT_FORK_COUNTDOWN_TICK=1 "$SWITCH" switch --now >/dev/null
check "switch exit 0" eq "$?" 0
check "runs 0.85.0" running 0.85.0
check "no countdown toast sent" bash -c "! grep -q 'OpenBot reloading in' '$FAKE/notifications'"

echo "37. delay and proceed validate arguments and use defaults"
setup countdown-args
"$SWITCH" delay 0 >/dev/null 2>&1
check "zero delay refused" eq "$?" 1
"$SWITCH" delay abc >/dev/null 2>&1
check "non-numeric delay refused" eq "$?" 1
"$SWITCH" proceed extra >/dev/null 2>&1
check "extra proceed arg refused" eq "$?" 1
"$SWITCH" delay >/dev/null
check "default delay exit 0" eq "$?" 0
check "default delay notified 5 min" grep -q "Delayed for 5 min." "$FAKE/notifications"
"$SWITCH" proceed >/dev/null
check "proceed clears delay_until" absent "$STATE/delay_until"
check "proceed writes flag" exists "$STATE/proceed"
"$SWITCH" delay 90 >/dev/null
check "non-minute delay formats in seconds" grep -q "Delayed for 90s." "$FAKE/notifications"

echo "38. Stale proceed flag from before switch starts does not skip countdown"
setup countdown-stale-proceed
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
"$SWITCH" proceed >/dev/null
OPENBOT_FORK_COUNTDOWN=2 OPENBOT_FORK_COUNTDOWN_TICK=1 OPENBOT_FORK_DELAY_SECONDS=600 "$SWITCH" switch >"$T/out.log"
check "switch exit 0" eq "$?" 0
check "countdown still ran despite stale proceed" grep -q -- "OpenBot reloading in 2s" "$FAKE/notifications"
check "custom delay default reflected in action button" grep -q -- "--action Delay 10 min $SWITCH delay 600" "$FAKE/notifications"
check "runs 0.85.0" running 0.85.0

echo "39. A turn that only waits for an answer does not count as working"
setup cards
rm "$T/bin/sqlite3"
db=$FAKE_DATA/openbot.db
rm -f "$db"
sql() { command sqlite3 -batch -init /dev/null "$db" "$1"; }
sql "CREATE TABLE projection_turns (turn_id TEXT, thread_id TEXT, status TEXT, started_at TEXT);
  CREATE TABLE projection_thread_messages (thread_id TEXT, turn_id TEXT, author TEXT, status TEXT,
    created_at TEXT, ordinal INTEGER, message_json TEXT);"
now="strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"
old="strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 minutes')"
open_card='{"questionPrompt":{"resolution":null}}'
turn() { sql "INSERT INTO projection_turns VALUES ('$1', 'th', 'running', $old)"; }
message() { sql "INSERT INTO projection_thread_messages VALUES ('th', '$1', '$2', '$3', $4, $5, '$6')"; }
counted() { "$SWITCH" status 2>&1 | grep -q "running turns: $1\$"; }
turn waits
message waits assistant completed "$old" 1 "$open_card"
message waits user completed "$now" 2 '{}'
check "an old open card does not count" counted 0
turn fresh
message fresh assistant completed "$now" 3 "$open_card"
check "a new card still counts" counted 1
turn answered
message answered assistant completed "$old" 4 '{"questionPrompt":{"resolution":{"status":"answered"}}}'
check "an answered card counts" counted 2
turn continued
message continued assistant completed "$old" 5 "$open_card"
message continued assistant completed "$now" 6 '{}'
check "work after the card counts" counted 3
turn streams
message streams assistant streaming "$old" 7 '{}'
message streams assistant completed "$old" 8 "$open_card"
check "a streaming message counts" counted 4
turn helper
message helper assistant completed "$old" 9 '{"subagents":[{"status":"running"}]}'
message helper assistant completed "$old" 10 "$open_card"
check "a running subagent counts" counted 5
turn plain
check "a turn with no card counts" counted 6
turn newer
message newer assistant completed "$old" 11 "$open_card"
message newer assistant completed "$now" 12 "$open_card"
check "an old card does not waive the grace time of a new one" counted 7
turn mail
message mail assistant completed "$old" 13 '{"questionPrompt":{"resolution":null},"uiBlock":{"spec":{"actions":[{"id":"send"}]}}}'
check "a card that can send counts" counted 8
turn secret
message secret assistant completed "$old" 14 '{"questionPrompt":{"resolution":null},"uiBlock":{"apiKey":true,"spec":{}}}'
check "a card that saves a secret counts" counted 9
turn keyform
message keyform assistant completed "$old" 15 '{"questionPrompt":{"resolution":null},"uiBlock":{"spec":{"type":"form","fields":[{"id":"key","secret":true}]}}}'
check "an API key form without the Vault mark counts" counted 10
OPENBOT_FORK_CARD_GRACE_MINUTES=ten "$SWITCH" status >/dev/null 2>&1
check "a mistyped grace time is refused" eq "$?" 1

echo "40. Every card action that OpenBot runs itself keeps its turn counted"
REPO=$(cd "$(dirname "$0")/../.." && pwd)
known=$(sed -n 's/^HOST_ACTION_IDS="\(.*\)"$/\1/p' "$SWITCH")
for id in $(grep -rhoE '[A-Z_]+_ACTION_ID = "[^"]+"' "$REPO/src/backend" | sed 's/.*= "\(.*\)"/\1/' | sort -u); do
  check "the idle check knows the action $id" grep -qF "'$id'" <<<"$known"
done
check "OpenBot runs card actions in five places; check a new one" \
  eq "$(grep -cE '^ +confirmed: \{$' "$REPO/src/backend/agent/openbot-tool-router.ts")" 5

echo "41. A build that has waited too long holds new work, and switches when the running turn ends"
setup hold
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
echo 1 >"$FAKE/busy"
touch "$FAKE/turn_ends"
OPENBOT_FORK_HOLD_AFTER=0 OPENBOT_FORK_HOLD_INTERVAL=0.1 OPENBOT_FORK_IDLE_MAX=20 "$SWITCH" switch >"$T/out.log"
check "switch exit 0" eq "$?" 0
check "asked for a hold with lease, limit and version" grep -qx "hold 180 2700 0.85.0" "$FAKE/holds"
check "said that work is held" grep -q "holds new agent and routine turns" "$T/out.log"
check "runs 0.85.0" running 0.85.0
check "waiting time cleared" absent "$STATE/waiting_since"

echo "42. No hold before the waiting time, and none when turned off"
setup hold-young
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
echo 1 >"$FAKE/busy"
"$SWITCH" switch >/dev/null
check "switch waits" eq "$?" 3
check "no hold yet" absent "$FAKE/holds"
OPENBOT_FORK_HOLD_AFTER=0 OPENBOT_FORK_HOLD_MAX=0 "$SWITCH" switch >/dev/null
check "no hold when off" absent "$FAKE/holds"

echo "43. A switch that gives up releases the hold and pauses before the next one"
setup hold-release
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
echo 1 >"$FAKE/busy"
OPENBOT_FORK_HOLD_AFTER=0 OPENBOT_FORK_HOLD_INTERVAL=0.1 "$SWITCH" switch >/dev/null
check "switch waits" eq "$?" 3
check "hold released" grep -qx "hold release" "$FAKE/holds"
rm "$FAKE/holds"
OPENBOT_FORK_HOLD_AFTER=0 OPENBOT_FORK_HOLD_INTERVAL=0.1 "$SWITCH" switch >/dev/null
check "no new hold during the pause" absent "$FAKE/holds"

echo "44. A refused hold (cancelled, or past its limit) leaves work running"
setup hold-refused
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
echo 1 >"$FAKE/busy"
echo held=0 >"$FAKE/hold_answer"
OPENBOT_FORK_HOLD_AFTER=0 "$SWITCH" switch >/dev/null
check "asked once" eq "$(grep -c . "$FAKE/holds")" 1
check "nothing to release" eq "$(grep -c release "$FAKE/holds")" 0

echo "45. A script that is stopped releases the hold"
setup hold-killed
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
echo 1 >"$FAKE/busy"
OPENBOT_FORK_HOLD_AFTER=0 OPENBOT_FORK_HOLD_INTERVAL=0.1 OPENBOT_FORK_IDLE_MAX=20 "$SWITCH" switch >/dev/null &
pid=$!
for _ in $(seq 100); do
  [ -e "$FAKE/holds" ] && break
  sleep 0.1
done
kill -TERM "$pid"
wait "$pid"
check "hold released on stop" grep -qx "hold release" "$FAKE/holds"

echo "46. A switch that held work keeps it held until the new version passed its check"
setup hold-trial
fake_appimage "$NEW" 0.85.0 good
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
echo 1 >"$FAKE/busy"
touch "$FAKE/turn_ends"
OPENBOT_FORK_HOLD_AFTER=0 OPENBOT_FORK_HOLD_INTERVAL=0.1 OPENBOT_FORK_IDLE_MAX=20 "$SWITCH" switch >/dev/null
check "switch exit 0" eq "$?" 0
check "the new version starts with the hold" grep -qx 0.85.0 "$FAKE/held_starts"
check "hold file removed" absent "$FAKE_DATA/install-hold.json"
check "hold released after the check" grep -qx "hold release" "$FAKE/holds"

echo "47. A rollback starts the old version without the hold"
setup hold-rollback
fake_appimage "$NEW" 0.85.0 noanswer
"$SWITCH" stage "$NEW" 0.85.0 "$REV1" >/dev/null
echo 1 >"$FAKE/busy"
touch "$FAKE/turn_ends"
OPENBOT_FORK_HOLD_AFTER=0 OPENBOT_FORK_HOLD_INTERVAL=0.1 OPENBOT_FORK_IDLE_MAX=20 "$SWITCH" switch >/dev/null
check "switch rolls back" eq "$?" 2
check "the old version runs" running 0.84.0
check "the old version starts without the hold" eq "$(grep -cx 0.84.0 "$FAKE/held_starts")" 0
check "no hold file left" absent "$FAKE_DATA/install-hold.json"

echo
echo "$passed passed, $failed failed"
[ "$failed" -eq 0 ]
