#!/usr/bin/env bash
# Touch boundary (SC-009): this feature may create or edit only dotnet-server/, specs/052-dotnet-server/ and,
# optionally, .github/workflows/dotnet-server-ci.yml. It also allows exactly ONE other path,
# .specify/memory/constitution.md, which the owner amended to 5.0.0 on 2026-12-17; it is allow-listed by that exact
# name, so any other path under .specify/ still fails.
#
# The base is a COMMIT, recorded in tools/boundary-base.txt (override with BOUNDARY_BASE_FILE). `git merge-base HEAD
# main` looks right and is wrong from a feature branch: it lists every file the branch has changed since it left
# main (from branch 051 that is 280 files), none of which this feature touched.
#
# The set checked is the UNION of
#   git diff --name-only <base>              committed, staged and unstaged changes to tracked files, and
#   git ls-files --others --exclude-standard files git does not track yet
# because `git diff` never shows an untracked file: a brand-new server/src/new.ts would otherwise pass.
#
# A check that cannot run must not pass quietly where it matters. With no usable base it prints
# "BOUNDARY CHECK SKIPPED: <why>" and exits 0 on a laptop, but exits 1 when CI is set.
#
# Written for bash 3.2 (the macOS default): no associative arrays, and no bare "${empty[@]}" under set -u.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
base_file="${BOUNDARY_BASE_FILE:-$here/boundary-base.txt}"

in_ci() {
  case "${CI:-}" in
    ''|0|false|FALSE|False) return 1 ;;
    *) return 0 ;;
  esac
}

skip() {
  echo "BOUNDARY CHECK SKIPPED: $1"
  if in_ci; then
    echo "CI is set, so a check that did not run is a failure." >&2
    exit 1
  fi
  exit 0
}

repo="$(git rev-parse --show-toplevel 2>/dev/null)" || skip "not inside a git repository"
cd "$repo"

[ -f "$base_file" ] || skip "no base file at $base_file"

# First line that is neither blank nor a comment.
base="$( (grep -vE '^[[:space:]]*(#|$)' "$base_file" || true) | head -n 1 | tr -d '[:space:]')"
[ -n "$base" ] || skip "$base_file names no commit"

# The value goes to git, so it must look like a commit id and nothing else (never an option).
case "$base" in
  *[!0-9a-f]*) skip "'$base' in $base_file is not a commit id" ;;
esac
[ "${#base}" -ge 7 ] && [ "${#base}" -le 40 ] || skip "'$base' in $base_file is not a commit id"

git cat-file -e "${base}^{commit}" 2>/dev/null || skip "commit $base is not in this repository"
git merge-base --is-ancestor "$base" HEAD 2>/dev/null || skip "commit $base is not an ancestor of HEAD"

is_allowed() {
  case "$1" in
    dotnet-server/*|specs/052-dotnet-server/*) return 0 ;;
    .github/workflows/dotnet-server-ci.yml) return 0 ;;
    .specify/memory/constitution.md) return 0 ;;
  esac
  return 1
}

violations=""
checked=0
seen=""

consider() {
  # NUL-separated input (-z) so a path with a space or a newline is one path; --no-renames so a file moved OUT of
  # a protected folder is reported under its old name as well as its new one.
  local path
  while IFS= read -r -d '' path; do
    case "
$seen
" in
      *"
$path
"*) continue ;;
    esac
    seen="$seen
$path"
    checked=$((checked + 1))
    if ! is_allowed "$path"; then
      violations="$violations
  $path"
    fi
  done
}

consider < <(git diff -z --name-only --no-renames "$base" --)
consider < <(git ls-files -z --others --exclude-standard)

if [ -n "$violations" ]; then
  echo "BOUNDARY VIOLATION: paths outside dotnet-server/ and specs/052-dotnet-server/ (changed or untracked since ${base:0:9}):"
  printf '%s\n' "${violations#$'\n'}"
  exit 1
fi

echo "boundary ok: $checked path(s) changed or untracked since ${base:0:9}, all inside the allowed set"
