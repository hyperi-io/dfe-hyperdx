# dfe-hyperdx - a long-lived FORK of hyperdxio/hyperdx

**Two kinds of change.** DFE features are permanent and live in merged history,
which rerere replays. Security fixes, scanner advisories included, are temporary
and made per release after the upstream sync, in the generated `security/` layer
and never by hand in `package.json`, `yarn.lock` or an upstream file - see
[docs/fork/sync-cycle.md](docs/fork/sync-cycle.md) "Adding a security fix".

## STOP - the governing rule

**MINIMISE what we change in ANYTHING that comes from upstream.** Upstream
HyperDX moves fast enough on its own - we do not want to be managing small fry
on top of it. Fewer touched upstream files means cheaper syncs, full stop.

**EVERYTHING we do to this fork must work with `git rerere`. Any exception must
be identified, documented AND tooled - otherwise the whole sync process breaks
down.**

This repo merges upstream HyperDX repeatedly, forever. Every edit to a pristine
upstream file becomes permanent merge-conflict surface. Getting this wrong does
NOT fail loudly - it silently makes every future upstream sync more expensive,
and the damage is only felt months later by whoever runs the sync.

## Three questions, before EVERY change

Ask them in order, every time, and prefer the answer that touches upstream least:

1. **Do I really need it?** The best change is the one not made.
2. **Can it be smaller and simpler?**
3. **Can it be done with less upstream drift risk?**

This is aimed squarely at you. Models routinely go overboard here: given a small
brief they return a large diff, because a large diff looks like effort. In this
repo it is not effort, it is a bill someone else pays on every future sync. A
change that touches no upstream file is free; one that touches an upstream file
is owed forever.

The same three questions apply to REMOVING surface. If a sync leaves one of our
deltas identical to upstream again, delete the catalogue entry - the file is
pristine and holding it on the list costs a check for nothing.

## If you change ONE thing about how you work here

**You are about to make the edit bigger than it needs to be.** Every model that
touches this repo does the same thing: it opens the upstream file, rewrites the
function body to do the new thing, and moves on. That edit works, passes tests,
and quietly costs a hand-resolve on every upstream sync forever.

The cheap edit is almost always available. Before you change an upstream file,
in this order:

1. **Can it go under `dfe/` entirely?** Then it costs NOTHING. Do that.
2. **Can the upstream file change by ONE TOKEN?** Write the logic in `dfe/`,
   give your function the SAME SIGNATURE as upstream's, and swap the identifier
   at the call site. `foo(a, b, c)` becomes `dfeFoo(a, b, c)` - the argument
   list stays byte-identical, so if upstream changes the arguments the conflict
   is trivial instead of structural.
3. **Can it be an ADDITION next to a brace?** An `else if` appended to an
   existing block merges cleanly far more often than a modified line does.
4. **Only then**, edit in place - and catalogue it.

Worked example, from a real fix in this repo. We needed native ClickHouse JSON
columns coerced with `toString()`. The first attempt rewrote
`buildJSONExtractQuery`'s body in `DBRowJsonViewer.tsx` and edited upstream's
test expectations: 53 insertions across the two files upstream churns hardest.
The same behaviour, done as rule 2 plus rule 3, is 15 insertions, leaves the
function and the whole test file pristine, and took one upstream test file OFF
the surface list. Same feature. A quarter of the cost, forever.

**Never put our assertions in an upstream test file.** Upstream test files gain
cases constantly, so a delta there is the most expensive kind and buys us
nothing - upstream has no stake in our tests. They go in a `dfe/__tests__/`
directory. `.githooks/fork-surface-check.py --audit` lists the ones that still
need migrating.

## The rules

1. **New code goes under a `dfe/` directory.** Zero conflict risk, because those
   paths do not exist upstream:
   `packages/api/src/dfe/**`, `packages/app/src/dfe/**`,
   `packages/app/src/theme/themes/dfe/**`. This is the default - prefer it.

2. **Editing an upstream file in place is an EXCEPTION.** The `.dfe[CHG]` shadow
   convention is RETIRED - we modify in place now, so those files ARE our
   conflict surface. An exception is only legitimate when it is:
   - **identified** - you know you are touching a pristine upstream file,
   - **documented** - listed in the catalogue in [docs/fork/what-we-changed.md](docs/fork/what-we-changed.md) with why,
   - **tooled** - matched by an entry in `.fork-surface` so the guard passes.

