// Metadata serializers for content negotiation:
//   JSON-LD (schema.org), Turtle (dcterms/fabio/bibo/oiml), BibTeX, RIS.

import type { PublicationRecord } from './types.ts'
import { sectionsOf } from './sections.ts'

export type OutputFormat = 'json' | 'jsonld' | 'turtle' | 'bibtex' | 'ris'

export const FORMAT_CONTENT_TYPE: Record<OutputFormat, string> = {
  json: 'application/json; charset=utf-8',
  jsonld: 'application/ld+json; charset=utf-8',
  turtle: 'text/turtle; charset=utf-8',
  bibtex: 'application/x-bibtex; charset=utf-8',
  ris: 'application/x-research-info-systems; charset=utf-8',
}

const FORMAT_ALIASES: Record<string, OutputFormat> = {
  json: 'json',
  jsonld: 'jsonld',
  'json-ld': 'jsonld',
  'ld+json': 'jsonld',
  turtle: 'turtle',
  ttl: 'turtle',
  bibtex: 'bibtex',
  bib: 'bibtex',
  ris: 'ris',
}

const MEDIA_FORMAT: Record<string, OutputFormat> = {
  'application/json': 'json',
  'application/ld+json': 'jsonld',
  'application/turtle': 'turtle',
  'text/turtle': 'turtle',
  'application/x-bibtex': 'bibtex',
  'application/bibtex': 'bibtex',
  'text/bibtex': 'bibtex',
  'application/x-research-info-systems': 'ris',
  'application/ris': 'ris',
  'text/ris': 'ris',
}

export interface NegotiateOptions {
  allowed: readonly OutputFormat[]
  defaultFormat?: OutputFormat
}

export type NegotiateResult =
  | { ok: true; format: OutputFormat }
  | { ok: false; message: string }

function parseQ(raw: string | undefined): number {
  if (!raw) return 1
  const q = Number.parseFloat(raw)
  return Number.isFinite(q) ? q : 1
}

export function negotiateFormat(
  formatParam: string | null,
  acceptHeader: string | null,
  options: NegotiateOptions,
): NegotiateResult {
  const allowed = options.allowed
  const defaultFormat = options.defaultFormat ?? allowed[0] ?? 'json'

  if (formatParam !== null && formatParam !== '') {
    const key = formatParam.trim().toLowerCase()
    const format = FORMAT_ALIASES[key]
    if (!format || !allowed.includes(format)) {
      return {
        ok: false,
        message: `unsupported format: ${formatParam} (allowed: ${allowed.join(', ')})`,
      }
    }
    return { ok: true, format }
  }

  if (acceptHeader) {
    const entries = acceptHeader
      .split(',')
      .map((part, index) => {
        const bits = part.split(';').map(s => s.trim())
        const type = (bits[0] ?? '').toLowerCase()
        let q = 1
        for (const p of bits.slice(1)) {
          if (p.toLowerCase().startsWith('q=')) q = parseQ(p.slice(2))
        }
        return { type, q, index }
      })
      .filter(e => e.type)
      .sort((a, b) => b.q - a.q || a.index - b.index)

    for (const entry of entries) {
      if (entry.q <= 0) continue
      const mapped = MEDIA_FORMAT[entry.type]
      if (mapped) {
        if (allowed.includes(mapped)) return { ok: true, format: mapped }
        continue
      }
      if (entry.type === '*/*' || entry.type === 'application/*' || entry.type === 'text/*') {
        return { ok: true, format: defaultFormat }
      }
    }
  }

  return { ok: true, format: defaultFormat }
}

function withContext(base: Record<string, any>, includeContext: boolean): Record<string, any> {
  if (includeContext) return { '@context': 'https://schema.org', ...base }
  return base
}

function baseNode(record: PublicationRecord, includeContext: boolean): Record<string, any> {
  const node: Record<string, any> = withContext({
    '@type': ['Standard', 'CreativeWork'],
    publisher: { '@type': 'Organization', name: 'OIML' },
  }, includeContext)
  return node
}

function parentPubUrl(record: PublicationRecord): string | undefined {
  if (record.level === 'series') return undefined
  const marker = '/pub/'
  const idx = record.url.lastIndexOf(marker)
  const base = idx >= 0 ? record.url.slice(0, idx) : ''
  return base ? `${base}/pub/${record.isPartOf}/` : undefined
}

