// D1-backed publication store. Uses the schema in worker/schema.sql:
// normalized works/editions/parts/instances tables, with the full series
// document stored on works.document_json for detail/list assembly and an
// FTS5 index over works_fts for q=.

import type {
  Facets, Found, ListQuery, ListResult, PublicationStore,
  SeriesRecord,
} from './types.ts'
import { ftsMatchExpression } from './query.ts'
import { findInSeries } from './sections.ts'

export interface D1ResultRow { [key: string]: unknown }
export interface D1AllResult<T> { results?: T[] }
export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike
  all<T = D1ResultRow>(): Promise<D1AllResult<T>>
  first<T = D1ResultRow>(col?: string): Promise<T | null>
  run(): Promise<unknown>
}
export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike
}

type FacetDim = 'doctype' | 'year' | 'status' | 'tc'
type BindValue = string | number | null

interface WhereBits {
  where: string
  params: BindValue[]
}

function whereFor(query: ListQuery, skip?: FacetDim): WhereBits {
  const clauses: string[] = []
  const params: BindValue[] = []

  if (query.qTokens.length > 0) {
    clauses.push('w.rowid IN (SELECT rowid FROM works_fts WHERE works_fts MATCH ?)')
    params.push(ftsMatchExpression(query.qTokens))
  }
  if (query.doctypes.length > 0 && skip !== 'doctype') {
    clauses.push(`w.doctype IN (${query.doctypes.map(() => '?').join(', ')})`)
    params.push(...query.doctypes)
  }
  const editionBits: string[] = []
  const editionParams: BindValue[] = []
  if (query.year !== undefined && skip !== 'year') {
    editionBits.push('ex.year = ?')
    editionParams.push(query.year)
  }
  if (query.status && skip !== 'status') {
    editionBits.push('ex.status = ?')
    editionParams.push(query.status)
  }
  if (editionBits.length > 0) {
    clauses.push(`EXISTS (SELECT 1 FROM editions ex WHERE ex.work_slug = w.slug AND ${editionBits.join(' AND ')})`)
    params.push(...editionParams)
  }
  if (query.tc && skip !== 'tc') {
    clauses.push("(upper(coalesce(w.tc, '')) = upper(?) OR upper(coalesce(w.tc, '')) LIKE upper(?) || '/%')")
    params.push(query.tc, query.tc)
  }

  return {
    where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
  }
}

export class D1Store implements PublicationStore {
  private readonly db: D1DatabaseLike

  constructor(db: D1DatabaseLike) {
    this.db = db
  }

  private async runFacet(
    sql: string,
    params: BindValue[],
  ): Promise<Record<string, number>> {
    const res = await this.db.prepare(sql).bind(...params).all<{ value: unknown; count: unknown }>()
    const out: Record<string, number> = {}
    for (const row of res.results ?? []) {
      out[String(row.value)] = Number(row.count ?? 0)
    }
    return out
  }

  private async computeFacets(query: ListQuery): Promise<Facets> {
    const doctypeBits = whereFor(query, 'doctype')
    const doctype = await this.runFacet(
      `SELECT w.doctype AS value, COUNT(*) AS count FROM works w ${doctypeBits.where} GROUP BY w.doctype ORDER BY w.doctype`,
      doctypeBits.params,
    )

    const tcBits = whereFor(query, 'tc')
    const tcCond = tcBits.where
      ? `${tcBits.where} AND w.tc IS NOT NULL AND w.tc <> ''`
      : "WHERE w.tc IS NOT NULL AND w.tc <> ''"
    const tc = await this.runFacet(
      `SELECT w.tc AS value, COUNT(*) AS count FROM works w ${tcCond} GROUP BY w.tc ORDER BY w.tc`,
      tcBits.params,
    )

    const yearBits = whereFor(query, 'year')
    const yearExtra: string[] = []
    const yearParams: BindValue[] = [...yearBits.params]
    if (query.status) {
      yearExtra.push('e.status = ?')
      yearParams.push(query.status)
    }
    const yearAll = [...(yearBits.where ? [yearBits.where.slice('WHERE '.length)] : []), ...yearExtra, 'e.year IS NOT NULL']
    const yearWhere = yearAll.length ? `WHERE ${yearAll.join(' AND ')}` : ''
    const year = await this.runFacet(
      `SELECT e.year AS value, COUNT(DISTINCT w.slug) AS count FROM works w JOIN editions e ON e.work_slug = w.slug ${yearWhere} GROUP BY e.year ORDER BY e.year DESC`,
      yearParams,
    )

    const statusBits = whereFor(query, 'status')
    const statusExtra: string[] = []
    const statusParams: BindValue[] = [...statusBits.params]
    if (query.year !== undefined) {
      statusExtra.push('e.year = ?')
      statusParams.push(query.year)
    }
    const statusAll = [...(statusBits.where ? [statusBits.where.slice('WHERE '.length)] : []), ...statusExtra]
    const statusWhere = statusAll.length ? `WHERE ${statusAll.join(' AND ')}` : ''
    const status = await this.runFacet(
      `SELECT e.status AS value, COUNT(DISTINCT w.slug) AS count FROM works w JOIN editions e ON e.work_slug = w.slug ${statusWhere} GROUP BY e.status ORDER BY e.status`,
      statusParams,
    )

    return { doctype, year, status, tc }
  }

  async list(query: ListQuery): Promise<ListResult> {
    const bits = whereFor(query)
    const countRow = await this.db
      .prepare(`SELECT COUNT(*) AS count FROM works w ${bits.where}`)
      .bind(...bits.params)
      .first<{ count: number }>()
    const rows = await this.db
      .prepare(
        `SELECT w.document_json AS document_json FROM works w ${bits.where}
         ORDER BY w.doctype COLLATE BINARY ASC, w.docnumber_num ASC, w.slug ASC
         LIMIT ? OFFSET ?`,
      )
      .bind(...bits.params, query.limit, query.offset)
      .all<{ document_json: string }>()
    const items = (rows.results ?? []).map(r => JSON.parse(r.document_json) as SeriesRecord)
    const facets = await this.computeFacets(query)
    return {
      total: Number(countRow?.count ?? 0),
      count: items.length,
      limit: query.limit,
      offset: query.offset,
      facets,
      items,
    }
  }

  async get(slug: string): Promise<Found | null> {
    const key = slug.trim().toLowerCase()
    const seriesRow = await this.db
      .prepare('SELECT document_json FROM works WHERE slug = ?')
      .bind(key)
      .first<{ document_json: string }>()
    if (seriesRow) {
      return { level: 'series', record: JSON.parse(seriesRow.document_json) as SeriesRecord }
    }
    const hit = await this.db
      .prepare(
        `SELECT work_slug FROM editions WHERE slug = ?
         UNION ALL SELECT work_slug FROM parts WHERE slug = ?
         UNION ALL SELECT work_slug FROM instances WHERE slug = ?
         LIMIT 1`,
      )
      .bind(key, key, key)
      .first<{ work_slug: string }>()
    if (!hit) return null
    const workRow = await this.db
      .prepare('SELECT document_json FROM works WHERE slug = ?')
      .bind(hit.work_slug)
      .first<{ document_json: string }>()
    if (!workRow) return null
    const series = JSON.parse(workRow.document_json) as SeriesRecord
    return findInSeries(series, key)
  }
}
