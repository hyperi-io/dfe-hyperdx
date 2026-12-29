# Query-to-rule pipeline

**Turn a HyperDX search into a DFE detection rule without retyping it.** An
analyst who has found the thing in HyperDX presses a button, and the engine gets
the SQL that search runs and saves it as a rule a hunt can use.

Three routes (`POST /dfe/export-sql`, `POST /dfe/validate-rule`,
`POST /dfe/create-rule`) and one button, all under `dfe/`. Two upstream files
carry one mount each, `api-app.ts` for the routes and `DBSearchPage.tsx` for the
button, both catalogued in [what-we-changed.md](../fork/what-we-changed.md).

---

## The path

The API renders the search with the same renderer the search page uses, and the
engine decides whether the result is a rule.

```mermaid
---
config:
  theme: base
  fontFamily: Inter, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif
  themeVariables:
    fontSize: 15px
    lineColor: "#64748B"
    primaryTextColor: "#0F172A"
    actorBkg: "#FFFFFF"
    actorBorder: "#94A3B8"
    actorTextColor: "#0F172A"
    actorLineColor: "#64748B"
    signalColor: "#64748B"
    signalTextColor: "#0F172A"
    noteBkgColor: "#FFFFFF"
    noteBorderColor: "#94A3B8"
    noteTextColor: "#0F172A"
  themeCSS: >-
    .messageText{paint-order:stroke;stroke:#FFFFFF;stroke-width:3px;stroke-linejoin:round}
---
sequenceDiagram
  accTitle: L4 Detail -- Search to rule
  accDescr: The analyst refines a search. The UI asks the API to export it. The API reads column metadata from ClickHouse and returns the rendered SQL. The UI posts the raw SQL to validate-rule and on a click to create-rule. The API forwards each to the engine as the caller and the engine's answer comes back to the UI.
  participant User as Analyst
  participant App as HyperDX UI
  participant API as HyperDX API
  participant CH as ClickHouse
  participant Engine as DFE engine

  User->>App: refine a search
  App->>API: POST /dfe/export-sql
  API->>CH: fetch column metadata
  API-->>App: rawSql, config, source
  App->>API: POST /dfe/validate-rule with rawSql
  API->>Engine: POST /api/v1/rules/from-hyperdx/validate
  Engine-->>API: check result, or 422
  API-->>App: engine status and body
  App->>API: POST /dfe/create-rule with rawSql
  API->>Engine: POST /api/v1/rules/from-hyperdx
  Engine-->>API: rule id, or 422
  API-->>App: engine status and body
```

