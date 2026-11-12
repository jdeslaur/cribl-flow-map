# Flow Map

A Cribl App that draws one Worker Group's **Sources → Pipelines → Destinations** as a draggable,
zoomable node-link graph, with the routing table folded into edge hover.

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
metric `model` shapes). That tolerance is most of their value — prefer fixing them over
rewriting them against one deployment's responses.

## Platform constraints

- **`MemoryRouter`, not `BrowserRouter`** — Safari blocks History API writes in the Cribl iframe.
- **No `localStorage` / `sessionStorage`** — settings and dragged node positions go to the App's
  own KV store (`src/settingsStorage.ts`, `src/flow/layoutStorage.ts`).
- **No credentials of its own.** The only token is the one the platform injects; `proxies.yml` is
  empty because there is no upstream API to reach.

## Development

```bash
npm install
npm run dev          # then "Load sample topology" — works with no Leader at all
npm test
npm run package      # → cribl-flow-map-<version>.tgz
```

Point it at a real Leader with `VITE_CRIBL_BASE_URL` in `.env.local` (see `.env.example`).

The three stage colours are categorical slots 1/3/2 of the data-viz reference palette, validated
as a set against the app surface on the all-pairs pairlist — the right pairlist for a graph, where
any two node colours can end up adjacent. Re-run the validator if you change them:

```bash
node "$DATAVIZ_SKILL/scripts/validate_palette.js" "#3987e5,#199e70,#d95926" --mode dark --pairs all --surface "#0b0f16"
```
