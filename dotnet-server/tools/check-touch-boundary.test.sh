#!/usr/bin/env bash
# Proves tools/check-touch-boundary.sh does what its header says, in a throwaway git repository, so no real file is
# touched. Every "must fail" case has a counter-assertion elsewhere in this file that the same script PASSES for a
# clean or an allowed change: a checker that always fails would otherwise satisfy every failing case.
#
# Run: bash dotnet-server/tools/check-touch-boundary.test.sh        (exit 0 when every case holds)
set -uo pipefail

script="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/check-touch-boundary.sh"
work="$(mktemp -d "${TMPDIR:-/tmp}/boundary-test.XXXXXX")"
trap 'rm -rf "$work"' EXIT

failures=0
cases=0

pass() { cases=$((cases + 1)); echo "  ok   $1"; }
fail() { cases=$((cases + 1)); failures=$((failures + 1)); echo "  FAIL $1"; [ -n "${2:-}" ] && echo "       $2"; }

git_() { git -C "$work/repo" -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false "$@"; }

write() { mkdir -p "$(dirname "$work/repo/$1")"; printf '%s\n' "${2:-x}" > "$work/repo/$1"; }

new_repo() {
  rm -rf "$work/repo" && mkdir -p "$work/repo"
  git -C "$work/repo" init -q -b main
  write server/src/app.ts "app"
  write package-lock.json "{}"
  write packages/contracts/src/errors.ts "errors"
  write .github/workflows/deploy-server.yml "deploy"
  write .specify/templates/plan-template.md "tpl"
  write .specify/memory/constitution.md "constitution"
  write dotnet-server/README.md "readme"
  write specs/052-dotnet-server/spec.md "spec"
  git_ add -A && git_ commit -q -m base
  base="$(git_ rev-parse HEAD)"
  printf '# base\n%s\n' "$base" > "$work/base.txt"
}

# run [VAR=value ...]: runs the checker inside the throwaway repo, output in $out, exit code in $code. CI is removed
# from the inherited environment first, so the cases mean the same thing on a laptop and in a CI job.
run() {
  out="$(cd "$work/repo" && env -u CI BOUNDARY_BASE_FILE="${BASEFILE:-$work/base.txt}" "$@" bash "$script" 2>&1)"
  code=$?
}

expect_fail_naming() {   # <description> <path that must be named in the output>
  if [ "$code" -ne 0 ] && printf '%s' "$out" | grep -qF -- "$2"; then pass "$1"
  else fail "$1" "exit=$code output: $out"; fi
}
expect_pass() {          # <description>
  if [ "$code" -eq 0 ] && ! printf '%s' "$out" | grep -q "VIOLATION"; then pass "$1"
  else fail "$1" "exit=$code output: $out"; fi
}

echo "boundary check: forbidden paths fail"
new_repo; write server/src/app.ts "changed";                 run; expect_fail_naming "a CHANGED server/src/app.ts"        server/src/app.ts
new_repo; write server/src/new.ts "brand new";               run; expect_fail_naming "an UNTRACKED server/src/new.ts"     server/src/new.ts
new_repo; write package-lock.json '{"x":1}';                  run; expect_fail_naming "package-lock.json"                  package-lock.json
new_repo; write packages/contracts/src/errors.ts "changed";  run; expect_fail_naming "packages/contracts/src/errors.ts"    packages/contracts/src/errors.ts
new_repo; write .github/workflows/deploy-server.yml "x";     run; expect_fail_naming ".github/workflows/deploy-server.yml" .github/workflows/deploy-server.yml
new_repo; write .specify/templates/plan-template.md "x";     run; expect_fail_naming ".specify/templates/plan-template.md (only constitution.md is allowed under .specify/)" .specify/templates/plan-template.md
new_repo; git_ rm -q server/src/app.ts;                       run; expect_fail_naming "a DELETED server file"              server/src/app.ts
new_repo; write server/src/app.ts "committed later"; git_ commit -qam "later"; run; expect_fail_naming "a COMMITTED change after the base" server/src/app.ts
new_repo; git_ mv server/src/app.ts dotnet-server/app.ts;    run; expect_fail_naming "a file MOVED out of server/ (old path reported)" server/src/app.ts
new_repo; write "server/src/with space.ts" "x";              run; expect_fail_naming "an untracked path with a space"      "server/src/with space.ts"
new_repo; write .specify/memory/other.md "x";                run; expect_fail_naming "another file in .specify/memory/ (allow-listed by exact name only)" .specify/memory/other.md