_Figure 1. L4 Detail -- Search to rule. Each reply is drawn back to the caller._
Up: [L3 Components -- HyperDX API](backend.md#structure).

The UI then opens the created rule in the DFE console, says it is waiting for
review or shows why it was rejected.

---

## The routes and the button

`packages/api/src/dfe/routers/query-export.ts`, mounted at `/dfe` behind
upstream's `isUserAuthenticated`.

**Request** - `chartConfig` (the same `SavedChartConfig` a dashboard tile uses),
plus optional `startTime` / `endTime` in milliseconds.

**Response** fields:

| Field    | What it is                                            |
| -------- | ----------------------------------------------------- |
| `rawSql` | executable SQL, with no `dfe_text_<column>` alias     |
| `config` | the original chart config, for structured consumption |
| `source` | `{ name, kind, from, connection }`                    |

The query is the one the search runs. `from` is the source's table, and the
search bar, its language and every side-panel filter reach `renderChartConfig`
as the view holds them, so the renderer that runs the search writes the rule.
The engine reads the `FROM` as the table the hunt scans and the `WHERE` as the
detection logic.

The button sends no `startTime` or `endTime`, so the rule has no time bound. The
saved chart config has no `timestampValueExpression`, so the renderer emits
none, and the hunt runner supplies its window. The engine strips the
display-only rest (`LIMIT`, `SETTINGS`, time buckets).

The engine expands no placeholder. A templated table such as
`{{org_id}}.{{source_table_name}}` or a `{timestamp_condition}` does not parse,
and the engine rejects with 422, saving nothing, a rule it cannot compile or one
that matches every event.

The render is `renderChartConfig` (it needs ClickHouse column metadata, hence
the client), then `dfeParameterizedQueryToSql`, which quotes an identifier such
as `ingest-edge` where upstream inlines it bare.

`packages/app/src/dfe/components/CreateRuleFromSearch/` exports the search,
posts the `rawSql` to `/dfe/create-rule`, and opens the created rule at
`DFE_UI_BASE_URL/rules/<id>`. A 422 shows the engine's reason, a 403 says the
user may not create rules. A session with no engine token, or one whose token
the engine rejects, is answered as a 502 carrying `engineStatus: 401`. The app
doesn't redirect to a login and the page says the engine didn't accept the
session.

The engine previews the volume of a rule it creates, so the create call waits
`DFE_ENGINE_CREATE_TIMEOUT_MS`, longer than that preview may run. Past it the
route answers 504. After any create that gets no answer or a server error, that
502 aside, the page says the rule may have been created and links Rules.

Where the deployment sends rules to review, the engine marks its answer with
`X-DFE-Review-Required` and adds `X-DFE-PR-Url` when it opened a pull request.
The route passes them on as `review_required` and `pr_url`. It drops an address
that isn't http or https. A held rule has no page until the review is merged, so
the UI opens none. A notice names the rule and links the review request. Without
an address it asks the user to contact a DFE administrator.

Any warning in the answer that the button hadn't listed shows in a notice too.
One rule notice shows at a time. It stays until it is closed, a later rule's
notice replaces it or a clean create from the same search takes it down.

A search with nothing in it turns the button off without asking the engine. For
any other, the button first posts the same `rawSql` to `/dfe/validate-rule`,
which forwards it to the engine route that writes nothing,
`POST /api/v1/rules/from-hyperdx/validate`. A 422 whose body has a `code` turns
the button off and says why. Any other failure (a 404 or 405 included) leaves it
on. The next search is checked again. A read-only session gets no button and no
check. With warnings, a click lists them and a second button creates the rule.

It holds plain `useState`, not react-query's `useMutation`, because upstream's
tests render `DBSearchPage` behind a PARTIAL `@tanstack/react-query` mock.

Two things moved in 2.29 and the code guards for both:

- `SavedChartConfig` became a **union**, so `chartConfig.source` is optional and
  `where` exists on the builder variant alone. Both are checked before use.
- `source.connection` is a **connection-id string**, not a populated object.

Removing either guard produces a runtime failure on some chart types.

The mistakes a change here tends to make, and what to do instead:

| Don't                                            | Do                                        | Why                                                        |
| ------------------------------------------------ | ----------------------------------------- | ---------------------------------------------------------- |
| Assume `chartConfig.where` exists                | Check `'where' in chartConfig` first      | It is a union. Raw-SQL and PromQL variants have no `where` |
| Swap the table or the time filter for a template | Render against `source.from` as it stands | The engine expands no placeholder and rejects the rule     |
| Rewrite the search into SQL by hand              | Let `renderChartConfig` render it         | The search page runs the same renderer                     |
| Add a react-query hook to this component         | Use plain state                           | Upstream's partial mock of that module breaks their tests  |

---

## What the routes reject

- `/dfe/export-sql` answers 413 when the body is over 16,384 characters of
  serialized JSON, not counting a top-level Lucene search of up to 24,576
  characters. A Lucene search that the parser can't read gets 400 and the
  parser's message. So does a chart whose SQL is too long once it's written out.
- `/dfe/create-rule` and `/dfe/validate-rule` take a request with an `Origin`
  that names the host it was sent to or with an `X-Requested-With` header. They
  reject any other. The `Origin` scheme is not compared.
