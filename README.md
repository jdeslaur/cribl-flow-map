# Flow Map

**Repo:** https://github.com/jdeslaur/cribl-flow-map

A Cribl App that draws one Worker Group's **Sources → Pipelines → Destinations** as a draggable,
zoomable node-link graph, with the routing table folded into edge hover — plus rolling 24h/7d
throughput and optional P99 breach alerting.

The stock Sources and Destinations screens are two independent tile grids. Neither answers the
question people actually have: *what is feeding this destination, through what, and how much?*

```
SOURCES              PIPELINES            DESTINATIONS
syslog_tcp  4.19 TB ─┐
win_events   1.7 TB ─┼──▶ main  8.4B ev ──▶ splunk_hec  1.04 TB
http_in     31.2 GB ─┘                 └──▶ Dynamic output ⚠
k8s_logs  856.8 GB ────▶ k8s_shape  ──────▶ s3_archive   3.83 TB
All enabled sources (4) ╌╌▶ passthru ╌╌╌╌╌▶ …
                                            kafka_bus  (unrouted)
```

## The thing to understand before changing it

**Cribl does not record which inputs feed which route.** A route row carries a `filter`
expression, not an input list. Every source→pipeline edge here is therefore an *inference*, and
the graph is built to say so rather than to look confident:

| Confidence | Filter looks like | Drawn as |
|---|---|---|
| `pinned` | `__inputId=='syslog_tcp'` | solid edge |
| `universal` | `true` or empty | dashed, from one `All enabled sources (N)` node |
| `unknown` | `sourcetype=='access_combined'` | dotted, from one `Unmatched filter` node |

Three rules follow from this, and they are the parts worth not breaking:

1. **Volume is only drawn where it is measured.** Source and destination node totals and
   `route.out_bytes` are real. A split of one source's bytes across several inferred edges is
   not, so those edges carry no width at all — see `strokeWidth` in `src/flow/edgeStyle.ts`.
2. **Pipelines report events, not bytes**, because that is all the metrics snapshot exposes for
   them. They never share a format or a scale with the byte columns.
3. **A path is a route, not a picture.** Several routes share one pipeline node, so pairing a
   source→pipeline edge with any pipeline→destination edge invents paths no route creates. Each
   `EdgeRoute` carries its own `pipelineNodeId` and `destNodeId`; the Table view and the
   click-to-focus highlight both read paths from there, never from the visual pairing.

`final: true` shadowing is surfaced where it is computable (a catch-all after an earlier `final`
catch-all receives nothing) and not guessed at anywhere else.

## Throughput history and P99 alerts

`GET /m/<group>/system/metrics` — what the graph draws from — is an **instantaneous snapshot**.
It has no history in it, so rolling averages and a P99 come from Cribl Search over the metrics
dataset instead (`src/api/throughputHistory.ts`, one hourly-rollup job per scope). The two
quantities stay separate everywhere: `FlowNode.metric` is the snapshot, `FlowNode.history` is the
windowed series, and they never share a label or get averaged together.

Everything rests on one rule in `src/flow/throughputStats.ts`: **the current partial hour is
excluded from every statistic.** A bucket ten minutes old holds ten minutes of bytes; averaging it
in drags every mean down, and comparing it against a P99 of complete hours makes a quiet system
look like a collapse and then — as the hour fills — like a breach. The newest *complete* hour is
the comparison basis, and the judged hour is excluded from its own threshold (otherwise a single
spike pulls the quantile toward itself and declares itself normal).

Alerting is **sources and destinations only** — the two things with directly measured bytes.
Pipelines report events, not bytes, and inferred edges have no measured series, so neither gets a
threshold.

### Two constraints worth knowing before you enable it

1. **Detection in the browser only runs while the App is open.** A scheduled backend function
   (`backend/check-breaches.ts`, every 15 minutes per `config/schedules.yml`) covers the rest —
   it runs on the platform regardless of whether anyone has the App open. The status strip says
   so on screen.
