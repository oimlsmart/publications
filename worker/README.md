# OIML Publications API worker

Self-contained Cloudflare Worker slice for the publications archive:
relaton YAML → D1 metadata + FTS index → `/v1/publications` API and a small
`/mcp` JSON-RPC endpoint. It does not touch the static Astro site, and it
does not deploy anything or require Cloudflare credentials to build/test.

## Layout

```
worker/
  wrangler.toml          Worker config with D1/R2 placeholders
  schema.sql             D1 schema: works/editions/parts/instances + works_fts
  src/
    index.ts             fetch handler + routing (Cloudflare entry)
    query.ts             validation, filtering, facets, text folding
    relaton.ts           relaton YAML -> Series/Edition/Part/Instance (Node-only)
    memory-store.ts      in-memory store (tests / embeddings)
    d1-store.ts          D1-backed store
    sections.ts          structural sections + slug lookup
    serialize.ts         JSON-LD, Turtle, BibTeX, RIS + content negotiation
    mcp.ts               JSON-RPC 2.0 MCP handler (search_publications/get_publication)
    config.ts, types.ts  shared constants and types
  scripts/
    ingest.mjs           relaton YAML -> dataset JSON + D1 seed SQL
    upload-pdfs.mjs      dry-run manifest / R2 upload of pdfs/
  test/                  node:test suites + fixtures
```

No new npm dependencies were added. `ingest.mjs` loads the `yaml` package from
`site/node_modules` and imports the identifier policy from
`site/src/data/identifiers.ts` (the single source of truth for URN/DOI
derivation); the deployed Worker runtime imports neither.

## Requirements

- Node 24 (tested with v24.14.0). The tests use built-in `node:sqlite` and
  Node's native TypeScript type stripping. Node 22.18+ may work with
  `--experimental-sqlite` / type stripping, but was not the tested runtime.
- `cd site && npm install` once, so `ingest.mjs` can load `yaml` and
  `@oimlsmart/oiml-pubid`.

## API

All endpoints return CORS-permissive, cacheable read-only responses.
Errors are JSON: `{"error": "...", "message": "..."}`.

### `GET /healthz`

Returns `status`, `service`, `version`, `schema`, and `storage`
(`d1` | `memory` | `unconfigured`).

### `GET /v1/publications`

Query parameters:

| Param | Meaning |
|---|---|
| `q` | Free-text, case/diacritic-insensitive. Every token must match. Searches docids, EN/FR/translation titles, scope, TC, DOIs/URNs and child records (edition/part/instance). |
| `doctype` | Exact doctype; repeat or comma-separate for multiple: `recommendation`, `basic-publication`, `document`, `guide`, `expert-report`, `seminar-report`, `vocabulary`. |
| `year` | Four-digit year; matches a series with an edition in that year. |
| `status` | `in-force`, `superseded`, `withdrawn`, `draft`, `unknown`. |
| `tc` | Committee code, case-insensitive, matches exact or prefix (`TC16` matches `TC16/SC2`). |
| `limit` | 1–200, default 25. |
| `offset` | default 0. |

`year` and `status` are evaluated on the **same edition** (e.g.
`year=2000&status=in-force` only matches a series with an in-force 2000
edition, not a 2000 superseded edition alongside a 2021 in-force one).

Response:

```json
{
  "schema": "oiml-publications-api/2",
  "generated": "…",
  "count": 1,
  "total": 1,
  "limit": 25,
  "offset": 0,
  "facets": {
    "doctype": {"recommendation": 1},
    "year": {"2021": 1, "2017": 1},
    "status": {"in-force": 1, "superseded": 1},
    "tc": {"TC9": 1}
  },
  "publications": [ { "level": "series", "slug": "r60", "…": "…" } ]
}
```

Facets are disjunctive: each facet is computed with all filters except its own
dimension applied, so `doctype` counts remain visible after selecting a
doctype. `year`/`status` facet counts use editions that satisfy the other
dimension.

Series record fields: `level`, `id`, `slug`, `key`, `url`, `urn`, `docid`,
`doctype`, `docnumber`, `title`, `titles` (language map), `scope`, `tc`,
`highPriority`, `currentEdition`, `editions`. Each `edition` nests `parts`
and/or direct `instances`; each `part` nests `instances`. Edition/part/instance
records include `doi`, `doiSource` (`upstream` | `derived`), `urn`,
`relations`, and `isPartOf`; instances add `language`, `sourceUrl`, `pdf`
(canonical site PDF URL), `pdfPath`, `pdfKey` (R2 key `pdfs/<relative-path>`),
`size`, and `yamlFile`. Slugs match the static site's `/pub/<slug>/` pages.

### `GET /v1/publications/:slug`