/** schema.org JSON-LD node for any level of the hierarchy. */
export function jsonLdNode(record: PublicationRecord, includeContext = true): Record<string, any> {
  const node = baseNode(record, includeContext)
  node['@id'] = record.urn ?? record.url
  node.identifier = record.docid
  node.name = record.title
  if (record.urn) node.urn = record.urn

  if (record.level === 'series') {
    if (record.scope) node.description = record.scope
    node.hasEdition = record.editions.map(e => e.url)
    const successors = record.editions.flatMap(e =>
      e.relations.filter(r => r.type === 'hasSuccessor').map(r => r.target))
    if (successors.length) node.hasSuccessor = successors
    return node
  }

  if (record.level === 'edition') {
    if (record.scope) node.description = record.scope
    if (record.publishedAt) node.datePublished = record.publishedAt
    const langs: string[] = []
    for (const i of [...record.instances, ...record.parts.flatMap(p => p.instances)]) {
      if (!langs.includes(i.language)) langs.push(i.language)
    }
    if (langs.length) node.inLanguage = langs
    if (record.doi) node.doi = record.doi
    if (record.doiSource) node.doiSource = record.doiSource
    const parent = parentPubUrl(record)
    if (parent) node.isPartOf = parent
    if (record.parts.length) node.hasPart = record.parts.map(p => p.url)
    if (record.instances.length) node.hasInstance = record.instances.map(i => i.url)
    return node
  }

  if (record.level === 'part') {
    if (record.scope) node.description = record.scope
    if (record.doi) node.doi = record.doi
    if (record.doiSource) node.doiSource = record.doiSource
    const parent = parentPubUrl(record)
    if (parent) node.isPartOf = parent
    if (record.instances.length) node.hasInstance = record.instances.map(i => i.url)
    return node
  }

  if (record.publishedAt) node.datePublished = record.publishedAt
  node.inLanguage = record.language
  if (record.pdf) {
    node.encoding = [{
      '@type': 'MediaObject',
      encodingFormat: 'application/pdf',
      contentUrl: record.pdf,
    }]
  }
  if (record.doi) node.doi = record.doi
  if (record.doiSource) node.doiSource = record.doiSource
  const parent = parentPubUrl(record)
  if (parent) node.isPartOf = parent
  return node
}

export function toJsonLdDocument(record: PublicationRecord): Record<string, any> {
  return jsonLdNode(record, true)
}

export function toJsonLdGraph(
  record: PublicationRecord,
  sections: PublicationRecord[] = sectionsOf(record),
): Record<string, any> {
  return {
    '@context': 'https://schema.org',
    '@graph': [
      jsonLdNode(record, false),
      ...sections.map(s => jsonLdNode(s, false)),
    ],
  }
}

function ttlEscapeString(value: string): string {
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t')
}

