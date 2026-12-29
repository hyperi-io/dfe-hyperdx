# What we changed

The catalogue of our divergence from upstream HyperDX. Keep it accurate: when
you add, remove or move a fork change, update this file in the same commit.

Two machine-readable companions carry the parts a script can check, and they are
the source of truth where this prose disagrees:

- `.fork-surface` - every sanctioned in-place edit to an upstream file
- `.upstream-version` - which upstream release we are built on

Why the fork is built this way is [design.md](design.md). How to move it to a
newer upstream is [sync-cycle.md](sync-cycle.md).

---

<details><summary>Contents</summary>

- [Upstream base](#upstream-base)
- [Where our code lives](#where-our-code-lives)
- [Data layer: DocumentDB](#data-layer-documentdb)
- [Engine token authentication](#engine-token-authentication)
- [Authorization](#authorization)
- [Request validation](#request-validation)
- [DFE integration features](#dfe-integration-features)
- [Config and bootstrap](#config-and-bootstrap)
- [TLS listener](#tls-listener)
- [Container stop](#container-stop)
- [Branding and frontend](#branding-and-frontend)
- [Other edits to the app](#other-edits-to-the-app)
- [Build, CI and tooling](#build-ci-and-tooling)
- [Docs](#docs)
- [Version and image](#version-and-image)
- [Related](#related)

</details>

## Upstream base

- Upstream: <https://github.com/hyperdxio/hyperdx> (HyperDX v2)
- Synced to whatever `.upstream-version` records. It is verified against
  `git merge-base` on every PR, so it cannot quietly drift from the tree.
- Imported at commit `e58f01d` "Initial HyperDX commit", a FLATTENED copy of
  upstream rather than a continuation of their history. `scripts/fork-setup.sh`
  grafts it back on so blame and ancestry work - see
  [design.md](design.md#the-squashed-import-and-the-graft-that-repairs-it).
- The `upstream` remote is required. Without it the conflict-surface guard
  cannot tell our files from upstream's, and the verify checks decline to run
  rather than pass on nothing.
- Our changes live on `main`, merged in as feature PRs, not as a curated patch
  series rebased on a tracked upstream. That is why an upstream bump is a merge
  with real conflict surface rather than a clean rebase.

**RETIRED - the `.dfe[CHG]` shadow-copy convention.** Modified copies of
upstream files were once kept beside the originals with a `.dfe[CHG]` suffix. It
was never wired up (nothing imported the copies, the docker build ignored them),
it had drifted badly, and it blocked the build. All 32 shadow files were
removed. We modify upstream files IN PLACE now, which is why every such edit
must be catalogued in `.fork-surface`.

---

## Where our code lives

Additive paths cannot conflict, and every in-place edit is listed in
`.fork-surface`.

```mermaid
---
config:
  theme: base
  look: neo
  fontFamily: Inter, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif
  flowchart:
    curve: linear
    nodeSpacing: 40
    rankSpacing: 64
    padding: 18
    wrappingWidth: 280
    htmlLabels: true
  elk:
    preset: modelOrder
    nodePlacementStrategy: BRANDES_KOEPF
    nodePlacementAlignment: BALANCED
  themeVariables:
    fontSize: 15px
    lineColor: "#64748B"
    primaryTextColor: "#0F172A"
    nodeBorder: "#334155"
    clusterBorder: "#0072B2"
    edgeLabelBackground: "#FFFFFF"
  themeCSS: >-
    p{margin:0}
    .node[data-look] rect,.node[data-look] path,.node[data-look] polygon,.node[data-look] .outer-path{filter:drop-shadow(0 1px 2px rgba(15,23,42,.10)) drop-shadow(0 6px 14px rgba(15,23,42,.10))}
    .node rect{rx:10px;ry:10px}
    .cluster rect{rx:16px;ry:16px}
    .node .label div{min-width:150px}
    .node.decision .label div{min-width:0}
    .cluster[data-look] rect{filter:none}
    .nodeLabel{line-height:1.35}
    .nodeLabel b{font-weight:600;font-size:15px;letter-spacing:-0.01em}
    .nodeLabel span{font-size:12.5px;font-weight:400;color:#334155}
    .cluster-label span.nodeLabel{display:inline-block;background:#FFFFFF;color:#0B2A3F;border:1.5px solid #0072B2;border-radius:999px;padding:2px 12px;font-size:11.5px;font-weight:700;letter-spacing:.09em;text-transform:uppercase}
    .flowchart-link{stroke-width:1.75px}
    .labelBkg{background:transparent!important}
    span.edgeLabel{display:inline-block;background:#FFFFFF!important;color:#1E293B;border:1px solid #94A3B8;border-radius:999px;padding:2px 10px;font-size:12px;font-weight:500}
    span.edgeLabel p{background:transparent!important}
    span.edgeLabel:empty{display:none}
    .label-icon{width:20px;height:20px;vertical-align:-4px;margin-right:6px}
    .icon-shape path[stroke-width="0"][fill="none"]{fill:#FFFFFF;stroke:#FFFFFF;stroke-width:12px;stroke-linejoin:round}
    .icon-shape p{background:transparent!important;color:#0F172A}
    .ingest .label-icon{color:#0E8A7D}
    .xform .label-icon{color:#7B4FB0}
    .load .label-icon{color:#0072B2}
    .bus .label-icon{color:#A8517F}
    .store .label-icon{color:#00785A}
    .ui .label-icon{color:#D9480F}
    .ext .label-icon{color:#64748B}
---
flowchart LR
  accTitle: L4 Detail -- Where our code lives
  accDescr: Additive paths, the api, app and common-utils dfe directories, the dfe theme, the security and githooks directories, and our docs and scripts, cannot conflict. In-place edits to upstream files conflict on a sync, and .fork-surface lists every one.
  subgraph additive["Additive, cannot conflict"]
    direction TB
    dfedirs("<b>packages/*/src/dfe/**</b>")
    theme("<b>packages/app/src/theme/themes/dfe/**</b>")
    tools("<b>security/, .githooks/,</b><br/><span>our docs and scripts</span>")
  end
  subgraph inplace["In place, conflicts on sync"]
    direction TB
    surface("<b>.fork-surface</b><br/><span>lists every one</span>")
  end
  additive ~~~ inplace
  classDef ext fill:#F4F6F8,stroke:#94A3B8,stroke-width:1.5px,stroke-dasharray:5 4,color:#0F172A
  classDef ingest fill:#FFFFFF,stroke:#0E8A7D,stroke-width:3px,color:#0F172A
  classDef xform fill:#FFFFFF,stroke:#7B4FB0,stroke-width:3px,color:#0F172A
  classDef load fill:#FFFFFF,stroke:#0072B2,stroke-width:3px,color:#0F172A
  classDef bus fill:#FFFFFF,stroke:#A8517F,stroke-width:3px,color:#0F172A
  classDef store fill:#FFFFFF,stroke:#00785A,stroke-width:3px,color:#0F172A
  classDef ui fill:#FFFFFF,stroke:#D9480F,stroke-width:3px,color:#0F172A
  classDef decision fill:#FFFFFF,stroke:#9A6700,stroke-width:3px,color:#0F172A
  classDef error fill:#FFFFFF,stroke:#C2410C,stroke-width:3px,color:#0F172A
  classDef control fill:#FFFFFF,stroke:#334155,stroke-width:3px,color:#0F172A
  classDef part fill:#FFFFFF,stroke:#94A3B8,stroke-width:1.5px,color:#0F172A
  class dfedirs,theme,tools part
  class surface error
  style additive fill:none,stroke:#0072B2,stroke-width:1.5px,stroke-dasharray:6 4
  style inplace fill:none,stroke:#0072B2,stroke-width:1.5px,stroke-dasharray:6 4
```

_Figure 1. L4 Detail -- Where our code lives. The In place group is the conflict
surface._ Up: [The fork](README.md).

---

## Data layer: DocumentDB

DocumentDB is PostgreSQL with the DocumentDB extensions and a Mongo
wire-protocol gateway in one container. **The Mongo libraries are unchanged** -
Mongoose, `connect-mongo` and `passport-local-mongoose` all talk to the gateway
unmodified.

- `docker-compose.dfe.yml` - production override, replaces `db` with
  `documentdb`, names the fork's image for `app` and repoints `MONGO_URI`
- `docker-compose.dfe.dev.yml` - dev override

Rationale:
[../decisions/0006-documentdb-document-store.md](../decisions/0006-documentdb-document-store.md).

**A failover drops the connections (`dfe/mongo-failover.ts`).** After a failover
behind one address, the pool's open connections still reach the demoted node and
its gateway rejects every write with code 50. The driver keeps its pool for that
code, so writes failed until the pod restarted. The first command rejected with
code 50 naming a primary (or with a not-primary code) drops every connection and
counts `hyperdx.mongodb.failover_resets`, at most once every 5 seconds. The
demoted gateway holds a write for about 2 minutes before that rejection, so the
client has a 10 s socket timeout and drops the connections on a write that
reaches it too. A write waits at most 30 s for a connection. `socketTimeoutMS`
and `waitQueueTimeoutMS` in `MONGO_URI` replace the two limits. `/metrics` has
the count as `hyperdx_mongodb_failover_resets_total` and
`hyperdx_api_errors_total` beside it, whether or not self-telemetry is on.

The client and its sessions stay open, so the driver makes its own single retry
of a write in flight, as it does after any dropped connection. It retries a
write to one document. A write the demoted primary rejected, or one still
waiting for a connection, was never applied. One that got no answer may have
been. DocumentDB's gateway ignores the transaction number that would tell, so it
can be applied twice. The API's updates leave the same document when that
happens: they set, unset and add to a set. `mongo-failover.test.ts` scans for
the operators that count or append, which finds the usual ways to write one and
not every way.

What a caller can still see:

- The reply to a write applied twice is the second one. A delete can answer 404,
  or skip the follow-up it does for the document it removed, and an insert can
  report a duplicate key. `dfe/models/team-seed.ts` and
  `dfe/models/dashboard-tombstone.ts` mark their writes, so they know their own.
- A write slower than the socket timeout drops the connections with no failover
  at all. A write to one document is then sent twice.
- There is one retry, so a write still fails while the new primary isn't up.
- An open cursor fails at its next batch.
- `updateMany`, `deleteMany` and a bulk write that holds either are sent once
  and fail. So does a write rejected in `writeErrors`.

The driver's types leave its pool out, so a driver upgrade has to pass
`mongo-failover.test.ts`.

Code 50 counts only when its message names a primary, because a maxTimeMS expiry
carries it too. `connect-mongo` reads and writes through mongoose's collections
(`dfeShareMongoClient`) in place of a second pool, so the session store recovers
with it and follows mongoose to the new client a reconnect opens. The deltas are
one import and one identifier in **`models/index.ts`** (`dfeConnect` for
`mongoose.connect`, which turns on command monitoring) and one import and one
wrapped argument in **`api-app.ts`**. `dfe/__tests__/mongo-failover.test.ts`
drives both against a wire-protocol fake, and
`session-store-reconnect.int.test.ts` signs in across a server restart.

## Engine token authentication

The engine signs users in, and the API verifies the engine's ES384 token from
the `dfe_token` cookie or a Bearer header against the engine's JWKS. It
find-or-creates the user, and names its team after the ClickHouse identity the
engine hands it. A request with no valid token falls through to upstream's
session auth, which the route guards then refuse.

- `packages/api/src/dfe/middleware/jwt-verify.ts` - ES384 verification against
  the engine's JWKS, and the mode switch
- `packages/api/src/dfe/middleware/oidc-identity.ts` - the dev-only `header-dev`
  path, which trusts identity headers unverified
- `packages/api/src/dfe/controllers/user-provisioning.ts` - JIT user creation
- `packages/api/src/dfe/controllers/team-provisioning.ts` - find-or-create the
  team by name
- `packages/api/src/dfe/controllers/engine-session.ts` - the engine's answer for
  a session: the team (its ClickHouse identity) and the dashboard role
- `packages/api/src/dfe/middleware/legacy-auth-lockdown.ts` - 404s HyperDX's own
  password login, registration and invite-acceptance routes in OIDC mode
- `packages/api/src/api-app.ts` - registers the identity middleware and the
  legacy-auth lockdown in one block guarded by `isDfeEnabled` (`DFE_AUTH_MODE`)

Detail:
[../architecture/oidc-authentication.md](../architecture/oidc-authentication.md).

## Authorization

**Casbin RBAC was REMOVED.** It was redundant: every HyperDX route handler
already self-scopes its queries by `team`, so tenant isolation holds without it.

**`getTeam` reads the team it is asked for (`controllers/team.ts`).** Upstream
assumes one team per deployment, so `getTeam(id)` ignored `id` and returned the
first team in the store. DFE runs one team per org plus the platform team, so
`GET /me` and `GET /team` handed every member the first team's record: its name,
its API key, and the query limits the console applies. The delta is one
expression, `findOne({})` to `findOne({ _id: id })`.
`dfe/__tests__/team-scope.int.test.ts` seeds two teams and fails without it.

Authorization is owned by the DFE engine as the policy decision point, and
enforced at the data layer by ClickHouse GRANTs. HyperDX verifies the engine's
token itself rather than trusting a header.

Rationale:
[../decisions/0004-casbin-removed.md](../decisions/0004-casbin-removed.md).

**Alerts stay with the engine.** In DFE mode a dashboard create or update is
saved without its tiles' `config.alert` (`dfe/middleware/engine-alerts.ts`, one
mount argument in **`api-app.ts`**) and the image starts no alert checker (one
condition in **`docker/hyperdx/entry.prod.sh`**). Started another way, the task
returns before it reads an alert (**`tasks/checkAlerts/index.ts`**).
`dfe/__tests__/engine-alerts.test.ts` covers all three and
`engine-alerts.int.test.ts` covers the save against a database. The console's
chart editor offers no new alert while the embed has `alerts` off (one import
and one condition in **`EditTimeChartForm.tsx`**), and
`jest.dfe.setup-after-env.js` turns it on for upstream's editor suite alone. A
dashboard tile offers no alert bell or menu item either (one import and one
condition in **`DBDashboardPage.tsx`**). Four upstream browser specs skip their
alert checks on the same flag (**`dashboard.spec.ts`**,
**`dashboard-source-variables.spec.ts`**, **`dashboards-list.spec.ts`**,
**`dashboard-tile-editor-filters.spec.ts`**).

**Admin surfaces are engine-only (`dfe/middleware/admin-lockdown.ts`).** HyperDX
is embedded-only, so a human uses it for search, saved searches, dashboards and
charts - nothing else. `requireServicePrincipal` 403s any non-service principal
on the admin surfaces wired in `api-app.ts` (`/webhooks`, `/alerts`, `/iac`,
`/me/accessKey`, `/dfe/sources`, the external `/api/v2`, and `/mcp`) and on
`/dfe/packs`, which its own router guards, and `allowReadElseServicePrincipal`
lets a member's `GET` and `HEAD` alone through on `/connections` and `/sources`.
The service token reaches `/team`, `/sources`, `/connections`, `/dfe/sources`
and `/dfe/packs` alone, so `/webhooks`, `/alerts`, `/iac`, `/me/accessKey`,
`/api/v2` and `/mcp` answer no caller. `blockClickhouseProxyTest` closes the
connection-tester sub-route while leaving the query proxy open. All three are
no-ops when `DFE_AUTH_MODE` is unset, so upstream behaviour and tests are
unchanged. The service flag is set by `jwt-verify.ts` for the `svc:dfe-engine`
identity.

**The query proxy drops the caller's credentials
(`dfe/middleware/clickhouse-proxy-credentials.ts`).** Upstream's
`/clickhouse-proxy` forwards every incoming header and query param and sets the
connection's `X-ClickHouse-User` and `X-ClickHouse-Key` itself. A caller on
`Authorization: Bearer`, the token source `jwt-verify.ts` reads first, reached
ClickHouse with both schemes and was refused with code 516, and the `dfe_token`
cookie carried the engine token to the datastore. In DFE mode
`dropClientCredentials` removes `Authorization`, `Proxy-Authorization`,
`Cookie`, the caller's own `X-ClickHouse-User`, `-Key`, `-Quota` and
`-SSL-Certificate-Auth`, and the `user`, `password` and `quota_key` query params
ClickHouse authenticates with, before the proxy runs.
`dfe/__tests__/clickhouse-proxy-credentials.int.test.ts` proves it through the
real proxy. The delta in **`api-app.ts`** is one import and one identifier on
the `/clickhouse-proxy` mount.

**`/team` opens two reads to a member (`allowTeamReadElseServicePrincipal`).**
The console calls `GET /api/team` on every page load for one flag, so a blanket
403 there logged an `HTTPError 403` on every Observe load - on a read the
lockdown exists to protect WRITES on. A signed-in member now gets the team
record with `apiKey` (a credential) and `allowedAuthMethods` (the engine's
policy to set) stripped. The dashboards list reads `GET /api/team/tags`, which
is open too. Every mutation keeps its 403, as does every other sub-path, such as
`/members`, `/invitations` and `/apiKey`. The delta in **`api-app.ts`** is one
identifier on the `/team` mount.

**`/me` strips the same two fields (`stripMeTeamAdminFields`).** `GET /me`
embeds the caller's team record, so a member got the API key there as well. The
strip runs on the record that serialises, because the routers send a mongoose
document whose fields are getters, not own properties. The delta in
**`api-app.ts`** is one added mount ahead of upstream's `/me` line, which stays
untouched.

**A member cannot mint a personal access key or read the IaC manifest.**
`PATCH /me/accessKey` rotates a key that only opens `/api/v2` and `/mcp`, both
engine-only, and `GET /iac/import-manifest` lists the team's connection, webhook
and alert names for the team-settings export. Both now take
`requireServicePrincipal`. The delta in **`api-app.ts`** is one added mount
ahead of upstream's `/me` line and one identifier on the `/iac` mount.
`dfe/__tests__/admin-surface.int.test.ts` drives the whole admin surface as a
member and as the engine service identity through the real app, and shows a
session the engine gives no group or no ClickHouse identity provisions no user
or team.

**`requireDfeMode`** takes a DFE-only router out of the app when `DFE_AUTH_MODE`
is unset - `next('router')`, so the request 404s as it would upstream.
`dfe/routers/shipped-dashboards.ts` mounts it, inside our router rather than at
the `api-app.ts` mount, which keeps the gate off the upstream file.

**Only `admin` and `owner` change what the whole team sees
(`dfe/middleware/role-claim.ts`).** Deleting or restoring a shipped dashboard
changes it for every member. `jwt-verify.ts` takes the role from the engine's
`hyperdx_role` on `GET /api/v1/auth/me`, cached for 30 seconds, and falls back
to the token's `role` claim for an engine that sends none. The check is gated on
the role's PRESENCE, so a session with none keeps team membership as the whole
authorisation. header-dev mode sets none, so local dev is unchanged.

**The engine's `viewer` role is read-only (`refuseReadOnlyWrites`).** A team is
one ClickHouse identity, so a viewer shares its team with accounts that write,
and HyperDX routes check team membership alone. `dfeIdentityMiddleware` runs the
gate once the identity is known, so it covers every route, ones upstream adds
included. A `viewer` gets 403 on any non-read request outside the query proxy,
PromQL, the chart assistant, its favourites and profile, and the
engine-authorised SQL export, rule pre-check and rule creation.

**A read-only session is not offered Save, Update or Create Rule
(`dfe/routers/session-role.ts`, `dfe/readOnlySession.ts`).** `GET /dfe/session`
answers `{ role, readOnly }` from the same `req.dfeRole` the gate above reads,
and `useDfeWriteActionProps` hides Save and Update with `display: none` when
`readOnly` is true. Create Rule hides itself the same way from
`useDfeReadOnlyAnswer`, which is undefined until the answer arrives, so it
checks a search only for a session known to be writable. A deployment outside
DFE mode has no route, and an answer the page cannot get reads as "not
read-only", so upstream's page is unchanged there. The hook uses plain state,
not react-query, because upstream's tests render the search page behind a
partial react-query mock. The server still refuses the writes: this only stops
the page offering a button that answers 403. The only upstream delta is
**`DBSearchPage.tsx`** (one import, one hook call, and one spread on each of the
Save and Update buttons). The route is mounted by `shipped-dashboards.ts`, so
`api-app.ts` is untouched. `dfe/__tests__/readOnlySession.test.tsx` pins the
wiring.

**Restore refuses a simple request (`dfe/middleware/cross-site.ts`).** A form
post needs no CORS preflight and carries no header the posting page had to be
allowed to set, so a hostile page could aim one at
`POST /dfe/dashboards/restore-shipped` and reprovision a team's dashboards.
`requireNonSimpleRequest` 403s a state-changing request carrying neither an
`Origin` matching the host it was addressed to nor an `X-Requested-With` header.
The console's button sends the header. `/dfe/create-rule` and
`/dfe/validate-rule` take the same check (`dfe/routers/query-export.ts`).

It is the second layer, not the only one. dfe-ui plants the engine token in the
`dfe_token` cookie from its proxy (`apps/dfe-core-ui/src/proxy.ts`): `HttpOnly`,
`Path=/`, `SameSite=Lax`, `Secure` whenever the UI is served over https,
`Domain` set to `DFE_COOKIE_DOMAIN` so the cookie reaches the embedded HyperDX
subdomain, and `Max-Age` from the token's expiry. `SameSite=Lax` already keeps
that cookie off a cross-site POST, so the exposure was thin. The header check is
what holds when a deployment authenticates some other way.

## Request validation

**A handler gets the parsed request, not the raw one
(`dfe/validated-request.ts`).** zod-express-middleware's `validateRequest` hands
on the original request, so an undeclared key reached the mongoose write:
`PATCH /dashboards/:id` with a `team` moved the dashboard to another team. The
module swaps the library's `validateRequest` and `processRequest` exports for
one that writes the parsed params, query and body back and deletes every
`__proto__`, `constructor` and `prototype` key at any depth. Every router that
imports the library is covered, ones upstream adds included. The delta in
**`api-app.ts`** is one side-effect import above all the others, because the
swap must land before a router calls `validateRequest` at load.
`dfe/__tests__/validated-request.test.ts` pins it. Upstream's int test that
expects undeclared static-filter keys to persist is skipped by name in
`dfe-documentdb.yml`.

## DFE integration features

- `packages/api/src/dfe/controllers/org-connection.ts` - a team holds ONLY one
  connection, as the ClickHouse user it is named after, fetched from the engine
  and seeded on any request that finds none, plus its seed sources. `main` and
  `hunts` for every team (org-fenced by their row policies), and `otel_logs`,
  `otel_traces`, `otel_metrics` and `clickhouse_system` for the platform team
  alone, since operator telemetry and ClickHouse's `system` database must never
  reach an org_viewer. That source set is also the RBAC fence for the pre-canned
  dashboards - see the provisioner note below. Seeding a NEW team also runs
  `syncDashboards` for it when `DASHBOARD_PROVISIONER_DIR` is set: the
  provisioner cron fires once a minute with no run at start, so the page's first
  `GET /dashboards`, a second after the team is created, saw `[]` and the SPA
  cached it until a reload. Every request reads the team's connections, so a
  team holding another ClickHouse user refuses the session, and a team holding
  none is seeded whether its first attempt failed (the engine unreachable, or
  the reader not yet minted) or its connection was since deleted.
  `dfe/models/team-seed.ts` holds one claim per team, atomic across replicas, so
  a login's parallel requests make one seeding attempt, the rest wait for it to
  settle, and a failed attempt is retried once the 30-second claim lapses. A
  dfe-layer unique index on `connections.team` stops two replicas seeding one
  team twice, and `dfe/tasks/team-connection-repair.ts` deletes, once at
  startup, every connection that is not its team's own - see
  [../architecture/team-identity.md](../architecture/team-identity.md).
- `packages/api/src/dfe/routers/dfe-sources.ts` +
  `packages/api/src/dfe/controllers/dfe-sources.ts` -
  `PUT`/`DELETE`/`GET /dfe/sources`, engine-only. The team-scoped `/sources`
  surface writes to the CALLER's team, and the engine's service principal
  resolves to a team no human is in, so a source it deployed was invisible to
  everyone. These routes write the source to every team instead, each over that
  team's own connection, and record it in the `DfeSource` manifest so a team
  created later is seeded with it too. The fork writes only names the manifest
  claims, so the seeded set above is never replaced or deleted by a deploy.
- `packages/api/src/dfe/routers/dfe-packs.ts` +
  `packages/api/src/dfe/controllers/dfe-packs.ts` -
  `PUT`/`DELETE`/`GET /dfe/packs`, engine-only: the dashboards and saved
  searches of an installed pack. A push names the pack's teams and its whole
  set, with sources by name, which `controllers/pack-content.ts` resolves per
  team. `DfePackObject` records each object the pack wrote and a hash of what it
  wrote, because upstream's models have no field to tag one with. An object a
  user edited hashes differently, so an update and a remove leave it alone, and
  one a user deleted stays deleted. `DfePack` keeps the set for a team made
  later, which `ensureOrgConnection` gives it after the team's sources. A pack's
  dashboards aren't `provisioned`, which would stop a user editing them. One run
  at a time writes a pack, under a lease on its `DfePack` document that
  `controllers/pack-hold.ts` takes by the store's clock. Before each write it
  checks that the lease outlasts the client's own time limits on two sends, and
  a run that can't extend its lease stops. After a failed write the lease is
  left to run out, because the store may still make that write. A write that the
  store makes even later can leave an object with no record, which is then the
  team's own. A push or remove that finds the pack held answers 409, and a
  team's seed marks the pack `pending`, so the engine's next pass sends it
  again. The next holder finishes what a run that died left. A dashboard whose
  layout the console would tidy on opening is rejected because that save would
  count as a user's edit. `routers/shipped-dashboards.ts` mounts the router, so
  **`api-app.ts`** is unchanged.
- `packages/api/src/dfe/routers/query-export.ts` - export a saved search or SQL
  to a DFE rule
- `packages/app/src/dfe/components/CreateRuleFromSearch/` - the button that
  posts to it. Deliberately uses plain `useState`, NOT react-query's
  `useMutation`: this component is injected into upstream's `DBSearchPage`,
  whose pristine tests render that page behind a PARTIAL `@tanstack/react-query`
  mock. Pulling a second hook out of that module makes upstream's tests explode.
  Keep our delta invisible to them. **`DBSearchPage.tsx`** passes it the source
  picker's value as `sourceId`, one added line, because `chartConfig` follows
  the picker behind a 1 s debounce. The button stays disabled until the two
  match, so Create Rule exports the source on screen. The component also asks
  the engine whether the search would make a valid rule before Create can be
  pressed (`dfe/useRuleCheck.ts`, through `/dfe/validate-rule`, which forwards
  to the engine route that writes nothing). A refusal turns Create off and is
  explained on hover and focus, and in full on click. For the engine's
  `rule_empty_filter` the words are fixed and list the time bounds it dropped,
  and any other code shows the engine's `detail`. Any other failure, a 404 or
  405 included, leaves Create on, and the next search is checked again. A
  read-only session gets neither the button nor the check. `/dfe/create-rule` is
  called only by a click. A search with nothing in it gets the
  `rule_empty_filter` words without the engine being asked, since the page opens
  that way, and the engine judges every other search. The pre-check itself
  changes no upstream file. A rule the engine holds for review opens no page,
  and `ruleNotice.tsx` says it is waiting and links the pull request.
- `packages/app/src/dfe/clickhouseJsonPath.ts` - native ClickHouse JSON columns.
  `col['k']` on a JSON column is `arrayElement`, which ClickHouse rejects, so we
  emit `JSONExtractString`. A JSON sub-path yields `Dynamic`, which
  `JSONExtract*` also rejects, so that ONE case is wrapped in `toString()`.
  Narrow by design - wrapping unconditionally changed the SQL for String and Map
  columns too.
- **`DBRowJsonViewer.tsx` (catalogued)** defaults `filterBlanks` to `true` in
  `DEFAULT_VIEWER_OPTIONS`, one value. A row carries every typed column of its
  source table, such as the Cisco ASA columns, and most are null on any one
  message, so they buried the fields holding data. Upstream's "Hide blank
  values" menu item turns it off, and a browser that already stored the option
  keeps its choice. `dfe/__tests__/DBRowJsonViewer.hideBlanks.test.tsx` pins it.
  `DBRowJsonViewer.tsx` also appends "Exclude this value" to a row's actions,
  built by `dfeExcludeAction` in `dfe/rowExcludeAction.tsx`.
- `packages/app/src/dfe/patternBody.ts` - the text Event Patterns mines from a
  row. A source whose body column is a native ClickHouse `JSON` (every DFE
  source's `_json`) returns an object per row, and drain3 failed on it with
  `AttributeError: strip`. **`hooks/usePatterns.tsx` (catalogued)** passes the
  body through `dfePatternBody` at its two `stripAnsi` calls and adds one
  import: a string stays as it is, null becomes `''`, anything else is
  `JSON.stringify`. `dfe/__tests__/patternBody.test.ts` pins it.
- `packages/app/src/dfe/jsonColumns.ts` - which roots take dot access. Two
  catalogued call sites read it: **`components/SQLEditor/SQLInlineEditor.tsx`**
  (the chart-builder autocomplete rendered every nested path as `col['key']`,
  which is `arrayElement` on a JSON column) and
  **`hooks/useAutoCompleteOptions.tsx`** (passed an empty `jsonColumns` to
  `mergePath`, so the search bar's facet fetch silently returned nothing). Both
  now call `mergePath` with the JSON roots derived from the field list they
  already hold, so neither adds a query.
- `packages/app/jest.dfe.config.js` + `jest.dfe.setup.js` - pins
  `DFE_UPSTREAM_BRAND=true` and `NEXT_PUBLIC_DFE_SHOW_SOURCE_ADD=true` for app
  unit tests, so upstream's suite passes unchanged instead of us editing their
  test files to accommodate the rebrand. Mirrors
  `packages/api/jest.dfe.config.js`. The setup file is loaded by the jest config
  rather than compiled, so no tsconfig project covers it. The brand pin is read
  by `src/dfe/brand.tsx` (see Branding below), and a deployment never sets it.
  `jest.dfe.setup-after-env.js` also stores upstream's `filterBlanks: false` for
  `components/DBRowJsonViewer.test.tsx` alone, because DFE hides blank values by
  default and that file's tests toggle hiding on from shown.
- `packages/app/src/dfe/defaultSource.ts` - which source `/search` opens on
  cold. The embed opens on `all_sources`, the Merge table over the landing table
  and every source's own table, because a first Observe load that shows an empty
  window reads as a broken deployment and `main` alone is empty once every
  record is routed to a source of its own. A deployment with no `all_sources`
  opens on `main`. A standalone page opens on `hunts`, since an analyst working
  the console directly is working detections. All are matched by NAME, which is
  the contract - the console never sees a HyperDX id - and the first two are
  overridable per deployment (`NEXT_PUBLIC_DFE_EMBED_DEFAULT_SOURCE`,
  `NEXT_PUBLIC_DFE_DEFAULT_SOURCE`, both read at run time). Embed mode is read
  from the same `isEmbedChrome()` the rest of the chromeless path uses, through
  a default parameter, so the resolver stays directly testable.
  **`DBSearchPage.tsx` (catalogued)** carries the whole delta: one `??` on the
  existing fallback return in `getDefaultSourceId`, plus `& { name?: string }`
  on its parameter type. The name stays OPTIONAL so upstream's own tests, whose
  fixtures carry no name, still typecheck - and it is what makes them still
  pass, since a nameless fixture never matches a preference.

  Upstream's precedence is untouched and still wins: an explicit `?source=`, a
  saved search, and the user's last selection all take priority. dfe-ui's "Hunt
  Results" entry links `?source=hunts` for that reason - it must beat the last
  selection, which a bare `/search` deliberately does not. Upstream already
  resolves `?source=` by NAME as well as id (`useResolvedSourceParam`), so
  linking by name needs nothing here.

- `packages/app/playwright.dfe.config.ts` +
  `tests/e2e/dfe-global-setup-chrome.ts` - run e2e against the system Chrome.
  Playwright 1.57.0 ships no bundled Chromium for Ubuntu 26.04 and
  `playwright install chromium` refuses for that platform, so a DFE dev host can
  never fetch the pinned revision. The config sets `channel: 'chrome'` per
  project and raises the webServer budget (`E2E_APP_SERVER_TIMEOUT_MS`). The
  setup file exists because global setup calls `chromium.launch()` directly and
  so never sees the project config, and Playwright 1.57 honours no environment
  override for that call.

  The setup file sits BESIDE upstream's rather than under `src/dfe/`, because
  `@/` resolves to `src/` and cannot reach `tests/`, and the eslint config bans
  parent-relative imports. A `dfe-` prefix carries the ownership instead.

  It also seeds the stored WHERE language to Lucene in the saved storage state.
  The fork defaults that language to SQL (`6cf72984`), and upstream's
  `search-input` test id is rendered ONLY on the Lucene input -- the SQL branch
  renders `SQLInlineEditorControlled` and never receives it. Without the seed
  every upstream spec calling `performSearch` waits for an element that does not
  exist. Realigning the TEST environment leaves what a real DFE user gets
  unchanged, and rewriting upstream's specs is the alternative fork discipline
  rules out.

  Opt-in by construction: both apply only to a run passing
  `--config=playwright.dfe.config.ts`, so upstream's default path and CI, which
  do have a bundled Chromium, are untouched. Neither a dependency bump nor an
  edit to `playwright.config.ts` was needed. Mirrors the `jest.dfe.config.js`
  pattern.

- `packages/app/src/dfe/embedFeatures.ts` + `EmbedThemeSync.tsx` - chromeless
  embed mode: feature gating by route, and live theme sync from the host UI.
  `pages/_document.tsx` carries one added inline head script
  (`EMBED_INIT_SCRIPT`, after upstream's `__ENV.js` script) that sets
  `html.dfe-embed` from the `embed=1` URL param / persisted flag before
  hydration, and `styles/globals.css` hides `.dfe-appnav-slot` (the layout.tsx
  wrapper) under that class, so the full chrome sidebar never flashes before
  React removes it.
- `packages/app/src/dfe/embedCsp.ts` + **`packages/app/proxy.ts`** - who may put
  this app in an iframe. A CSP `frame-ancestors` allowlist replaces upstream's
  blanket `X-Frame-Options: DENY`, which blocks every embed, and the origins
  come from `DFE_EMBED_FRAME_ANCESTORS` per deployment.

  It is composed per request because Next evaluates `next.config.mjs`
  `headers()` during `next build`: a policy built there is fixed at whatever the
  build saw, which is why the published image answered `frame-ancestors 'self'`
  however the container was started. **`next.config.mjs` (catalogued)** now
  returns no CSP at all, since a browser given two CSP headers enforces their
  intersection. Upstream's `NEXT_PUBLIC_NOINDEX` branch is all that block still
  carries, and Next rejects an empty `headers` array, so the route object is now
  the conditional rather than the header list.

  `proxy.ts` sits outside a `dfe/` directory because Next looks for the proxy
  file (`middleware` before Next 16, deprecated since) beside `pages/` and
  nowhere else. It holds no logic beyond the delegation and doesn't exist
  upstream, so it is not a catalogued exception, only an add/add risk if
  upstream ships its own - and runs on the Node runtime, which is what makes
  `process.env` the container's environment rather than the build's.

  Our `Dockerfile` copies it in, as it does every other app source path.
  Upstream's `packages/app/Dockerfile` and `docker/hyperdx/Dockerfile` do not,
  deliberately: neither is built by our CI or by dfe-docker, so a COPY line in
  each would buy two more conflict points for images nobody here builds. An
  image built from either sends no framing header.

- **Alerting is closed, not removed.** The image starts no HyperDX alert checker
  in DFE mode and the task returns early. `/alerts` and `/webhooks` reject every
  human session. The engine's service token reaches team, source, connection and
  pack routes alone. The embed sends `/alerts` back to `/search`. Detection is
  the DFE rules engine's job. Rationale:
  [../decisions/0002-alerting-disabled-for-dfe-rules.md](../decisions/0002-alerting-disabled-for-dfe-rules.md).
- `packages/api/src/dfe/middleware/provisioned-lockdown.ts` - 403 on PATCH and
  PUT against a dashboard the provisioner owns. Not polish: the provisioner runs
  on a one-minute cron and `$set`s tiles every pass, so an unguarded edit is
  reverted within 60s with no error.
- **A shipped dashboard is read-only, and can be duplicated or deleted.** The
  app saves on every interaction and has no Save button, so the 403 arrived as
  "Unable to save dashboard" for something the user never asked to do.
  `packages/app/src/dfe/shippedDashboard.tsx` holds the predicate `isDfeManaged`
  and `useDfeDashboard`, which keeps upstream's `useDashboard` signature and
  drops the write, so no request is made and no toast can fire.
  `DBDashboardPage.tsx` swaps that one identifier, gates the grid and tile
  toolbar on the flag, disables the edit-only controls, and gains a Duplicate
  item that POSTs a team-owned copy through the existing create call.
- **Delete is allowed, and tombstoned.** `blockProvisionedWrites` lets DELETE
  through and records `{name, team, deletedAt}` in
  `dfe/models/dashboard-tombstone.ts` once the route has deleted the row.
  `syncDashboards` skips a tombstoned name, so the delete survives the next cron
  tick AND an upgrade that ships a newer version of that dashboard.
  `dfe/routers/shipped-dashboards.ts` (`POST /dfe/dashboards/restore-shipped`)
  is the way back - it clears the team's tombstones and reprovisions inside the
  request, driven from `app/src/dfe/components/RestoreShippedDashboards/`, which
  shows an icon in place of its label below the `sm` breakpoint so the page
  title keeps its room in the header. Team membership authorises all three until
  the engine issues a role claim - see the role-claim and cross-site notes under
  Authorization for what gates them now.
- **`packages/api/src/tasks/provisionDashboards/index.ts` - an edit to a
  pristine upstream file** (catalogued in `.fork-surface`). `syncDashboards`
  wrote tiles verbatim, so a file naming a source by name stored a name where an
  ObjectId belongs and the tile rendered dead. Upstream's `AUTO_PROVISION.md`
  example has the same bug. The task calls `dashboardsForTeam` in
  `dfe/controllers/provisioned-dashboards.ts`. The resolver it shares with
  packs, `dfe/controllers/dashboard-refs.ts`, matches source and connection
  names case-insensitively, as `DBDashboardImportPage` does interactively, and
  leaves a `$variable` as written. Unresolvable references pass through
  unchanged by default, so upstream's behaviour and its dangling-source fixture
  still hold, and `DASHBOARD_PROVISIONER_REQUIRE_REFS=true` skips the dashboard
  instead. That flag is the RBAC mechanism for the DFE set: a tenant team holds
  no otel source, so the platform dashboards never resolve for it. Content is
  dfe-engine's, mounted in by dfe-infra and dfe-docker. Under that flag a skip
  logs at debug, not warn: the provisioner runs every minute over every team, so
  each team without the platform sources logged one warning per platform
  dashboard per minute. An unresolved reference written through with dead tiles
  still warns.
- **The preset dashboards are removed.** Upstream's list page opens on Services,
  ClickHouse and Kubernetes links, and this fork ships none of those pages, so
  all three were 404s. The usage figures live in the shipped Overview dashboard
  instead. `/dashboards/default` (`dfe/DefaultDashboardRedirect.tsx`) opens it
  for the platform team, the only team it is seeded for, and DFE Throughput for
  every other team.

  **`DashboardsListPage.tsx` (catalogued)** loses `PRESET_DASHBOARDS`, the
  import only it used and the block that rendered it.
  `dfe/__tests__/forkDeltas.test.ts` pins the removal. The restore control it
  gains renders only under a QueryClientProvider (`dfe/QueryClientOnly.tsx`),
  because upstream's own `DashboardsListPage.test.tsx` mounts the page with its
  data hooks mocked and no QueryClient, and an unguarded query of ours failed
  all 21 of its tests. Upstream's `tests/e2e/features/dashboards-list.spec.ts`
  still asserts the preset links. Our only edit there skips its alert check on
  the embed flag. The specs for the three pages this fork doesn't ship are left
  untouched.

  **`Spotlights.tsx` (catalogued)**, the Cmd+K command palette, offered the same
  three presets. Upstream's list stays as written and the loop that adds it
  reads `dfePresetDashboards(presetDashboards)` from `dfe/presetDashboards.ts`,
  which returns none. That is one added import and one changed line, neither
  inside the list, so a preset upstream adds to it is dropped with the rest.
  `forkDeltas.test.ts` pins the swap and
  `dfe/__tests__/spotlightPresets.test.ts` asserts the rendered palette offers
  no preset. The same file returns its list through `dfeSpotlightActions` from
  `dfe/spotlightActions.ts`, which drops the Client Sessions, Alerts, Service
  Health and Team settings entries, because this fork blocks or does not ship
  those pages, and the Documentation and Cloud entries, which link to
  ClickStack. Upstream's list stays as written.

- `packages/app/src/dfe/apiErrorDetail.ts` - a ky `beforeError` hook. ky names a
  failed request "Request failed with status code 400 Bad Request", and the
  reason sits in the response body, so every toast built from `error.message`
  hid it. A 4xx error now carries the body's `message`, a schema rejection's
  issues, or the fork's `{ error }`. **`api.ts` (catalogued)** gains one import
  and one entry in the `ky.create` hooks. **`DBSearchPage.tsx` (catalogued)**
  passes its two saved-search error toasts through upstream's own
  `getApiErrorMessage`, which keeps the existing copy as the fallback.
  `dfe/__tests__/apiErrorDetail.test.ts` covers the response bodies and
  `forkDeltas.test.ts` pins the wiring.
- `DFE_SOURCE_ADMIN_PROPS` in `packages/app/src/dfe/embedFeatures.ts` - the
  source picker's Add, Edit and Manage actions. **`DBSearchPage.tsx`** spreads
  it after the three upstream props, one added line, so none shows while `team`
  is disabled. The API refuses the writes either way.
- **`DBSearchPage.tsx`** hands the search's chart config the default search
  config only while the source picker and the search name the same source. The
  picker moves first, so the old table was queried with the new source's default
  sort and ClickHouse answered with an unknown identifier.
  `tests/e2e/features/dfe-source-switch.spec.ts` covers it, and
  `forkDeltas.test.ts` holds the line in CI.
- **`DBSearchPage.tsx`** gives the live tail refresh interval select an
  `aria-label` matching its tooltip, one added line, so screen readers and
  Playwright can name it. `forkDeltas.test.ts` pins the line.
- `packages/common-utils/src/dfe/parameterizedQuery.ts` -
  `parameterizedQueryToSql` inlines an `{name:Identifier}` as the bare value, so
  an own-table source such as `ingest-edge` exported as `FROM dfe.ingest-edge`,
  which ClickHouse cannot parse, and Create Rule on that source failed with
  a 422. `dfeParameterizedQueryToSql` quotes each identifier with
  `quoteIdentifierIfNeeded` and then calls upstream's function. It is a new file
  with upstream's signature, and `dfe/routers/query-export.ts` swaps the one
  identifier. `dfe/__tests__/parameterizedQuery.test.ts` pins it.
- `packages/common-utils/src/dfe/rowLimitRejected.ts` - a role can constrain
  `max_rows_to_read` so a query user cannot lift it, and HyperDX sends the
  setting (`'0'` or the team's value) on its metadata and filter queries. The
  server answers `SETTING_CONSTRAINT_VIOLATION` (code 452). Upstream's client
  retries without the setting only on `READONLY`, so those queries failed.
  **`clickhouse/index.ts` (catalogued)** replaces the three-line condition in
  `BaseClickhouseClient.query` with one call and adds the import. The retry also
  no longer depends on the client's flag being unset, so a query already in
  flight when a sibling's refusal set it still retries. Queries then run under
  the role's own limit. `dfe/__tests__/rowLimitRejected.test.ts` covers it.
- **`clickhouse/index.ts` (catalogued)** calls upstream's `restoreReplacements`
  in `selectColumnsToAliasMap` in place of the loop there. Upstream's loop
  restores only the last JSON path of an alias, which breaks opening a detection
  with an unknown identifier `__hdx_json_replacement_0`.
  `dfe/__tests__/aliasJsonPaths.test.ts` covers it.

### Native JSON in charts and filters

`packages/common-utils/src/dfe/jsonPath.ts` holds the native ClickHouse JSON
handling for charts and filters. A JSON sub-path is `Dynamic`, which ClickHouse
refuses in `IN`, aggregates, `GROUP BY` and `ORDER BY`, so it needs an explicit
coercion. All the logic is here. **`core/renderChartConfig.ts` (catalogued)**
has six calls into it, apart from the parser and limit calls described below -
two in `renderWhereExpressionStr`, the function every SQL filter passes through
(`dfeFoldTerms` is described below), one in `renderSelectList`'s raw-string
early return, which `renderSelect` and `renderGroupBy` BOTH feed, so the SELECT
list and the GROUP BY key can't disagree, one on the group-by columns in
`renderSeriesLimitCte`, so its tuple matches that GROUP BY, one wrapping the
`renderOrderBy` argument, and `dfeJsonAggregates` after `renderSelectList`
builds each aggregate. Coercion is `toString()`, NOT the `.:String` sub-column
upstream #2549 proposes - see the module header for the measurement that rules
it out. A path compared with a number literal gets
`toFloat64OrNull(toString(...))` instead, since `String = 200` is
NO_COMMON_TYPE.

Aggregate arguments: `aggFnExpr` emits `toFloat64OrDefault(toString(expr))`,
which counts every String, Array, Bool or missing row of a JSON path as 0.
`dfeJsonAggregates` swaps that cast to `toFloat64OrNull` for a JSON path only,
before the materialized-column pass re-prints the SQL. Editing the cast in
`aggFnExpr` itself was rejected: it has no column metadata, so the change would
hit every column and move about 170 upstream assertions and snapshots. Pinned
from config to rendered SQL by `dfe/__tests__/jsonAggregates.test.ts`.

### Word searches

A plain word searched over a whole JSON column renders as `lower(_json)`, which
ClickHouse refuses. `coerceWholeJsonSearch` reads the column as its `toString()`
text with the JSON escapes taken off, and turns `word*` and `*word` into word
matches. `dfe/__tests__/jsonWordSearch.int.test.ts` lists the rows each term
returns.

Upstream renders a term with separators as a `hasToken` for each word and a
`LIKE` over the whole term, with nothing tying the two together, so
`198.51.100.10` matched an event holding `198.51.100.105` and a separate `10`.
`matchWholeTerms` renders it as one `match` with a word edge at each end that is
a letter or digit. A list of plain terms joined by OR becomes one sorted
alternation for each 1,000 terms that need the same edges, since mixing them in
one regex is several times slower. ClickHouse walks a filter once per skip
index, so 1,000 separate terms on a table with hundreds of them outlasted the
query timeout. A term beside an AND or a NOT stays out of the list, because the
serializer writes `A AND B OR C` with no brackets. String columns, sub-paths and
wildcards render as they did. A column whose text or `tokens()` index upstream
uses for the search keeps upstream's form, so terms there match as before.

The SQL that reads a column's text is about 250 bytes, so a filter that needs it
more than once defines the alias `dfe_text_<column>` once and reads it by that
name. dfe-engine rejects an alias in a rule, so `POST /dfe/export-sql` renders
through `dfeRenderForRule`, which writes the text out at each use.
**`clickhouse/index.ts` (catalogued)** passes the error for a longer query
through `dfe/queryTooLarge.ts`, which says the search is too long.

### Long searches and parser limits

The generated Lucene parser calls itself once for each value, and so does the
SQL parser behind `fastifySQL`, so a list of a few thousand values failed with a
stack overflow. `dfe/longSearch.ts` parses a long search 500 values at a time
and joins the trees with OR, no deeper than it has to. The serializers write no
brackets between OR terms, so the SQL is the same. **`queryParser.ts`
(catalogued)** calls it from `parse`. **`variables.ts` (catalogued)** calls it
to find a quoted variable, so each value keeps its offset, and a list too long
to read is thrown there rather than searched as text. `dfeFoldTerms` runs
`matchWholeTerms` before `fastifySQL`, so 7,000 addresses reach that parser as
seven calls. A filter over 256 Ki characters is then checked against the
server's `max_query_size` and rejected with the limit named. A shorter one is
not checked against the setting. At the default 256 KiB that is about 12,500
addresses on a JSON column, and about 1,250 on a String column, where nothing is
folded. A long list with no OR between its values is rejected too, since only a
list joined by OR can be split.

`dfeParseLucene` also reads each bracketed group once, from the inside out,
before it parses the whole search, so a malformed search is reported quickly.
The message is the parser's own. Past 4,000 characters the characters it says it
expected can differ, because the search is read in pieces. The parser's work is
limited by the characters it reads, and past the limit the message says where it
got to.

Upstream also reads the SQL it builds with `node-sql-parser`, to swap a map key
for its own column or index and to find aliases. `dfe/boundedSqlParser.ts`
limits the work of the SQL parser. **`core/renderChartConfig.ts`,
`clickhouse/index.ts` and `filters.ts` (catalogued)** construct it in place of
the package's, and `renderChartConfig` passes one to every parse of a render, so
they share the limit. Past it a filter runs as it was written, without the
faster column or a comment at its end. An alias is not found, as with any SQL
the parser can't read. One text gets one answer in a render, so a chart groups
by what it selects.

### Server-side chart limits

`dfe/chartText.ts` holds every builder chart a server renders to 16,384
characters of searches and filters together and 16,384 for any one other
expression, counted once its variables are filled in. The filters of a raw SQL
chart are held to 16,384 as they are written. A PromQL chart isn't checked.
`renderChartConfig` calls it, so a dashboard tile already saved is held to it as
well: that tile reports the limit and the others still draw. These limits don't
apply in a browser, where a search can hold a list of thousands of values.
`POST /dfe/export-sql` passes a higher limit for searches and filters.

A search that several series share counts once, because `dfe/renderOnce.ts`
renders it once. **`core/renderChartConfig.ts` (catalogued)** renders every
search in a chart through it. The same text in another language, or for another
metric type, counts again.

All the text of a chart but its formulas may hold 256 KiB, ClickHouse's default
`max_query_size`. That includes the aliases. The search, the filters and the
`groupBy` count for each series of a metric chart, and a run of spaces or lines
in a search counts as one character, since the SQL parser leaves it out. That is
the text as it was written, before a search becomes SQL. `dfe/renderOnce.ts`
adds up the SQL of the searches as they are rendered, and stops once ClickHouse
would not read it. The SQL of other expressions isn't counted, nor are the
filters of a raw SQL chart that has no `$__filters`.

The Lucene parser reads a search as its variables are filled in, so a search
that is too long without its variable names is rejected before that. A search
that several series share is filled in once. **`variables.ts` (catalogued)**
keeps each answer while it fills in a chart.

A formula writes a series out each time it refers to it, so
`dfe/formulaLimit.ts` adds that and the names of the formulas to the same count
before any formula is written. The count is held to the server's
`max_query_size`. Where that is 0 or can't be read, searches and formulas are
held to 1 MiB and the message says it is the console's own limit. A series that
no formula refers to is not rendered as one of its operands, and a series limit
renders only the value it ranks by, so all that is counted is written.
**`core/renderChartConfig.ts` (catalogued)** calls it.

`dfe/nextTurn.ts` lets a server answer other requests between the searches and
the aggregates of the charts it is rendering, so 50 tiles don't hold them up.
The charts take turns too, so a small one doesn't wait for all of a large one.

`dfe/macroLimit.ts` allows a template 500 macros, five inside each other, read
as the expansion reads them, and holds the work of reading one to its length. On
a server a template may have 256 KiB, ClickHouse's default `max_query_size`,
checked before any of it is read. A saved raw SQL tile has no such limit in its
schema, so `dfe/chartText.ts` applies it when the tile is rendered. The other
readers, such as a check for one macro, take a longer one as text with no
macros. `dfe/expansionLimit.ts` allows the macros and variables of one query to
write 1 MiB, counted before each level is written. **`macros.ts` and
`variables.ts` (catalogued)** check them.

### Export limits

`POST /dfe/export-sql` caps its body at 16,384 characters of serialized JSON,
not counting a top-level Lucene search of up to 24,576, so a list of 1,000
addresses saves as a rule. `dfe-create-rule-journey.spec.ts` covers that
journey.

### JSON in ORDER BY, facets and ranges

ORDER BY coerces via `dfeCoerceOrderBy`, which walks both the string and the
`valueExpression[]` forms. We chose this knowing it trades one wrong answer for another. Uncoerced, a
JSON sub-path is `Dynamic`, which ClickHouse refuses in ORDER BY, so the chart
fails with a Code 44 that at least names its own fix. Coerced, it sorts, but
`toString` sorts lexically - "99.5" above "1000.25". Sorting a numeric JSON path
correctly needs the path's concrete TYPE, and `getJSONKeys` keeps only
`typeArr[0]`, which for a mixed-type path is whatever ClickHouse happened to
list first. That decision is open, along with max/min and facet values, since
all three are the same question.

Two cases the WHERE coercion must handle, both found by e2e and pinned by tests.
A trailing `.:String` is a TYPE, not a path segment: quoting it as one reads a
JSON key literally named `:String`, empty for every row. And
`findJsonExpressions` returns the ENCLOSING call's closing paren attached when a
path ends in a type specifier, so consuming it unbalances the aggregate around
it - a syntax error that fails the whole facet batch and empties every other
column's filter values with it.

Stripping that suffix also settles the facet-value question without touching
upstream's `renderJsonStringSubcolumn`: values coerce with `toString()`, so a
mixed-type path stops under-matching, and upstream's six assertions on that
function still pass.

`dfeJsonPathRoot` in the same module serves a second catalogued call site, the
facet dispatch in **`core/metadata.ts`**'s `getAllKeyValues`. That dispatch
matches a key against the table's physical column names, and `parseKeyPath`
splits BRACKET form only - so a JSON dot path arrives as one opaque segment,
matches nothing, and falls out of the loop with neither a facet nor an error.
That is why the filter sidebar listed no JSON sub-path at all. We match on the
path's ROOT column instead and hand the path through intact. The same branch
drops a bracket subscript on a JSON column, which is `arrayElement`: one illegal
expression fails the whole batch and takes every other facet with it.

Facet VALUES still render through upstream's `.:String`, so a path storing a
non-String type in some rows lists an incomplete value set. Selecting a value is
unaffected - the WHERE coercion uses `toString()`, which matches a superset - so
this costs completeness, never correctness. Changing it means editing upstream's
own `metadata.test.ts` assertions, which is the most expensive kind of delta we
have.

Lucene `>`, `>=`, `<`, `<=` and ranges on a JSON path are numeric. Upstream's
serializer guards them as `dynamicType(P) in (...) and P`, and our coercion
gives that operand `toFloat64OrNull(toString(P))` rather than `toString(P)`: a
text operand compares lexically, so `> '100'` matched 50 and 99, and a text
BETWEEN against numbers fails with NO_COMMON_TYPE. Upstream's `range()` also
read `column`, which is empty for a JSON path, so `_json.bytes:[100 TO 500]`
rendered `( BETWEEN 100 AND 500)`. **`queryParser.ts` (catalogued)** wraps its
`getColumnForField` call in `dfeRangeField`, which hands over the same numeric
operand its comparison operators already use: one import and one wrapped call.
`dfe/__tests__/luceneJsonRange.test.ts` pins the rendered SQL, and each case was
run on ClickHouse 26.9 against Int64, Float64 and String rows under one path.

## Config and bootstrap

- `packages/api/src/dfe/config.ts` - auth mode, header names, default team
- `.env.dfe.example` - DFE env template
- `packages/api/src/dfe/observability/` - `/livez`, `/readyz` and `/metrics`.
  `api-app.ts` (in place) mounts them ahead of the session and identity
  middleware, and counts failed requests with `countApiError` after the routes

## TLS listener

The app and the API serve plain HTTP with neither `HYPERDX_TLS_CERT_PATH` nor
`HYPERDX_TLS_KEY_PATH` set. Setting only one stops startup.
`HYPERDX_TLS_PROFILE` is `cnsa2` (default) or `cnsa2-strict`. A pair the profile
can't serve stops startup. The pair is read every 30 seconds. A renewed one
serves from the next handshake. A mismatched one leaves the old pair in service.

- `packages/api/src/dfe/tls.ts` - the profiles, the pair check, the reload and
  the API's listener
- `packages/api/src/dfe/tls-app.ts` - preloaded into the app process, because
  Next's standalone server opens its own port
- `packages/api/src/server.ts` (in place) - `createAppServer` returns
  `createApiListener(app)`
- `docker/hyperdx/entry.prod.sh` (in place) - the preload on the app's `node`,
  and `SERVER_URL` set to the loopback port when TLS is on, unless it names
  something other than the API port on `127.0.0.1` or `localhost`
- `Dockerfile` - the health check uses the loopback port when TLS is on, and
  `HYPERDX_API_PORT` when it's off

With TLS on, the API also takes plain HTTP on `127.0.0.1:8001`
(`HYPERDX_API_LOOPBACK_PORT`) for the app's `/api` proxy and the health check.
The API exits when that port is taken or isn't a port from 1 to 65535. The OpAMP
port stays plain HTTP. Set `FRONTEND_URL` to an `https://` URL, because the
default is `http://`.

## Container stop

- `docker/hyperdx/entry.prod.sh` (in place) - `exec` on the `concurrently` line.
  Without it the shell stays PID 1 and drops SIGTERM, so `docker stop` and a pod
  delete kill the services after the grace period.

## Branding and frontend

- `packages/app/src/theme/themes/dfe/**` - tokens, Mantine theme, logomark and
  wordmark assets. Typography is Inter + IBM Plex Mono - see ADR
  [0005](../decisions/0005-console-typography.md), and upstream pins Inter
  itself.
- `packages/app/src/dfe/brand.tsx` - the name "DFE", the marks and the Mantine
  theme. Upstream has one brand, ClickStack, with its name and marks in
  `src/brand/` and its palette in `src/theme/`, and no way to pick another at
  run time. Three upstream files take ours instead, each by one swapped
  reference: **`brand/index.tsx`** imports the marks from `@/dfe/brand` and
  wraps its name literal in `dfeBrandName`, **`ThemeWrapper.tsx`** imports its
  Mantine theme from `@/dfe/brand`, and **`theme/_base-tokens.scss`** `@use`s
  `themes/dfe/tokens` in place of upstream's `tokens`. The DFE tokens are
  emitted for both colour schemes unscoped, because nothing sets a theme class
  on `<html>`. Under `DFE_UPSTREAM_BRAND=true`, which only the jest setup sets,
  `brand.tsx` hands back upstream's name, marks and Mantine theme, so the
  upstream tests that assert "ClickStack" pass unedited.
  **`pages/_document.tsx`** links `/favicons/dfe/*` in place of upstream's
  `/favicons/clickstack/*`. `dfe/__tests__/dfeTheme.test.ts` pins all four.
- `packages/app/src/dfe/components/**` - LandingPage, CreateRuleFromSearch and
  RestoreShippedDashboards
- `packages/app/src/theme/themes/dfe/_chart-axis.scss` - anchors a time chart's
  first x-axis label at its tick and the last one back from its own. Recharts
  centres both on the plot's edges, where the chart margin clips half of each
  ("ov 21" for "Nov 21"). It is `@use`d from `_tokens.scss`, which upstream's
  `_base-tokens.scss` already emits, so no upstream file carries it.
- `packages/app/src/theme/themes/dfe/_search-panel.scss` - caps the "Searching
  for" text under the search box at five and a half lines, then it scrolls. The
  half line shows there is more. Upstream repeats the whole query there, so 300
  pasted addresses made it 2,719 px tall. It is `@use`d from `_tokens.scss` and
  finds the text by upstream's `data-testid`, so no upstream file carries it.
- Search language defaults to SQL, not upstream's Lucene (an explicit user
  selection still wins). One function: `getStoredLanguage()` in
  `components/SearchInput/SearchWhereInput.tsx` returns `'sql'` instead of null
  when nothing is stored, which flips every `?? 'lucene'` fallback at once. The
  three sites that bypassed it (`DBSearchPage.tsx` saved-search default,
  `DBDashboardPage.tsx` URL-parser default, `ContextSidePanel.tsx` destructure
  default) now consult it. Callers' dead `?? 'lucene'` tails are deliberately
  left to minimise the upstream diff. Pinned by
  `dfe/__tests__/searchLanguageDefault.test.ts`.

## Other edits to the app

Pages and chrome, edited in place or added:

- `pages/_app.tsx` - sends a route the embed leaves out to `/search`, takes the
  embed's colour scheme, and no longer mounts the React Query devtools.
- `layout.tsx` and `components/AppNav/AppNav.tsx` - no side navigation in embed
  mode and no nav entry for alerts, client sessions, service map, help,
  feedback, team settings, onboarding or careers.
- `DBChartPage.tsx` - the chart AI assistant shows only when the container runs
  with `NEXT_PUBLIC_DFE_CHART_AI_ASSISTANT=true`.
- `components/OnboardingModal.tsx` - the connection form, the demo server and
  the auto-connect are gone. With no connection it tells the user to ask an
  administrator. With a connection and no source it first tries to detect and
  create them. If that fails it links to dfe-ui's source page.
  `NEXT_PUBLIC_DFE_SHOW_SOURCE_ADD=true` shows upstream's source form as well.
- `LandingPage.tsx` - re-exports `dfe/components/LandingPage`.
- `config.ts` - `DFE_UI_BASE_URL`, the dfe-ui address read from
  `NEXT_PUBLIC_DFE_UI_BASE_URL`.
- `pages/register.tsx` (edited in place) and `pages/login.tsx` (added, in place
  of the deleted `pages/login/index.tsx`) - both 404 outside development unless
  `DFE_LOCAL_AUTH_PAGES=true`, and show a red banner.
- `pages/dashboards/default.tsx` (added) - redirects to the team's shipped
  default dashboard.

Display and config:

- `next.config.mjs` - Next's dev indicator is off.
- `styles/globals.css` - the focus ring, and IBM Plex Mono with a slashed zero
  on code. `styles/LogTable.module.scss` puts the slashed zero on log rows.
- JSON columns: `components/DBRowDataPanel.tsx` finds them with
  `filterColumnMetaByType`, `components/DBRowTable.tsx` prints an object as JSON
  and keeps column types when the table's keys are unknown, and
  `hooks/useRowWhere.tsx` turns a parsed value back into text for a row's
  `WHERE`.

## Build, CI and tooling

- `.hyperi-ci.yaml`, `.github/workflows/ci.yml` - migrated to hyperi-ci
- `.github/workflows/{upstream-sync,upstream-drift,fork-surface,fork-security}.yml`
  - the fork machinery, and `dfe-documentdb.yml`, which runs the api integration
    suite on DocumentDB and the common-utils `dfe/` integration tests on
    ClickHouse
- `.gitleaks.toml`, `scripts/audit.sh`
- `packages/api/jest.dfe.config.js` - upstream's unit config plus one transform:
  `jose` is ESM-only and Jest's CJS loader cannot load it, so the tests exercise
  real ES384 verification rather than a crypto double. It deliberately does NOT
  narrow `testMatch`: upstream's api package has a unit target since 2.33.0, and
  a scoped config would run our handful of tests while skipping upstream's
  several hundred.
- `packages/api/jest.dfe.int.config.js` - upstream's integration config with
  `jose` added to its transform list, derived from upstream's list so packages
  they add keep loading. `api-app.ts` reaches `jose` through the DFE routers, so
  without it no integration test that boots the app could load, upstream's
  included. The delta in **`packages/api/package.json`** is the config name on
  the `ci:int` and `dev:int` scripts, beside the `ci:unit` and `dev:unit` lines
  we already change.
- `docker-compose.ci.yml` - the integration harness's ClickHouse image pinned by
  digest, tag kept. When upstream bumps the version the line conflicts: take
  their tag and pin its digest again.
- `.upstream-version` + `scripts/upstream-pin.py` - the upstream pin, verified
  against `git merge-base` rather than trusted
- `security/overrides.yaml`, `security/patches/`,
  `scripts/security-override.py`, `scripts/security-triage.py` - the generated
  temporary security layer. `packages/api/src/dfe/middleware/json-body-bound.ts`
  is the guard patch 0004 mounts, and goes when that patch does. It gives the
  engine's pack push a wider bound, as one push can't be split.
- `.gitattributes` - ONE added line routing `yarn.lock` to
  `scripts/merge-lockfile.sh`
- `packages/app/src/dfe/fonts.ts` + `dfe/fonts/` - the four UI fonts copied in
  as woff2 and loaded with `next/font/local`, so `next build` fetches nothing
  from Google Fonts. Every subset Google serves is copied in with its
  unicode-range, and `scripts/vendor-fonts.py` regenerates the files and
  `dfe/fonts.ts`. The delta in **`packages/app/src/fonts.ts`** is its import
  line: the loaders come from `@/dfe/fonts` instead of `next/font/google`, and
  upstream's four calls stay byte-identical. Those calls are checked at build
  time, so a weight or CSS variable upstream adds that we do not copy in fails
  the build instead of rendering a synthesised weight. Sources and licences:
  `dfe/fonts/README.md`. Pinned by `dfe/__tests__/forkDeltas.test.ts`.
- `knip.json` - added ignores so the pre-commit hook can run. Upstream's page
  components under `packages/app/src/` whose routes this fork deleted
  (`pages/{benchmark,clickhouse,join-team,kubernetes,service-map,sessions,team/index}.tsx`).
  The components stay because removing them buys a delete/modify conflict on
  every sync. Also ignored: the React Query devtools and `.hyperi/`.
- `.yarnrc.yml` - one added `npmAuditIgnoreAdvisories` block. The audit gate
  runs `yarn npm audit` against the lockfile, so it reports on upstream's whole
  tree including devDependencies, and there is no line of code to tag. Excluded
  by advisory id, never by package name - `npmAuditExcludePackages` would mute
  the next advisory against the same package too. Each id carries its reason and
  the traces are in [security-sync.md](security-sync.md). Upstream churns this
  file rarely, so the conflict is small.

- `.github/workflows/docker-build.yml` - three deltas. The first two are for the
  same failure (#51). A `Free disk space` step calling
  `scripts/ci/free-disk-space.sh 40` in each of the two jobs that run OCB, and
  all three jobs moved from `ubuntu-24.04` to the runner map's `linux-x64` large
  label, `arc-native-16x32` while the repo is private and the free hosted runner
  once it is public. On the hosted runner the 40 GB assert decides whether the
  reclaim was enough.

  The bundled collector compiles the full OTel contrib set and does not fit in
  the 14 GB a hosted runner guarantees, so the build died 941 seconds in with
  `no space left on device` inside a Go compile, naming neither the disk nor the
  job that wanted it. The assert is the half that pays - freeing space alone
  just moves the cliff.

  On ARC the pod had **226 GB free**, and the reclaim finds nothing to delete
  there and says so (`reclaimed 0 GB`) - the ARC image carries none of the
  hosted toolchains. On the hosted `ubuntu-26.04` runner the reclaim frees 35 GB
  and leaves 122 GB, so the assert passes on both. The 62 GB figure in
  `hyperi-infra/docs/CLICKHOUSE-CI.md` describes ARC NODES for the ClickHouse
  build and does not apply to this pod.

  So the script keeps a lever for each and the assert covers both. A hosted
  runner has ~8 GB of toolchains for languages we never build, and a shared
  daemon has a buildkit cache instead. It measures the filesystem holding
  docker's data-root rather than `/`, since those are not always the same mount.
  Gated exactly like the steps around it, so a skipped run pays nothing.

  The third delta pins the seven `uses:` lines by commit SHA: three of
  `docker/setup-buildx-action` at v4.4.1 (2026-09-16) and four of
  `docker/build-push-action` at v7.4.0 (2026-09-15). Upstream's `@v3` and `@v6`
  target Node.js 20, so every job warned that they were forced onto Node.js 24.
  Both new majors run on Node 24 and need Actions Runner 2.327.1 or later (ours
  report 2.338.0). Every input the workflow passes still exists in both. When
  upstream bumps these lines the seven conflict, so take either side and keep
  whichever version is higher.

- `.fork-deleted` + the deletion check in `.githooks/fork-surface-check.py` -
  the upstream workflows and pages we don't carry. `.fork-surface` can't cover a
  deletion: it reads `--diff-filter=ACMR` against the merge base, where a file
  we removed is unchanged and therefore invisible, so a sync reinstates it in
  silence. The check fails when a listed path exists. The sync keeps a listed
  path deleted on its own (`scripts/resolve-fork-deleted.py`), so only a text
  conflict, or an upstream delete of a file we edited, still stops it.
- `scripts/ci/__tests__/**` in `knip.json` - upstream's ratchet test. Only
  upstream's `main.yml` ever ran it, and we do not carry that workflow, so knip
  is correct that nothing uses it. Ignored rather than deleted, on the same
  reasoning as the orphaned upstream components: removing an upstream file buys
  a delete/modify conflict on every sync until its path is in `.fork-deleted`.
  **`scripts/ci/ratchet.mjs` itself is therefore not wired into our CI
  either** - run it by hand, or give it a home.
- `scripts/ci/ratchet-baseline.json` - upstream's escape-hatch ratchet, our
  numbers. The baseline is the floor for `as any` and `eslint-disable` counts
  per package, so every hatch we remove has to be locked in here or the ratchet
  nags on every run and the improvement is free to be undone. Upstream has
  touched the file four times, and the conflict is trivial either way: take
  ours, then re-run `yarn ratchet:update` after the sync so the numbers match
  the merged tree.
- `package.json` `resolutions` - two generated fork pins,
  `http-proxy-middleware ^4.2.2` and `papaparse ^5.7.1`, which upstream's base
  does not carry. They are generated from `security/overrides.yaml` by
  `scripts/security-override.py --apply`, so edit the register, never these
  lines. The vectors are in the register entries. `--check` judges the pin
  against upstream's own lockfile at our merge base, never ours: the pin makes
  our lockfile resolve above its own floor, so ours would call every live pin
  redundant.

Config files edited in place:

- `.gitignore` - ignores env files, editor and build output, and AI tool files.
- `package.json` - the `dev:dfe`, `app:dev:dfe`, `build` and `typecheck`
  scripts, `lint` and `format:check` scoped to our files
  (`scripts/dfe-lint-ours.mjs`), and a `version` field that isn't the release
  version (see `VERSION`).
- `packages/api/package.json` - adds `jose` and `prom-client`, and drops
  `jsonwebtoken`, which upstream left declared when it removed the code using it.
- `packages/{api,app,common-utils}/package.json` - a `typecheck` script each,
  and the api's and app's unit tests run on their `jest.dfe.config.js`.
- `nx.json` - the task UI exits on its own. Our `ci:lint` and `ci:unit` entries
  in `targetDefaults` do nothing, as upstream's later keys of the same names
  replace them.
- `packages/app/.env.development` - upstream's development env file, edited in
  place.
- `packages/app/tsconfig.build.json`, the four `packages/*/CHANGELOG.md`,
  `packages/app/.storybook/public/mockServiceWorker.js`,
  `packages/app/public/pyodide/pyodide.js` and
  `packages/app/public/pyodide/pyodide.asm.js` differ from upstream by
  formatting alone.

## Docs

Our documentation lives under [docs/](../README.md) and follows HyperI
standards. Upstream's docs, `AGENTS.md`, `agent_docs/`, `MCP.md`, `LOCAL.md`,
`DEPLOY.md` and `CONTRIBUTING.md`, are upstream's, and the files below are the
ones that carry a delta, each listed in `.fork-surface`.

- **`CLAUDE.md`** - upstream ships a one-line file, and we prepend the fork's
  governing rule above it so it is unmissable at the top of every agent session.
  Upstream rarely touches that line, so the conflict is small and rerere replays
  it.
- **`README.md`** - rewritten whole to describe this fork rather than the
  upstream product. The working guide that once sat at its end is
  [working-guide.md](working-guide.md). Any upstream edit to the README
  conflicts with it.
- **`SECURITY.md`** - our policy, which points a reporter at the fork's advisory
  triage. Upstream later added its own, which points at ClickHouse's policy, so
  the two meet as an add/add conflict. Keep ours whole.
- **`docs/alert-webhook-template-variables.md`** - an upstream page the DFE docs
  site publishes to customers. Three of its mentions of HyperDX say "the
  console" instead, and one "today" is gone. The whole file is also
  prettier-formatted, so every line upstream touches conflicts.
- `agent_docs/tech_stack.md`, `docker/nginx/README.md`,
  `docker/otel-collector/schema/README.md`, `packages/app/tests/e2e/README.md`
  and `packages/common-utils/README.md` differ from the merge base by prettier
  formatting alone. Formatting is no reason to hold a delta, so each is a
  candidate to put back to upstream's text and take off `.fork-surface`.

---

## Version and image

The fork's version is the **HyperI** one, in `VERSION` and the `v*` tags,
independent of the upstream HyperDX app version. When pinning this fork in
dfe-infra, use the image tag this repo's CI publishes, NOT the upstream HyperDX
version.

That image is `ghcr.io/hyperi-io/dfe-hyperdx`, built by hyperi-ci from
`release.container` in `.hyperi-ci.yaml` using the root `Dockerfile`, for
linux/amd64 and linux/arm64. The install and the Next build run once on the
build host and only the runtime stage runs per arch, so an arm64 build never
emulates Next. Both arches' prebuilt native packages are installed, and
`scripts/native-arch.mjs` keeps the target's and fails the build on any binary
for the wrong machine. GHCR is the only registry hyperi-ci publishes to.
Upstream's `release.yml` pushes to Docker Hub under `hyperdx/*` and
`clickhouse/*`, which are not ours - that workflow is deliberately absent from
`main`.

`git show <our-tag>:.upstream-version` answers "which upstream is release X
built on" for any release we have cut.

---

## Related

- [design.md](design.md) - why the fork is built this way
- [sync-cycle.md](sync-cycle.md) - how to move to a newer upstream
- [security-sync.md](security-sync.md) - what we have learnt about the inherited
  dependency tree, one dated section per sync
- [leaving-upstream.md](leaving-upstream.md) - how this ends