echo "boundary check: allowed paths and a clean tree pass (the counter-assertions)"
new_repo;                                                     run; expect_pass "a clean tree"
new_repo; write dotnet-server/README.md "changed";           run; expect_pass "dotnet-server/README.md"
new_repo; write dotnet-server/src/new.cs "new";              run; expect_pass "an UNTRACKED file under dotnet-server/"
new_repo; write specs/052-dotnet-server/spec.md "changed";   run; expect_pass "specs/052-dotnet-server/spec.md"
new_repo; write .specify/memory/constitution.md "5.0.0";     run; expect_pass ".specify/memory/constitution.md"
new_repo; write .github/workflows/dotnet-server-ci.yml "ci"; run; expect_pass ".github/workflows/dotnet-server-ci.yml (optional)"
new_repo; write dotnet-server/a.cs "a"; git_ add -A; git_ commit -qm feat; run; expect_pass "a COMMITTED change under dotnet-server/"
# One bad path among good ones must still fail: the check is not satisfied by the good majority.
new_repo; write dotnet-server/a.cs "a"; write specs/052-dotnet-server/b.md "b"; write server/src/x.ts "x"; run; expect_fail_naming "one forbidden path among allowed ones" server/src/x.ts

echo "boundary check: an unusable base is skipped loudly, and fails under CI"
new_repo; BASEFILE="$work/missing.txt" run
if [ "$code" -eq 0 ] && printf '%s' "$out" | grep -q "^BOUNDARY CHECK SKIPPED: no base file"; then pass "a missing base file prints the skip line and exits 0"; else fail "missing base file" "exit=$code output: $out"; fi
BASEFILE="$work/missing.txt" run CI=1
if [ "$code" -eq 1 ] && printf '%s' "$out" | grep -q "BOUNDARY CHECK SKIPPED"; then pass "the same missing base file exits 1 under CI=1"; else fail "missing base file under CI" "exit=$code output: $out"; fi

printf '# unknown\n%s\n' "0123456789abcdef0123456789abcdef01234567" > "$work/unknown.txt"
BASEFILE="$work/unknown.txt" run
if [ "$code" -eq 0 ] && printf '%s' "$out" | grep -q "BOUNDARY CHECK SKIPPED: commit .* is not in this repository"; then pass "an unknown commit prints the skip line and exits 0"; else fail "unknown commit" "exit=$code output: $out"; fi
BASEFILE="$work/unknown.txt" run CI=1
if [ "$code" -eq 1 ]; then pass "the same unknown commit exits 1 under CI=1"; else fail "unknown commit under CI" "exit=$code output: $out"; fi

new_repo; git_ checkout -q -b side; write dotnet-server/side.cs "s"; git_ add -A; git_ commit -qm side; side="$(git_ rev-parse HEAD)"; git_ checkout -q main
printf '%s\n' "$side" > "$work/side.txt"
BASEFILE="$work/side.txt" run
if [ "$code" -eq 0 ] && printf '%s' "$out" | grep -q "is not an ancestor of HEAD"; then pass "a commit that is not an ancestor of HEAD is skipped"; else fail "non-ancestor commit" "exit=$code output: $out"; fi

printf '%s\n' "--upload-pack=evil" > "$work/option.txt"
BASEFILE="$work/option.txt" run
if [ "$code" -eq 0 ] && printf '%s' "$out" | grep -q "is not a commit id"; then pass "a base that looks like a git option is refused before it reaches git"; else fail "option-shaped base" "exit=$code output: $out"; fi

# CI must not turn a CLEAN, USABLE check into a failure.
new_repo; run CI=1;                                          expect_pass "CI=1 with a usable base and a clean tree still passes"
new_repo; write server/src/app.ts "changed"; run CI=true;    expect_fail_naming "CI=true with a violation still fails for the violation" server/src/app.ts

echo
if [ "$failures" -eq 0 ]; then echo "all $cases cases hold"; exit 0; fi
echo "$failures of $cases cases FAILED"
exit 1
