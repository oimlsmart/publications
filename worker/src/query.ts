// Query validation, text normalization, filtering, facets and ordering.
// The in-memory store and the D1 store implement the same semantics; tests
// assert parity on the same fixture corpus.

import type {
  Doctype, Facets, ListQuery, SeriesRecord, Status,
} from './types.ts'
import { ALL_DOCTYPES, ALL_STATUSES } from './types.ts'

export const DEFAULT_LIMIT = 25
export const MAX_LIMIT = 200

export interface QueryError {
  ok: false
  error: string
  message: string
}
export type QueryResult<T> = ({ ok: true } & T) | QueryError

export interface RawListInput {
  q?: unknown
  doctype?: unknown
  year?: unknown
  status?: unknown
  tc?: unknown
  limit?: unknown
  offset?: unknown
}

export function foldText(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

export function tokenizeText(value: unknown): string[] {
  return foldText(value).match(/[\p{L}\p{N}]+/gu) ?? []
}

export function queryTokensMatch(foldedText: string, tokens: string[]): boolean {
  for (const t of tokens) {
    if (!foldedText.includes(t)) return false
  }
  return true
}

export function ftsMatchExpression(tokens: string[]): string {
  return tokens
    .map(t => `"${t.replace(/"/g, '""')}"*`)
    .join(' AND ')
}

function asStringArray(value: unknown): string[] {
  if (value === undefined || value === null) return []
  if (Array.isArray(value)) return value.flatMap(v => asStringArray(v))
  return String(value).split(',')
}

function parseNonNegativeInt(value: unknown, name: string, min: number, max: number): QueryResult<{ value: number }> {
  if (value === undefined || value === null || value === '') {
    return {
      ok: false,
      error: 'bad_request',
      message: `${name} must be an integer (got empty value)`,
    }
  }
  let n: number
  if (typeof value === 'number') {
    n = value
  } else if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    n = parseInt(value.trim(), 10)
  } else {
    return { ok: false, error: 'bad_request', message: `${name} must be an integer` }
  }
  if (!Number.isInteger(n) || n < min || n > max) {
    return {
      ok: false,
      error: 'bad_request',
      message: `${name} must be an integer between ${min} and ${max}`,
    }
  }
  return { ok: true, value: n }
}

export function validateListInput(raw: RawListInput): QueryResult<{ query: ListQuery }> {
  let q = ''
  if (raw.q !== undefined && raw.q !== null) {
    if (typeof raw.q !== 'string') {
      return { ok: false, error: 'bad_request', message: 'q must be a string' }
    }
    q = raw.q.trim()
    if (q.length > 500) {
      return { ok: false, error: 'bad_request', message: 'q must be at most 500 characters' }
    }
  }

  const doctypeValues = asStringArray(raw.doctype)
    .map(v => v.trim().toLowerCase())
    .filter(Boolean)
  const doctypes: Doctype[] = []
  for (const value of doctypeValues) {
    if (!ALL_DOCTYPES.includes(value as Doctype)) {
      return {
        ok: false,
        error: 'bad_request',
        message: `unsupported doctype: ${value} (allowed: ${ALL_DOCTYPES.join(', ')})`,
      }
    }
    if (!doctypes.includes(value as Doctype)) doctypes.push(value as Doctype)
  }

  let year: number | undefined
  if (raw.year !== undefined && raw.year !== null && raw.year !== '') {
    const s = typeof raw.year === 'number' ? String(raw.year) : String(raw.year).trim()
    if (!/^\d{4}$/.test(s)) {
      return { ok: false, error: 'bad_request', message: 'year must be a four-digit year' }
    }
    year = parseInt(s, 10)
  }

  let status: Status | undefined
  if (raw.status !== undefined && raw.status !== null && raw.status !== '') {
    if (typeof raw.status !== 'string') {
      return { ok: false, error: 'bad_request', message: 'status must be a string' }
    }
    const value = raw.status.trim().toLowerCase()
    if (!ALL_STATUSES.includes(value as Status)) {
      return {
        ok: false,
        error: 'bad_request',
        message: `unsupported status: ${value} (allowed: ${ALL_STATUSES.join(', ')})`,
      }
    }
    status = value as Status
  }

  let tc: string | undefined
  if (raw.tc !== undefined && raw.tc !== null && raw.tc !== '') {
    if (typeof raw.tc !== 'string') {
      return { ok: false, error: 'bad_request', message: 'tc must be a string' }
    }
    const value = raw.tc.trim()
    if (!/^[A-Za-z0-9][A-Za-z0-9/_-]*$/.test(value)) {
      return { ok: false, error: 'bad_request', message: 'tc must be a committee code such as TC9 or TC16/SC2' }
    }
    tc = value
  }

  let limit = DEFAULT_LIMIT
  if (raw.limit !== undefined && raw.limit !== null && raw.limit !== '') {
    const parsed = parseNonNegativeInt(raw.limit, 'limit', 1, MAX_LIMIT)
    if (!parsed.ok) return parsed
    limit = parsed.value
  }

  let offset = 0
  if (raw.offset !== undefined && raw.offset !== null && raw.offset !== '') {
    const parsed = parseNonNegativeInt(raw.offset, 'offset', 0, 1_000_000_000)
    if (!parsed.ok) return parsed
    offset = parsed.value
  }

  return {
    ok: true,
    query: {
      q,
      qTokens: tokenizeText(q),
      doctypes,
      year,
      status,
      tc,
      limit,
      offset,
    },
  }
}

