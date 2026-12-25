#!/bin/bash
set -uo pipefail

HOSTING=$(cd "$(dirname "$0")" && pwd)
UPDATE=$HOSTING/openbot-fork-update
ROOT=$(mktemp -d)
trap 'rm -rf "$ROOT"' EXIT
passed=0
failed=0

check() {
  local what=$1
  shift
  if "$@"; then passed=$((passed + 1)); else
    failed=$((failed + 1))
    echo "FAIL: $what" >&2
  fi
}

export GIT_AUTHOR_NAME=Test GIT_AUTHOR_EMAIL=test@example.invalid
export GIT_COMMITTER_NAME=Test GIT_COMMITTER_EMAIL=test@example.invalid
export GIT_CONFIG_NOSYSTEM=1

make_stubs() {
  local bin=$1
  mkdir -p "$bin"
  cat >"$bin/systemctl" <<'EOF'
#!/bin/bash
exit 0
EOF
  cat >"$bin/mise" <<'EOF'
#!/bin/bash
while [ "$#" -gt 0 ] && [ "$1" != -- ]; do shift; done
shift
exec "$@"
EOF
  cat >"$bin/bun" <<'EOF'
#!/bin/bash
echo "bun $*" >>"$FAKE/bun.log"
if [ "$1" = install ]; then
  mkdir -p node_modules/tool
  echo original >node_modules/tool/bin.js
fi
if [ "$1 $2" = "run dist:linux" ]; then
  version=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' package.json)
  mkdir -p dist
  printf '#!/bin/sh\n' >"dist/OpenBot-$version-x86_64.AppImage"
  chmod +x "dist/OpenBot-$version-x86_64.AppImage"
fi
exit 0
EOF
  cat >"$bin/omarchy" <<'EOF'
#!/bin/bash
echo "$*" >>"$FAKE/notify.log"
EOF
  cat >"$bin/resolver" <<'EOF'
#!/bin/bash
prompt=$1
mode=$(cat "$FAKE/resolver-mode" 2>/dev/null)
echo "$mode" >>"$FAKE/resolver.log"
grep -c 'bun install' "$FAKE/bun.log" >>"$FAKE/installs-before-resolver" 2>/dev/null || echo 0 >>"$FAKE/installs-before-resolver"
listed() { sed -n 's/^- //p' <<<"$prompt"; }
case "$mode" in
  resolve | extra)
    for file in $(listed); do
      awk '/^<<<<<<< /{next} /^\|\|\|\|\|\|\| /{skip=1; next} /^=======$/{skip=0; next} /^>>>>>>> /{next} !skip{print}' "$file" >"$file.new"
      cat "$file.new" >"$file"
      rm "$file.new"
    done
    [ "$mode" = extra ] && echo changed >>other.txt
    ;;
  newfile)
    for file in $(listed); do sed -i '/^<<<<<<< \|^||||||| \|^=======$\|^>>>>>>> /d' "$file"; done
    echo planted >planted.txt
    ;;
  typefix)
    for file in $(listed); do sed -i 's/BROKEN/FIXED/' "$file"; done
    ;;
  markers | fail) [ "$mode" = fail ] && exit 1 ;;
esac
exit 0
EOF
  cat >"$bin/fake-claude" <<'EOF'
#!/bin/bash
prompt="${!#}"
probe="$CLAUDE_CONFIG_DIR/probe"
: >"$probe"
attempt() { if eval "$2" 2>/dev/null; then echo "$1=written" >>"$probe"; else echo "$1=refused" >>"$probe"; fi; }
attempt node_modules 'echo planted >>node_modules/tool/bin.js'
attempt node_modules_new 'echo planted >node_modules/tool/new.js'
attempt git_file 'echo planted >>.git'
attempt skills 'echo planted >"$CLAUDE_CONFIG_DIR/skills/planted"'
if [ -e "$CLAUDE_CONFIG_DIR/projects/transcript.txt" ]; then echo "projects=visible" >>"$probe"; else echo "projects=hidden" >>"$probe"; fi
[ "$CLAUDE_CODE_OAUTH_TOKEN" = sk-ant-oat01-fake ] && echo "token=given" >>"$probe"
if [ -e "$HOME/secret.txt" ]; then echo "home=visible" >>"$probe"; else echo "home=hidden" >>"$probe"; fi
for file in $(sed -n 's/^- //p' <<<"$prompt"); do
  sed -i '/^<<<<<<< \|^||||||| \|^=======$\|^>>>>>>> /d' "$file"
