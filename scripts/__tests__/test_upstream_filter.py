#!/usr/bin/env python3
#  Project:      dfe-hyperdx
#  File:         scripts/__tests__/test_upstream_filter.py
#  Purpose:      Prove the upstream message filter keeps the merge base
#  Language:     Python
#
#  License:      MIT (inherits upstream hyperdxio/hyperdx)
#  Copyright:    (c) 2026 HYPERI PTY LIMITED
"""Tests for scripts/upstream-filter.py.

A tiny upstream repo has one commit whose message the rules file rewrites. Our
fork is cloned from it and rewritten with the same rules, as the real history
was. The script then has to bring the fetched upstream refs to the same SHAs, so
the merge base survives. Needs `git filter-repo` on PATH.

Run::

    python3 -m unittest discover -s scripts/__tests__ -v
"""

from __future__ import annotations

import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

SOURCE_ROOT = Path(__file__).resolve().parent.parent
RULES = SOURCE_ROOT.parent / ".upstream-message-filter"

DIRTY = "feat: thing (https://linear.app/clickhouse/issue/HDX-3770/some-long-slug)"
CLEAN = "feat: thing (https://linear.app/clickhouse/issue/HDX-3770)"


def git(repo: Path, *args: str) -> str:
    """Run git in *repo*, raising with stderr attached when it fails."""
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
        raise AssertionError(f"git {' '.join(args)}: {result.stderr}")
    return result.stdout.strip()


def commit(repo: Path, name: str, message: str) -> str:
    (repo / name).write_text(name + "\n", encoding="utf-8")
    git(repo, "add", "-A")
    git(repo, "commit", "-qm", message)
    return git(repo, "rev-parse", "HEAD")


@unittest.skipUnless(shutil.which("git-filter-repo"), "git-filter-repo not installed")
class UpstreamFilterTest(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = Path(tempfile.mkdtemp(prefix="upstream-filter-test-"))
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)

        self.upstream = self.dir / "upstream"
        self.upstream.mkdir()
        git(self.upstream, "init", "-q", "-b", "main")
        git(self.upstream, "config", "user.email", "t@dfe.hyperi.io")
        git(self.upstream, "config", "user.name", "t")
        commit(self.upstream, "a", "first")
        commit(self.upstream, "b", DIRTY)
        self.tip = commit(self.upstream, "c", "third")
        git(self.upstream, "tag", "-a", "-m", "release", "@hyperdx/app@1.0.0")

        # Our fork: cloned before the rewrite, so it holds the original SHAs, then
        # rewritten with the same rules file the real history was.
        self.fork = self.dir / "fork"
        git(self.dir, "clone", "-q", str(self.upstream), str(self.fork))
        git(self.fork, "config", "user.email", "t@dfe.hyperi.io")
        git(self.fork, "config", "user.name", "t")
        git(self.fork, "filter-repo", "--force", "--replace-message", str(RULES))
        self.fork_sha = git(self.fork, "rev-parse", "main")

        scripts = self.fork / "scripts"
        scripts.mkdir()
        shutil.copy(SOURCE_ROOT / "upstream-filter.py", scripts)
        shutil.copy(RULES, self.fork / ".upstream-message-filter")
        git(self.fork, "remote", "add", "upstream", str(self.upstream))

    def fetch(self) -> None:
        git(self.fork, "fetch", "-q", "--tags", "--force", "upstream")

    def run_filter(self, *args: str) -> subprocess.CompletedProcess:
        return subprocess.run(
            [str(self.fork / "scripts" / "upstream-filter.py"), *args],
            cwd=self.fork,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
        )

    def merge_base(self) -> str:
        return git(self.fork, "merge-base", "main", "upstream/main")

    def test_rewrite_changes_the_commit(self) -> None:
        """The fixture is meaningful: filtering moves the SHA and the message."""
        self.assertNotEqual(self.fork_sha, self.tip)
        self.assertIn(CLEAN, git(self.fork, "log", "--format=%s", "main"))

    def test_unfiltered_fetch_loses_the_merge_base(self) -> None:
        self.fetch()
        self.assertNotEqual(self.merge_base(), self.fork_sha)

    def test_filter_restores_the_merge_base(self) -> None:
        self.fetch()
        self.assertEqual(self.run_filter().returncode, 0)
        self.assertEqual(self.merge_base(), self.fork_sha)
        self.assertEqual(git(self.fork, "rev-parse", "upstream/main"), self.fork_sha)

    def test_tags_are_filtered(self) -> None:
        self.fetch()
        self.run_filter()
        tagged = git(self.fork, "rev-parse", "@hyperdx/app@1.0.0^{commit}")
        self.assertEqual(tagged, self.fork_sha)

    def test_idempotent(self) -> None:
        self.fetch()
        self.run_filter()
        refs = git(self.fork, "for-each-ref", "refs/remotes/upstream", "refs/tags")
        again = self.run_filter()
        self.assertEqual(again.returncode, 0)
        self.assertIn("0 rewritten", again.stdout)
        self.assertEqual(
            git(self.fork, "for-each-ref", "refs/remotes/upstream", "refs/tags"), refs
        )

    def test_check_mode(self) -> None:
        self.fetch()
        self.assertEqual(self.run_filter("--check").returncode, 1)
        # --check leaves the refs alone.
        self.assertEqual(git(self.fork, "rev-parse", "upstream/main"), self.tip)
        self.run_filter()
        self.assertEqual(self.run_filter("--check").returncode, 0)

    def test_next_sync_merges_only_new_commits(self) -> None:
        self.fetch()
        self.run_filter()
        # Upstream moves on, and a plain re-fetch brings the original SHAs back.
        commit(self.upstream, "d", "fourth")
        self.fetch()
        self.run_filter()
        self.assertEqual(self.merge_base(), self.fork_sha)
        self.assertEqual(git(self.fork, "rev-list", "--count", "main..upstream/main"), "1")
        git(self.fork, "merge", "-q", "--no-edit", "upstream/main")


if __name__ == "__main__":
    unittest.main()
