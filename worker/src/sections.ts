// Structural sections of a publication record. The relaton data has no
// clause-level section text, so "sections" means the record's children in
// the Series -> Edition -> Part -> Instance hierarchy:
//   series -> editions, edition -> parts + direct instances,
//   part -> instances, instance -> [].

import type {
  Found, PublicationRecord, SectionSummary, SeriesRecord,
} from './types.ts'

export function sectionsOf(record: PublicationRecord): PublicationRecord[] {
  switch (record.level) {
    case 'series':
      return record.editions
    case 'edition':
      return [...record.parts, ...record.instances]
    case 'part':
      return record.instances
    case 'instance':
      return []
  }
}

export function summarizeSection(record: PublicationRecord): SectionSummary {
  const summary: SectionSummary = {
    level: record.level,
    id: record.id,
    slug: record.slug,
    url: record.url,
    docid: record.docid,
    title: record.title,
    hasChildren: sectionsOf(record).length > 0,
  }
  if (record.urn) summary.urn = record.urn
  if (record.level === 'edition') {
    summary.year = record.year
    summary.status = record.status
    if (record.doi) summary.doi = record.doi
  } else if (record.level === 'part') {
    summary.status = record.status
    summary.partNumber = record.partNumber
    if (record.doi) summary.doi = record.doi
  } else if (record.level === 'instance') {
    summary.language = record.language
    if (record.doi) summary.doi = record.doi
  }
  return summary
}

export function summarizeSections(record: PublicationRecord): SectionSummary[] {
  return sectionsOf(record).map(summarizeSection)
}

export function findInSeries(series: SeriesRecord, slug: string): Found | null {
  if (series.slug === slug) return { level: 'series', record: series }
  for (const ed of series.editions) {
    if (ed.slug === slug) return { level: 'edition', record: ed }
    for (const p of ed.parts) {
      if (p.slug === slug) return { level: 'part', record: p }
      for (const i of p.instances) {
        if (i.slug === slug) return { level: 'instance', record: i }
      }
    }
    for (const i of ed.instances) {
      if (i.slug === slug) return { level: 'instance', record: i }
    }
  }
  return null
}