3. **NEVER bulk-reformat or mass-autofix upstream files.** A repo-wide formatter
   or lint `--fix` is the worst case for rerere: it rewrites lines we do not
   own, so upstream's next change to that file no longer matches the recorded
   conflict preimage and you get a FRESH hand-resolve every sync, forever.
   Prefer excluding upstream paths from the tool (`.oxfmtrc.json`
   ignorePatterns, oxlint ignores) over reformatting them to satisfy a gate.

4. **`git rerere` is enabled** (`rerere.enabled` + `rerere.autoupdate`). It
   replays a recorded resolution ONLY when the conflict preimage matches
   exactly. It does not understand our intent and does not prove the replayed
   result still behaves correctly. The test gate is the real guarantee.

5. **A sync needs a person's go-ahead ([docs/fork/sync-cycle.md](docs/fork/sync-cycle.md)): never start or schedule one unasked, and never merge upstream onto `main` by hand.**
   `.github/workflows/upstream-sync.yml` runs the merge on a bot branch, lets
   rerere replay, runs build + test, then opens a PR. `main` is never touched
   directly.

6. **A security fix is TEMPORARY and must never be committed in place.** Upstream
   ships their own within weeks, so a fix committed into an upstream file is
   permanent conflict surface for something we expect to delete - and it lands in
   `package.json`'s `resolutions` block, which upstream churns for their own
   security pins. Declare it instead:
   - a dependency pin -> an entry in `security/overrides.yaml`
   - a code fix -> a patch in `security/patches/`

   Both are GENERATED into the tree, stripped before an upstream merge and
   rebuilt after (`scripts/security-override.py --unapply` / `--apply`), so they
   never reach rerere. Our PERMANENT features are the opposite and DO belong in
   merged history. The test is lifetime, not size.

## Mechanical guard + the tools

Run this ONCE per clone (rerere and the hook are per-clone git config, so a
fresh clone, a container and an agent sandbox all start unprotected):

```sh
./scripts/fork-setup.sh
```

Then:

```sh
.githooks/fork-surface-check.py            # staged changes (runs as pre-commit)
.githooks/fork-surface-check.py --base origin/main   # a range, as CI does
.githooks/fork-surface-check.py --drift    # what has upstream moved under us?
.githooks/fork-surface-check.py --audit    # what is catalogued that should not be?
```

`--drift` is the one to run before starting work. It answers "has upstream
touched anything I hold a delta in", which is the cheap moment to shrink that
delta - long before a sync turns it into a conflict. CI runs it daily
(`upstream-drift.yml`) and posts the result to the run summary.

The guard blocks by default and runs in CI (`fork-surface.yml`), so the local
hook is a convenience rather than the control. `FORK_SURFACE_WARN=1` downgrades
it to a warning when you genuinely need to land an exception - add the path to
`.fork-surface` and FORK.md in the same commit.

## Our files get our standards, upstream's stay untouched

This applies to DOCS as much as code, and it is the rule that decides where a
new file goes:

- **Ours** - `docs/`, `packages/**/dfe/**`, `scripts/`, `security/`,
  `.githooks/`, and the workflows we own. HyperI standards apply in full:
  lowercase-kebab under `docs/`, mermaid over prose, ASCII only, ADRs for
  decisions.
- **Upstream's** - `agent_docs/`, `AGENTS.md`, `MCP.md`, `LOCAL.md`,
  `DEPLOY.md`, `CONTRIBUTING.md`, and everything under `packages/` outside a
  `dfe/` directory. Leave them exactly as upstream ships them. Applying our
  conventions there buys nothing and creates conflict surface on every sync.

`README.md` and `CLAUDE.md` are the two shared files: both exist upstream, both
carry a small catalogued delta, both are listed in `.fork-surface`.

**Never put a new doc of ours at the repo root.** It goes under `docs/`.

Full model and change catalogue: [docs/fork/](docs/fork/README.md). How to run a
sync: [docs/fork/sync-cycle.md](docs/fork/sync-cycle.md).

@AGENTS.md