Returns the canonical record for a series, edition, part or instance slug
(case-insensitive). `?format=jsonld` or `Accept: application/ld+json` returns
the schema.org JSON-LD document instead of canonical JSON. Unknown slug → 404.

### `GET /v1/publications/:slug/sections`

Exposes the record's structural children (the relaton data has no clause-level
section text):

- series → editions
- edition → parts and direct instances
- part → instances
- instance → `[]`

Format is selected by `?format=` (takes precedence) or `Accept`:

| `?format=` (aliases) | Content-Type | Output |
|---|---|---|
| `json` (default) | `application/json; charset=utf-8` | Canonical JSON with `count` + `sections` summaries |
| `jsonld` / `json-ld` / `ld+json` | `application/ld+json; charset=utf-8` | schema.org `@graph` of record + direct sections |
| `turtle` / `ttl` | `text/turtle; charset=utf-8` | dcterms/fabio/bibo/oiml graph |
| `bibtex` / `bib` | `application/x-bibtex; charset=utf-8` | `@techreport` entries for record + sections |
| `ris` | `application/x-research-info-systems; charset=utf-8` | `TY  - STD` blocks for record + sections |

`Accept` supports `application/json`, `application/ld+json`,
`text/turtle`/`application/turtle`, `application/x-bibtex`/`text/bibtex`,
`application/x-research-info-systems`/`text/ris`, and `*/*` fallback.
Unsupported `?format=` → 400.

### `POST /mcp`

Stateless JSON-RPC 2.0 endpoint (single messages or batches). Methods:
`initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`.
Notifications return HTTP 202 with no body; parse errors return HTTP 400
(`-32700`). Tool calls return MCP `content[0].text` plus `structuredContent`.

Tools:

- `search_publications` — `q`, `doctype`, `year`, `status`, `tc`, `limit`,
  `offset` (same validation as the REST list). Returns compact series
  summaries (`slug`, `docid`, `title`, current `year`/`status`, `tc`, `urn`,
  `url`, nested edition identifiers) plus `total` and `facets`.
- `get_publication` — `slug` (required), `includeSections` (boolean, default
  false). Returns the full record, optionally with `sections` summaries.
  Not-found is a tool-level error (`isError: true`); bad arguments are JSON-RPC
  `-32602`.

Example:

```sh
curl -s http://localhost:8787/mcp \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Ingest and D1

Build the dataset and D1 seed from a relaton directory (paths configurable):

```sh
node worker/scripts/ingest.mjs \
  --data-dir relaton-data-oiml/data \
  --pdfs-dir pdfs \
  --out worker/dist/dataset.json \
  --sql worker/dist/seed.sql \
  --generated-at 2026-12-20T00:00:00.000Z
```

Useful flags: `--base-url <url>` (canonical URL baked into records; default
`https://www.oimlsmart.org/publications`), `--no-pdfs`, `--help`. With neither
`--out` nor `--sql`, dataset JSON goes to stdout and a summary to stderr.

On the current corpus this reads 5,646 YAML files (0 parse errors), scans 951
PDFs, and emits 230 series / 364 editions / 132 part rows / 966 instance rows,
with 799 instances linked to a mirrored PDF. Parts and instances that relaton
shares across editions get one normalized row per edition (primary key
`(edition_slug, slug)`); `/v1/publications/:slug` resolves the first match in
the series tree.

The schema (`worker/schema.sql`) has:

- `works` — one row per synthetic series, with filter columns + full
  `document_json`, plus `works_fts` (FTS5, external content, `unicode61
  remove_diacritics 2`) maintained by insert/update/delete triggers.
- `editions`, `parts`, `instances` — normalized rows for querying/joins.
  `parts` and `instances` use `(edition_slug, slug)` primary keys.
- `DELETE` + `INSERT` seed SQL; re-applying the seed is idempotent.

Deployment commands (placeholders in `worker/wrangler.toml`):

```sh
# 1. Create the resources (owner-gated; needs Cloudflare credentials)
npx wrangler d1 create oiml-publications
npx wrangler r2 bucket create oiml-publications-pdfs
# 2. Put the D1 id into wrangler.toml (replace REPLACE_WITH_D1_DATABASE_ID)
# 3. Apply schema + seed
npx wrangler d1 execute oiml-publications --remote --file worker/schema.sql
npx wrangler d1 execute oiml-publications --remote --file worker/dist/seed.sql
# 4. Local check (optional)
npx wrangler d1 execute oiml-publications --local --file worker/schema.sql
npx wrangler d1 execute oiml-publications --local --file worker/dist/seed.sql
npx wrangler dev
```

The Worker reads the D1 binding `DB`. Without a binding, `/healthz` still
answers (`storage: "unconfigured"`) and data routes return 503.