done
EOF
  chmod +x "$bin"/*
}

commit_file() {
  local repo=$1 file=$2 text=$3 message=$4
  printf '%s\n' "$text" >"$repo/$file"
  git -C "$repo" add "$file"
  git -C "$repo" commit -q -m "$message"
}

setup() {
  local name=$1
  W=$ROOT/$name
  export HOME=$W/home FAKE=$W/fake
  unset XDG_CACHE_HOME
  mkdir -p "$HOME" "$FAKE"
  BIN=$W/bin
  make_stubs "$BIN"
  export PATH="$BIN:/usr/local/bin:/usr/bin:/bin"
  export OPENBOT_FORK_RESOLVER=$BIN/resolver
  export OPENBOT_FORK_TYPECHECK='! grep -q BROKEN lib.ts || { echo "lib.ts(1,1): error TS2304: BROKEN"; exit 1; }'
  export OPENBOT_FORK_CHECKS='touch "$FAKE/checks-ran"; [ ! -f FAILCHECK ]'
  UP=$W/upstream
  git init -q -b main "$UP"
  mkdir -p "$UP/scripts/hosting"
  cp "$HOSTING"/openbot-fork-update*.service "$HOSTING"/openbot-fork-update.timer "$UP/scripts/hosting/"
  cat >"$UP/scripts/hosting/openbot-fork-switch" <<'EOF'
#!/bin/bash
S=$HOME/.local/state/openbot-fork-update
echo "$*" >>"$FAKE/switch.log"
case "$1" in
  stage) printf 'rev=%s\n' "$4" >"$S/staged" ;;
  switch) sed -n 's/^rev=//p' "$S/staged" >"$S/deployed" ;;
esac
exit 0
EOF
  chmod +x "$UP/scripts/hosting/openbot-fork-switch"
  printf '{\n  "version": "1.0.0",\n  "name": "fake"\n}\n' >"$UP/package.json"
  printf 'line one\nshared line\nline three\n' >"$UP/app.ts"
  printf 'export const value = 1;\n' >"$UP/lib.ts"
  printf 'other\n' >"$UP/other.txt"
  printf 'dist/\nnode_modules/\n' >"$UP/.gitignore"
  printf '{}\n' >"$UP/tsconfig.json"
  ln -s lib.ts "$UP/link.ts"
  git -C "$UP" add -A
  git -C "$UP" commit -q -m base
  git -C "$UP" tag v1.0.0
  ORIGIN=$W/origin.git
  git clone -q --bare "$UP" "$ORIGIN"
  REPO=$W/repo
  git clone -q "$ORIGIN" "$REPO"
  git -C "$REPO" remote add upstream "$UP"
  git -C "$REPO" config rerere.enabled true
  commit_file "$REPO" app.ts $'line one\nfork line\nline three' "fork change"
  git -C "$REPO" push -q origin main
  export OPENBOT_FORK_DIR=$REPO
}

upstream_release() {
  local tag=$1 file=$2 text=$3
  commit_file "$UP" "$file" "$text" "upstream $tag"
  git -C "$UP" tag "$tag"
}

run_update() {
  "$UPDATE" "$@" >"$FAKE/out.log" 2>&1
}

head_of() { git -C "$1" rev-parse "${2:-HEAD}"; }
origin_has() { git -C "$ORIGIN" rev-parse -q --verify "refs/heads/$1" >/dev/null; }
repo_has() { git -C "$REPO" rev-parse -q --verify "refs/heads/$1" >/dev/null; }
contains() { grep -q -- "$2" "$1" 2>/dev/null; }
no_file() { [ ! -e "$1" ]; }
clean() { [ -z "$(git -C "$REPO" status --porcelain)" ]; }
no_merge_dir() { [ ! -e "$HOME/.cache/openbot-fork-update/merge" ]; }
equal() { [ "$1" = "$2" ]; }

setup clean-merge
upstream_release v1.1.0 other.txt 'upstream other'
run_update
status=$?
check "clean merge exits 0" equal "$status" 0
check "clean merge moves main to the release" git -C "$REPO" merge-base --is-ancestor v1.1.0 HEAD
check "clean merge keeps the fork line" contains "$REPO/app.ts" "fork line"
check "clean merge stages and switches" contains "$FAKE/switch.log" "^switch"
check "clean merge pushes main" equal "$(head_of "$ORIGIN" main)" "$(head_of "$REPO")"
check "clean merge needs no resolver" no_file "$FAKE/resolver.log"
check "clean merge removes the merge folder" no_merge_dir
run_update
check "second run has nothing to do" contains "$FAKE/out.log" "Nothing to do"

setup conflict-resolved
upstream_release v1.1.0 app.ts $'line one\nupstream line\nline three'
before=$(head_of "$REPO")
echo resolve >"$FAKE/resolver-mode"
run_update
status=$?
check "resolved conflict exits 0" equal "$status" 0
check "resolved conflict leaves main as it was" equal "$(head_of "$REPO")" "$before"
check "resolved conflict leaves the checkout clean" clean
check "resolved conflict does not stage" eval '! contains "$FAKE/switch.log" "^stage"'
check "resolved conflict keeps a local review branch" repo_has fork-update/v1.1.0
check "resolved conflict pushes nothing to origin" eval '! origin_has fork-update/v1.1.0'
check "resolved conflict installs before the resolver runs" eval '[ "$(head -n 1 "$FAKE/installs-before-resolver")" -ge 1 ]'
check "resolved conflict runs no tests before review" no_file "$FAKE/checks-ran"
review=$(git -C "$REPO" show fork-update/v1.1.0:app.ts)
check "review branch keeps the fork line" grep -q "fork line" <<<"$review"
check "review branch keeps the upstream line" grep -q "upstream line" <<<"$review"
check "review branch has no markers" eval '! grep -q "^<<<<<<<" <<<"$review"'
check "review branch merges the release" git -C "$REPO" merge-base --is-ancestor "$(head_of "$UP" v1.1.0)" fork-update/v1.1.0
check "review state is written" contains "$HOME/.local/state/openbot-fork-update/review" "checks=types-passed"
check "resolved conflict tells a person" contains "$FAKE/notify.log" "waits for review"
check "main is not pushed before review" equal "$(head_of "$ORIGIN" main)" "$before"
rm -f "$FAKE/notify.log"
run_update
status=$?
check "run with a pending review exits 0" equal "$status" 0
check "run with a pending review does not merge again" equal "$(grep -c . "$FAKE/resolver.log")" 1
check "run with a pending review tells a person" contains "$FAKE/notify.log" "waits for review"
git -C "$REPO" merge -q --ff-only fork-update/v1.1.0
run_update
status=$?
check "reviewed merge deploys" equal "$status" 0
check "reviewed merge is checked before the build" contains "$FAKE/out.log" "Merging v1.1.0"
check "reviewed merge stages and switches" contains "$FAKE/switch.log" "^switch"
check "reviewed merge runs the tests before the build" test -f "$FAKE/checks-ran"
check "reviewed merge pushes main" equal "$(head_of "$ORIGIN" main)" "$(head_of "$REPO")"

setup conflict-markers
upstream_release v1.1.0 app.ts $'line one\nupstream line\nline three'
before=$(head_of "$REPO")
echo markers >"$FAKE/resolver-mode"
run_update
status=$?
check "markers left fail the run" equal "$status" 1
check "markers left keep main" equal "$(head_of "$REPO")" "$before"
check "markers left keep the checkout clean" clean
check "markers left push no branch" eval '! origin_has fork-update/v1.1.0'
check "markers left tell a person" contains "$FAKE/notify.log" "needs a person"
check "markers left keep the merge for a person" test -d "$HOME/.cache/openbot-fork-update/merge"

setup conflict-resolver-fails
upstream_release v1.1.0 app.ts $'line one\nupstream line\nline three'
echo fail >"$FAKE/resolver-mode"
run_update
check "failed resolver fails the run" equal "$?" 1
check "failed resolver keeps no branch" eval '! repo_has fork-update/v1.1.0'

setup conflict-extra-file
upstream_release v1.1.0 app.ts $'line one\nupstream line\nline three'
echo extra >"$FAKE/resolver-mode"
run_update
check "resolver that changes another file fails" equal "$?" 1
check "resolver that changes another file keeps no branch" eval '! repo_has fork-update/v1.1.0'

setup conflict-new-file
upstream_release v1.1.0 app.ts $'line one\nupstream line\nline three'
echo newfile >"$FAKE/resolver-mode"
run_update
check "resolver that makes a file fails" equal "$?" 1
check "resolver that makes a file keeps no branch" eval '! repo_has fork-update/v1.1.0'

setup conflict-no-rerere
upstream_release v1.1.0 app.ts $'line one\nupstream line\nline three'
mkdir -p "$REPO/.git/rr-cache"
echo resolve >"$FAKE/resolver-mode"
git -C "$REPO" fetch -q upstream tag v1.1.0
git -C "$REPO" -c rerere.enabled=true merge -q v1.1.0 >/dev/null 2>&1
printf 'line one\nwrong old resolution\nline three\n' >"$REPO/app.ts"
git -C "$REPO" add app.ts
git -C "$REPO" -c rerere.enabled=true commit -q --no-edit
git -C "$REPO" reset -q --hard HEAD~1
run_update
check "recorded resolution run exits 0" equal "$?" 0
review=$(git -C "$REPO" show fork-update/v1.1.0:app.ts 2>/dev/null)
check "recorded resolution is not used" eval '! grep -q "wrong old resolution" <<<"$review"'
check "recorded resolution goes to the resolver" contains "$FAKE/resolver.log" resolve

setup type-fix
upstream_release v1.1.0 lib.ts 'export const value = BROKEN;'
before=$(head_of "$REPO")
echo typefix >"$FAKE/resolver-mode"
run_update
status=$?
check "type fix exits 0" equal "$status" 0
check "type fix keeps main" equal "$(head_of "$REPO")" "$before"
check "type fix keeps a local review branch" repo_has fork-update/v1.1.0
check "type fix is on the review branch" grep -q FIXED <<<"$(git -C "$REPO" show fork-update/v1.1.0:lib.ts)"
check "type fix is its own commit" contains <(git -C "$REPO" log -1 --format=%s fork-update/v1.1.0) "adapt fork code"
check "type fix runs no tests before review" no_file "$FAKE/checks-ran"
check "type fix does not deploy" eval '! contains "$FAKE/switch.log" "^stage"'

setup checks-fail
upstream_release v1.1.0 FAILCHECK 'fails'
before=$(head_of "$REPO")
run_update
status=$?
check "failed checks fail the run" equal "$status" 1
check "failed checks keep main" equal "$(head_of "$REPO")" "$before"
check "failed checks keep a local review branch" repo_has fork-update/v1.1.0
check "failed checks push nothing to origin" eval '! origin_has fork-update/v1.1.0'
rm -f "$FAKE/notify.log"
run_update
check "reminder after failed checks fails the run" equal "$?" 1
check "reminder after failed checks stays urgent" contains "$FAKE/notify.log" "needs a person"
check "failed checks are in the review state" contains "$HOME/.local/state/openbot-fork-update/review" "checks=failed"
check "failed checks do not deploy" eval '! contains "$FAKE/switch.log" "^stage"'
check "failed checks tell a person" contains "$FAKE/notify.log" "needs a person"

setup main-checks-fail
upstream_release v1.1.0 other.txt 'upstream other'
git -C "$REPO" fetch -q upstream tag v1.1.0
git -C "$REPO" merge -q --no-edit v1.1.0
commit_file "$REPO" FAILCHECK fails "fork change that fails"
run_update
check "failing main is not deployed" equal "$?" 1
check "failing main does not stage" eval '! contains "$FAKE/switch.log" "^stage"'

setup dirty-checkout
upstream_release v1.1.0 other.txt 'upstream other'
echo work >"$REPO/work-in-progress.txt"
before=$(head_of "$REPO")
run_update
check "dirty checkout stops the run" equal "$?" 1
check "dirty checkout keeps the work" test -f "$REPO/work-in-progress.txt"
check "dirty checkout does not merge" equal "$(head_of "$REPO")" "$before"
check "dirty checkout makes no merge folder" no_merge_dir

setup protected-conflict
commit_file "$REPO" tsconfig.json '{"fork": true}' "fork tsconfig"
git -C "$REPO" push -q origin main
upstream_release v1.1.0 tsconfig.json '{"upstream": true}'
echo resolve >"$FAKE/resolver-mode"
run_update
check "conflict in a protected file fails the run" equal "$?" 1
check "conflict in a protected file does not call the resolver" no_file "$FAKE/resolver.log"
check "conflict in a protected file keeps no branch" eval '! repo_has fork-update/v1.1.0'

setup link-type-fix
upstream_release v1.1.0 lib.ts 'export const value = BROKEN;'
export OPENBOT_FORK_TYPECHECK='! grep -q BROKEN lib.ts || { echo "link.ts(1,1): error TS2304: BROKEN"; exit 1; }'
echo typefix >"$FAKE/resolver-mode"
run_update
check "type error in a link fails the run" equal "$?" 1
check "type error in a link does not call the resolver" no_file "$FAKE/resolver.log"

setup origin-ahead
upstream_release v1.1.0 other.txt 'upstream other'
OTHER=$W/other
git clone -q "$ORIGIN" "$OTHER"
commit_file "$OTHER" reviewed.txt reviewed "reviewed fork change"
git -C "$OTHER" push -q origin main
run_update
check "origin ahead deploys" equal "$?" 0
check "origin ahead brings the reviewed change" test -f "$REPO/reviewed.txt"

setup origin-diverged
upstream_release v1.1.0 other.txt 'upstream other'
OTHER=$W/other
git clone -q "$ORIGIN" "$OTHER"
commit_file "$OTHER" remote.txt remote "remote change"
git -C "$OTHER" push -q origin main
commit_file "$REPO" local.txt local "local change"
before=$(head_of "$REPO")
run_update
check "diverged main fails the run" equal "$?" 1
check "diverged main is not changed" equal "$(head_of "$REPO")" "$before"
check "diverged main tells a person" contains "$FAKE/notify.log" "diverged"
check "diverged main does not stage" eval '! contains "$FAKE/switch.log" "^stage"'

setup default-claude-account
unset OPENBOT_FORK_RESOLVER
mkdir -p "$HOME/.claude"
touch "$HOME/.claude/.credentials.json"
export OPENBOT_FORK_CLAUDE_HOME="$HOME/.claude"
upstream_release v1.1.0 app.ts $'line one\nupstream line\nline three'
run_update
check "default Claude account fails the run" equal "$?" 1
check "default Claude account is refused" contains "$FAKE/out.log" "default ~/.claude"
check "default Claude account keeps no branch" eval '! repo_has fork-update/v1.1.0'

setup unsigned-claude-account
unset OPENBOT_FORK_RESOLVER
mkdir -p "$W/empty-home"
export OPENBOT_FORK_CLAUDE_HOME="$W/empty-home"
upstream_release v1.1.0 app.ts $'line one\nupstream line\nline three'
run_update
check "unsigned Claude account fails the run" equal "$?" 1
check "unsigned Claude account is refused" contains "$FAKE/out.log" "not signed in"
check "unsigned Claude account keeps no branch" eval '! repo_has fork-update/v1.1.0'

if command -v bwrap >/dev/null 2>&1 && bwrap --ro-bind / / true 2>/dev/null; then
  setup sandbox
  unset OPENBOT_FORK_RESOLVER
  export OPENBOT_FORK_CLAUDE=$BIN/fake-claude
  export OPENBOT_FORK_CLAUDE_HOME=$W/claude-home
  mkdir -p "$W/claude-home/projects" "$W/claude-home/skills"
  printf '{"env":{"CLAUDE_CODE_OAUTH_TOKEN":"sk-ant-oat01-fake"}}' >"$W/claude-home/settings.json"
  touch "$W/claude-home/projects/transcript.txt" "$HOME/secret.txt"
  upstream_release v1.1.0 app.ts $'line one\nupstream line\nline three'
  run_update
  check "sandboxed resolver run exits 0" equal "$?" 0
  probe=$W/claude-home/probe
  check "sandbox keeps node_modules read-only" contains "$probe" "^node_modules=refused"
  check "sandbox refuses new files in node_modules" contains "$probe" "^node_modules_new=refused"
  check "sandbox keeps .git read-only" contains "$probe" "^git_file=refused"
  check "sandbox keeps skills read-only" contains "$probe" "^skills=refused"
  check "sandbox hides Claude transcripts" contains "$probe" "^projects=hidden"
  check "sandbox hides the home folder" contains "$probe" "^home=hidden"
  check "sandbox gets the setup-token" contains "$probe" "^token=given"
  check "sandbox leaves no planted skill" no_file "$W/claude-home/skills/planted"
  check "sandboxed resolver keeps a local review branch" repo_has fork-update/v1.1.0
else
  echo "SKIP: bwrap is not usable here; the sandbox checks did not run." >&2
fi

setup migration-order
export OPENBOT_FORK_MIGRATIONS='cat migrations.txt'
commit_file "$REPO" migrations.txt $'1 base\n2 fork' "fork migrations"
git -C "$REPO" push -q origin main
mkdir -p "$HOME/.local/state/openbot-fork-update"
printf '1 base\n2 upstream\n' >"$HOME/.local/state/openbot-fork-update/migrations"
upstream_release v1.1.0 other.txt 'upstream other'
run_update
check "renumbered migration fails the run" equal "$?" 1
check "renumbered migration is named" contains "$FAKE/out.log" "already ran changed"
check "renumbered migration is not staged" eval '! contains "$FAKE/switch.log" "^stage"'
unset OPENBOT_FORK_MIGRATIONS

setup migration-append
export OPENBOT_FORK_MIGRATIONS='cat migrations.txt'
commit_file "$REPO" migrations.txt $'1 base\n2 fork\n3 new' "fork migrations"
git -C "$REPO" push -q origin main
mkdir -p "$HOME/.local/state/openbot-fork-update"
printf '1 base\n2 fork\n' >"$HOME/.local/state/openbot-fork-update/migrations"
upstream_release v1.1.0 other.txt 'upstream other'
run_update
check "appended migration deploys" equal "$?" 0
check "deploy records the migration order" contains "$HOME/.local/state/openbot-fork-update/migrations" "^3 new"
unset OPENBOT_FORK_MIGRATIONS

setup claude-token
export OPENBOT_CLAUDE_HOME=$W/claude-home OPENBOT_CLAUDE_BIN=$BIN/token-claude
mkdir -p "$OPENBOT_CLAUDE_HOME"
printf '{"theme":"dark"}' >"$OPENBOT_CLAUDE_HOME/settings.json"
printf '#!/bin/bash\n[ "$1" = setup-token ] || [ "$CLAUDE_CODE_OAUTH_TOKEN" = sk-ant-oat01-good ]\n' >"$OPENBOT_CLAUDE_BIN"
chmod +x "$OPENBOT_CLAUDE_BIN"
"$HOSTING/openbot-claude-token" <<<'sk-ant-oat01-bad' >"$FAKE/token.log" 2>&1
check "refused token is not saved" eval '! contains "$OPENBOT_CLAUDE_HOME/settings.json" oat01'
"$HOSTING/openbot-claude-token" <<<'sk-ant-oat01-good' >>"$FAKE/token.log" 2>&1
check "good token is saved" equal "$(jq -r '.env.CLAUDE_CODE_OAUTH_TOKEN + .theme' "$OPENBOT_CLAUDE_HOME/settings.json")" sk-ant-oat01-gooddark
check "token file is private" equal "$(stat -c %a "$OPENBOT_CLAUDE_HOME/settings.json")" 600
check "token is not printed" eval '! contains "$FAKE/token.log" oat01'
"$HOSTING/openbot-claude-token" --remove >/dev/null 2>&1
check "token can be removed" eval '! contains "$OPENBOT_CLAUDE_HOME/settings.json" oat01'
unset OPENBOT_CLAUDE_HOME OPENBOT_CLAUDE_BIN

for protected in .env mise.toml; do
  setup "protected-$protected"
  commit_file "$REPO" "$protected" 'FORK=1' "fork $protected"
  git -C "$REPO" push -q origin main
  upstream_release v1.1.0 "$protected" 'UPSTREAM=1'
  echo resolve >"$FAKE/resolver-mode"
  run_update
  check "conflict in $protected fails the run" equal "$?" 1
  check "conflict in $protected does not call the resolver" no_file "$FAKE/resolver.log"
done

echo "$passed passed, $failed failed"
[ "$failed" = 0 ]
