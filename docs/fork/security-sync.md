# Security sync log

<!-- doc-age: history -->

Reference log. Append-only, one dated section per sync, and the sections are
meant to be long - the detail IS the artefact. Do not compress old entries to
meet a length ceiling.

What we learn about the inherited dependency tree, each time we look at it.

Upstream's tree is not ours. We get a pile of alerts against it every sync, and
almost none of them are real here. This file is where the reasoning lives so we
do not redo it from scratch every time. Add a dated section each sync. Do not
delete old ones - a finding that stopped being true is worth knowing about.

Read `security/overrides.yaml` first for the bar an entry has to clear.

<details><summary>Contents</summary>

- [How to tell if an alert is real](#how-to-tell-if-an-alert-is-real)
- [2026-08-26 - first full pass](#2026-08-26---first-full-pass)
- [2026-08-27 - what an upstream merge puts back](#2026-08-27---what-an-upstream-merge-puts-back)
- [2026-09-04 - npm's advisory endpoint is browning out, so the gate is a coin toss](#2026-09-04---npms-advisory-endpoint-is-browning-out-so-the-gate-is-a-coin-toss)
- [2026-09-21 - a fresh 26, and two verdicts that had gone stale under us](#2026-09-21---a-fresh-26-and-two-verdicts-that-had-gone-stale-under-us)
- [2026-09-25 - npm's advisory endpoint answers again, so audit is blocking again](#2026-09-25---npms-advisory-endpoint-answers-again-so-audit-is-blocking-again)
- [2026-09-27 - image-size, and the copy Dependabot cannot see](#2026-09-27---image-size-and-the-copy-dependabot-cannot-see)
- [2026-10-01 - four claims the dismissals stood on, and the tar critical](#2026-10-01---four-claims-the-dismissals-stood-on-and-the-tar-critical)
- [2026-10-01 - axios, webpack-dev-middleware, and seven comments that named the wrong copy](#2026-10-01---axios-webpack-dev-middleware-and-seven-comments-that-named-the-wrong-copy)
- [2026-10-06 - the 2.40.0 sync](#2026-10-06---the-2400-sync)
- [2026-10-07 - nx 23.1.1, two new advisories](#2026-10-07---nx-2311-two-new-advisories)
- [2026-10-09 - twenty alerts, eight moved by lockfile](#2026-10-09---twenty-alerts-eight-moved-by-lockfile)
- [2026-10-09 - next 16.3.8, and handlebars held by the age gate](#2026-10-09---next-1638-and-handlebars-held-by-the-age-gate)
- [2026-10-10 - handlebars 4.7.10](#2026-10-10---handlebars-4710)
- [2026-10-21 - follow-redirects and klauspost/compress](#2026-10-21---follow-redirects-and-klauspostcompress)
- [2026-10-24 - next 16.4.2, storybook 10.6.2, ip-address 10.7.4](#2026-10-24---next-1642-storybook-1062-ip-address-1074)
- [2026-10-24 - body-parser and zod, the two the age gate and the major split](#2026-10-24---body-parser-and-zod-the-two-the-age-gate-and-the-major-split)
- [2026-10-24 - the patch guard, the last two body-parser mounts, a zod OOM, and four osv packages](#2026-10-24---the-patch-guard-the-last-two-body-parser-mounts-a-zod-oom-and-four-osv-packages)
- [2026-10-25 - the last two osv-scanner rows recorded](#2026-10-25---the-last-two-osv-scanner-rows-recorded)
- [2026-10-28 - body-parser 1.20.9 pinned, patch 0003 dropped](#2026-10-28---body-parser-1209-pinned-patch-0003-dropped)
- [2026-10-29 - undici pinned, qs and deepmerge recorded](#2026-10-29---undici-pinned-qs-and-deepmerge-recorded)
- [2026-11-02 - follow-redirects 1.16.2 pinned, glob and minimatch recorded](#2026-11-02---follow-redirects-1162-pinned-glob-and-minimatch-recorded)
- [2026-11-11 - mongoose 6.13.12 pinned, fast-xml-parser recorded](#2026-11-11---mongoose-61312-pinned-fast-xml-parser-recorded)
- [2026-11-16 - the 2.45.0 sync, re-resolved](#2026-11-16---the-2450-sync-re-resolved)
- [2026-12-02 - http-proxy-middleware 4.2.2 pinned, tar and the rest recorded](#2026-12-02---http-proxy-middleware-422-pinned-tar-and-the-rest-recorded)
- [2026-12-09 - two mongodb driver advisories, neither reachable](#2026-12-09---two-mongodb-driver-advisories-neither-reachable)
- [2026-12-11 - mongodb OIDC ENVIRONMENT advisory, not reachable](#2026-12-11---mongodb-oidc-environment-advisory-not-reachable)
- [2026-12-20 - semver range ReDoS, and Go and busybox CVEs in images we don't publish](#2026-12-20---semver-range-redos-and-go-and-busybox-cves-in-images-we-dont-publish)
- [2026-12-22 - glob ignore bypass, not reachable](#2026-12-22---glob-ignore-bypass-not-reachable)
- [2026-12-22 - papaparse 5.7.2 pinned, parse5 recorded, neither reachable](#2026-12-22---papaparse-572-pinned-parse5-recorded-neither-reachable)
- [2026-12-23 - es-toolkit, domutils and hono, none reachable](#2026-12-23---es-toolkit-domutils-and-hono-none-reachable)

</details>

## How to tell if an alert is real

Three questions, in order. Most alerts die on the first one.

### 1. Is the package even in the image?

The published image is the root `Dockerfile` (`.hyperi-ci.yaml`
`release.container`), and its `prod_deps` stage installs the `node_modules`:

```sh
&& rm -rf node_modules && yarn workspaces focus @hyperdx/api --production
```

The image carries the api's PRODUCTION tree. Every devDependency and the cli and
hdx-eval workspaces are gone. Two things ship beside it, each a line in the
`app_tree` stage: Next's standalone trace, which carries the server-side
dependencies Next traces, sharp among them, and
`packages/common-utils/node_modules` from the full install. The `prod` stage
deletes the base image's own package managers.
`docker/hyperdx/Dockerfile` runs the same focus for upstream's image, which we
do not publish.

So `yarn.lock` proves nothing. Neither does GitHub's `scope` field - it reads
the lockfile, not the image, and it will happily tell you a build tool is
runtime.

To check it properly:

```sh
yarn workspaces focus @hyperdx/api --production
fd --max-depth 1 -t d . node_modules --format '{/}'
yarn install          # put the dev tree back when you are done
```

That reads the focus only. The Next trace needs a Next build or the published
image.

### 2. If it IS in the image, does our code reach the vulnerable function?

Not "do we depend on it". Does the advisory's actual sink get called. Read the
advisory, find the function, then find the call.

`yarn why <pkg>` gives you the parents. If every parent is build tooling, stop.

### 3. If the sink is live, can an attacker get to it?

Write down the path. If you cannot write it down, it is not a vector. "npm audit
says high" is not a vector.

---

## 2026-08-26 - first full pass

99 open alerts. 2 critical, 58 high, 35 moderate, 4 low. Nobody had been through
them, and the audit gate in `.hyperi-ci.yaml` was set to `warn`, so none of them
had ever failed a build.

### The one number that mattered

Full install is 2691 packages. The api production closure is **331**.

Of the 38 packages carrying alerts, **21** are in the image:

ajv, bn.js, cross-spawn, fast-uri, fast-xml-parser, hono, ip-address, lodash,
path-to-regexp, picomatch, protobufjs, qs, semver, systeminformation, uuid,
`@hono/node-server`, and five `@opentelemetry/*`.

The other 17 are not. That kills most of the backlog in one go, including the
biggest clusters - tar (12 alerts), minimatch (9), js-yaml (4), postcss (4),
nanoid (3).

**Final tally: 1 real out of 99** - systeminformation, pinned. Everything else
is absent from the image, outside its vulnerable range in one direction or the
other, or has no path an attacker can take.

protobufjs was the last one standing and it went too, on the advisory's own
wording rather than on anything we did.

### tar - both criticals were not what they looked like

**#213, GHSA-23hp-3jrh-7fpw, critical.** Vulnerable `<= 7.5.18`, we have 6.2.1,
so in range. GitHub says `scope: runtime`.

It is not runtime. `yarn why tar` gives `cacache` and `node-gyp`, and `node-gyp`
only comes in through `evp_bytestokey` and `fsevents`. That is install-time
native-build tooling. It is gone by the time the image is built, and it is
absent from the 331.

Twelve tar alerts, all the same story. Re-traced and cleared by lockfile in the
2026-10-01 section.

### protobufjs - the one critical that IS real

**#97, GHSA-xq3m-2v4x-88gg, critical.** Vulnerable `< 7.5.5` and
`>= 8.0.0, < 8.0.1`.

Four copies in the tree, and only one is in range:

| Pulled by                                                         | Version    | In range |
| ----------------------------------------------------------------- | ---------- | -------- |
| `@hyperdx/api`, declared directly                                 | 7.6.5      | no       |
| `@grpc/proto-loader`                                              | 7.6.2      | no       |
| `@opentelemetry/otlp-transformer`                                 | 7.5.8      | no       |
| `@hyperdx/browser` -> `@hyperdx/otel-web-session-recorder@0.16.2` | **6.11.4** | **yes**  |

`@hyperdx/browser` is imported at `DBSearchPage.tsx:28`, `AppNav.tsx` and
`AppNavFeedback.tsx`, but the old copy never reaches the browser.
`@hyperdx/browser` 0.22.1 ships a prebuilt bundle with `protobufjs/minimal`
inlined and no external `require`, so the `node_modules` copy ships nowhere.
Corrected 2026-10-01 - this line first said the old copy went into the frontend
bundle.

The vulnerable copy is a transitive of a HyperDX package we do not control, so
there is nothing to bump directly. No `resolutions` entry was needed though. A
lockfile re-resolve inside the recorder's own `~6.11.2` range moved it to 6.11.6
(#114), which carries the type-name filter. Corrected 2026-10-01 - this
paragraph first said a `resolutions` pin was the only way.

**Then read the advisory properly, and it clears itself.** Its own text:

> Applications that only decode messages using trusted, application-defined
> schemas are not directly affected by this issue.

The preconditions are explicit - the attacker has to control a protobuf
definition or JSON DESCRIPTOR, and it has to be loaded through protobufjs
reflection APIs. The session recorder serialises OTLP telemetry against a fixed
schema compiled into the bundle. It never loads a descriptor from anywhere, let
alone an untrusted one.

So NOT reachable, and no pin needed. Which is the good outcome, because the pin
was the dangerous one: `resolutions` would have forced every copy to 7.x while
the recorder asks for `~6.11.2`, a major bump on a transitive of a package we do
not control.

The lesson worth keeping: "critical" plus "the vulnerable version is in our
tree" got this to the top of the list, and the thing that actually settled it
was two sentences in the advisory's own Impact section. Read those before
reaching for a pin.

For completeness, the init path is conditional anyway - `pages/_app.tsx:159`
only calls `HyperDX.init()` outside local mode and only when `/api/config`
returns an `apiKey`. That was not needed to clear it.

### systeminformation - pinned, and the tool then called it redundant

**#199 and #150, both high, command injection in `networkInterfaces()`.**

This one is reached. `packages/api/src/index.ts` instantiates
`@opentelemetry/host-metrics`, which requires `systeminformation/lib/network`
(`si.js:22`) and calls `networkStats()` on the metrics timer. `networkStats()`
calls `networkInterfaces()` at `network.js:1302` and `:1518`.

Where it stops: the source is host-local, not remote. Both advisories need the
attacker to already control host network config - a NetworkManager profile name,
or a `source` directive in `/etc/network/interfaces`. In a container that is
root-equivalent already. So it only escalates privilege, and it does not clear
the bar outright.

Pinned anyway at `^5.31.7`, because upstream already carries systeminformation
in `resolutions`, so we raise an existing key instead of adding conflict
surface. Lockfile moved 5.30.7 -> 5.33.1.

**The wart, and it will bite again.** Straight after applying it,
`scripts/security-override.py --check` reported the pin REDUNDANT and told us to
delete it. It compares our floor against the lockfile resolution that OUR OWN
PIN just produced, so it cannot tell an upstream fix from ours. `--verify` is
the one CI gates on and it is correct. Do not act on `--check` calling a fresh
pin redundant.

### ip-address - the one remote advisory, closed

**#248, high, SSRF via leading-zero octets read as decimal.**

Lands exactly on `packages/api/src/utils/validators.ts:34` `isPrivateIp()`,
which is the SSRF guard for user-supplied webhook URLs. That is the one
unauthenticated remote vector in the whole set.

Already fixed: `packages/api/package.json:48` declares `ip-address ^10.3.1` and
the lock resolves 10.3.1, above the `<= 10.3.0` range. The still-vulnerable
10.1.0 and 9.0.5 copies sit under `socks-proxy-agent` and are never reached from
`isPrivateIp`.

**Re-check this one every sync.** If a merge ever drags that declaration back
below 10.3.1 it becomes a real remote SSRF immediately.

### Watch the scoped packages - a top-level listing misses them

First pass at "what is in the image" listed `node_modules` one level deep and
came back with 15 packages. That was wrong: a scoped package sits at
`node_modules/@scope/name`, so `@opentelemetry/core` reads as `@opentelemetry`
and never matches. Depth 2 is the real number - **21**, not 15.

Six more turned out to be in the image: `@hono/node-server` and five
`@opentelemetry/*`. Only `@babel/runtime` was absent.

### The OpenTelemetry six

Five of the six are inside their vulnerable ranges, so version alone does not
clear them. `packages/api/src/index.ts` starts metrics only:

```ts
const meterProvider = new MeterProvider({
  readers: [getHyperDXMetricReader()],
});
const hostMetrics = new HostMetrics({ meterProvider });
hostMetrics.start();
```

That is not the whole process though. `packages/api/bin/hyperdx` starts the api
and every task with `node -r @hyperdx/node-opentelemetry/build/src/tracing`, and
that preload calls `initSDK()`. Whenever `HYPERDX_API_KEY` or
`OTEL_EXPORTER_OTLP_HEADERS` is set it builds a `NodeSDK` with a tracer
provider, the auto-instrumentations (HTTP included) and the default propagators,
tracecontext plus baggage. With neither set it logs "OpenTelemetry SDK
initialization skipped" and starts nothing.

Corrected 2026-10-01. This section first said there was no `NodeSDK`, no tracer
provider, no HTTP instrumentation and no propagators. The 2026-10-01 section
below has the trace.

| Alert         | Package                                                   | Have            | Range               | Why it does not bite                                                                                                                                                                                                                                                                                                                                            |
| ------------- | --------------------------------------------------------- | --------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 126, 127, 128 | exporter-prometheus, auto-instrumentations-node, sdk-node | 0.57.2 / 0.56.1 | `< 0.217.0`         | Prometheus exporter crash needs the exporter's own HTTP server. `sdk-node` builds a `PrometheusExporter` (`sdk.js:105-106`), which binds 9464, only when `OTEL_METRICS_EXPORTER` includes `prometheus`. Nothing in the repo sets it, so there is no server unless an operator opts in. Our metrics endpoint is `prom-client` in `dfe/observability/metrics.ts`. |
| 184           | core                                                      | 1.30.1          | `< 2.8.0`           | Unbounded memory in W3C Baggage propagation. REACHABLE whenever the SDK starts - see the 2026-10-01 section. Bounded by Node's 16 KB header cap, so tolerable risk rather than not used.                                                                                                                                                                        |
| 227           | propagator-jaeger                                         | 1.30.1          | `< 2.9.0`           | Needs `OTEL_PROPAGATORS` to include jaeger. That string appears NOWHERE in the repo - not code, compose or env - and OTel's defaults are tracecontext plus baggage.                                                                                                                                                                                             |
| 265           | @hono/node-server                                         | 1.19.17         | `>= 2.0.0, < 2.0.5` | Below the range, not above it. Also Windows-only path traversal, and we ship Alpine.                                                                                                                                                                                                                                                                            |

Alert 227 was left undetermined by the previous pass. It is settled: not
reachable.

Corrected 2026-10-01: the image has been Debian trixie since #103, not Alpine.
The traversal is Windows-only, so 265 still does not bite.

The same file is why systeminformation IS real - `hostMetrics.start()` on line
18 is the chain into `networkStats()`.

### The other 15 in the image

Resolved versions read out of the production `node_modules`, not from
`yarn.lock`.

| Package               | Resolved               | Verdict                                                                           |
| --------------------- | ---------------------- | --------------------------------------------------------------------------------- |
| protobufjs            | 6.11.4 via browser SDK | in range, no vector - the advisory needs an untrusted descriptor and we load none |
| systeminformation     | 5.30.7 -> 5.33.1       | REAL - pinned this pass                                                           |
| ip-address            | 10.3.1                 | already above range, re-check every sync                                          |
| fast-xml-parser       | upstream pins `^4.5.6` | already handled upstream                                                          |
| ajv                   | 8.20.0                 | above `< 8.18.0`, not in range                                                    |
| cross-spawn           | 7.0.6                  | above `< 7.0.5`, not in range                                                     |
| fast-uri              | 3.1.4                  | above both 2.x ranges, not in range                                               |
| lodash                | 4.18.1                 | above `<= 4.17.23`, not in range                                                  |
| semver                | 6.3.1                  | BELOW the `>= 7.0.0` range, not in range                                          |
| path-to-regexp        | 0.1.12 via express     | in range, no vector - see below                                                   |
| picomatch             | 4.0.3                  | in range, no vector - see below                                                   |
| bn.js, qs, uuid, hono | -                      | medium or low, no reachable sink                                                  |

**path-to-regexp is the one worth understanding.** `express@4.22.1` pulls
`0.1.12`, which is inside #81's `< 0.1.13`, and express is unambiguously
production. The ReDoS is in ROUTE PATTERN compilation though, and route patterns
are our own source. An attacker supplies a URL, not a route definition. No
vector.

**picomatch** is in the closure but every parent is build tooling - jest,
rollup, knip, micromatch, tinyglobby, dotenvx. Both advisories are ReDoS via a
crafted GLOB, and our globs come from config. No vector.

**semver is the nice one.** Alerts #22 and #1 are `>= 7.0.0, < 7.5.2`, and we
resolve 6.3.1 - BELOW the vulnerable range, not above it. Worth reading version
ranges in both directions.

### Two feeds, not one - and dismissing alerts does not touch the gate

This one cost time. Dependabot alerts and the CI audit gate are SEPARATE.

`quality.typescript.audit` in `.hyperi-ci.yaml` runs
`yarn npm audit --severity moderate` (hyperi-ci builds that command in
`languages/typescript/quality.py`). It reads the lockfile against npm's advisory
DB. **Dismissing a Dependabot alert does nothing to it.** Plan the two
separately or you will dismiss 99 things and watch the build fail anyway.

Measured 2026-08-26: 99 Dependabot alerts, but only **26** audit findings at
moderate-and-above. Fewer because yarn dedupes by package, and different because
it walks the whole workspace including devDependencies - so it finds nested
copies the hoisted `node_modules` view hides. `lodash` reads 4.18.1 at the top
level and the audit finds a 4.17.21 copy. `semver` reads 6.3.1 and the audit
finds 5.7.1.

**How to silence one, properly.** Yarn Berry's own settings, confirmed present
in 4.13.0 via `yarn config --json`:

- `npmAuditIgnoreAdvisories` - a list of advisory IDs. Use this one.
- `npmAuditExcludePackages` - excludes a package entirely, so a NEW advisory
  against it is silenced too. Do not use it for risk acceptance.

The IDs are the numeric npm ones from the audit output (`1104000`), not GHSA
strings. Get them with:

```sh
yarn npm audit --severity moderate --json --recursive
```

Each line carries `children.ID`, `children.URL` (the GHSA link) and
`Tree Versions`. Put the ID in `.yarnrc.yml` with a comment naming the reason
and the date, same discipline as a `security/overrides.yaml` entry.

`.yarnrc.yml` is upstream's file, so an addition there is fork surface and
belongs in the catalogue.

**Other finding classes take an inline tag instead**, and should use it rather
than a config-level mute:

| Finding                       | Where the acceptance goes                                                                           |
| ----------------------------- | --------------------------------------------------------------------------------------------------- |
| dependency advisory           | `.yarnrc.yml` `npmAuditIgnoreAdvisories` - there is no line of code to tag                          |
| eslint `security/*`           | `// eslint-disable-next-line security/detect-object-injection -- <reason>` at the site              |
| semgrep (`fork-security.yml`) | `// nosemgrep: <rule-id> -- <reason>`, or a rule-scoped entry in `.hyperi-ci.yaml` `quality.ignore` |
| CodeQL, once enabled          | `// codeql[<rule-id>] -- <reason>`                                                                  |

The `.hyperi-ci.yaml` `quality.ignore` block does this for semgrep, with a
written reason per entry. Follow that format.

### Tooling warts found on the way

- `hyperi-ci deps drift` never read `yarn.lock`. It looked for
  `package-lock.json` only, so it compared nothing and reported clean - on this
  repo and on dfe-ui. Fixed in hyperi-ci 2.9.23. First honest run here: 12
  floors a whole major behind the lock, including `zod` declared `3.25` against
  `4.4.3` locked, in four packages.
- husky is not installed on a fresh clone, so `lint-staged` never runs and
  formatting errors reach the commit. Two of ours got through that way this
  pass.

  Do not just run `yarn setup` to fix it. Installing husky turns on
  `.husky/pre-commit`, which also runs `npx knip --no-config-hints`, and knip
  cannot pass on this fork: it flags UPSTREAM's unused files -
  `BenchmarkPage.tsx`, `ClickhousePage.tsx`, all of `TeamSettings/*`,
  `SessionsPage.tsx`, `JoinTeamPage.tsx`, `TeamPage.tsx`,
  `DBServiceMapPage.tsx` - and deleting those is exactly the fork-surface damage
  we do not do. So installing husky blocks every commit. Tried it, reverted it
  with `git config --unset core.hooksPath`.

  The hook's own comment says it "runs the same check as the Knip CI workflow".
  There is no Knip workflow in this repo. Knip runs in the hook and nowhere
  else.

  Real fix, not done yet: scope knip to `packages/*/src/dfe/**` the same way
  `scripts/dfe-lint-ours.mjs` scopes eslint, so it audits our code and ignores
  upstream's. Until then the hook stays off and lint-staged has to be run by
  hand.

- There are TWO ratchets, and the second one catches you fixing the first
  wrongly. `--max-warnings` per package is one. `scripts/ci/ratchet.mjs` is the
  other, and it counts `as any` and `eslint-disable` occurrences against a
  committed baseline. So silencing an eslint warning with a disable comment
  passes the first and fails the second, by design. Good design - it is the
  guard against exactly that reflex.

  The right move is a real fix. `sql[i]` in a loop trips
  `security/detect-object-injection` on every read, and `sql.charAt(i)` does not
  and is the same operation. `as jest.Mock` trips `no-unsafe-type-assertion`,
  and `jest.mocked()` is the typed helper and needs no cast. Eleven
  `(dfeConfig as any).X =` assignments collapse to one
  `dfeConfig as Record<string, unknown>` alias. Twenty-one casts removed that
  way this pass, none of them muted.

- **The warning ratchet hides behind errors.** common-utils runs
  `eslint . --max-warnings 80` and was at 83. That was invisible while the run
  also had 3 prettier ERRORS - the summary reads "86 problems (3 errors, 83
  warnings)" and the eye goes to the errors. Fix the errors and the ratchet
  breach becomes the failure. Check both numbers, not the headline.

- **Renovate's blanket-disable pattern is broken upstream.**
  `matchFileNames: ['**'], enabled: false` plus `vulnerabilityAlerts` is the
  obvious way to say "security only", and Renovate 43.113.0 added a filter that
  drops those deps anyway - security PRs get autoclosed and no new ones appear
  (renovatebot/renovate#42655, closed as not planned). We scope by
  `includePaths` instead so there is no disabled dep to mis-filter.

### Repo settings are org policy, not a repo toggle

Trying to enable secret scanning per-repo returns a 422: "An enforced security
configuration prevented modifying secret scanning enablement."

The org carries four configurations, and a repo is attached to one:

| Config             | Enforced | Secret scanning | Push protection | Code scanning |
| ------------------ | -------- | --------------- | --------------- | ------------- |
| HyperI Default     | yes      | off             | off             | off           |
| HyperI Public      | yes      | on              | on              | on            |
| HyperI Public Fork | yes      | on              | off             | off           |
| GitHub recommended | no       | on              | on              | on            |

dfe-hyperdx is on **HyperI Default**, hyperi-ci is on **HyperI Public**. That is
the whole difference, and it is deliberate: dfe-hyperdx is PRIVATE
(`"visibility":"private"`, `"fork":false`), the org is on the Team plan, and
those features are only free on public repos. They stay off until the repo is
public and GA.

Do not confuse it with `hyperdx-1`, which IS a public fork and IS on HyperI
Public Fork - but was last pushed 2026-03-05 and is not where the work happens.

`dependabot_alerts` is `enabled` in every one of these configs, which is why the
alerts arrive regardless.

### What is done as of this pass

- 99 alerts -> 4. The 95 dismissed each carry their reason on the alert, and
  `scripts/dismiss-triaged-alerts.py` holds the verdicts as data and re-runs
  after a sync.
- The 4 left open are systeminformation, the one real finding. They close when
  the pin reaches the default branch.
- The audit gate is back to `blocking` at `audit_level: moderate`, and
  `yarn npm audit --severity moderate` reports "No audit suggestions".
- Two real fixes fell out of clearing that gate: `@ungap/structured-clone` 1.3.0
  -> 1.3.3 for the CWE-502, and eslint -> 9.39.5.
- `SECURITY.md` points anyone running a scanner at this file before they file.

### Escape hatches: what came out, and what is left on purpose

`eslint-disable` in our api code went 8 to 3, without relaxing anything. The
patterns that replaced them, worth reusing:

- `jest.mocked(x)` instead of `x as jest.Mock` - typed, no cast, and it catches
  real errors the cast hid.
- `Object.assign(jest.fn(), { findOne: jest.fn() })` instead of
  `(Model as unknown as { findOne: jest.Mock })` - the intersection type is
  inferred, so the statics need no assertion. Works inside a hoisted `jest.mock`
  factory, where a helper cannot reach.
- `src/dfe/__tests__/doubles.ts` - one file holding the express and mongoose
  doubles, with ONE disable, replacing a file-level disable in each of six test
  files.
- `sql.charAt(i)` instead of `sql[i]` - same operation, and it does not trip
  `security/detect-object-injection` on every read.

**Do not try `jest.mocked()` on the mongoose controller mocks.** Tried it on
org-connection, provisioned-lockdown, user-provisioning and jwt-verify. It
type-checks the mock properly, which is the point, and that is exactly why it
fails: `createConnection` resolves a full mongoose `Document` - 50-plus methods

- so `mockResolvedValue({ _id: someObjectId })` is rejected. Minting real
  ObjectIds does not help. The Document type is the blocker, not the id type.

17 tsc errors, and no honest way through short of building real Documents in
every fixture. The loose `x as jest.Mock` cast exists for that reason and the
file-level disables saying so were correct. `jest.mocked()` DOES work where the
mock is a plain function - admin-lockdown and team-provisioning - and those kept
it.

The three left are deliberate:

| Where                           | Rule                     | Why it stays                                                                                  |
| ------------------------------- | ------------------------ | --------------------------------------------------------------------------------------------- |
| `__tests__/doubles.ts`          | no-unsafe-type-assertion | The assertion IS the helper. One, instead of six.                                             |
| `middleware/admin-lockdown.ts`  | no-namespace             | Express type augmentation has no other spelling.                                              |
| `controllers/org-connection.ts` | no-unsafe-type-assertion | Two casts bridge upstream's loosely-typed controllers. The third is worth fixing - see below. |

**Done, and it was hiding a real one.** `org-connection.ts` asserted the
engine's JSON response and then hand-checked `name`, `host` and `username`. It
never checked `password` - which is written straight onto the ClickHouse
connection, so a response without one stored `undefined` as the password.

Now a zod parse, with the type inferred from the schema so the two cannot drift,
plus a regression test that fails against the old guard. That is the argument
for parsing over asserting in one example: the cast did not cause the bug, but
it made the bug something a reader had to notice rather than something the code
enforced.

### Still open

- Nothing further to fix. systeminformation was the only pin this pass.
- Repo settings are still off: secret scanning, push protection, code scanning.
  hyperi-ci has the first two on and CodeQL via default setup. Human-only to
  change, and on the Team plan they stay off for a private repo anyway.

Closed during the pass, recorded here so the next reader does not redo them:

- The ~50 alerts on packages absent from the image were dismissed by
  `scripts/dismiss-triaged-alerts.py`, each carrying its trace.
- `.hyperi-ci.yaml` is back to the house default of `blocking` at
  `audit_level: moderate`. The 26-finding backlog it was waiting on is cleared -
  `yarn npm audit --severity moderate` reports "No audit suggestions".

## 2026-08-27 - what an upstream merge puts back

### The fork surface catalogues what we CHANGE, never what we DELETE

`.fork-surface` is built from
`git diff --name-only --diff-filter=M <merge-base> HEAD` - modified files only.
`.githooks/fork-surface-check.py` reads the same range at `--diff-filter=ACMR`.
Neither looks at deletions. So a file we deleted from upstream is invisible to
both, an upstream merge brings it straight back, and the pre-commit hook and CI
check pass because nothing is looking.

Found it on `feat/json-first-class`: four of upstream's workflows are back, 2923
lines. Main deleted them in `3d08d465` ("remove og workflows (for now)"). All
four are byte-identical to upstream, which is exactly why the check misses
them - unmodified against the merge-base is invisible to `ACMR`.

| Workflow          | Fires on                 | What it would do                                                                              |
| ----------------- | ------------------------ | --------------------------------------------------------------------------------------------- |
| `release.yml`     | push to main             | npm publish `@hyperdx/*`, docker push `hyperdx/*` and `clickhouse/clickstack-*` to Docker Hub |
| `main.yml`        | push + PR to main, v1    | duplicate lint and test on runner labels we do not have                                       |
| `deep-review.yml` | PR opened, synchronize   | runs a model, wants `ANTHROPIC_API_KEY`                                                       |
| `vouch.yml`       | PR opened, issue comment | outside-contributor triage                                                                    |

`release.yml` is the one that matters. Those Docker Hub namespaces and npm
scopes belong to hyperdxio and ClickHouse, not us. It fails for want of secrets,
which is luck rather than design - the question is whether it would try, and it
would.

Fix is the same as `3d08d465`: delete the four again. The durable fix is a
deletion catalogue the fork-surface check can read, so the next sync fails
loudly instead of quietly reinstating.

Cheap check, worth running every sync:

```sh
git diff --stat origin/main..<branch> -- .github/workflows/
```

### The image source label pointed at the old repo name

`Dockerfile` said `hyperi-io/hyperi-hyperdx` in three places. Two were header
comments. The third was `org.opencontainers.image.source`, which is baked into
every published image and is what GHCR reads to link the package back to its
repo. It resolves today only because GitHub redirects the old name. Create a new
repo at that name and the provenance on every image we have shipped points
somewhere else.

The repo is `hyperi-io/dfe-hyperdx`, renamed from `hyperi-hyperdx`. The image is
`ghcr.io/hyperi-io/dfe-hyperdx`: hyperi-ci builds it from `publish.container` in
`.hyperi-ci.yaml` and names it `ghcr.io/<org>/<checkout dir>`, which is the repo
name. GHCR is the only registry hyperi-ci publishes to - Docker Hub login exists
in the reusable workflow purely to dodge anonymous pull limits. Upstream's
`release.yml` Docker Hub path is not ours and never was.

## 2026-09-04 - npm's advisory endpoint is browning out, so the gate is a coin toss

Five open PRs went red on `ci / Quality` overnight with the same two lines,
while `ci / Test` stayed green:

```console
audit: failed
YN0001: RequestError: Timeout awaiting 'socket' for 60000ms
```

dfe-ui hit it first and put it down to the self-hosted runners (dfe-ui#210
guesses path MTU on arc-native). It is neither the runners nor us. The same
command fails from an ordinary Linux box on a home network, and so does plain
`curl` with a one-package body.

The endpoint is not down. It is answering less than half the time. Twelve
identical `curl` POSTs from that home-network box at 14:29 AEST, two seconds
apart, body `{"lodash":["4.17.20"]}`:

| Attempts | Result                           |
| -------- | -------------------------------- |
| 5 of 12  | 200, between 3.2s and 8.9s       |
| 7 of 12  | zero bytes, never answers at 25s |

A run that draws a hang gets a hard CI failure, and a blocking gate on a 42%
pass rate gates nothing except whoever pushed at the wrong minute.

The rest of the picture, measured the same afternoon on a 32-core build host and
on that home-network box, which take separate network paths:

| Request                                              | Result              |
| ---------------------------------------------------- | ------------------- |
| `GET /lodash`                                        | 200 in 0.078s       |
| `POST /-/v1/login`, body `{}`                        | 401 in 0.211s       |
| `POST /-/npm/v1/user`, body `{}`                     | 401 in 0.199s       |
| `GET /-/npm/v1/security/advisories/bulk`             | 405 in 0.197s       |
| `POST /-/npm/v1/security/audits/quick`               | 0 bytes in 45s      |
| `yarn npm audit --severity moderate`                 | socket timeout, 61s |
| same, `npmAuditRegistry: https://registry.npmjs.org` | socket timeout, 62s |

So the registry is fine, the path is routable (the 405 on GET says so), and
POSTs to npm are answered in a fifth of a second on every other endpoint.
`registry.yarnpkg.com` behaves the same as `registry.npmjs.org`, so
`npmAuditRegistry` is no help, and `{}` hangs as often as a real body does, so
it is not request size. Nothing on our side changes the odds.

For the record, `/-/npm/v1/security/audits/quick` was retired after 2026-07-15
and should answer 410. It hangs as well, so it is the whole security-advisory
path in this state rather than one endpoint.

`.hyperi-ci.yaml` therefore holds `quality.typescript.audit: warn`. What that
does and does not cost:

- The triaged advisory exclusions in `.yarnrc.yml` are untouched and apply on
  every run the endpoint does answer.
- osv-scanner reads the same `yarn.lock` against osv.dev, which is answering,
  and already reports on every run (66 packages, 127 advisories, non-blocking).
- Dependabot stays enabled and the alerts keep arriving.

Revert to `blocking` once this comes back clean rather than one in two:

```sh
for i in $(seq 1 12); do
  curl -sS -o /dev/null -w '%{http_code} %{time_total}s\n' --max-time 25 \
    -X POST -H 'Content-Type: application/json' --data '{"lodash":["4.17.20"]}' \
    https://registry.npmjs.org/-/npm/v1/security/advisories/bulk
  sleep 2
done
```

## 2026-09-21 - a fresh 26, and two verdicts that had gone stale under us

26 open alerts: 11 high, 12 moderate, 3 low. All 26 are dismissed. None clears
the `security/overrides.yaml` bar, so nothing is pinned and the register is
unchanged.

Two entries in `scripts/dismiss-triaged-alerts.py` were written against
advisories that have since been superseded, and both would have re-dismissed a
new alert with a reason that is no longer true.

### fast-uri - the range moved up past us, not the other way round

The old entry read "Resolves 3.1.4, above both 2.x ranges", and when it was
written that was correct. Four new advisories (GHSA-jqff-g426-hqxp,
GHSA-f65p-4m7j-42xc, GHSA-5jgf-p345-68v8, GHSA-fph4-wmhf-6fwf) are all
`< 3.1.6`. We still resolve 3.1.4, so we went from above the range to inside it
without moving.

This is the `ip-address` failure mode in reverse. That entry carries a RE-CHECK
EVERY SYNC note because a merge could drag the version DOWN into range. Nobody
wrote the mirror note, which is that a new advisory can raise the ceiling over a
version that never moved. A version-comparison verdict has a shelf life and the
advisory, not the lockfile, decides when it expires.

Still not reachable, for a different reason than before. The one path is
`@hyperdx/api`, which pulls `@modelcontextprotocol/sdk@1.29.0`, which pulls
`ajv@8.20.0`, which pulls `fast-uri@3.1.4`.

ajv is the only parent. It uses fast-uri to resolve `$id` and `$ref` and to
validate `format: uri`, against schemas that are our own source, and it issues
no request of its own. All four advisories are host confusion or SSRF, which
need a requester downstream of the parse. There is none. The fork also puts
`requireServicePrincipal` in front of `/mcp` (`api-app.ts:137`), so the
transport that drags ajv in is not reachable by a human user at all.

### qs - the old reason was wrong

The old entry read "No call site passes request-derived input to the sink."
Express's query parser is a call site, and `req.query` is request-derived.
`@hyperdx/api` pulls `express@4.22.1`, which pulls `qs@6.14.2` directly and
`qs@6.15.3` through `body-parser@1.20.6`.

Every request that carries a query string or an urlencoded body reaches qs
before any of our code does. GHSA-4mjr-xmp4-gh2g (DoS via attacker-controlled
`isBuffer`) and GHSA-x5fp-wj9c-mxmx (array-limit bypass via bracket-key comma
parsing) are both live against that path.

It is dismissed as `tolerable_risk` rather than `not_used`, which is the first
entry in that table to use it. Both advisories are moderate, so they do not
clear THE BAR, and the caller is an OIDC-authenticated tenant user rather than
the open internet - HyperDX sits behind Envoy or oauth2-proxy in every DFE
deployment. What it buys an attacker is a self-inflicted DoS on the tenant they
already have an account on. Corrected 2026-11-16: the k8s gateway puts no OIDC
policy on the HyperDX route (dfe-infra `helm/edge/gateway/values.yaml`,
`routes.hyperdx`), and express parses the query string before any auth runs, so
any caller that reaches the route reaches qs. The route is off the public
listener by default (`ui.public.hyperdx: false`). Both advisories are moderate,
so the verdict below THE BAR stands.

**Watch this one.** The parents pin `~6.14.0` and `~6.15.1`, so a `resolutions`
bump to 6.16.0 is not free - express and body-parser would each be off their
declared range. If a HIGH lands against the same qs code path, it IS reachable
and it WILL clear the bar, and the fix is upstream's to make.

### The rest, and what they have in common

`dependency.scope` from Dependabot got two wrong again in the same direction the
2026-08-26 pass warned about - it reads the lockfile, not the image.
`@vitest/mocker` (#284) and `js-yaml` 4.1.1 (#290) are both labelled runtime and
both are dev.

| Package                  | Alerts                 | Where it actually lives                                  |
| ------------------------ | ---------------------- | -------------------------------------------------------- |
| smol-toml                | #292                   | knip, nx                                                 |
| js-yaml                  | #290, #291             | 3.15.0 via jest, 4.1.1 via cosmiconfig and swagger-jsdoc |
| brace-expansion          | #267, #268             | nodemon, tsup, minimatch                                 |
| csv-parse                | #283                   | @changesets/cli via tty-table                            |
| @humanfs/node            | #274                   | eslint                                                   |
| colord                   | #289                   | stylelint                                                |
| @vitest/mocker           | #284                   | @storybook/builder-webpack5                              |
| browserslist             | #279, #280             | babel, webpack, next - build-time target resolution      |
| baseline-browser-mapping | #285                   | browserslist, next - same                                |
| postcss-selector-parser  | #269, #270             | postcss-modules, postcss-nested, stylelint               |
| fflate                   | #277, #278             | rrweb and the session recorder, in the browser bundle    |
| @ai-sdk/provider-utils   | #282                   | @ai-sdk/anthropic and @ai-sdk/openai, in the image       |
| hono                     | #286, #287, #288       | @modelcontextprotocol/sdk, in the image                  |
| fast-uri                 | #272, #273, #275, #276 | ajv via the MCP SDK, in the image                        |
| qs                       | #271, #281             | express and body-parser, on the request path             |

Four of those need more than a parent list.

**browserslist** (both high) needs an untrusted `browserslist-stats.json` fed to
`normalizeStats`. That file is a build input in the repo. An attacker who can
write it has already won.

**fflate** ships to the browser, via rrweb and
`@hyperdx/otel-web-session-recorder`, both imported through `@hyperdx/browser`
(`_app.tsx:9`, `DBSearchPage.tsx:28`, `AppNav.tsx:6`, `AppNavFeedback.tsx:3`).
The advisory is an infinite loop in `unzipSync` on a malformed ZIP64 archive. A
session recorder compresses, and nothing in the bundle parses a ZIP. Grepping
`packages/` for `unzipSync`, `unzlibSync`, `decompressSync` and `fflate` returns
nothing, so no code of ours reaches it either. NOT VERIFIED against the library
source: this clone has an empty `node_modules` and no `.yarn/cache`, so the
recorder's own call sites were not read.

**@ai-sdk/provider-utils** is in the image, reached from `@ai-sdk/anthropic` and
`@ai-sdk/openai`, both direct api dependencies, behind
`app.use('/ai', isUserAuthenticated, routers.aiRouter)` (`api-app.ts:140`). It
is inert in a DFE deployment: `getAIModel()` (`controllers/ai.ts:43`) throws
unless `AI_PROVIDER` or `ANTHROPIC_API_KEY` is set, and neither appears in
`.env.dfe-example` or `docker-compose.dfe.yml`. The advisory is uncontrolled
resource consumption, and the router caps `text` at 10000 characters with zod
before the SDK sees it.

**hono** is in the image via the MCP SDK and is never imported.
`api/src/mcp/app.ts:3` takes `StreamableHTTPServerTransport` and mounts it on an
express router, so no Hono app is ever constructed. `parseBody()`, the query
parser and `toSSG()` all belong to one. Grepping `packages/` for `from 'hono'`
and `@hono/node-server` returns nothing.

### How the closure was read this time

No `yarn workspaces focus` run - this clone has no installed tree and the
working copy belongs to another branch. The production closure was walked out of
`yarn.lock` instead, from `packages/api/package.json`'s `dependencies` only,
following `dependencies` only.

One trap in doing it that way, worth writing down: the root `package.json`
`resolutions` rewrite a descriptor before it reaches the lockfile, so a naive
walk loses whole subtrees. `express` is declared `^4.19.2` by the api and the
lockfile only carries `express@npm:^4.20.0`, because `resolutions` forces it.
The first pass silently dropped express, body-parser and both request-path
copies of qs - which is exactly the finding that mattered. Apply the name-keyed
resolutions before looking a descriptor up.

The walk also crosses into sibling workspaces, and a workspace lockfile entry
lists dev dependencies alongside runtime ones, so `@hyperdx/common-utils` drags
in jest, nodemon, tsup and stryker. That is what put js-yaml, browserslist,
brace-expansion and a third copy of qs in the first result. Trace the path
before believing the membership.

## 2026-09-25 - npm's advisory endpoint answers again, so audit is blocking again

The revert loop from the 2026-09-04 entry, run at 01:13 AEST, came back clean:

| Attempts | Result                       |
| -------- | ---------------------------- |
| 12 of 12 | 200, between 0.20s and 0.26s |

The gate itself passes on this lockfile. `yarn npm audit --severity moderate`,
the exact command hyperi-ci runs, answers `YN0001: No audit suggestions` with
the `.yarnrc.yml` exclusions in place.

So `quality.typescript.audit` comes out of `.hyperi-ci.yaml` and the house
default, `blocking`, applies again. If the brownout returns, the loop above is
still the test, and one success still says nothing.

## 2026-09-27 - image-size, and the copy Dependabot cannot see

Two open alerts, both high, both image-size 2.0.2. Neither clears THE BAR, so
nothing is pinned.

| Alert | Advisory            | Parser the loop is in | Vulnerable           | Fixed |
| ----- | ------------------- | --------------------- | -------------------- | ----- |
| #293  | GHSA-5p2g-fcmc-qvqq | JXL and HEIF          | `>= 1.2.0, <= 2.0.2` | 2.0.3 |
| #294  | GHSA-w3rx-r6r6-pgpr | ICNS                  | `>= 0.6.3, <= 2.0.2` | 2.0.3 |

2.0.3 and 2.0.4 both shipped 2026-09-14. Upstream already has a
`dependabot/npm_and_yarn/image-size-2.0.4` branch, so the lockfile copy moves on
a sync.

### The lockfile copy is dev only

`yarn why image-size --recursive` gives one path: `@hyperdx/app` pulls
`@storybook/nextjs@10.1.4`, which pulls `image-size@2.0.2`.

`@storybook/nextjs` is an app devDependency. Dependabot calls it `runtime`
because it reads the lockfile, not the image - the same mistake as every earlier
pass. After `yarn workspaces focus @hyperdx/api --production` there is no
`image-size` directory anywhere in `node_modules`.

### Next ships the same code, and that copy is in the image

`next@16.3.4` ships its own image-size at `next/dist/compiled/image-size` and
the type detector at `next/dist/compiled/image-detector/detector.js`. Neither is
in `yarn.lock`, so no alert will ever fire on them. Both carry the ICNS, JXL and
HEIF parsers, and Next's copied-in JXL parser still throws 2.0.2's
`No codestream found in JXL container`, so it predates the fix. The standalone
server that `Dockerfile:106` copies into the image loads them from
`next/dist/server/image-optimizer.js`.

It still does not bite. Diffing 2.0.2 against 2.0.4 puts all three loops in
`calculate()` - the ICNS entry walk, the HEIF `ispe` walk and the JXL `jxlp`
walk. The only loop `validate()` reaches is `findBox`, which advances by the box
size or by 8 on a zero, so it always terminates. Next splits the two:

- `detectContentType()` runs on every buffer the optimiser fetches and falls
  back to `detector()`, which runs `validate()` only.
- `getImageSize()` is the only caller of `calculate()`, and
  `image-optimizer.js:1155` calls it only under `opts.isDev`, on the blur
  placeholder sharp has just produced.

So production never parses request-derived bytes with the vulnerable code, and
`/_next/image` sits behind the OIDC gateway anyway. Next's copy moves when a
Next release ships 2.0.3 or later. Corrected 2026-11-16: the k8s gateway puts no
OIDC policy on the HyperDX route (dfe-infra `helm/edge/gateway/values.yaml`,
`routes.hyperdx`), so "behind the OIDC gateway" does not hold. The verdict rests
on the first sentence alone. Check it on the next sync with:

```sh
rg -o 'No codestream found in JXL container' node_modules/next/dist/compiled/image-size/index.js
```

### Recorded

- `scripts/dismiss-triaged-alerts.py` already carried image-size as absent from
  the image. Its reason now names the parent.
- Dismissing #293 and #294 is the same `not_used` verdict. It needs repo admin,
  so it is not done here.

## 2026-10-01 - four claims the dismissals stood on, and the tar critical

Four statements in the 2026-08-26 pass were wrong, and the dismissals for alerts
97, 126-128 and 184 point at this file. Each is corrected in place above with a
dated note. The evidence is here.

### protobufjs never reaches the browser

`@hyperdx/browser` 0.22.1 ships one file, `build/index.js`, 512738 bytes. It has
no `require(` call and no ES import of any package. It does carry `LongBits`,
`BufferWriter`, `BufferReader` and the `invalid wire type` error, which is
`protobufjs/minimal` inlined. `Root.prototype.load`, `illegal token` and
`resolveAll` are absent, so there is no reflection or parser in it. The app
imports `@hyperdx/browser` and nothing else from that family (`_app.tsx:9`,
`DBSearchPage.tsx:28`, `AppNav.tsx:6`, `AppNavFeedback.tsx:3`).

So the 6.11.x copy under `@hyperdx/otel-web-session-recorder/node_modules` is
never bundled. The published image agrees.
`ghcr.io/hyperi-io/dfe-hyperdx:latest` (0.2.8, revision 6fafb089) carries
protobufjs 7.6.5, 7.6.2 and 7.5.8 and no 6.x copy anywhere. #114 has since moved
the 7.x copies to 7.6.6.

No `resolutions` entry was ever needed. #114 re-resolved the recorder's copy to
6.11.6 inside its `~6.11.2` range, and 6.11.6 strips non-word characters from
type names at `src/type.js:32`, the GHSA-xq3m-2v4x-88gg fix.

### The tracing SDK does start

`packages/api/bin/hyperdx` runs the api and every task as
`node -r @hyperdx/node-opentelemetry/build/src/tracing`, and `entry.prod.sh`
lines 41, 48 and 50 launch through it. That module calls `initSDK({})`
(`@hyperdx/node-opentelemetry` 0.9.0, `build/src/otel.js:93`). It returns early
only when neither `HYPERDX_API_KEY` nor `OTEL_EXPORTER_OTLP_HEADERS` is set
(`otel.js:110`). Otherwise it builds a `NodeSDK` with a span processor and the
auto-instrumentations, HTTP enabled, and starts it.

`NodeSDK.start()` registers the tracer provider whenever it has a span
processor, which is always unless `OTEL_TRACES_EXPORTER=none`. With no explicit
propagator it builds one from `OTEL_PROPAGATORS`, and that defaults to
tracecontext plus baggage (`@opentelemetry/core` 1.30.1 `environment.js:108`,
`sdk-trace-base` `BasicTracerProvider.js:209-211`). `docker-compose.yml:57`
passes `HYPERDX_API_KEY` through, so any deployment that sets a key runs all of
it.

Prometheus is the narrow one. `start()` always calls
`configureMetricProviderFromEnv()`, which builds a `PrometheusExporter`
(`sdk-node` `sdk.js:105-106`) only when `OTEL_METRICS_EXPORTER` includes
`prometheus`. The exporter's constructor binds 9464 unless `preventServerStart`
is set. `git grep OTEL_METRICS_EXPORTER` finds nothing. So alerts 126-128 still
do not bite, but because nobody opts in, not because nothing starts the SDK.

### #184 - reachable, bounded, tolerable risk

With the SDK running, every inbound request on the api port reaches the sink.
The http server's `request` event runs instrumentation-http 0.57.2, which calls
`propagation.extract(ROOT_CONTEXT, headers)` (`http.js:385`). That reaches the
`CompositePropagator` and then `W3CBaggagePropagator.extract` in
`@opentelemetry/core` 1.30.1.

That runs before express, so before any auth middleware. In a DFE deployment the
OIDC gateway stops an unauthenticated request first, but anything that reaches
the pod port directly gets to the propagator. Corrected 2026-11-16: the k8s
gateway puts no OIDC policy on the HyperDX route, so any request that reaches
the route reaches the propagator too.

What bounds it is the advisory's own Impact section. Node caps the combined
headers at 16 KB by default, the header is already in memory, and the extra cost
is splitting it into entry objects. The image raises nothing - neither the
`Dockerfile` nor `entry.prod.sh` sets `NODE_OPTIONS`. The 128 KB
`--max-http-header-size` lives in `packages/api/.env.development` and its
example, and the `Dockerfile` copies neither.

No lockfile fix exists. `sdk-node` 0.57.2, `sdk-trace-base` 1.30.1,
`sdk-trace-node` 1.30.1 and `instrumentation-http` 0.57.2 all pin core at
exactly `1.30.1`, and `@hyperdx/node-opentelemetry` `^0.9.0` holds them there.
2.8.0 needs a newer `@hyperdx/node-opentelemetry`, which is a change to
upstream's `package.json`.

Verdict: the dismissal holds, on a different reason. It is `tolerable_risk`, not
`not_used`. Moderate, at most 16 KB of parsing per request, and it does not
clear THE BAR. The `not_used` comment on #184 and the `@opentelemetry/core`
entry in `scripts/dismiss-triaged-alerts.py` still carry the old claim.
Re-dismissing needs repo admin.

### tar - the critical is out of the lockfile

Alert 213, GHSA-23hp-3jrh-7fpw, npm 1123940. Decompression and parse DoS,
`<= 7.5.18`. The only parent was Yarn's implicit `node-gyp@npm:latest`, locked
at 10.2.0. `@hyperdx/app` reached it through `@storybook/nextjs`,
`node-polyfill-webpack-plugin`, `crypto-browserify`, `browserify-cipher`,
`browserify-aes`, `evp_bytestokey` and `node-gyp@10.2.0`, which pulls
`tar@6.2.1` directly and again through `make-fetch-happen@13.0.1` and
`cacache@18.0.4`. The same `node-gyp` sits under `fsevents` under rollup, jest,
nodemon and playwright, which never installs on Linux.

It never ran. A full Linux install builds nx, esbuild, msw, protobufjs,
core-js-pure, @scarf/scarf and unrs-resolver, and nothing through node-gyp. The
image installs with `--mode=skip-build` (`Dockerfile:38`). Neither tar nor
node-gyp is in the `yarn workspaces focus @hyperdx/api --production` tree, or
under `/app` in the published image.

Fixed anyway, because it is one command. `yarn up --recursive node-gyp` moves
`node-gyp@npm:latest` to 13.0.2 (2026-08-26), whose `tar ^7.5.4` locks 7.5.22
(2026-07-24). That clears every tar range in the audit, the highest being
GHSA-r292-9mhp-454m at `<= 7.5.20`. cacache, make-fetch-happen and their subtree
drop out. `yarn npm audit --all --recursive` with the ignore list emptied loses
exactly the twelve tar advisories and gains none. node-gyp 13 wants Node
`^22.22.2 || ^24.15.0 || >=26`, and both `.nvmrc` (22.23.1) and the image
(24.21.0) qualify.

### brace-expansion - which ids still match

`yarn.lock` holds 1.1.21, 2.1.7, 5.0.8 and 5.0.12. Only 5.0.8 is in range of
anything, and it is `nx@23.1.1` pinning `brace-expansion: "npm:5.0.8"` exactly.
nx is a root devDependency, and the production focus tree has no brace-expansion
at all.

| npm id  | Advisory            | Range             | Matches 5.0.8 |
| ------- | ------------------- | ----------------- | ------------- |
| 1130734 | GHSA-rgw5-rvv9-x895 | `>=4.0.0 <5.0.9`  | yes           |
| 1240103 | GHSA-q2hr-2g5m-vwhr | `>=4.0.0 <5.0.12` | yes           |
| 1240107 | GHSA-qhr7-859c-m2p7 | `>=4.0.0 <5.0.11` | yes           |
| 1240111 | GHSA-6j4f-fj2g-mc7p | `>=4.0.0 <5.0.10` | yes           |
| 1130736 | GHSA-rgw5-rvv9-x895 | `>=2.0.0 <2.1.4`  | no - 2.1.7    |
| 1130737 | GHSA-rgw5-rvv9-x895 | `<1.1.18`         | no - 1.1.21   |

None of them reach the CI gate. `yarn npm audit --severity moderate` audits the
root workspace's direct dependencies only, and with the ignore list emptied it
reports nothing but the eslint deprecation. The numeric ids matter to
`--recursive` runs like the one this file recommends.

### What the image carries that no audit sees

The published image is the root `Dockerfile` (`.hyperi-ci.yaml`
`release.container`), not `docker/hyperdx/Dockerfile`. The production tree is
the focus at `Dockerfile:87`, and three more things ship beside it:

- `Dockerfile:99` copies `packages/common-utils/node_modules` from the FULL
  install. A local full install puts only `dotenv` there.
- `Dockerfile:100` copies the Next standalone trace. In 0.2.8 it carries its own
  `minimatch` with brace-expansion 1.1.17, inside 1130737's `<1.1.18`. The
  lockfile has since moved to 1.1.21.
- The node base image's own npm at `/usr/local/lib/node_modules/npm` carries tar
  7.5.19, node-gyp 12.4.0 and brace-expansion 5.0.7. None of it is in
  `yarn.lock`, so neither the audit nor Dependabot sees it. tar 7.5.19 is above
  the critical's range and inside GHSA-r292-9mhp-454m. npm runs once, at build,
  for `npm install -g concurrently@9.1.0` (`Dockerfile:127`), and nothing at
  runtime calls it.

## 2026-10-01 - axios, webpack-dev-middleware, and seven comments that named the wrong copy

16 open alerts: 12 axios (#310-#321), 3 brace-expansion (#299, #302, #305) and
webpack-dev-middleware (#298). All 16 are `not_used`. None clears THE BAR and
none has a lockfile fix, so nothing is pinned or re-resolved.

The image was read three ways on `b07c0deb3`:
`yarn workspaces focus @hyperdx/api --production` in a clean worktree, a full
`yarn install --mode=skip-build` for what `Dockerfile:99` and `Dockerfile:100`
copy, and the published `ghcr.io/hyperi-io/dfe-hyperdx:latest` (0.2.8, revision
6fafb089) for what the Next trace carries.

### axios - fixed in the image, still pinned by nx

Two copies, and all 12 ranges end at `< 1.20.0`. `@hyperdx/api` pulls
`@slack/webhook@7.0.7`, which pulls `axios@1.20.0`. The root workspace pulls
`nx@23.1.1`, which pins `axios` at exactly `1.18.1`.

The production focus holds one axios, 1.20.0, which #111 put there.

The Next trace carries axios too. `pages/api/[...all].ts` imports
`@hyperdx/api/build/serverless` behind `HDX_PREVIEW_INLINE_API`, and the trace
follows that import into `@slack/webhook`
(`.next/server/pages/api/[...all].js.nft.json` in 0.2.8). In a full install nx's
1.18.1 is hoisted to `node_modules/axios` and 1.20.0 sits at
`node_modules/@slack/webhook/node_modules/axios`. Node resolves `axios` from
`@slack/webhook` to the nested 1.20.0, which is the copy the trace should take.
NOT VERIFIED with a Next build.

No lockfile fix exists. nx pins axios exactly, and nx 23.2.1, the latest
(2026-09-09), still pins `axios: 1.18.1` and `brace-expansion: 5.0.9`.

**The published image is behind main.** 0.2.8 predates #111 and carries axios
1.18.1 at `/app/node_modules/axios` and `/app/packages/app/node_modules/axios`.
There the check-alerts task posts to a webhook URL a tenant user configures
(`tasks/checkAlerts/transports/slack.ts:25`) through 1.18.1. Whether any of the
12 advisories is reachable that way in 0.2.8 was not traced. The dismissals
describe main, and the image catches up at the next release.

### webpack-dev-middleware - Storybook's dev server

\#298, GHSA-g84c-rxfj-3j2c, high. Path traversal in `getFilenameFromUrl` when
`publicPath` has no trailing slash. The range is `< 7.4.5`, and the advisory's
own text puts the fix at 8.3.0 with no backport to 6.x or 7.x.

`@hyperdx/app` pulls `@storybook/nextjs@10.1.4`, which pulls
`@storybook/builder-webpack5@10.1.4`, which pulls
`webpack-dev-middleware@6.1.3`.

`@storybook/nextjs` is an app devDependency (`packages/app/package.json:115`),
and only `storybook dev` serves the middleware. It is in neither the production
focus nor the 0.2.8 image. GitHub's `scope: runtime` is the lockfile reading
again.

There is no fix to take. `@storybook/builder-webpack5` 10.6.1, the latest, still
declares `webpack-dev-middleware: ^6.1.2`.

### brace-expansion - verdict kept

\#299, #302 and #305 match only 5.0.8, nx's exact pin, as the section above
found. The production focus has no brace-expansion. 0.2.8 carries 1.1.17 in the
Next trace, below these `>= 4.0.0` ranges, and 5.0.7 in the base image's npm,
inside them but run only at build.

### Seven comments that described the wrong copy

A verdict is one comment per package, and a package's alerts can name different
ranges and different copies. Each of these comments was true of the advisory it
was written for and false on another alert.

| Alerts        | Package     | The comment said                   | Measured                                                                                                                                                                      |
| ------------- | ----------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #5            | cross-spawn | 7.0.6, above `< 7.0.5`             | #5 also covers `< 6.0.6`. The image has 7.0.6 only. The in-range 5.1.0 is spawndamnit under `@changesets/cli`                                                                 |
| #1, #22       | semver      | resolves 6.3.1                     | The image has 7.5.2, 7.5.4 and 7.6.2, plus 7.8.5 in the trace. The in-range 5.7.1 and 7.0.0 come from nodemon and `@changesets/cli`, both dev                                 |
| #31           | ajv         | 8.20.0, above `< 8.18.0`           | #31 also covers `< 6.14.0`. The image has 8.20.0 only. The 6.12.6 is schema-utils 3 under two webpack plugins                                                                 |
| #19, #88, #89 | lodash      | concurrently's 4.17.21 is dev only | concurrently is an api dependency (`packages/api/package.json:37`) and `entry.prod.sh:45` runs it, so its 4.17.21 ships. Its `dist` never calls `template`, `unset` or `omit` |

All seven stay `not_used`, and the verdicts in
`scripts/dismiss-triaged-alerts.py` now carry what is measured here.

### Correcting a dismissal means reopening it

GitHub's docs say "You can only dismiss open alerts." So
`scripts/dismiss-triaged-alerts.py --refresh` reopens each dismissed alert whose
reason or comment differs from its verdict, then dismisses it again. A dismissed
alert with no verdict is left alone.

`--dry-run --refresh` against the live repo lists 27. #184 and #156 move to
`tolerable_risk`. #126-#128, #97 and ten more protobufjs alerts, four js-yaml
alerts and the seven above take new comments. The other 55 already match.

A dismissed alert whose copy leaves the lockfile turns `fixed` by itself. The
tar alerts did that on 2026-10-01, and GitHub cleared their dismissal fields.

### The audit ignore list, measured

| Run                                               | With the `.yarnrc.yml` list | List emptied                |
| ------------------------------------------------- | --------------------------- | --------------------------- |
| `yarn npm audit --severity moderate`, the CI gate | nothing                     | `eslint (deprecation)` only |
| `yarn npm audit --recursive`                      | 20 findings                 | 39 findings                 |

Of the list's 25 entries, `--recursive` no longer reports 1113714 (ajv),
1121860, 1123911 and 1138115 (js-yaml), or 1130736 and 1130737
(brace-expansion). `--all --recursive` still reports the first four, so only
1130736 and 1130737 are gone from every run. The 20 findings left under
`--recursive` are the 12 axios ids, three brace-expansion ids and five more, all
dev only.

## 2026-10-06 - the 2.40.0 sync

The sync brings nothing new into range. Asked of npm's bulk advisory endpoint,
the moderate-and-above set for the synced lockfile is main's minus image-size's
two (GHSA-5p2g-fcmc-qvqq, GHSA-w3rx-r6r6-pgpr), because 2.40.0 resolves
image-size 2.0.4. Dependabot shows 0 open and 98 dismissed, so #293 and #294
should turn `fixed` once this reaches main.

### The merge driver undid main's lockfile fixes

The driver takes upstream's `yarn.lock` and `yarn install` re-derives only what
our `package.json` asks for, so every fix main held in the lockfile alone went
back to 2.40.0's version. `yarn up -R` put each one back inside its declared
range.

| Package                             | main                  | 2.40.0's lockfile           | synced                |
| ----------------------------------- | --------------------- | --------------------------- | --------------------- |
| next                                | 16.3.6                | 16.3.4                      | 16.3.6                |
| axios, for `@slack/webhook` (image) | 1.20.0                | 1.18.1                      | 1.20.0                |
| @grpc/grpc-js                       | 1.14.5                | 1.14.4                      | 1.14.5                |
| hono                                | 4.13.9                | 4.12.34                     | 4.13.10               |
| protobufjs                          | 6.11.6, 7.6.6         | 6.11.4, 7.5.8, 7.6.2, 7.6.5 | 6.11.6, 7.6.6         |
| node-gyp, tar                       | 13.0.2, 7.5.22        | 10.2.0, 6.2.1               | 13.0.2, 7.5.22        |
| brace-expansion, besides nx's 5.0.8 | 1.1.21, 2.1.7, 5.0.12 | 1.1.17, 2.1.3, 2.1.4        | 1.1.21, 2.1.7, 5.0.12 |
| ip-address                          | 10.7.2                | 9.0.5, 10.1.0, 10.7.1       | 10.7.2                |

### The register, and the re-checks

- systeminformation `^5.31.7` stays. 2.40.0's own lockfile still resolves
  5.30.7, under the floor. The synced tree resolves 5.33.14. No patches.
- ip-address: `packages/api` now declares upstream's `^10.7.1` and resolves
  10.7.2, so the SSRF guard stays above the 2026-08-26 range.
- Next 16.3.6 still ships the pre-fix image-size: `rg` finds
  `No codestream found in JXL container` in
  `next/dist/compiled/image-size/index.js`. The 2026-09-27 verdict stands, since
  production only runs `validate()`.

### braces - GHSA-vfj7-8cjw-p6xm, npm 1240992, high

`yarn npm audit --recursive` reports it before the sync and after. Stack
exhaustion on deeply nested brace patterns, `<= 3.0.3`. 3.0.3, from 2024-05-21,
is the latest release, so there is no fix to take.

It is in the image: `@hyperdx/api` pulls `http-proxy-middleware@4.1.1`, which
pulls `micromatch@4.0.8`, which pulls `braces@3.0.3`.

It does not bite. braces expands the PATTERN, never the string being matched,
and the one proxy the api mounts (`routers/api/clickhouseProxy.ts:209`) passes a
function `pathFilter`, so `path-filter.js` never calls micromatch. Every other
parent - jest, nodemon via chokidar, fast-glob, stylelint, lint-staged and
`@changesets/cli` - is build or test tooling. Verdict `not_used`. Dependabot has
raised no alert for it, and the CI gate, which audits the root workspace's
direct dependencies, does not report it.

### Upstream main, 22 commits past 2.40.0

Three are security fixes. `@grpc/grpc-js` 1.14.5 (#3263) and hono 4.13.9 (#3264)
are lockfile bumps the synced tree already carries.

\#3129 stops signing the session cookie with the default
`EXPRESS_SESSION_SECRET` committed to upstream's source. The fork still falls
back to that literal (`packages/api/src/config.ts:16`), and none of
`docker-compose.dfe.yml`, the root `Dockerfile` or `entry.prod.sh` sets the
variable. In OIDC mode it buys an attacker little: `oidc-identity.ts` logs in
with `session: false` and `legacy-auth-lockdown.ts` 404s the routes that mint a
session, so there is no live session id to sign for. Read from the code, not
run. A deployment closes it outright by setting `EXPRESS_SESSION_SECRET`, and
the next sync brings upstream's random fallback.

## 2026-10-07 - nx 23.1.1, two new advisories

Two advisories against nx 23.1.1 turned the audit gate red on every PR. Both are
`not_used` here and go in `.yarnrc.yml`'s `npmAuditIgnoreAdvisories`.

| npm id  | Advisory            | Severity | Range              | Issue                                                        |
| ------- | ------------------- | -------- | ------------------ | ------------------------------------------------------------ |
| 1241217 | GHSA-w3vv-58gj-gw77 | high     | `>=23.0.0 <23.1.2` | Nx daemon and plugin worker sockets readable by local users  |
| 1241219 | GHSA-hrvq-x7jp-36xv | moderate | `>=23.0.0 <23.2.1` | Path traversal in `nx migrate` package-migrations extraction |

nx is a root devDependency (`package.json:30`) and nothing else declares it. The
`nx` key in `packages/api/package.json` is project config, not a dependency. The
root `Dockerfile:87` runs `yarn workspaces focus @hyperdx/api --production`,
which drops root devDependencies, so nx is not in the image. Read from the
Dockerfile and manifests, not from a built image. Corrected 2026-10-09 - this
first cited `docker/hyperdx/Dockerfile:103`, upstream's image, which
docker-build.yml builds with `push: false`.

Neither sink exists in a deployment. The daemon socket lives only on a machine
running nx -- a developer box or a CI runner -- and `nx migrate` runs only when
someone invokes it.

`yarn npm audit --severity moderate` on the tree with both ids ignored reports
no suggestions. Delete both ids once upstream's root `package.json` moves nx to
23.2.1 or later.

## 2026-10-09 - twenty alerts, eight moved by lockfile

19 open alerts: 1 critical, 5 high, 13 moderate. A twentieth, #338 proxy-addr
(critical), is reopened from its 2026-10-06 dismissal. Seven clear outright by
lockfile re-resolve inside their declared ranges. Twelve are dismissed.
compression is both: its image copy is re-resolved and the dev copy left behind
is dismissed. Nothing clears THE BAR without a lockfile fix, so
`security/overrides.yaml` is unchanged and no `package.json` is touched.

The production closure was read with
`yarn workspaces focus @hyperdx/api --production` on the re-resolved tree: 591
package directories.

### Re-resolved

```sh
yarn up -R @modelcontextprotocol/sdk sharp shell-quote pbkdf2 source-map-js \
  compression postcss-selector-parser fast-copy smol-toml
yarn up -R proxy-addr
```

| Alert | Package                   | Severity | Was                 | Now    | In the image                           |
| ----- | ------------------------- | -------- | ------------------- | ------ | -------------------------------------- |
| 343   | shell-quote               | critical | 1.10.0              | 1.11.0 | yes, under concurrently                |
| 338   | proxy-addr                | critical | 2.0.7               | 2.0.8  | yes, under express                     |
| 345   | @modelcontextprotocol/sdk | high     | 1.29.0              | 1.31.0 | yes                                    |
| 344   | sharp                     | high     | 0.35.4              | 0.35.5 | yes, in Next's standalone trace        |
| 335   | compression               | high     | 1.7.4               | 1.8.2  | yes, `api-app.ts:66`                   |
| 339   | source-map-js             | high     | 1.0.2, 1.2.0, 1.2.1 | 1.2.2  | no                                     |
| 342   | pbkdf2                    | moderate | 3.1.3               | 3.1.7  | no                                     |
| 326   | fast-copy                 | moderate | 3.0.2               | 3.1.0  | no - pino-pretty, an api devDependency |

The same command moved knip's smol-toml 1.7.0 -> 1.9.0, and
postcss-selector-parser 6.1.0 -> 6.1.4 and 7.1.1 -> 7.1.6. Both are dev only.

`npmMinimalAgeGate: 7d` decided two of the versions. shell-quote 1.12.0
(2026-10-02) and the MCP SDK's 1.32.x were inside the window, so the lockfile
took 1.11.0 and 1.31.0, which are the fixed releases.

**proxy-addr is re-resolved, though the old dismissal's reasoning holds.**
GHSA-jqcg-44mw-7w3h needs a trust subnet written as an IPv4-mapped IPv6 address
with a short prefix, such as `::ffff:10.0.0.0/8`, which then matches every IPv4
client and lets it set `req.ip` through `X-Forwarded-For`. `api-app.ts:56` sets
`trust proxy` to the hop count `1`, and express's `compileTrust`
(`express/lib/utils.js:223-226`) turns a number into a position check without
calling proxy-addr's subnet compiler, so the `not_used` dismissal was right
about the sink. It had no verdict in `scripts/dismiss-triaged-alerts.py` and no
entry here, and express's `~2.0.7` admits 2.0.8 (2026-09-15), so the alert is
reopened and the lockfile moves. A later change to a subnet trust setting then
no longer rests on that reading.

**shell-quote is in the image, and Dependabot calls it development.** Every
scope mistake so far ran the other way, dev labelled runtime. concurrently is an
api dependency (`packages/api/package.json:37`), `entry.prod.sh:45` runs it, and
its shell-quote is in the production focus. It still never reached the sink.
concurrently calls `quote()` only in `expand-arguments.js`, to fill `{1}`, `{@}`
and `{*}` placeholders from passthrough arguments, and it passes strings. The
advisory needs a `{ comment }` token object ahead of the attacker's string, and
the entrypoint uses no placeholders.

**The MCP SDK fix moves `@hono/node-server` a major.** 1.31.0 declares
`^1.19.9 || ^2.0.5`, and the lockfile takes 2.1.3. That copy is on a request
path: `StreamableHTTPServerTransport` converts every `/mcp` request through its
`getRequestListener` (`server/streamableHttp.js:12`, `:60`). The advisory itself
does not bite here. It is in the SDK's OAuth client, and the api is an MCP
server, which the advisory lists as not affected. The 2026-08-26
`@hono/node-server` row is superseded: 2.1.3 is above `>= 2.0.0, < 2.0.5`, not
below it.

**compression was live.** `app.use(compression())` at `api-app.ts:66` sits ahead
of every route, so each compressed response a client aborted leaked its zlib
stream. The alert outlives the re-resolve, because `serve@14.2.6` pins
`compression: 1.8.1` exactly. serve is an app devDependency
(`packages/app/package.json:149`) that only the `run:clickhouse` script runs,
and 14.2.6, the latest (2026-03-03), still pins 1.8.1. The verdict is in
`scripts/dismiss-triaged-alerts.py`. It is true only once this lockfile is on
main, because main's api copy is the vulnerable 1.7.4.

**sharp is in the image.** The old `sharp` verdict said otherwise, read from the
api focus alone. Next's standalone trace leaves sharp out only when
`hasNextSupport` is set (`next/dist/build/collect-build-traces.js:223-226`),
which is Vercel's build environment. `image-optimizer.js:201-215` loads it and
unblocks `VipsForeignLoadSvg`, the librsvg loader the advisory concerns. Read
from Next 16.3.6's code, not from a built image. Whether a request can steer an
SVG into sharp was not traced, and 0.35.5 ships librsvg 2.63.2, the advisory's
fix, either way. The verdict is deleted, so the next sharp alert stays open for
a human.

### Dismissed

| Alerts            | Package                                                                 | Reason         | The copy that matches                             |
| ----------------- | ----------------------------------------------------------------------- | -------------- | ------------------------------------------------- |
| 336, 337          | nx                                                                      | not_used       | 23.1.1, root devDependency - see 2026-10-07       |
| 340               | smol-toml                                                               | not_used       | 1.6.1, nx's exact pin. knip's copy is now 1.9.0   |
| 341               | sprintf-js                                                              | not_used       | 1.0.3, under argparse 1.0.10 and js-yaml 3.15.0   |
| 334               | postcss-selector-parser                                                 | not_used       | 6.1.4, under two CSS-modules build plugins        |
| 327, 328, 330-333 | instrumentation-cassandra-driver, -tedious, -mysql, -knex, -mysql2, -pg | not_used       | in the image, with no driver to patch             |
| 329               | instrumentation-mongoose                                                | tolerable_risk | 0.46.1, in the image, patching the api's mongoose |

**sprintf-js** has no fixed release: 1.1.3 (2023-09-11) is the latest and is in
range. Only `js-yaml/bin/js-yaml.js` requires argparse, and only argparse
requires sprintf-js, so the library js-yaml's callers load never reaches it.

**postcss-selector-parser** keeps its verdict. The 6.x line ends at 6.1.4
without the fix, and both 6.x parents, postcss-modules-local-by-default and
postcss-modules-scope, are build plugins.

### The OpenTelemetry seven

GHSA-qqmp-wf37-98f9: the instrumentations put the database username on every
span as `db.user`, unconditionally. All seven are in the production focus under
`@opentelemetry/auto-instrumentations-node` 0.56.1, from
`@hyperdx/node-opentelemetry` 0.9.0. Its preload enables every instrumentation
but fs (`otel.js:170-184`) whenever the SDK starts, as the 2026-10-01 section
traces.

An instrumentation patches only the driver it names, when the process requires
it. The production focus has no pg, mysql, mysql2, knex, tedious or
cassandra-driver, so six of the seven never patch anything.

mongoose is the one that bites. The api depends on mongoose 6.13.10, inside the
instrumentation's `>=5.9.7 <9` (`mongoose.js:81`), and 0.46.1 sets `db.user`
from `collection.conn.user` (`utils.js:26`). With the SDK running, every Mongo
span carries the connection's username to the OTLP endpoint the operator
configured. A username, not a password, sent to the operator's own backend.
Moderate, so below THE BAR, and `tolerable_risk`. Whether `conn.user` is
populated for a credentialed URI was read, not run.

No fix reaches us. The patched releases shipped 2026-07-23 with
auto-instrumentations-node 0.79.0. 0.56.1 holds each instrumentation with a 0.x
caret, and `@hyperdx/node-opentelemetry` 0.11.0, the latest (2026-05-26),
declares `^0.76.0`, whose only release is 0.76.0 (2026-05-13). An upstream bump
of the HyperDX SDK would not clear these either.

### The audit, before and after

| Run                                               | main                                       | Re-resolved                         |
| ------------------------------------------------- | ------------------------------------------ | ----------------------------------- |
| `yarn npm audit --severity moderate`, the CI gate | no suggestions                             | no suggestions                      |
| `yarn npm audit --severity moderate --recursive`  | braces, shell-quote, smol-toml, sprintf-js | braces, smol-toml 1.6.1, sprintf-js |

braces is the 2026-10-06 verdict. smol-toml's 1241205 and sprintf-js's 1241202
are not in `.yarnrc.yml`'s list. The CI gate audits the root workspace's direct
dependencies, so it reports neither.

### Re-checks

- ip-address: every declaration resolves 10.7.2, above the 2026-08-26 range.
- systeminformation `^5.31.7` stays, resolving 5.33.14.

## 2026-10-09 - next 16.3.8, and handlebars held by the age gate

The rescan after the merge above raised nine alerts from advisories published
2026-10-07 and 2026-10-08: six against next and three against handlebars. next
moves by lockfile. handlebars has a fix inside its declared range that
`npmMinimalAgeGate: 7d` will not admit yet, so its three alerts stay open.
Nothing is dismissed.

### next 16.3.6 -> 16.3.8

```sh
yarn up -R next
```

The same route as #109: `packages/app` asks for `next ^16.3.4`, so next and its
nine `@next/*` packages move and nothing else in the lock does. The range also
admits 16.4.0, published 2026-10-06T18:35Z, and the age gate holds it back, so
the lockfile takes 16.3.8 (2026-09-30T16:07Z). That stops being true on
2026-10-13, after which `yarn up -R next` takes 16.4.0 unless the range is
pinned.

| Alert | Advisory            | Severity | Needs                                              | Here                                      |
| ----- | ------------------- | -------- | -------------------------------------------------- | ----------------------------------------- |
| 346   | GHSA-cjq9-62q9-8jv4 | high     | an allow-listed host in `images.remotePatterns`    | none configured                           |
| 347   | GHSA-mcj8-r9mp-w47p | moderate | a root-level catch-all page plus SSG or ISR routes | no root catch-all page                    |
| 350   | GHSA-4jqv-mc3x-m676 | moderate | Pages Router SSG or ISR pages, self-hosted         | Pages Router, self-hosted - not ruled out |
| 348   | GHSA-f87g-xv8r-7p7x | moderate | App Router metadata image routes                   | no App Router                             |
| 351   | GHSA-3w37-wq28-93x7 | moderate | `use cache` with Draft Mode                        | no `use cache` in `packages/app`          |
| 349   | GHSA-39w2-rjm5-chcv | low      | `next dev`                                         | the image runs `node server.js`           |

The image optimiser does run in the image. `images: { unoptimized: true }` sits
only in the ClickStack static-export branch of `next.config.mjs` (`:173-179`),
and the image builds with `NEXT_OUTPUT_STANDALONE`. #74's description said the
app runs with `images.unoptimized`, which is true of that export only. With no
`images.remotePatterns`, the optimiser fetches local paths, which is why #346
does not bite.

Alert 350 is the one left open by reading. Apart from `login` and `register`
(`getServerSideProps`) and `_error` (`getInitialProps`), no page under
`packages/app/pages` has a data-fetching method, so Next prerenders them as
static HTML. Whether that counts as the advisory's SSG for cache replacement was
not traced. 16.3.8 carries the fix either way.

The image-size copied into 16.3.8 still carries the pre-fix JXL parser:
`rg -c 'No codestream found in JXL container'` finds it once in
`next/dist/compiled/image-size/index.js`. The 2026-09-27 verdict stands.

### handlebars 4.7.9 - in the image, fix held by the gate

| Alert | Advisory            | Severity | Needs                                                           |
| ----- | ------------------- | -------- | --------------------------------------------------------------- |
| 352   | GHSA-p8wg-vrv2-v86f | critical | an attacker template rendered with `allowProtoMethodsByDefault` |
| 353   | GHSA-8r5x-fm3f-whwj | critical | an attacker OBJECT, not a string, passed to `compile()`         |
| 354   | GHSA-xw65-4hp5-5hc7 | moderate | `precompile()` output inlined in an HTML `<script>`             |

It ships. handlebars `^4.7.9` is a runtime dependency of `@hyperdx/api`
(`packages/api/package.json:45`) and of `@hyperdx/common-utils`
(`packages/common-utils/package.json:20`), and the production focus installs
`node_modules/handlebars` 4.7.9. Dependabot's `runtime` is right this time.

The api compiles tenant-authored templates in the check-alerts task: the alert
name (`tasks/checkAlerts/template.ts:352`), the alert message (`:835`, `:950`,
`:958`) and the webhook body (`transports/generic.ts:225`). common-utils
compiles its own through `core/handlebarsEnv.ts:78`. So the input is
attacker-reachable for any tenant user who can write an alert or a webhook, and
an injection there runs in the task process, which reads every team's data.

None of the three preconditions is met:

- `allowProtoMethodsByDefault` and `allowProtoPropertiesByDefault` appear
  nowhere in `packages/`, so #352's lookup never reaches `Function.prototype`.
- Every template source is a Mongoose `String` field (`models/alert.ts:206-213`,
  `models/webhook.ts:63-66`) or a literal, so `compile()` only ever gets a
  string, and #353 needs an object. `handlebarsEnv.ts:78` passes an AST, but one
  `hb.parse()` has just built from a string.
- Nothing calls `precompile()`, so #354 has no output to inline.

Read from the code, not exercised. A reachable input-type slip would make #353 a
cross-tenant RCE, which is why the fix should land as soon as the gate allows
rather than wait for a sync.

4.7.10 (2026-10-05T22:37Z) is inside `^4.7.9`, and `yarn up -R handlebars`
leaves the lock on 4.7.9: the effective `npmMinimalAgeGate` is 10080 minutes,
and 4.7.10 is three days old. It passes on its own after 2026-10-12T22:37Z.
Before then, `.yarnrc.yml`'s `npmPreapprovedPackages` admits it: Yarn 4.13.0
reads each entry as a descriptor or a name glob and tests the version against a
descriptor's range, so `handlebars@4.7.10` admits that one version and nothing
newer. #352-#354 stay open with no verdict in
`scripts/dismiss-triaged-alerts.py`.

## 2026-10-10 - handlebars 4.7.10

`.yarnrc.yml` now pre-approves `handlebars@4.7.10`, so the lockfile takes the
fix. #352-#354 clear by re-resolve and are not dismissed. All three list 4.7.10
as `first_patched_version`.

```sh
yarn up -R handlebars
```

| Alert | Advisory            | Severity | Was   | Now    |
| ----- | ------------------- | -------- | ----- | ------ |
| 352   | GHSA-p8wg-vrv2-v86f | critical | 4.7.9 | 4.7.10 |
| 353   | GHSA-8r5x-fm3f-whwj | critical | 4.7.9 | 4.7.10 |
| 354   | GHSA-xw65-4hp5-5hc7 | moderate | 4.7.9 | 4.7.10 |

The lockfile diff is five lines in and five out. handlebars 4.7.10 declares
`minimist ^1.2.8` where 4.7.9 declared `^1.2.5`, so minimist's descriptor list
swaps `^1.2.5` for `^1.2.8`. It still resolves 1.2.8.

The entry carries a `TODO` comment in `.yarnrc.yml`. From 2026-10-12T22:37Z,
seven days after the release, 4.7.10 passes the gate alone: delete the line and
its comment then.

`yarn npm audit --severity moderate` reports no suggestions. With `--recursive`
it reports braces, smol-toml 1.6.1 and sprintf-js, the same three as 2026-10-09,
and no handlebars.

## 2026-10-21 - follow-redirects and klauspost/compress

Three high alerts from advisories published 2026-10-20. follow-redirects is
pinned in `security/overrides.yaml`. compress gets a `not_used` verdict.

### follow-redirects - in the image, following no redirect

| Alert | Advisory            | Needs                                                 |
| ----- | ------------------- | ----------------------------------------------------- |
| #358  | GHSA-8r9p-f939-6h3c | a declared `sensitiveHeaders` name with `^` or `\|`   |
| #359  | GHSA-q3jh-wrc6-jgq8 | headers passed as Node's alternating name/value array |

Dependabot calls both development. They ship: `packages/api/package.json:32`
declares `@slack/webhook` 7.0.7, whose axios 1.20.0 resolves follow-redirects
1.16.0 into the api's production tree (`yarn why follow-redirects`).

Neither sink is reached. `IncomingWebhook.js:26` sets `maxRedirects: 0`, so
axios takes the native `http`/`https` transport
(`lib/adapters/http.js:1051-1053`) and follow-redirects never handles the
request. Nothing in `packages/*/src` imports axios or follow-redirects.

Exercised against a local server answering with a cross-origin 302. The real
`IncomingWebhook` rejects with the 302 and the redirect target sees no request.
The same axios with redirects on reaches the target, so the target was
listening. An array-form `Authorization` sent straight through follow-redirects
reaches the target on 1.16.0 and does not on 1.16.1.

Pinned anyway, because 1.16.1 (2026-10-01) is the fix and the entry is one
generated line. The pin also moves nx's exact 1.16.0, so no copy is left for the
alerts to match. The lockfile diff is four lines out and four in.

### klauspost/compress - in nothing DFE runs

\#357 is GHSA-259r-337f-4rfw (GO-2026-5841), an overflow in `s2.NewDict`.

- `packages/otel-collector/go.mod` builds only `cmd/migrate`
  (`docker/otel-collector/Dockerfile:28-33`). The OCB collector reads
  `builder-config.yaml`, not this module.
- `go list -deps ./cmd/migrate` lists compress's `zstd`, `huff0` and `fse`,
  never `s2`. govulncheck v1.8.0 puts GO-2026-5841 under module results only.
- migrate dials ClickHouse outbound with LZ4 (`main.go:213-215`) and listens on
  nothing.
- It ships only in upstream's collector image. `docker-build.yml` builds that
  with `push: false`, hyperi-ci publishes the root `Dockerfile` alone, and
  dfe-infra runs `otel/opentelemetry-collector-contrib`.

`security-override.py` pins npm only. A Go fix would be a `security/patches/`
entry over `go.mod` and `go.sum`, which buys nothing for a binary no deploy
runs. Upstream main (be5304ddc) still declares v1.18.3. The same govulncheck run
lists GO-2026-5158 (otel 1.41.0) and GO-2026-5024 (x/sys, Windows only) in
required modules, neither called and neither raised by Dependabot.

### The audit, before and after

| Run                                               | main                                               | Pinned                        |
| ------------------------------------------------- | -------------------------------------------------- | ----------------------------- |
| `yarn npm audit --severity moderate`, the CI gate | no suggestions                                     | no suggestions                |
| `yarn npm audit --severity moderate --recursive`  | braces, follow-redirects x2, smol-toml, sprintf-js | braces, smol-toml, sprintf-js |
| osv-scanner on `yarn.lock`                        | 2 high, both follow-redirects                      | no issues                     |

## 2026-10-24 - next 16.4.2, storybook 10.6.2, ip-address 10.7.4

Seven alerts. next is pinned in `security/overrides.yaml`. storybook and
ip-address move by lockfile inside their declared ranges, and the storybook move
takes @vitest/mocker out of the tree. Nothing is dismissed.

### next - pinned at ^16.4.1, resolving 16.4.2

| Alert | Advisory            | Severity | Needs                                                     | Here                              |
| ----- | ------------------- | -------- | --------------------------------------------------------- | --------------------------------- |
| 363   | GHSA-2464-fhr4-w9xw | critical | sharp below 0.35.5 under the image optimiser, on glibc    | optimiser on, glibc, sharp 0.35.5 |
| 366   | GHSA-673q-mjm6-r5xr | critical | an App Router `use cache` function returning typed arrays | Pages Router, no `use cache`      |
| 362   | GHSA-p3m5-59mp-jv5r | high     | an App Router Server Action                               | Pages Router, no Server Action    |

363 has a sink in the image. The root image is trixie-slim, which is glibc, and
`images.unoptimized` sits only in the static-export branch of `next.config.mjs`
(`:180`), so `/_next/image` loads sharp. The lockfile has resolved sharp 0.35.5,
the fix, since the 2026-10-09 re-resolve, and 16.4.1 raises next's own floor to
`sharp ^0.35.5`. `packages/app` has no `app/` directory and no `use cache` or
`use server`, so 366 and 362 reach nothing.

Pinned rather than re-resolved because the merge driver takes upstream's
lockfile, which is how 2.40.0 took next 16.3.6 back to 16.3.4. Upstream has the
bump open as hyperdxio/hyperdx#3460. `npmMinimalAgeGate` holds 16.4.3
(2026-10-23), so the range takes 16.4.2 (2026-10-15). 16.4.2 still ships the
pre-fix image-size, so the 2026-09-27 verdict stands.

### storybook 10.2.13 -> 10.6.2, and @vitest/mocker gone

| Alert | Advisory            | Severity | Needs                                                      |
| ----- | ------------------- | -------- | ---------------------------------------------------------- |
| 360   | GHSA-f2ph-cmg5-wxc8 | critical | a malicious website open while `storybook dev` runs        |
| 365   | GHSA-px85-f4q5-jh77 | high     | a host on the developer's network reaching `storybook dev` |
| 361   | GHSA-qxg6-89mg-rqv8 | moderate | a client on a Vite dev server running `interceptorPlugin`  |

Dev only. storybook is an app devDependency (`packages/app/package.json:151`),
@vitest/mocker 3.2.4 came only from `@storybook/builder-webpack5` 10.1.4's exact
pin, and none of the family is in the standalone trace. Fixed anyway, since 360
and 365 target the developer running `yarn storybook` and every range admits the
fix.

```sh
yarn up -R storybook @storybook/nextjs @storybook/addon-docs @storybook/addon-links @storybook/addon-themes
```

The family moves together because `@storybook/nextjs` pins its builder exactly,
and builder-webpack5 10.6.2 drops @vitest/mocker. A newer babel preset and
probe-image-size made the lockfile diff about 2,900 lines, every added version
reached only through the new storybook packages. `storybook build` completes on
10.6.2. `osv-scanner.toml` loses GHSA-82fw-gwwq-j7x9, which the scanner no
longer reports.

### ip-address 10.7.3 -> 10.7.4

| Alert | Advisory            | Severity | Needs                                                             |
| ----- | ------------------- | -------- | ----------------------------------------------------------------- |
| 364   | GHSA-rxp7-6hxx-x8q5 | moderate | many `%` then a line terminator, in a string handed to `Address6` |

In the image via `@hyperdx/api`, express-rate-limit 8.7.1 and socks 2.8.10. Both
of our callers hand `isPrivateIp` a `new URL()` hostname
(`utils/validators.ts:161`, `routers/api/clickhouseProxy.ts:105`), and Node's
URL parser refuses a host holding `%` or a line feed. Moderate, so below THE
BAR, and every range admits 10.7.4: `yarn up -R ip-address`. The verdict in
`scripts/dismiss-triaged-alerts.py` now names `^10.7.1` and 10.7.4, not
`^10.3.1`.

### The audit, before and after

| Run                                               | main                         | This change     |
| ------------------------------------------------- | ---------------------------- | --------------- |
| `yarn npm audit --severity moderate`, the CI gate | not run                      | no suggestions  |
| `yarn npm audit --severity moderate --recursive`  | not run                      | smol-toml 1.6.1 |
| osv-scanner on `yarn.lock`                        | 3 critical, 6 high, 2 medium | 4 high, all zod |

The four left are GHSA-mrhx-c7xc-m3w5 against zod, fixed only in 4.6.6. Not
touched here, and Dependabot has raised no alert for it yet.

## 2026-10-24 - body-parser and zod, the two the age gate and the major split

Two high advisories. body-parser has a real vector and its fix is held by
`npmMinimalAgeGate`, so it gets a code patch now and the pin on 2026-10-29. zod
is the advisory whose published range reaches a major further back than the code
it names.

### body-parser GHSA-27r3-jxmh-p828 - the unauthenticated mounts patched, pin deferred

| Alert | Advisory            | Severity | Needs                                                        | Here                       |
| ----- | ------------------- | -------- | ------------------------------------------------------------ | -------------------------- |
| 372   | GHSA-27r3-jxmh-p828 | high     | a request body under a Content-Encoding body-parser inflates | five mounts, all inflating |

`express ^4.19.2` (`packages/api/package.json:43`) resolves express 4.22.1,
which declares `body-parser ~1.20.3` and resolves 1.20.6 (`yarn.lock:14111`). It
is in the api's production tree.

The sink is live at five mounts, and every one of them had `inflate` on by
default. Only the first three are patched:

| Mount                          | Parser                              | Listener                      | Reached by            | Patched |
| ------------------------------ | ----------------------------------- | ----------------------------- | --------------------- | ------- |
| `api-app.ts:78`                | `express.json`, limit 32mb          | the API, 8000                 | anyone                | yes     |
| `api-app.ts:79`                | `express.text`, limit 32mb          | the API, 8000                 | anyone                | yes     |
| `api-app.ts:80`                | `express.urlencoded`, limit 32mb    | the API, 8000                 | anyone                | yes     |
| `opamp/app.ts:15`              | `express.raw`, protobuf, limit 10mb | the OpAMP server, 4320        | a pod in-cluster      | no      |
| `routers/api/prometheus.ts:56` | `express.urlencoded`                | the API, behind ENABLE_PROMQL | an authenticated user | no      |

**Why two mounts are left.** `api-app.ts` is already in `.fork-surface`, so
patching it adds no catalogue entry. The other two are pristine, and the
pre-commit guard refuses an edit to either without a `.fork-surface` entry and a
[what-we-changed.md](what-we-changed.md) description. Taking those would
catalogue a fix due for deletion on 2026-10-29 as permanent conflict surface,
which is the cost [the patch series](../../security/patches/README.md) exists to
avoid. Neither mount carries the unauthenticated vector, so both wait for the
pin.

The guard reads the committed tree, so any security patch over an uncatalogued
upstream file hits this. Patches 0001 and 0002 escaped it only because
`renderChartConfig.ts` was already catalogued for an unrelated permanent delta.
Exempting a path named by a `security/patches/*.patch` in
`.githooks/fork-surface-check.py` would close the gap.

`contentstream()` pipes the request into `zlib.createGunzip()` and leaves it
piped with no error listener once the body is read (body-parser
`lib/read.js:151-188`), so a decoder error raised after the parse completes is
thrown uncaught. The mounts in `api-app.ts` run before routing, before
`session`, and before `isUserAuthenticated` and `requireServicePrincipal`, so
reaching them needs no account. That clears THE BAR.

No DFE client sends a compressed request body, which is what makes
`inflate: false` the right setting rather than a behaviour change:

- The browser app sends none. `CompressionStream`, `Content-Encoding` and a
  compression library appear nowhere in `packages/app/src`, `packages/app/pages`
  or `packages/common-utils/src`.
- The CLI sends none - no match in `packages/cli/src` either.
- The engine sends none. `dfe_engine/hyperdx/client.py:302-309` sets
  `Authorization` and `Content-Type` and nothing else, and its scalo
  `AsyncHttpClient` adds no request encoding.
- Nothing speaks OpAMP to 4320. The listener binds (`server.ts:67`, and
  `docker/hyperdx/entry.prod.sh` sets `OPAMP_PORT`), but
  `dfe/deploy/contract.json` publishes only `http` 8080 and the metrics port,
  dfe-infra's gateway route sends `hyperdx` to backend port 8080
  (`helm/edge/gateway/values.yaml:606-614`), and dfe-docker names OpAMP nowhere.
  dfe-infra runs `otel/opentelemetry-collector-contrib`, not the OpAMP
  supervisor.

With `inflate: false` set, `contentstream()` raises a 415 at `lib/read.js:158`
before any decompression stream exists, and `appErrorHandler` returns it as JSON
because http-errors carries `statusCode`.

Carried as patch 0003, removed on 2026-10-28 (below), not as a pin, because
`npmMinimalAgeGate: 7d` refuses 1.20.9: it was published 2026-10-22T11:38Z, so
`yarn install` answers `All versions satisfying "^1.20.9" are quarantined`. A
drafted `security/overrides.yaml` entry was removed rather than left in the
register, since a register entry that cannot install fails `--verify` for
everyone.

**From 2026-10-29**, add the `^1.20.9` pin, run `--apply && yarn install`, and
delete patch 0003 in the same change. That also covers the OpAMP and PromQL
mounts.

`body-parser-inflate.test.ts`, replaced on 2026-10-28 by
`packages/api/src/dfe/__tests__/body-parser-version.test.ts`, asserted, per
mount, that the shipped source declares `inflate: false` and that the parser
415s a gzip and a deflate body while still parsing an uncompressed one. The
behaviour half rebuilds each parser from the same options rather than importing
the real app, which opens a Mongo session store at import. So the source-text
assertion is what ties the test to the shipped mounts, and it is the half that
fails when the patch is stripped.

### zod GHSA-mrhx-c7xc-m3w5 - the range spans a major the code does not

| Alert   | Advisory            | Severity | Needs                                        |
| ------- | ------------------- | -------- | -------------------------------------------- |
| 367-371 | GHSA-mrhx-c7xc-m3w5 | high     | `handleArrayResult` in v4 core's `$ZodArray` |

Not reachable. The advisory's `vulnerable_version_range` is `< 4.6.6` with no
lower bound, so it matches zod 3.25.76 as readily as a 4.x release, and
osv-scanner reports all four copies. The code it names is v4 only.

- Every workspace declares `zod: "3.25"` and resolves 3.25.76.
  `node_modules/zod/index.js` re-exports `./v3/external.js`, so
  `import { z } from 'zod'` is the v3 classic API.
- `handleArrayResult` exists only under `node_modules/zod/v4/**` in that
  package. Nothing in `packages/*/src` imports `zod/v4`.
- The three 4.x resolutions are dev-only, confirmed from the install state
  rather than the lockfile: 4.1.13 at
  `node_modules/eslint-plugin-react-hooks/node_modules/zod`, 4.3.6 at
  `knip/node_modules/zod` and `@eslint-react/shared/node_modules/zod`, and 4.4.3
  at `mutation-server-protocol/node_modules/zod`
  (`.yarn-state.yml:11876-11892`). Each parent is a devDependency and none is in
  the api production focus.
- `@modelcontextprotocol/sdk` 1.32.1 declares `zod: ^3.25 || ^4.0`, and the
  lockfile groups that descriptor on 4.3.6, which reads as a 4.x copy in the
  production tree. It is not one: the SDK has no nested copy and resolves the
  hoisted root, measured with `node -p "require.resolve('zod/package.json')"`
  from the SDK's own directory, which answers `node_modules/zod` 3.25.76.
- Next's copy at `next/dist/compiled/zod` carries `ZodArray` sixteen times and
  `handleArrayResult` never, so the copy in the standalone trace is v3 too.

**The residual, and it is not this advisory.** v3's `ZodArray._parse`
(`node_modules/zod/v3/types.js:1747-1812`) checks `exactLength`, `minLength` and
`maxLength` first, calls `status.dirty()`, and then still maps every element, so
a declared bound does not short-circuit the walk. That is the same behaviour the
fix removed from v4 - upstream's commit `a0ebf970` is titled "check array, set
and map size bounds before parsing elements" and touches `src/v4/**` alone. No
3.x release carries it, and the upstream issue the advisory cites
(colinhacks/zod#1872) predates the v4 split.

Reaching it needs an authenticated caller. `DashboardSchema.tiles` and `.tags`
(`packages/common-utils/src/types.ts:2265-2266`) are unbounded arrays on the
POST `/dashboards` body, which sits behind `isUserAuthenticated` and
`blockProvisionedWrites` (`api-app.ts:156-161`), so a tenant user can make the
parse accumulate one issue per element against a 32mb body. The unbounded arrays
on the external API (`utils/zod.ts:127`, `v2/utils/dashboards.ts:1658`) and the
MCP tool schemas are engine-only behind `requireServicePrincipal`
(`api-app.ts:142`, `:248`).

That residual is the class THREAT-MODEL.md already covers under "Design: no rate
limit inside the HyperDX API", and bounding those two arrays would be a
permanent fork delta on an upstream file for something upstream will not fix on
the 3.x line. Left as it stands, recorded here, and no verdict is written into
`scripts/dismiss-triaged-alerts.py` while the alerts have no fixed release that
fits the declared range.

### The audit, before and after

| Run                                               | main                                      | This change                            |
| ------------------------------------------------- | ----------------------------------------- | -------------------------------------- |
| `yarn npm audit --severity moderate`, the CI gate | no suggestions                            | no suggestions                         |
| `yarn npm audit --severity moderate --recursive`  | smol-toml 1.6.1, zod 4.3.6                | smol-toml 1.6.1, zod 4.3.6             |
| osv-scanner on `yarn.lock`                        | 7 high, 6 medium, 3 low across 9 packages | unchanged - the lockfile does not move |

The lockfile is untouched, so osv-scanner reads the same rows either side and
body-parser 1.20.6 still appears. A scanner reading the lockfile cannot see a
code patch, which is normal for the patch layer: the row clears when the pin
lands on 2026-10-29.

`yarn npm audit` does not report body-parser at all, at any severity, while
osv-scanner does. Worth remembering when the gate looks quiet.

### Found on the way, not fixed here

- osv-scanner now also reports fast-uri 3.1.8 (four advisories, all fixed in
  3.1.9), undici 7.30.0 and 8.11.2 (three each, fixed in 7.30.1 and 8.12.2) and
  serialize-javascript 6.0.2. None of them has a Dependabot alert in the set
  this pass covers, and the 2026-09-21 fast-uri verdict names 3.1.4, not 3.1.8.
  That verdict needs re-reading against the version now resolved.
- `osv-scanner.toml` reports two unused ignores, GHSA-vfj7-8cjw-p6xm and
  GHSA-hp3w-g68c-fv3c. Dead weight, and the file says to delete an id the
  scanner no longer reports.
- `packages/api`'s lint gate passes at exactly 309 warnings against its
  `--max-warnings 309` ceiling, so the next warning anyone adds fails it.

## 2026-10-24 - the patch guard, the last two body-parser mounts, a zod OOM, and four osv packages

The guard no longer pushes a security patch onto `.fork-surface`. Neither
remaining body-parser mount needs a patch of its own. The zod residual from the
section above is real and kills the API from one authenticated request, a
`.max()` bound does not stop it, and patch 0004 bounds every JSON body before a
route validates it. fast-uri, undici and serialize-javascript get recorded
verdicts.

### The guard admits a security patch, and nothing else in that file

`.githooks/fork-surface-check.py` passes an uncatalogued upstream file when the
changed content is upstream's plus the `security/patches/*.patch` files that
name it in a `+++ b/` header. It reverses those patches onto a scratch index
built from the checked tree and compares the result with the merge base's blob.
A path match alone would let a permanent edit ride in beside a patch, and
`--unapply` strips only the patch's hunk, so that edit would reach rerere
uncatalogued.

The series is read from the same tree as the change: `HEAD` for `--base`, the
index for the pre-commit run, so an unstaged patch does not cover a staged edit.
`fork-surface.yml` calls the same script, so CI picks it up with no workflow
change. `scripts/__tests__/test_fork_surface.py` has five cases. Against
origin/main's guard the two patch cases fail and the three block cases pass.

### body-parser - no further patch

The pin to `^1.20.9` stays tracked by #165, and the age gate clears it on
2026-10-29.

**The PromQL mount never reads a raw body.** `routers/api/prometheus.ts:56`
mounts `express.urlencoded` on a router that `api-app.ts:211` mounts after the
global parsers at `api-app.ts:78-80`. body-parser's `read()` sets `req._body`
before `contentstream()` runs (`lib/read.js:46`), and the router's parser
returns early on it (`lib/types/urlencoded.js:84`). Measured with that stack: a
gzip and a deflate urlencoded body both 415 from the outer parser, a plain body
parses, and the router's parser saw an unparsed body zero times.
`dfe/__tests__/body-parser-inflate.test.ts` now pins the mount order and the
behaviour.

**OpAMP stays inflating.** The OpAMP specification's plain HTTP transport says
"Server implementations MUST honour the "Content-Encoding" header and MUST
support gzipped or uncompressed request bodies" (opamp-spec
`specification.md:564-566`), so `inflate: false` on `opamp/app.ts:15` would
break a conforming client. It is also unreached here. `dfe/deploy/contract.json`
publishes 8080 and the metrics port, and `git grep -i -E "4320|opamp"` over
dfe-infra origin/main matches only digest strings.

### zod - one request takes the API down, and `.max()` does not bound it

Measured with the built `DashboardWithoutIdSchema`, the schema POST
`/dashboards` validates, on Node 24.17 with the default 4,288 MB heap it takes
on desktop-derek. The image sets no `--max-old-space-size`.

| Body                                          | Size    | Parse  | Issues    | Peak RSS               |
| --------------------------------------------- | ------- | ------ | --------- | ---------------------- |
| `tiles`: 100,000 x `{}`                       | 0.3 MB  | 6.1 s  | 600,000   | 975 MB                 |
| `tiles`: 400,000 x `{}`                       | 1.1 MB  | 20.1 s | 2,400,000 | 3,304 MB               |
| `tiles`: 1,000,000 x `{}`                     | 2.9 MB  | -      | -         | heap OOM abort at 62 s |
| one tile, `config.select`: 100,000 x `{}`     | 0.29 MB | 22.0 s | 1         | 2,721 MB               |
| `containers`: 100,000 x `{}`, upstream max 50 | 0.29 MB | 0.6 s  | 300,001   | 329 MB                 |
| `tags`: 1,000,000 x `1`                       | 1.9 MB  | 1.3 s  | 1,000,000 | 750 MB                 |

On a 100,000-tile failure, `zod-express-middleware` then serialises every issue
into the 400 response: 107.5 MB, a further 1.0 s.

Three things follow, and they change what a fix looks like.

- The 32mb body limit is no bound. A 2.9 MB body exhausts the heap, and the
  parse blocks the event loop for every org until it dies.
- `.max()` does not stop the walk on 3.x. `ZodArray._parse` adds the `too_big`
  issue and then still parses every element
  (`node_modules/zod/v3/types.js:1788-1811`). Upstream's own
  `containers.max(DASHBOARD_MAX_CONTAINERS)` shows it: 100,000 containers give
  300,001 issues.
- Bounding `tiles` and `tags` leaves the worse amplifier open.
  `SavedChartConfigSchema` is a three-way union, and a failed union keeps every
  branch's issues, so one tile with a 100,000-element `select` costs more than
  100,000 tiles do.

For scale, the eight dashboards dfe-engine ships (origin/main) carry at most 29
tiles, 41 array elements, 457 JSON nodes and 26 KB.

The `THREAT-MODEL.md` "no rate limit inside the HyperDX API" class covers
request volume, not a single request that ends the process, so the earlier "left
as it stands" no longer holds.

### zod - patch 0004 bounds the body before any route validates it

Every authenticated route whose body or query schema walks an unbounded array or
record:

| Route                                                                                 | Validated at                                                                                      | What the walk runs over                                                                                 | Who reaches it |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | -------------- |
| POST `/dashboards`                                                                    | `routers/api/dashboards.ts:140-141`                                                               | `tiles`, `tags`, `filters`, `savedFilterValues` (`types.ts:2265-2270`), `select` under the config union | any member     |
| PATCH `/dashboards/:id`                                                               | `routers/api/dashboards.ts:175-179`                                                               | the same, through `DashboardSchema.partial()`                                                           | any member     |
| PUT and POST `/dashboards/preset/:presetDashboard/filter`                             | `routers/api/dashboards.ts:269`, `:306`                                                           | `appliesToSourceIds` (`types.ts:2153`)                                                                  | any member     |
| POST `/saved-search`                                                                  | `routers/api/savedSearch.ts:38-39`                                                                | `tags`, `filters`, `alerts` (`types.ts:1268-1271`), `alerts` a union                                    | any member     |
| PATCH `/saved-search/:id`                                                             | `routers/api/savedSearch.ts:62-63`                                                                | the same, through `.partial()`                                                                          | any member     |
| PUT `/pinned-filters`                                                                 | `routers/api/pinnedFilters.ts:55-67`                                                              | the `filters` record, whose 100-key cap is a refine that runs after the walk (`types.ts:1305-1312`)     | any member     |
| POST `/dfe/export-sql`                                                                | `dfe/routers/query-export.ts:30-32`, `:85-88`                                                     | `select` under the config union, behind `limitExportBody`'s 16 KiB cap                                  | any member     |
| GET `/v1/prometheus` label lookups                                                    | `routers/api/prometheus.ts:997`                                                                   | `match[]` in the query, which qs stops at 1,000 parameters                                              | any member     |
| `/alerts`, `/webhooks`, `/sources`, `/connections` and `/team` writes, `/dfe/sources` | `routers/api/alerts.ts:344`, `:366`, `webhooks.ts:140`, `sources.ts:41`, `:72`                    | alert, webhook and source arrays                                                                        | the engine     |
| `/api/v2`, `/mcp`                                                                     | `utils/zod.ts:127`, `:862`, `v2/utils/dashboards.ts:1403`, `mcp/tools/dashboards/schemas.ts:1577` | tiles, fields, containers                                                                               | the engine     |

No other member route walks one: `/ai` (`ai.ts:27-31`), the onboarding bodies
(`me.ts:97`, `:117`), `/favorites` (`favorites.ts:31`, `:57`) and registration
(`root.ts:18-26`) carry no array. Query strings stop at qs's 1,000-parameter
default and urlencoded bodies at body-parser's, so the vector is the JSON body
alone.

Every route's real use but a pack push fits one bound, so the patch mounts one guard at the end
of `parseBody` (`middleware/bodyParser.ts`), which every route that takes a body
mounts after its auth check and before its router.
`dfe/middleware/json-body-bound.ts` walks the parsed body once and answers 413
at the first container that takes the total past either limit:

- **2,000 array elements.** Upstream's own 500-tile cap at the 2.9 elements per
  tile the shipped dashboards carry is 1,450.
- **20,000 object members.** The same 500 tiles at the shipped 28 members a tile
  is 14,000, and members are what bounds a record.

Corrected 2026-12-28: PUT `/dfe/packs/:name` (sent by the engine alone) gets 50,000 elements and 500,000 members because one push holds every tile of a pack.

The worst bodies inside the first two limits, measured the same way:

| Body                                                    | Parse | Peak RSS |
| ------------------------------------------------------- | ----- | -------- |
| `/saved-search` `alerts`: 2,000 x `{}`                  | 1.9 s | 270 MB   |
| `/saved-search` `alerts`: 2,000 x 9 wrong-typed members | 1.6 s | 269 MB   |
| one tile, `select`: 2,000 x 9 wrong-typed members       | 0.9 s | 190 MB   |
| one tile, `select`: 2,000 x `{}`                        | 0.5 s | 154 MB   |
| `/pinned-filters` record: 20,000 invalid keys           | 0.1 s | 85 MB    |

Outside them, the same record at 1,000,000 keys took 3.8 s and 756 MB.

So one request can no longer end the process. Corrected 2026-12-28: these are the measured member bodies, not every body inside the limits. The wider bound of a pack push (sent by the engine alone) isn't measured. What is left is the request-volume class THREAT-MODEL.md already carries. PUT `/pinned-filters` declares up to 100 keys of 50 values,
5,100 array elements, which the bound refuses above 2,000. The console pins a
handful.

`dfe/__tests__/json-body-bound.test.ts` sends the 400,000-tile body and gets 413
in 189 ms with the dashboard schema never called. Without the guard a 2,001-tile
body reaches it. The shipped-dashboard fixture and a valid 500-tile dashboard
pass. Each route class above has an over-bound case that 413s before its schema
runs and an in-bound case that reaches it. With 0004 stripped, the mount
assertion fails.

0004 does not depend on 0003. Its hunks sit clear of 0003's lines, and it
applies to `api-app.ts` with 0003 reversed, so the 2026-10-29 pin leaves it
standing. No verdict goes into `scripts/dismiss-triaged-alerts.py` for
Dependabot alerts 367 to 371, because the vulnerable walk is still in the tree
and only its input is bounded.

### fast-uri, undici, serialize-javascript - recorded, not fixed

| Package              | Version | Advisories                                                             | Highest CVSS | In the image                  |
| -------------------- | ------- | ---------------------------------------------------------------------- | ------------ | ----------------------------- |
| fast-uri             | 3.1.8   | GHSA-333x-w4r6-6crp, -w74x-v6f9-j3xg, -wjr9-j795-jxcr, -xhq7-xmqj-769h | 6.1          | yes, ajv under the MCP SDK    |
| undici               | 7.30.0  | GHSA-4qv8-2p9j-2685, -f72v-6w45-q472, -xjj6-f33q-929c                  | 7.5          | yes, `@ai-sdk/provider-utils` |
| undici               | 8.11.2  | the same three                                                         | 7.5          | no, node-gyp                  |
| serialize-javascript | 6.0.2   | GHSA-m5mm-p8h7-m29v                                                    | 2.1          | Next's server trace only      |

**fast-uri** moved from the 3.1.4 the 2026-09-21 verdict names to 3.1.8, and the
four new advisories are all `< 3.1.9`, so it is inside the range again. ajv
8.20.0 is still its only production parent, via `@modelcontextprotocol/sdk`
1.32.1. The api's own `ajv ^8.20.0` is a devDependency
(`packages/api/package.json:87`) for `mcp/__tests__/toolSchemas.test.ts`. ajv
resolves `$ref` in our own schemas and answers whether a string is a `uri`, and
nothing fetches or authorises on what fast-uri returns. All four are low or
moderate. 3.1.9 was published 2026-10-19 and the `^3.0.1` range admits it.

**undici 7.30.0** is the one high. GHSA-xjj6-f33q-929c needs undici's `fetch` to
decode a response carrying many `Content-Encoding` layers, which means a
malicious server answering a request undici made. provider-utils loads undici
only in `createSafeNodeFetch` (`dist/index.js:1184-1201`), the fetch
`fetchUntrustedUrl` uses to download a URL a prompt references. The api's
prompts are text: `packages/api/src` holds no image or file part. And
`getAIModel()` throws unless `AI_PROVIDER` or `ANTHROPIC_API_KEY` is set
(`controllers/ai.ts:46-56`), which `.env.dfe-example` and
`docker-compose.dfe.yml` do not name. 7.30.1 was published 2026-10-15 and
`^7.29.0` admits it. **undici 8.11.2** comes from node-gyp, which fsevents and
evp_bytestokey pull in at build time.

**serialize-javascript 6.0.2** is the copy the existing GHSA-5c6j-r48x-rmvq and
GHSA-qj8w-gfj5-8c6v ignores already cover, under terser-webpack-plugin. Its
`scripts/dismiss-triaged-alerts.py` verdict said it was absent from the image,
which the osv-scanner reason contradicts, and now says what the osv-scanner
reason says.

None has a Dependabot alert yet. Each now has a verdict in
`scripts/dismiss-triaged-alerts.py` and `osv-scanner.toml`, and the osv-scanner
ignores for braces (GHSA-vfj7-8cjw-p6xm) and sprintf-js (GHSA-hp3w-g68c-fv3c),
which matched nothing, are gone.

### The audit, before and after

| Run                        | main                                                                                             | This change                 |
| -------------------------- | ------------------------------------------------------------------------------------------------ | --------------------------- |
| osv-scanner on `yarn.lock` | 16 rows: body-parser, fast-uri x4, serialize-javascript, undici x6, zod x4, and 2 unused ignores | 5 rows: body-parser, zod x4 |
| `yarn npm audit`           | not run                                                                                          | not run                     |

## 2026-10-25 - the last two osv-scanner rows recorded

osv-scanner reported five rows on `yarn.lock`, and CI printed "issues found
(non-blocking)" for them. Both advisories now carry a verdict in
`osv-scanner.toml`. Neither moves the lockfile.

### body-parser GHSA-27r3-jxmh-p828 - patched, ignored until the pin

Patch 0003 is applied on main: `api-app.ts:79-81` carry `inflate: false`, and
`scripts/security-override.py --verify` reports all four patches applied. The
image builds from that tree (`Dockerfile:48`), and `fork-surface.yml:84` runs
`--verify` on every change. The ignore carries `ignoreUntil = 2026-10-29`, the
day the age gate admits 1.20.9, so the row comes back the day #165 is due.

### zod GHSA-mrhx-c7xc-m3w5 - the v4 core ships inside 3.25.76

The 2026-10-24 sections hold the v3 measurements and patch 0004. One claim there
is incomplete: nothing in `packages/*/src` imports `zod/v4`, but shipped
dependencies do. 3.25.76 carries the v4 core, and `handleArrayResult`, the
function the advisory names, is at `node_modules/zod/v4/core/schemas.js:616`.

| Package                     | Loads                                                                | On what input                    | Who reaches it                                            |
| --------------------------- | -------------------------------------------------------------------- | -------------------------------- | --------------------------------------------------------- |
| `@modelcontextprotocol/sdk` | `zod/v4` at `dist/cjs/types.js:32`                                   | every JSON-RPC message on `/mcp` | the engine, `requireServicePrincipal` at `api-app.ts:144` |
| `ai`, `@ai-sdk/*`           | `zod/v4` in `ai`, `provider-utils`, `openai`, `anthropic`, `gateway` | the AI provider's responses      | nobody unless `AI_PROVIDER` or `ANTHROPIC_API_KEY` is set |

`/mcp` hands the transport the parsed `req.body` (`mcp/app.ts:77`), so
`boundJsonBody` at the end of `parseBody` bounds it too.

`yarn workspaces focus @hyperdx/api --production`, the image's install, leaves
one copy, `node_modules/zod` 3.25.76. The 4.x copies exist only in the full
install, nested under devDependencies: 4.4.3 under Stryker
(`common-utils/package.json:29`), 4.3.6 under knip and `@eslint-react/shared`,
and 4.1.13 under `eslint-plugin-react-hooks`. The image's
`packages/common-utils/node_modules` (`Dockerfile:99`) holds only `dotenv`.

Recorded as mitigated rather than fixed. No 3.x release carries the fix, and
4.6.6 is a zod major across four workspaces and `zod-express-middleware`'s
`^3.2.0` peer, which is an upstream migration, not an override.

| Run                        | main                        | This change     |
| -------------------------- | --------------------------- | --------------- |
| osv-scanner on `yarn.lock` | 5 rows: body-parser, zod x4 | no issues found |

## 2026-10-28 - body-parser 1.20.9 pinned, patch 0003 dropped

GHSA-27r3-jxmh-p828 is fixed by the `body-parser ^1.20.9` entry in
`security/overrides.yaml`, and patch 0003 is gone with its `inflate: false`
hunks in `api-app.ts`. The pin covers every mount, including the OpAMP and
PromQL parsers the patch left inflating.

body-parser 1.20.9 was published 2026-10-22T11:38Z, six days before this change.
`npmMinimalAgeGate: 7d` refuses it until 2026-10-29, so `.yarnrc.yml` carries a
`body-parser` line under `npmPreapprovedPackages` for the one day. Delete the
line on or after 2026-10-29.

The lockfile moves two things:

- `body-parser` 1.20.6 to 1.20.9. The `~1.20.3` descriptor from express becomes
  `^1.20.9`.
- `qs` 6.15.3 to 6.16.1, because body-parser 1.20.9 declares `qs ~6.16.0`.
  express keeps its own qs 6.14.2.

`dfe/__tests__/body-parser-inflate.test.ts` is replaced by
`dfe/__tests__/body-parser-version.test.ts`, which resolves body-parser from
express and fails below 1.20.9. The `osv-scanner.toml` ignore for the advisory
is deleted, since the lockfile no longer carries an affected version.

## 2026-10-29 - undici pinned, qs and deepmerge recorded

Thirteen Dependabot alerts, graded against the root Dockerfile's image.

| Alerts  | Package                       | Verdict                                                                                     |
| ------- | ----------------------------- | ------------------------------------------------------------------------------------------- |
| 386-395 | undici 7.30.0, 8.11.2         | pinned `^7.30.1` in `security/overrides.yaml`, no live vector (the register entry says why) |
| 385     | qs 6.14.2, 6.15.1             | recorded in `osv-scanner.toml`: the throw needs `qs.stringify` with `arrayFormat: 'comma'`  |
| 384     | postcss-selector-parser 6.1.4 | already recorded in `osv-scanner.toml`: CSS-modules build plugins under Storybook           |
| 396     | deepmerge 4.3.1               | recorded in `osv-scanner.toml`: no fixed release, jest and Storybook only                   |

The undici pin is one generated line and upstream already took 7.30.1 in
hyperdxio/hyperdx#3462, so `--check` unwinds it at the next sync. It also moves
node-gyp's 8.11.2 to 7.30.1. node-gyp installs only on macOS, under fsevents,
and 7.30.1 exports the `Agent`, `EnvHttpProxyAgent`, `RetryAgent` and `fetch`
its `lib/download.js:2` takes. The image's Node 24.22.1 reports
`process.versions.undici` 7.30.1, so the global `fetch` the provider calls use
is already patched.

The three undici ignores in `osv-scanner.toml` (GHSA-4qv8-2p9j-2685,
GHSA-f72v-6w45-q472, GHSA-xjj6-f33q-929c) are deleted, because the lockfile no
longer carries an affected version.

| Run                        | main                                  | This change     |
| -------------------------- | ------------------------------------- | --------------- |
| osv-scanner on `yarn.lock` | 13 rows: undici x10, qs x2, deepmerge | no issues found |

## 2026-11-02 - follow-redirects 1.16.2 pinned, glob and minimatch recorded

Three alerts from advisories published 2026-10-27 to 2026-10-28.

| Alert | Package          | Advisory            | Fixed in | Verdict                                       |
| ----- | ---------------- | ------------------- | -------- | --------------------------------------------- |
| #398  | follow-redirects | GHSA-mrwp-f3q8-3g9p | 1.16.2   | pinned `^1.16.2` in `security/overrides.yaml` |
| #399  | glob             | GHSA-3g3m-2fjr-6pw4 | 14.0.2   | recorded in `osv-scanner.toml`, no pin        |
| #400  | minimatch        | GHSA-g3hv-75wg-m249 | 11.0.1   | recorded in `osv-scanner.toml`, no pin        |

### follow-redirects - in the image, following no redirect

Same copy and same reasoning as 2026-10-21. `@slack/webhook` 7.0.7 pulls axios
1.20.0, which resolves follow-redirects into the api focus, and
`IncomingWebhook.js:26` sets `maxRedirects: 0`. The advisory needs a cross-realm
`sensitiveHeaders` array, and nothing in `packages/*/src` sets
`sensitiveHeaders`. The advisory also says axios normalises the array.

Pinned anyway, because the entry is one generated line. The pin moves nx's copy
too, and the `osv-scanner.toml` ignore for the advisory is deleted since the
lockfile no longer carries 1.16.1. The lockfile diff is four lines out and four
in.

### glob and minimatch - build tooling, and a pin that breaks it

A traversal of `yarn.lock` from the api's production `dependencies`, applying
`resolutions` and each workspace's own `package.json`, reaches no copy of either
package that the advisories match. The affected copies are glob 9.3.5, 10.5.0
and 13.0.6 (the range starts at 9.0.0, so 7.x is clear), and every minimatch
below 11.0.1. Their parents are jest, sucrase, rimraf, eslint, nodemon and the
CLI. The traversal is not a `yarn workspaces focus` install and the Next trace
was not rebuilt.

Neither is pinned, for two reasons:

- Both sit below the register's bar, which is high or critical with a live
  vector. The glob flaw is an availability bug for a caller that relies on an
  `AbortSignal` to bound a walk, and the minimatch one needs an attacker-written
  pattern at `optimizationLevel` 2 or higher.
- The fixed majors would break their parents. minimatch 11.0.1 is ESM-first with
  named exports, while `eslint-plugin-react`, `-import` and `-n` call
  `require('minimatch')` as a function (3.1.2). glob 14 is a week old and
  jest-config 30.2.0 asks for `^10.3.10`.

| Run                        | main                    | This change             |
| -------------------------- | ----------------------- | ----------------------- |
| osv-scanner on `yarn.lock` | 133 filtered, no issues | 132 filtered, no issues |

## 2026-11-11 - mongoose 6.13.12 pinned, fast-xml-parser recorded

Six osv-scanner rows from advisories published 2026-11-10, on main at
`51e85bdfa` (CI run 42944294409).

| Advisory            | Package         | Severity | Fixed in | Verdict                                               |
| ------------------- | --------------- | -------- | -------- | ----------------------------------------------------- |
| GHSA-8332-j7wj-wjw4 | mongoose        | high     | 6.13.12  | REAL - pinned `^6.13.12` in `security/overrides.yaml` |
| GHSA-pcrw-h46h-c93h | mongoose        | critical | 6.13.11  | no vector, cleared by the same pin                    |
| GHSA-gg4r-jv3p-qx3c | mongoose        | high     | 6.13.12  | no vector, cleared by the same pin                    |
| GHSA-6972-9mcm-vhwj | mongoose        | moderate | 6.13.12  | no vector, cleared by the same pin                    |
| GHSA-wr5m-5jph-8m96 | mongoose        | moderate | 6.13.12  | no vector, cleared by the same pin                    |
| GHSA-474x-hrwr-fgx4 | fast-xml-parser | low      | 5.12.0   | recorded in `osv-scanner.toml`, no pin                |

### GHSA-8332 - one request stops every query

`validateRequest` from zod-express-middleware 1.4.0 checks the body and leaves
`req.body` as sent, and `DashboardSchema` and `SavedSearchSchema` are
non-strict, so an unknown top-level key reaches mongoose. PATCH /dashboards/:id
and PATCH /saved-search/:id pass it to `findOneAndUpdate`, whose `_mergeUpdate`
calls `utils.mergeClone({}, update)`. In 6.13.10 a `toString` key resolves to
the inherited `Object.prototype.toString`, and `{"toString":{"call":1}}` sets
its `call` to 1. POST /dashboards reaches the dotted-path `$__set` the same way
with `"savedDateRange.toString.call":1`, because `savedDateRange` is Mixed.
After either, every cast throws
`Object.prototype.toString.call is not a function` until the process restarts.

Measured offline against the dashboard schema, with no database: 6.13.10 is
polluted by the PATCH and the Mixed POST payloads, and 6.13.12 by neither.
`dfe/__tests__/mongoose-inherited-keys.test.ts` runs the three payloads against
the real models.

Both routes take a console session, not the engine principal, and only the
`viewer` role is refused writes. Every org shares the one API process.

### The other five

- GHSA-pcrw and GHSA-gg4r make `sanitizeFilter` work where it is set. Nothing in
  `packages/` sets it, and `connectDB` passes only pool and heartbeat options.
- GHSA-6972 needs an attacker-named `Schema.virtual()`. The one virtual is the
  literal `hasPasswordAuth` in `models/user.ts`.
- GHSA-wr5m needs an attacker-chosen discriminator value. The only discriminated
  model is Source, keyed on `kind`, and its writes are engine-only.
- GHSA-474x needs `stopNodes`. The only shipped parent, `@aws-sdk/client-sts`
  3.279.0 under mongodb's optional AWS credential provider, sets none.

The lockfile moves mongoose 6.13.10 to 6.13.12 and mquery 4.0.3 to 4.0.4. Both
were published 2026-10-23, past `npmMinimalAgeGate`.

## 2026-11-16 - the 2.45.0 sync, re-resolved

43 open Dependabot alerts after the 2.45.0 merge (#226): 1 critical, 18 high, 22
moderate, 2 low. osv-scanner on main reported 48 rows across 16 packages. Every
one is a fix main already held in the lockfile alone, which the merge driver
replaced with 2.45.0's lockfile. Step 5 of the cycle (`yarn up -R` on what main
had moved past upstream) was not run on the sync.

```sh
yarn up -R node-gyp tar socks express-rate-limit ip-address browserslist \
  baseline-browser-mapping caniuse-lite brace-expansion \
  @modelcontextprotocol/sdk @hono/node-server protobufjs \
  postcss-selector-parser fast-copy terser-webpack-plugin \
  serialize-javascript '@storybook/*' @vitest/mocker
yarn up -R storybook
```

No `package.json` moves, the register is unchanged, and all four patches apply.

| Alerts                           | Package                                             | Was                  | Now           | In the api production focus |
| -------------------------------- | --------------------------------------------------- | -------------------- | ------------- | --------------------------- |
| 17-25, 52, 55, 185, 211-214, 240 | tar, via node-gyp                                   | 6.2.1                | 7.5.22        | no                          |
| 49, 154, 377                     | serialize-javascript, via terser-webpack-plugin 5.3 | 6.0.2                | gone          | no                          |
| 115, 248, 296, 364, 413, 414     | ip-address                                          | 9.0.5, 10.1.0        | 10.7.6        | yes                         |
| 279, 280                         | browserslist                                        | 4.28.0, 4.28.1       | 4.29.5        | no                          |
| 285                              | baseline-browser-mapping                            | 2.8.30, 2.10.x       | 2.11.35       | no                          |
| 300, 303, 306, 307               | brace-expansion                                     | 1.1.17, 2.1.3, 2.1.4 | 1.1.21, 2.1.7 | yes, 2.1.7                  |
| 345, 415-418, 420                | @modelcontextprotocol/sdk                           | 1.29.0               | 1.32.2        | yes                         |
| 421, 422                         | @hono/node-server                                   | 1.19.17              | 2.1.6         | yes                         |
| 201                              | protobufjs                                          | 7.6.2                | 7.6.6         | yes                         |
| 270, 384, 419                    | postcss-selector-parser                             | 6.1.4, 7.1.1         | 6.1.6, 7.1.8  | no                          |
| 326                              | fast-copy, via pino-pretty                          | 3.0.2                | 3.1.0         | no                          |
| 284, 361                         | @vitest/mocker, via Storybook 10.1.4                | 3.2.4                | gone          | no                          |

The critical, alert 213 (GHSA-23hp-3jrh-7fpw), is the 2026-10-01 verdict again:
`node-gyp@npm:latest` was locked back at 10.2.0, and nothing installs through it
on Linux. The MCP SDK is the one reachable from a request. `/mcp` is mounted
behind `requireServicePrincipal` (`api-app.ts:153`), so only the engine or an
admin-minted key gets to its body handling. brace-expansion 5.0.8 stays, nx's
exact pin, recorded 2026-10-01.

The 22 `osv-scanner.toml` ignores the scanner reported unused are deleted.

| Run                        | main                                    | This change     |
| -------------------------- | --------------------------------------- | --------------- |
| osv-scanner on `yarn.lock` | 48 rows, 16 packages, 20 unused ignores | no issues found |

## 2026-12-02 - http-proxy-middleware 4.2.2 pinned, tar and the rest recorded

29 open Dependabot alerts on main at `49f2ef3f4`, most from advisories published
2026-12-01. A traversal of `yarn.lock` from the api's and the app's production
`dependencies`, applying `resolutions` and each workspace's own `package.json`,
finds two of the eight packages in the image: http-proxy-middleware and
cross-spawn. It is a traversal, not a `yarn workspaces focus` install, and the
Next trace was not rebuilt.

| Alerts        | Package                | In the image         | Verdict                                                      |
| ------------- | ---------------------- | -------------------- | ------------------------------------------------------------ |
| 441, 442      | http-proxy-middleware  | 4.1.1, api and Next  | pinned `^4.2.2` in `security/overrides.yaml`, no live vector |
| 445, 446      | cross-spawn            | 7.0.6, under MCP SDK | Windows only, dismissed, recorded in `osv-scanner.toml`      |
| 450-466       | tar 7.5.22             | no                   | dismissed, recorded, the #444 verdict                        |
| 440, 443, 447 | minimatch              | no                   | dismissed, recorded                                          |
| 437, 439      | glob                   | no                   | dismissed, recorded                                          |
| 448           | ws 7.5.11              | no                   | dismissed, recorded                                          |
| 449           | terser 5.44.1          | no                   | dismissed, recorded                                          |
| 438           | webpack-dev-middleware | no                   | dismissed, already recorded                                  |

### http-proxy-middleware - in the image twice, neither path reachable

`packages/api/package.json:51` declares it for the ClickHouse proxy, and
`packages/app/pages/api/[...all].ts` uses it for Next's `/api` proxy. #442
crashes the process from an `Upgrade` request and a reset, but 4.1.1 subscribes
to the server's `upgrade` event only when `ws` is true
(`dist/http-proxy-middleware.js:94`), and neither proxy sets `ws` or wires
`.upgrade`. #441 needs `fixRequestBody`, and nothing in `packages/` calls it.

Pinned anyway, because the entry is one generated line. Upstream took 4.2.2 in
hyperdxio/hyperdx#3880, 24 commits past our base, so `--check` unwinds it at the
next sync. The lockfile moves http-proxy-middleware to 4.2.2 and httpxy 0.5.3 to
0.5.6.

### cross-spawn - Windows only, and the fix is under the age gate

The injection runs through `cmd.exe` on Windows, and the image is Linux. The
image copy is 7.0.6 under `@modelcontextprotocol/sdk` 1.32.2, where only
`client/stdio.js` loads it, and nothing in `packages/api/src` imports that
module. The 5.1.0 copy is spawndamnit under `@changesets/cli`. The fix, 7.1.0,
was published 2026-11-28 and is inside `npmMinimalAgeGate` until 2026-12-05, so
it is not pinned.

### tar - one parent, and it never runs

`yarn.lock` has one tar entry, `tar@npm:^7.5.7` at 7.5.22, and its one parent is
`node-gyp@npm:latest` (13.1.0), Yarn's implicit build dependency for fsevents
and evp_bytestokey. It unpacks Node headers at install and is not in the image.
node-gyp 13.1.0 is the latest and asks for `^7.5.7`, and 17 of the 18 advisories
are fixed only in tar 8. GHSA-ph3c-p786-j4rp is fixed in 7.5.24, inside the
range, which clears the age gate on 2026-12-03.

minimatch 8.0.7 to 11.0.3, glob 9.3.5 to 14.0.2 and ws 7.5.11 sit under jest,
rimraf, typescript-eslint, nx, Stryker and the CLI workspace, and every pattern
they match is written in code or config. terser runs at build. The ws 8.x copies
already resolve 8.23.0, the fix.

Six `osv-scanner.toml` ignores the scanner reported unused are deleted. One is
zod GHSA-mrhx-c7xc-m3w5: `yarn.lock` now resolves only zod 4.6.7, above that
advisory's range.

| Run                        | main                                   | This change     |
| -------------------------- | -------------------------------------- | --------------- |
| osv-scanner on `yarn.lock` | 32 rows, 12 packages, 6 unused ignores | no issues found |

## 2026-12-09 - two mongodb driver advisories, neither reachable

Two advisories against the MongoDB Node.js driver, published 2026-12-08 23:20 UTC, on main at `2c7b81e22`. Dependabot had raised no alert yet. osv-scanner reported both.

| Advisory            | Severity | Fixed in      | Copies in the image | Verdict             |
| ------------------- | -------- | ------------- | ------------------- | ------------------- |
| GHSA-qmhq-mh7j-xr7c | critical | 7.8.0         | 4.17.2, 6.16.0      | no vector, recorded |
| GHSA-77w5-j825-v4qm | high     | 6.22.0, 7.8.0 | 6.16.0              | no vector, recorded |

`yarn workspaces focus @hyperdx/api --production` leaves two copies, and both talk to the store. `node_modules/mongoose/node_modules/mongodb` is mongoose 6.13.12's exact pin, and every model read and write goes through it. `node_modules/mongodb` is the api's own `^6.15.0`, and the focus install warns that it feeds connect-mongo's `^4.1.0` peer. `api-app.ts:61` builds the session store from `mongoUrl: config.MONGO_URI`, and connect-mongo 4.6.0 opens its own client with `MongoClient.connect(options.mongoUrl, options.mongoOptions)` (`build/main/lib/MongoStore.js:110`). The app's copy is imported only by `tests/e2e/utils/db-helpers.ts`. Trivy still finds 6.16.0 under `packages/app/node_modules` in the Next standalone tree (code scanning 232). It loads only through the `HDX_PREVIEW_INLINE_API` import in `pages/api/[...all].ts`, and no DFE deploy sets that. Corrected 2026-12-24: `dfeShareMongoClient` has since handed connect-mongo mongoose's client, so 6.16.0 opens no connection. The store is now built at `api-app.ts:64`.

GHSA-qmhq needs a `mongodb+srv://` URI and control of the DNS answers the driver gets. The advisory says so: "Applications using mongodb:// connection strings are not impacted". Every DFE deploy hands HyperDX a `mongodb://` URI naming one host - dfe-infra `argocd/values/apps/dfe-hyperdx/values.yaml:133` and `helm/charts/dfe-extras/values.yaml:226`, dfe-docker `docker-compose.yml:701`, and our `docker-compose.dfe.yml:100`. TLS doesn't stop the redirect, so an operator who sets an SRV string in `mongodb.uri` trusts every DNS answer on the path. Use a `mongodb://` host list until the driver reaches 7.8.0. There is no fix to pin either. 4.x and 6.x have no patched release, and mongoose 6 is bound to the 4.x driver.

GHSA-77w5 needs `timeoutMS`, the experimental client-side operation timeout. Nothing in `packages/api` sets it, `connectDB` passes `heartbeatFrequencyMS` and `maxPoolSize` only (`models/index.ts:62`), connect-mongo passes no client options, and no DFE `MONGO_URI` carries it. The 4.x copy is below the range. Were an operator to add `timeoutMS` to the URI, replies on the session-store client could cross between users. A name-keyed override would move mongoose's pinned 4.17.2 as well, so the ignore stays until upstream's lockfile resolves 6.22.0 or later.

| Run                        | main                 | This change         |
| -------------------------- | -------------------- | ------------------- |
| osv-scanner on `yarn.lock` | 13 rows, 10 packages | 10 rows, 8 packages |

## 2026-12-11 - mongodb OIDC ENVIRONMENT advisory, not reachable

GHSA-c5cf-gf4q-92vj (medium, 6.5, fixed in 7.9.0, range `>= 6.7.0, < 7.9.0`) lets the driver's `MONGODB-OIDC` environment handling skip `ALLOWED_HOSTS` and hand a human-callback bearer token to the wrong host. The advisory says the callbacks "can be specified only in the options object", never in the URI. Dependabot raised it as #486, #487 and #488.

Only the 6.16.0 copy is in range: mongoose's pinned 4.17.2 is below it. That copy serves connect-mongo's session store, which `api-app.ts:61` builds as `new MongoStore({ mongoUrl: config.MONGO_URI })`, and connect-mongo 4.6.0 passes its `mongoOptions`, empty by default, to `MongoClient.connect` (`build/main/lib/MongoStore.js:110`). No api or app source passes `OIDC_CALLBACK`, `OIDC_HUMAN_CALLBACK` or `authMechanismProperties`. So no callback exists for a token to leak from, even where an operator points `mongodb.uri` at an external service with `authMechanism=MONGODB-OIDC`. Every DFE deploy uses `SCRAM-SHA-256` today: dfe-infra `helm/charts/dfe-extras/values.yaml:234`, `argocd/values/apps/dfe-hyperdx/values.yaml:145`, and dfe-docker `docker-compose.yml:710`. Corrected 2026-12-24: `dfeShareMongoClient` has since handed connect-mongo mongoose's client, so 6.16.0 opens no connection at all. The store is now built at `api-app.ts:64`.

The ignore in `osv-scanner.toml` stays until upstream's lockfile resolves 7.9.0 or later. Dependabot #486-#488 are dismissed as `not_used` with the same reason.

## 2026-12-20 - semver range ReDoS, and Go and busybox CVEs in images we don't publish

### semver - GHSA-rfgr-cjwv-66j6, not reachable

osv-scanner on main at `98f5ba4c9` (CI run 50589466515) reported 9 rows, all one advisory: GHSA-rfgr-cjwv-66j6, medium, 6.2, `AV:L`, published 2026-12-15. A long run of `v` or `=` in a range string makes range parsing quadratic. It needs an untrusted range passed to `new Range()`, `satisfies()`, `validRange()` or the `*Satisfying()` helpers. Single-version parsing and comparison aren't affected. Fixed in 5.7.3, 6.3.2 and 7.8.6.

The api's production closure, walked from `yarn.lock` and each workspace's `dependencies`, holds one copy: 7.5.4 under jsonwebtoken 9.0.3. Its three call sites test `process.version` against literal ranges (`lib/asymmetricKeyDetailsSupported.js:3`, `lib/psSupported.js:3`, `lib/rsaPssKeyDetailsSupported.js:3`). The app's closure adds 7.8.5 under sharp 0.35.5, which Next traces into the image. sharp tests `process.versions.node` against its own `engines.node` (`dist/libvips.cjs:83`), and its other calls are `coerce` and `gte`. 7.5.2 under node-gyp runs only at install. Nothing under `packages/` imports semver.

So no request reaches a range parser, and medium is below THE BAR anyway. The ignore in `osv-scanner.toml` goes once upstream's lockfile resolves the fixed versions. 7.8.6 clears `npmMinimalAgeGate` on 2026-12-22.

That closure is a lockfile walk, not a `yarn workspaces focus` run, and the Next trace's own `next/dist/compiled/semver` isn't in `yarn.lock`, so osv-scanner can't see it.

### Trivy - 43 alerts, all in images `docker-build.yml` never pushes

The Docker Build run on the same commit (50589466045) uploaded 43 open code-scanning alerts, 29 under `trivy-all-in-one` and 14 under `trivy-otel-collector`. The `app` category has none.

| CVE                             | Package                     | Where                                              | Fixed in                |
| ------------------------------- | --------------------------- | -------------------------------------------------- | ----------------------- |
| CVE-2026-97044, -97047          | golang.org/x/net, stdlib    | otelcontribcol, opampsupervisor, gomplate, migrate | 0.64.0, 1.26.12, 1.27.5 |
| CVE-2026-97048, -97049, -97053  | stdlib 1.26.11, 1.27.3      | otelcontribcol, opampsupervisor, gomplate, migrate | 1.26.12, 1.27.5         |
| CVE-2026-97050                  | stdlib 1.27.3               | opampsupervisor, gomplate                          | 1.27.5                  |
| CVE-2026-116591                 | klauspost/compress 1.19.2   | gomplate                                           | 1.20.2                  |
| CVE-2026-38754, CVE-2026-124747 | busybox 1.37.0-r31 (Alpine) | the collector image's Alpine base                  | r33, r35                |

Every one sits in a binary or package that `docker/otel-collector/Dockerfile` puts in upstream's collector image, or that the all-in-one targets of `docker/hyperdx/Dockerfile` build the same way. `docker-build.yml` builds all three images with `push: false` (lines 89, 152, 236, 262). The image we publish is the root `Dockerfile` (`.hyperi-ci.yaml` `release.container`): a Debian `node` trixie-slim base carrying the api and the app, with no Go binary and no Alpine package. DFE runs `otel/opentelemetry-collector-contrib` as its collector (dfe-infra `helm/charts/otel-collector/values.yaml:8`, dfe-docker `docker-compose.yml:585`).

The alerts are dismissed as won't fix with that reason, as #233-#235 were on 2026-12-10. Both Dockerfiles are upstream's and unchanged from `.upstream-version`, so the fixes arrive with upstream's next base-image or Go bump.

| Run                        | main              | This change     |
| -------------------------- | ----------------- | --------------- |
| osv-scanner on `yarn.lock` | 9 rows, 1 package | no issues found |

## 2026-12-22 - glob ignore bypass, not reachable

GHSA-c6wh-w8c3-cv3g (medium, fixed in 14.0.6, range `>= 14.0.0, < 14.0.6`) drops an absolute `ignore` pattern when the `root` or `cwd` path contains braces. Dependabot raised it as #492 against the one copy in range.

`yarn.lock` resolves glob 14.0.2 for a single parent, `@hyperdx/cli` (`packages/cli/package.json:53`). The other copies are 7.1.6, 7.2.3, 9.3.5 and 10.5.0, all below the range. The root `Dockerfile` installs `yarn workspaces focus @hyperdx/api --production` (line 85), and neither the api nor the app depends on `@hyperdx/cli`, so the copy is not in the image. The CLI is a developer tool the operator runs. Its two `globSync` calls (`packages/cli/src/sourcemaps.ts:190`, `:201`) walk a directory the user names with the fixed ignore `**/node_modules/**/*`, a relative pattern the bug doesn't touch. No request supplies the root.

So no vector, and medium is below THE BAR in `security/overrides.yaml`. #492 is dismissed as `not_used` with that reason. The CLI's range `^14.0.2` takes 14.0.9 (released 2026-12-08) on upstream's next lockfile refresh.

## 2026-12-22 - papaparse 5.7.2 pinned, parse5 recorded, neither reachable

### papaparse - pinned, the quadratic CSV parse is not reachable

GHSA-2m3w-6mh6-8j3w (CVE-2026-127056, high, fixed in 5.7.1) makes `Papa.parse` quadratic on quoted CSV with no delimiter. Dependabot raised it as #493.

`yarn why papaparse` gives one parent, `@hyperdx/app` (`packages/app/package.json:84`). The one import is `packages/app/src/utils/csv.ts:1`, and its one call is `Papa.unparse` at line 7, the serialiser. Three places run it, each on a click in the user's own browser tab:

- the CSV download in search results (`components/DBRowTable.tsx:1169`)
- the CSV download in the table chart (`HDXMultiSeriesTableChart.tsx:488`)
- the CSV download and copy for selected rows (`components/DBTable/RowSelectionMenu.tsx:41`, `:68`)

The api doesn't depend on papaparse and nothing calls `Papa.parse`, so no input reaches the parser. The published v0.3.29-rc.2 image agrees: one browser chunk holds papaparse, one module requires it, and that module calls `unparse`.

Pinned anyway at `^5.7.1` in `security/overrides.yaml`, because the entry is one generated line. The lockfile moves 5.5.3 to 5.7.2. The two versions' `unparse` gave the same output for 40,466 generated tables under the options `csv.ts` passes, quotes, newlines, a BOM and formula prefixes included. Upstream took 5.7.1 in hyperdxio/hyperdx#4005, so once a sync takes that commit `--check` flags the pin for removal.

### parse5 - recorded, not in the image

GHSA-wp8c-jm64-5g84 (high, range `>= 7.0.0, < 8.1.1`) is a denial of service through wrong low-surrogate pairing. Dependabot has no alert for it. osv-scanner reports it.

`yarn.lock` resolves one copy, 7.3.0, under jsdom 26.1.0 and `@types/jsdom`. Both come from `jest-environment-jsdom`, an app devDependency (`packages/app/package.json:145`). The api's production focus doesn't install the app's tree. The v0.3.29-rc.2 amd64 image, built from `5992ad998`, has no `parse5` or `jsdom` package, and none of its 30,250 JavaScript files holds parse5's error codes (Next standalone trace and browser chunks included). The ignore is in `osv-scanner.toml`.

| Run                        | main                         | This change     |
| -------------------------- | ---------------------------- | --------------- |
| osv-scanner on `yarn.lock` | 2 rows, papaparse and parse5 | no issues found |

## 2026-12-23 - es-toolkit, domutils and hono, none reachable

### es-toolkit - template injection

GHSA-mc5p-3gj7-h877 (CVE-2026-144776, high, fixed in 1.53.1, range `>= 1.26.0, < 1.53.1`) lets untrusted `options` passed to `template` in `es-toolkit/compat` run as JavaScript. Dependabot raised it as #495.

`yarn.lock` resolves two copies and no package of ours imports either:

- 1.49.0 under recharts 3.9.1 (`packages/app/package.json:96`), in the app's browser bundle. recharts' source imports `throttle` and ten functions by path, `es-toolkit/compat/get` to `uniqBy`. `template` isn't one of them.
- 1.45.1 under ink 6.8.0 (`packages/cli/package.json:54`), which imports `throttle` alone. The CLI isn't in the image.

So no vector and nothing is pinned. #495 is dismissed as `not_used` with that reason. Both parents ask for `^1.39`, so upstream's next lockfile refresh can take the fix.

### domutils and hono - reported by osv-scanner

Dependabot has no alert for these six.

- domutils 2.8.0 has five advisories on hostile HTML and feeds (two high, three medium, fixed in 4.1.0). It comes only through Storybook's webpack builder and isn't in the image.
- GHSA-fchq-xxfc-3c5m (low, fixed in hono 4.13.26) is in hono's AWS Lambda adapters. hono 4.13.16 ships in the api under `@modelcontextprotocol/sdk` 1.32.2, whose source imports `hono`, `hono/cors` and `@hono/node-server` alone.

| Run                        | main               | This change     |
| -------------------------- | ------------------ | --------------- |
| osv-scanner on `yarn.lock` | 8 rows, 3 packages | no issues found |