## R2 PDF upload

`scripts/upload-pdfs.mjs` is dry-run by default and needs no credentials:

```sh
# Plan + manifest (checksums optional)
node worker/scripts/upload-pdfs.mjs \
  --pdfs-dir pdfs \
  --bucket oiml-publications-pdfs \
  --manifest worker/dist/pdfs-manifest.json \
  --checksums

# Apply via wrangler (needs wrangler login or CLOUDFLARE_API_TOKEN)
node worker/scripts/upload-pdfs.mjs --apply --bucket oiml-publications-pdfs

# Or bulk sync via the S3 API (needs AWS_ACCESS_KEY_ID,
# AWS_SECRET_ACCESS_KEY, R2_ENDPOINT)
node worker/scripts/upload-pdfs.mjs --apply --tool aws \
  --bucket oiml-publications-pdfs
```

Keys are `<prefix>/<relative-path-under-pdfs>` (default prefix `pdfs`),
matching `instance.pdfKey` emitted by ingest. `--limit`, `--prefix`,
`--pdfs-dir`, `--manifest`, `--checksums`, `--help` are supported. The Worker
currently advertises R2 keys/URLs in records but does not serve a PDF route
(see gates below).

## Tests

```sh
# from the repo root
node --test worker/test/*.test.mjs

# or from worker/
npm test
```

Suites cover relaton parsing/hierarchy/translation/PDF matching, filter and
facet logic, JSON-LD/Turtle/BibTeX/RIS serializers and negotiation, HTTP
routing/content negotiation/error handling, MCP JSON-RPC tools, D1 schema +
seed + D1Store/MemoryStore parity (against real SQLite via `node:sqlite`), and
the ingest/upload CLIs. `node:sqlite` prints an experimental warning on
Node 24; that is expected. 46 tests pass on Node v24.14.0.

## Deployment

The Worker serves three things from one deployment:

- the API, MCP and discovery routes (`src/index.ts`);
- PDFs streamed from R2 (`src/pdfs.ts`, `/pdfs/*` and `/pdfs-manifest.json`);
- the built Astro site as Workers Static Assets (`[assets]` in
  `wrangler.toml` points at `../site/dist`, bound as `ASSETS`).

`run_worker_first = true` keeps API routes ahead of any same-named asset (the
site also generates an `openapi.json`); `not_found_handling = "404-page"`
serves the site's `404.html`. The `/publications` prefix is stripped before
assets are fetched and restored on asset redirects, so both
`publications.oimlsmart.org/…` and `oimlsmart.org/publications/…` work.

Deploying is manual — CI builds the site and runs the Worker tests but does
not deploy (no Cloudflare token is stored in this repo):

```sh
# from the repo root
git clone --depth 1 https://github.com/oimlsmart/site-shell.git vendor/site-shell
cd site && npm ci && npm run build && cd ..
rsync -a relaton-data-oiml/data/ site/dist/data/
cd worker && npx wrangler deploy
```

Site changes therefore ship with a Worker deploy; the built `site/dist` must
exist (and carry `data/`) before `wrangler deploy` runs.

## Owner gates (not done)

- **Rights / redistribution** — the repo LICENSE records data as ODC-BY 1.0
  and PDFs as © OIML mirrored for public access. Public R2 delivery is live and
  sends uniform `X-OIML-Rights` / `X-OIML-License` / `X-OIML-Distribution`
  headers; per-publication rights metadata, `/dcat` rights statements and a
  takedown/contact path remain owner decisions.
- **Persistent IDs / DOIs** — records carry derived URNs (via the site's
  `@oimlsmart/oiml-pubid` policy) and upstream/derived DOIs; no DOI minting
  (Crossref/DataCite accounts) and no `w3id.org`/owner-approved resolver.
- **Full-text / clause-level sections / NISO STS** — `/sections` exposes the
  hierarchy children; FTS indexes metadata and titles, not OCR/PDF text. No
  NISO STS XML, clause anchors, semantic/search index (Vectorize/Ommisa),
  SPARQL, coverage dashboard, cross-links to VIM/VIML/G18, or
  `publications-private` wiring.
- **MCP exposure** — the `/mcp` endpoint is stateless and unauthenticated like
  the public read API; rate limits/keys and any write tools remain owner
  decisions.

## Data note

The Worker extracts `tc` from author contributor subdivisions using either the
subdivision `type` (as in the current relaton data: `type:
technical-committee`) or the identifier `type` (as in older records), joining
TC/SC identifiers as `TC9`, `TC16/SC2`. The static site loader's current
`tcOf` does not find these because relaton roles are objects and the
subdivision type lives on the subdivision, so `tc` may be empty in the static
API; this worker's records carry `tc` (207 of 230 series on the current
corpus).
