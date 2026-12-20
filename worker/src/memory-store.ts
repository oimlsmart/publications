// In-memory publication store: used by tests and by any non-D1 embedding.

import type {
  Dataset, Found, ListQuery, ListResult, PublicationStore, SeriesRecord,
} from './types.ts'
import {
  computeFacets, foldedSearchText, matchesSeries, sortSeries,
} from './query.ts'
import { findInSeries } from './sections.ts'

export class MemoryStore implements PublicationStore {
  private readonly series: SeriesRecord[]
  private readonly bySlug = new Map<string, Found>()
  private readonly foldedBySlug = new Map<string, string>()

  constructor(source: Dataset | SeriesRecord[]) {
    this.series = Array.isArray(source) ? source : source.series
    for (const s of this.series) {
      const key = s.slug.toLowerCase()
      if (!this.bySlug.has(key)) this.bySlug.set(key, { level: 'series', record: s })
      this.foldedBySlug.set(s.slug, foldedSearchText(s))
    }
    for (const s of this.series) {
      for (const ed of s.editions) {
        this.addChild(ed)
        for (const p of ed.parts) {
          this.addChild(p)
          for (const i of p.instances) this.addChild(i)
        }
        for (const i of ed.instances) this.addChild(i)
      }
    }
  }

  private addChild(record: Found['record']): void {
    const key = record.slug.toLowerCase()
    if (!this.bySlug.has(key)) this.bySlug.set(key, { level: record.level, record })
  }

  private foldedFor = (s: SeriesRecord): string => this.foldedBySlug.get(s.slug) ?? ''

  async list(query: ListQuery): Promise<ListResult> {
    const facets = computeFacets(this.series, query, this.foldedFor)
    const matched = sortSeries(
      this.series.filter(s => matchesSeries(s, query, undefined, this.foldedFor)),
    )
    const items = matched.slice(query.offset, query.offset + query.limit)
    return {
      total: matched.length,
      count: items.length,
      limit: query.limit,
      offset: query.offset,
      facets,
      items,
    }
  }

  async get(slug: string): Promise<Found | null> {
    const key = slug.trim().toLowerCase()
    const direct = this.bySlug.get(key)
    if (direct) return direct
    for (const s of this.series) {
      const hit = findInSeries(s, slug)
      if (hit) return hit
    }
    return null
  }
}
