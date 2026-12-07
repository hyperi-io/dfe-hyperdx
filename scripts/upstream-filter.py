#!/usr/bin/env python3
#  Project:      dfe-hyperdx
#  File:         scripts/upstream-filter.py
#  Purpose:      Apply the fork's commit-message filter to fetched upstream refs
#  Language:     Python
#
#  License:      MIT (inherits upstream hyperdxio/hyperdx)
#  Copyright:    (c) 2026 HYPERI PTY LIMITED
"""Rewrite fetched upstream refs with the same message filter our history carries.

One upstream commit message holds a name we do not carry, so our history was
rewritten with `git filter-repo --replace-message .upstream-message-filter`.
That gave the commit, and every commit after it, a new SHA. Upstream's refs
still hold the originals, so without this step `git merge-base HEAD upstream/main`
falls back to before the rewritten commit and the next sync re-merges everything
since.

Run it straight after every `git fetch upstream`. It copies the fetched refs
into a temporary bare repo, filters them with the same rules file, and fetches
the filtered refs back over the originals. filter-repo's output depends only on
the input commits and the rules, so the SHAs match ours and a second run changes
nothing.

Usage::

    git fetch --tags --force upstream && scripts/upstream-filter.py
    scripts/upstream-filter.py --check    # exit 1 if any ref is still unfiltered

Rewrites `refs/remotes/<remote>/*` and `refs/tags/@hyperdx/*`.

Exit codes: 0 refs are filtered; 1 --check found unfiltered refs, or git failed.
"""

from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
RULES = REPO_ROOT / ".upstream-message-filter"
REMOTE = "upstream"
TAG_PREFIX = "refs/tags/@hyperdx/"
TAG_GLOB = TAG_PREFIX + "*"


def _git(repo: Path, *args: str) -> str:
    """Run git in *repo* and return stdout, raising with stderr on failure."""
    result = subprocess.run(
        ["git", *args],
        cwd=repo,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if result.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} failed:\n{result.stderr.strip()}")
    return result.stdout


def read_refs(repo: Path, remote: str) -> dict[str, str]:
    """Map every ref this script owns to its object id (symbolic refs skipped)."""
    out = _git(
        repo,
        "for-each-ref",
        "--format=%(refname) %(objectname) %(symref)",
        f"refs/remotes/{remote}/",
        TAG_PREFIX,
    )
    refs: dict[str, str] = {}
    for line in out.splitlines():
        parts = line.split(" ")
        if len(parts) == 2 or not parts[2]:
            refs[parts[0]] = parts[1]
    return refs


def _scratch_name(ref: str, remote: str) -> str:
    """Where a ref lives inside the scratch repo: upstream branches become heads."""
    prefix = f"refs/remotes/{remote}/"
    return "refs/heads/" + ref[len(prefix) :] if ref.startswith(prefix) else ref


def filter_refs(
    repo: Path, remote: str, rules: Path, refs: dict[str, str], apply: bool
) -> dict[str, str]:
    """Filter *refs* of *repo* and return them as {refname: filtered objectname}.

    The filtering happens in a scratch repo. With *apply* the result is fetched
    back over the originals, otherwise *repo* is not touched. Each ref is named
    explicitly: a glob would carry the `refs/remotes/<remote>/HEAD` symref back
    as a plain ref.
    """
    names = {ref: _scratch_name(ref, remote) for ref in refs}
    scratch = Path(tempfile.mkdtemp(prefix="upstream-filter-"))
    try:
        bare = scratch / "filter.git"
        _git(scratch, "init", "-q", "--bare", str(bare))
        _git(bare, "fetch", "-q", "--no-tags", str(repo), *(f"+{r}:{n}" for r, n in names.items()))
        _git(bare, "filter-repo", "--force", "--replace-message", str(rules))
        if apply:
            _git(repo, "fetch", "-q", "--no-tags", str(bare), *(f"+{n}:{r}" for r, n in names.items()))
        out = _git(bare, "for-each-ref", "--format=%(refname) %(objectname)")
    finally:
        shutil.rmtree(scratch, ignore_errors=True)
    filtered = dict(line.split(" ") for line in out.splitlines())
    return {ref: filtered[name] for ref, name in names.items() if name in filtered}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--remote", default=REMOTE, help="Upstream remote name.")
    parser.add_argument("--rules", type=Path, default=RULES, help="git-filter-repo rules file.")
    parser.add_argument(
        "--check",
        action="store_true",
        help="Report whether filtering would change any ref, and change none.",
    )
    args = parser.parse_args()

    if not args.rules.is_file():
        print(f"ERROR: rules file {args.rules} not found.", file=sys.stderr)
        return 1
    try:
        before = read_refs(REPO_ROOT, args.remote)
        if not before:
            print(
                f"no refs under refs/remotes/{args.remote}/ - run: git fetch --tags {args.remote}",
                file=sys.stderr,
            )
            return 1
        after = filter_refs(REPO_ROOT, args.remote, args.rules, before, apply=not args.check)
    except RuntimeError as err:
        print(f"ERROR: {err}", file=sys.stderr)
        return 1

    changed = [ref for ref, sha in after.items() if before[ref] != sha]
    if args.check:
        if changed:
            print(f"{len(changed)} upstream refs are unfiltered - run scripts/upstream-filter.py")
            return 1
        print(f"{len(after)} upstream refs are filtered")
        return 0
    print(f"{len(after)} upstream refs, {len(changed)} rewritten")
    return 0


if __name__ == "__main__":
    sys.exit(main())