function ttlIri(value: string): string {
  return `<${String(value).replace(/[<>"{}|^`\\\s]/g, c => encodeURIComponent(c))}>`
}

function ttlLiteral(value: string): string {
  return `"${ttlEscapeString(value)}"`
}

function subjectOf(record: PublicationRecord): string {
  return record.urn ?? record.url
}

function recordYear(record: PublicationRecord): number | undefined {
  if (record.level === 'edition') return record.year || undefined
  if (record.level === 'instance') {
    if (record.publishedAt) {
      const y = new Date(record.publishedAt).getFullYear()
      if (!Number.isNaN(y)) return y
    }
  }
  if (record.level === 'series') {
    const ed = record.editions.find(e => e.slug === record.currentEdition) ?? record.editions[0]
    if (ed?.year) return ed.year
  }
  const m = record.docid.match(/:(\d{4})\b/)
  return m ? parseInt(m[1], 10) : undefined
}

function recordStatus(record: PublicationRecord): string | undefined {
  if (record.level === 'edition' || record.level === 'part') return record.status
  if (record.level === 'series') {
    const ed = record.editions.find(e => e.slug === record.currentEdition) ?? record.editions[0]
    return ed?.status
  }
  return undefined
}

/** Turtle graph for the record plus its direct sections. */
export function toTurtle(
  record: PublicationRecord,
  sections: PublicationRecord[] = sectionsOf(record),
): string {
  const lines: string[] = [
    '@prefix dcterms: <http://purl.org/dc/terms/> .',
    '@prefix fabio: <http://purl.org/spar/fabio/> .',
    '@prefix bibo: <http://purl.org/ontology/bibo/> .',
    '@prefix oiml: <https://www.oimlsmart.org/ns/oiml#> .',
    '',
  ]

  const emit = (rec: PublicationRecord, isTarget: boolean) => {
    const predicates: string[] = []
    predicates.push('a fabio:Standard, bibo:Document')
    predicates.push(`dcterms:identifier ${ttlLiteral(rec.docid)}`)

    const titleEntries = Object.entries(rec.titles ?? {}).filter(([, v]) => v)
    if (titleEntries.length === 0) {
      predicates.push(`dcterms:title ${ttlLiteral(rec.title)}`)
    } else {
      for (const [lang, value] of titleEntries) {
        predicates.push(`dcterms:title ${ttlLiteral(String(value))}@${lang}`)
      }
    }

    if (rec.level === 'series' && rec.scope) {
      predicates.push(`dcterms:description ${ttlLiteral(rec.scope)}`)
    }
    if (rec.level === 'edition' && rec.scope) {
      predicates.push(`dcterms:description ${ttlLiteral(rec.scope)}`)
    }
    if (rec.level === 'part' && rec.scope) {
      predicates.push(`dcterms:description ${ttlLiteral(rec.scope)}`)
    }

    const year = recordYear(rec)
    if (year) predicates.push(`dcterms:issued ${ttlLiteral(String(year))}`)
    if (rec.level === 'instance') {
      predicates.push(`dcterms:language ${ttlLiteral(rec.language)}`)
      if (rec.pdf) predicates.push(`oiml:pdf ${ttlIri(rec.pdf)}`)
      if (rec.pdfKey) predicates.push(`oiml:pdfKey ${ttlLiteral(rec.pdfKey)}`)
    }
    if (rec.level === 'part') {
      predicates.push(`oiml:partNumber ${ttlLiteral(rec.partNumber)}`)
    }
    const status = recordStatus(rec)
    if (status) predicates.push(`oiml:status ${ttlLiteral(status)}`)
    if (rec.doi) predicates.push(`bibo:doi ${ttlLiteral(rec.doi)}`)
    if (rec.urn) predicates.push(`oiml:urn ${ttlLiteral(rec.urn)}`)

    if (!isTarget && rec.isPartOf) {
      predicates.push(`dcterms:isPartOf ${ttlIri(subjectOf(record))}`)
    } else if (isTarget && rec.level !== 'series') {
      const parent = parentPubUrl(rec)
      if (parent) predicates.push(`dcterms:isPartOf ${ttlIri(parent)}`)
    }

    if (isTarget && sections.length > 0) {
      for (const section of sections) {
        predicates.push(`dcterms:hasPart ${ttlIri(subjectOf(section))}`)
      }
    }

    lines.push(`${ttlIri(subjectOf(rec))} ${predicates.join(' ;\n  ')} .`)
    lines.push('')
  }

  emit(record, true)
  for (const section of sections) emit(section, false)

  return lines.join('\n')
}

function bibtexEscape(value: string): string {
  let out = ''
  for (const ch of String(value)) {
    switch (ch) {
      case '\\': out += '\\textbackslash{}'; break
      case '{': out += '\\{'; break
      case '}': out += '\\}'; break
      case '&': out += '\\&'; break
      case '%': out += '\\%'; break
      case '$': out += '\\$'; break
      case '#': out += '\\#'; break
      case '_': out += '\\_'; break
      case '~': out += '\\textasciitilde{}'; break
      case '^': out += '\\textasciicircum{}'; break
      default: out += ch
    }
  }
  return out
}

function citationKey(record: PublicationRecord): string {
  return `oiml-${record.slug.replace(/[^A-Za-z0-9]+/g, '-')}`
}

export function toBibTeX(records: PublicationRecord[]): string {
  const entries = records.map(record => {
    const fields: string[] = []
    fields.push('  author = {{OIML}}')
    fields.push(`  title = {${bibtexEscape(record.title)}}`)
    fields.push('  institution = {International Organization of Legal Metrology}')
    fields.push(`  number = {${bibtexEscape(record.docid)}}`)
    const year = recordYear(record)
    if (year) fields.push(`  year = {${year}}`)
    if (record.doi) fields.push(`  doi = {${record.doi}}`)
    if (record.url) fields.push(`  url = {${record.url}}`)
    const noteBits: string[] = []
    const status = recordStatus(record)
    if (status) noteBits.push(`Status: ${status}`)
    if (record.urn) noteBits.push(`URN: ${record.urn}`)
    if (noteBits.length) fields.push(`  note = {${bibtexEscape(noteBits.join('; '))}}`)
    return `@techreport{${citationKey(record)},\n${fields.join(',\n')}\n}`
  })
  return `${entries.join('\n\n')}\n`
}

function risClean(value: string): string {
  return String(value).replace(/[\r\n]+/g, ' ').trim()
}

export function toRis(records: PublicationRecord[]): string {
  const blocks = records.map(record => {
    const lines: string[] = []
    lines.push('TY  - STD')
    lines.push(`ID  - ${record.slug}`)
    lines.push(`TI  - ${risClean(record.title)}`)
    lines.push('A1  - International Organization of Legal Metrology')
    const year = recordYear(record)
    if (year) lines.push(`PY  - ${year}`)
    if ((record.level === 'edition' || record.level === 'instance') && record.publishedAt) {
      lines.push(`DA  - ${record.publishedAt}`)
    }
    lines.push(`SN  - ${risClean(record.docid)}`)
    if (record.doi) lines.push(`DO  - ${record.doi}`)
    if (record.url) lines.push(`UR  - ${record.url}`)
    if (record.urn) lines.push(`M1  - ${record.urn}`)
    if (record.level === 'instance') lines.push(`LA  - ${record.language}`)
    if (record.level === 'series' || record.level === 'edition' || record.level === 'part') {
      if (record.scope) lines.push(`AB  - ${risClean(record.scope)}`)
    }
    const status = recordStatus(record)
    if (status) lines.push(`N1  - Status: ${status}`)
    lines.push('ER  - ')
    return lines.join('\r\n')
  })
  return blocks.length ? `${blocks.join('\r\n\r\n')}\r\n` : ''
}