export function parseListQuery(params: URLSearchParams): QueryResult<{ query: ListQuery }> {
  const doctypeValues = params.getAll('doctype').flatMap(v => v.split(','))
  return validateListInput({
    q: params.get('q') ?? undefined,
    doctype: doctypeValues.length ? doctypeValues : undefined,
    year: params.get('year') ?? undefined,
    status: params.get('status') ?? undefined,
    tc: params.get('tc') ?? undefined,
    limit: params.get('limit') ?? undefined,
    offset: params.get('offset') ?? undefined,
  })
}

export function tcMatches(seriesTc: string | undefined, filter: string): boolean {
  if (!seriesTc) return false
  const a = seriesTc.trim().toUpperCase()
  const b = filter.trim().toUpperCase()
  return a === b || a.startsWith(`${b}/`)
}

export type FacetDimension = 'doctype' | 'year' | 'status' | 'tc' | 'q'

export type FoldedLookup = (series: SeriesRecord) => string

export function seriesSearchText(series: SeriesRecord): string {
  const out: string[] = []
  const push = (...vals: unknown[]) => {
    for (const v of vals) if (v !== undefined && v !== null && v !== '') out.push(String(v))
  }
  push(series.docid, series.title, series.scope, series.tc)
  for (const t of Object.values(series.titles)) push(t)
  for (const ed of series.editions) {
    push(ed.docid, ed.title, ed.scope, ed.tc, ed.status, ed.doi, ed.urn, ed.publishedAt)
    for (const t of Object.values(ed.titles)) push(t)
    for (const rel of ed.relations) push(rel.type, rel.target)
    for (const part of ed.parts) {
      push(part.docid, part.title, part.scope, part.status, part.partNumber, part.doi, part.urn)
      for (const t of Object.values(part.titles)) push(t)
      for (const rel of part.relations) push(rel.type, rel.target)
      for (const inst of part.instances) push(inst.docid, inst.title, inst.language, inst.sourceUrl, inst.doi, inst.urn)
    }
    for (const inst of ed.instances) {
      push(inst.docid, inst.title, inst.language, inst.sourceUrl, inst.doi, inst.urn)
    }
  }
  return out.join('\n')
}

export function foldedSearchText(series: SeriesRecord): string {
  return foldText(seriesSearchText(series))
}

function editionMatches(
  edition: { year: number; status: string },
  query: ListQuery,
  skip?: FacetDimension,
): boolean {
  if (query.year !== undefined && skip !== 'year' && edition.year !== query.year) return false
  if (query.status && skip !== 'status' && edition.status !== query.status) return false
  return true
}

/** Editions satisfying the active year/status filters (one dimension may be
 *  skipped when computing that dimension's facet). */
export function matchingEditions(
  series: SeriesRecord,
  query: ListQuery,
  skip?: FacetDimension,
): SeriesRecord['editions'] {
  if (query.year === undefined && !query.status) return series.editions
  return series.editions.filter(e => editionMatches(e, query, skip))
}

export function matchesSeries(
  series: SeriesRecord,
  query: ListQuery,
  skip?: FacetDimension,
  foldedFor?: FoldedLookup,
): boolean {
  if (query.qTokens.length > 0 && skip !== 'q') {
    const folded = foldedFor ? foldedFor(series) : foldedSearchText(series)
    if (!queryTokensMatch(folded, query.qTokens)) return false
  }
  if (query.doctypes.length > 0 && skip !== 'doctype') {
    if (!query.doctypes.includes(series.doctype)) return false
  }
  if (query.tc && skip !== 'tc') {
    if (!tcMatches(series.tc, query.tc)) return false
  }
  const checkYear = query.year !== undefined && skip !== 'year'
  const checkStatus = Boolean(query.status) && skip !== 'status'
  if (checkYear || checkStatus) {
    if (!series.editions.some(e => editionMatches(e, query, skip))) return false
  }
  return true
}

function sortRecordKeys(rec: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const key of Object.keys(rec).sort()) out[key] = rec[key]
  return out
}

function sortYearKeys(rec: Record<string, number>): Record<string, number> {
  const keys = Object.keys(rec).sort((a, b) => parseInt(b, 10) - parseInt(a, 10))
  const out: Record<string, number> = {}
  for (const key of keys) out[key] = rec[key]
  return out
}

export function computeFacets(
  all: SeriesRecord[],
  query: ListQuery,
  foldedFor?: FoldedLookup,
): Facets {
  const doctype: Record<string, number> = {}
  const year: Record<string, number> = {}
  const status: Record<string, number> = {}
  const tc: Record<string, number> = {}
  const inc = (target: Record<string, number>, key: string) => {
    target[key] = (target[key] ?? 0) + 1
  }

  for (const s of all) {
    if (matchesSeries(s, query, 'doctype', foldedFor)) inc(doctype, s.doctype)
    if (matchesSeries(s, query, 'tc', foldedFor) && s.tc) inc(tc, s.tc)
    if (matchesSeries(s, query, 'year', foldedFor)) {
      for (const y of new Set(matchingEditions(s, query, 'year').map(e => e.year))) {
        inc(year, String(y))
      }
    }
    if (matchesSeries(s, query, 'status', foldedFor)) {
      for (const st of new Set(matchingEditions(s, query, 'status').map(e => e.status))) {
        inc(status, st)
      }
    }
  }

  return {
    doctype: sortRecordKeys(doctype),
    year: sortYearKeys(year),
    status: sortRecordKeys(status),
    tc: sortRecordKeys(tc),
  }
}

export function compareSeries(a: SeriesRecord, b: SeriesRecord): number {
  if (a.doctype !== b.doctype) return a.doctype < b.doctype ? -1 : 1
  const diff = parseInt(a.docnumber, 10) - parseInt(b.docnumber, 10)
  if (!Number.isNaN(diff) && diff !== 0) return diff
  return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0
}

export function sortSeries(list: SeriesRecord[]): SeriesRecord[] {
  return [...list].sort(compareSeries)
}