2. **Both delivery URLs are runtime Settings, not package-time config.** `webhookUrl` and
   `criblSourceUrl` are plain full URLs an administrator enters in the App's own Settings page;
   neither goes through `config/proxies.yml` (a fixed hostname known at package time can't model
   a value that doesn't exist until someone configures it). The first time either is used,
   Cribl requires an Organization administrator to approve that host once, on the App's own
   Settings > External API Access tab. A webhook target without browser-facing CORS headers will
   still reject the browser-side evaluation loop's request; the scheduled backend function has no
   such restriction since it isn't making the call from a browser. `Send test alert` in Settings
   is how you find out which you have.

The `cribl_metrics` schema varies between deployments, so the dataset, field names and metric
names are all settings rather than assumptions, and the Throughput view's **History diagnostics**
panel shows the query sent plus sample raw rows. Rows returned but none parsed means the field
names need correcting — not a code change.

## Layout

```
src/
├── api/          criblRuntime, criblClient, kvStore   (shared App Platform plumbing)
│                 inputs, outputs, routesTopology      (topology endpoints)
│                 routeSourceMatch                     (the filter → input-id classifier)
│                 metricsPack                          (throughput, many payload shapes)
├── flow/         buildFlowGraph   nodes + edges + confidence   ← the core
│                 flowRows         exact source→pipeline→dest rows
│                 relatedNodes     route-aware focus
│                 layoutColumns    deterministic 3-column layout
│                 edgeStyle        stroke geometry
│                 fixtures/sampleTopology
├── components/   FlowCanvas, FlowNodeCard, FlowEdgeTooltip, Legend, FlowTable, Layout
└── pages/        FlowMapPage, SettingsPage
```

`src/api/routeSourceMatch.ts` and `src/api/metricsPack.ts` are ported from `cribl-stream-overview`
and carry its tolerance for Cribl version drift (multiple candidate paths, nested `conf`, varied
metric `model` shapes). `src/api/searchJobs.ts` is ported from `cribl-insider-threat-framework`;
its `parseNdjsonEvents` handles Cribl Search returning concatenated JSON objects with no newlines,
which is not optional — line-splitting yields zero rows. The quantile in `throughputStats.ts`
matches `cribl-throughput-alerts`' `throughputScoring.ts`, so both apps mean the same thing by
"P99". That tolerance and that shared definition are most of their value — prefer fixing them over
rewriting them against one deployment's responses.

## Platform constraints

- **`MemoryRouter`, not `BrowserRouter`** — Safari blocks History API writes in the Cribl iframe.
- **No `localStorage` / `sessionStorage`** — settings and dragged node positions go to the App's
  own KV store (`src/settingsStorage.ts`, `src/flow/layoutStorage.ts`).
- **No credentials of its own.** The only token is the one the platform injects; `config/proxies.yml`
  is empty because both alert destinations are runtime Settings values, approved per-host by an
  Organization administrator on install rather than declared at package time.

## Development

```bash
npm install
npm run dev          # then "Load sample topology" — works with no Leader at all
npm test
npm run build        # tsc -b && vite build && apps build — bundles backend/ too
npm run package      # apps package → cribl-flow-map-<version>.tgz
```

Packaging uses Cribl's own `@cribl/apps` CLI, not a hand-rolled script — `apps build` bundles
`backend/check-breaches.ts` into a self-contained CommonJS file under `backend-build/` (the
platform fuses it at deploy time and cannot resolve npm packages or relative imports itself), and
`apps package` stages `dist/` plus everything under `config/` (renamed `default/` inside the
`.tgz`) into the archive. `npm run package -- --minor`/`--major`/`--version x.y.z` control the
version bump; there is no `--no-bump` — repackaging the same version means setting it back down
in `package.json` first.

This dropped `manifest.yml` (deleted along with it): `id`/`version`/`description` already live in
`package.json`, but `displayName` ("Flow Map") and `author` have no field anywhere in the real
`@cribl/apps` model — the closest equivalent is documentation only, an "App Metadata" table in a
README written to Cribl's Gallery template, which this README doesn't follow. `minimumCriblVersion`
("4.9.0") has no equivalent at all; nothing enforces it anymore. Until this is resolved, the
Installed Apps list likely shows the raw npm name `cribl-flow-map` rather than "Flow Map," and
there is no guard against installing on an older Leader than this App has ever been run against.

"Load sample topology" also generates a synthetic 168-hour series with one deliberate ~9× spike,
so the averages, the P99, a breach badge and the Throughput view are all exercisable without a
Leader or a Search entitlement. It is labelled as sample data throughout and never sends anything.

To point it at a real Leader, put these in `.env.local` or in `.claude/settings.local.json`
under an `"env"` block — both gitignored (see `.env.example`):

```
VITE_CRIBL_BASE_URL   Leader origin only: no /api/v1, no trailing slash
CRIBL_CLIENT_ID       Cribl.Cloud Client ID
CRIBL_CLIENT_SECRET   Cribl.Cloud Client Secret
```

Then verify the credential can actually read what the App needs:

```bash
npm run check:auth
```

That decodes the token's own scopes, probes every endpoint the App uses, and names the role to add
if anything is denied. Worth running first: an under-permissioned Cribl.Cloud credential
authenticates perfectly and then returns a bare `403 Forbidden` for every config endpoint, which
looks like a wrong URL rather than a roles problem. The minimum roles are **Read Only** on the
`stream` product (this App never writes) and **User** on `search` for the throughput history —
product-level *User* alone grants no Worker Group access.

The Client ID and Secret are long-lived, but the bearer token the API wants is derived from them
and expires (`expires_in`, typically an hour). So the dev server performs the OAuth
`client_credentials` exchange itself, caches the token, and refreshes it a minute before expiry —
you set the pair once. For an on-prem Leader or a token you already hold, set `CRIBL_DEV_TOKEN`
instead; it takes precedence, and the `Bearer ` prefix is added for you.

**Why none of those carry a `VITE_` prefix:** Vite inlines every `VITE_`-prefixed variable into
the built bundle, so a `VITE_CRIBL_AUTH_TOKEN` set while `npm run package` ran would be compiled
into `static/assets/index-*.js` and shipped inside the `.tgz`. Unprefixed, they stay server-side —
`installDevAuthMiddleware` in `vite.config.ts` attaches the `Authorization` header before the
proxy forwards the request. (It has to be middleware rather than the proxy's `proxyReq` hook:
minting a token is asynchronous and that hook is not.) `criblRuntime.ts` has no `import.meta.env`
token fallback at all, and `criblRuntime.test.ts` fails if one is added back.

The three stage colours are categorical slots 1/3/2 of the data-viz reference palette, validated
as a set against the app surface on the all-pairs pairlist — the right pairlist for a graph, where
any two node colours can end up adjacent. Re-run the validator if you change them:

```bash
node "$DATAVIZ_SKILL/scripts/validate_palette.js" "#3987e5,#199e70,#d95926" --mode dark --pairs all --surface "#0b0f16"
```
