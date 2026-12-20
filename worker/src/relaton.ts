// Relaton YAML -> typed publications hierarchy.
//
// Node-only module: imported by scripts/ingest.mjs and the tests. The worker
// runtime consumes the already-ingested JSON/SQL, so this file is never in
// the deployed bundle. Identifier derivation reuses the site's single source
// of truth (site/src/data/identifiers.ts) instead of duplicating the URN/DOI
// patterns. The hierarchy mirrors site/src/data/publications.ts so slugs match
// the static site's /pub/<slug>/ pages.

import {
  deriveDoi,
  deriveUrn,
  languageFromId,
  DOCTYPE_FROM_LETTER,
} from '../../site/src/data/identifiers.ts'
import type {
  Dataset, DatasetStats, Doctype, DoiSource, EditionRecord, InstanceRecord,
  Lang, PartRecord, Relation, SeriesRecord, Status,
} from './types.ts'
import { ALL_DOCTYPES, EXCLUDED_DOCTYPES } from './types.ts'
import { DATASET_SCHEMA_ID, normalizeBaseUrl, pdfUrl, pubUrl, r2PdfKey } from './config.ts'

export function slugify(id: string): string {
  return id.toLowerCase().replace(/[+]/g, '-').replace(/[^a-z0-9-]/g, '-')
}

export function doctypeOf(yaml: any): Doctype | 'excluded' | 'unknown' {
  const raw = yaml?.ext?.doctype
  let s: string | undefined
  if (typeof raw === 'string') s = raw
  else if (raw && typeof raw === 'object') s = raw.content
  if (!s) return 'unknown'
  if (EXCLUDED_DOCTYPES.has(s)) return 'excluded'
  if (ALL_DOCTYPES.includes(s as Doctype)) return s as Doctype
  // relaton models translation as a doctype; OIML's taxonomy maps it back
  // through the id's leading letter (R4-1972-ara -> r -> recommendation).
  if (s === 'translation') {
    const letter = String(yaml?.id ?? '').charAt(0).toLowerCase()
    return DOCTYPE_FROM_LETTER[letter] ?? 'unknown'
  }
  return 'unknown'
}

export function statusOf(yaml: any): Status {
  const stage = yaml?.status?.stage?.content
  if (!stage) {
    if (yaml?.status?.stage?._deleted) return 'withdrawn'
    return 'unknown'
  }
  if (stage.includes('in-force') || stage.includes('published')) return 'in-force'
  if (stage.includes('supersed') || stage.includes('replaced')) return 'superseded'
  if (stage.includes('withdrawn') || stage.includes('cancelled')) return 'withdrawn'
  if (stage.includes('draft') || stage.includes('proposal')) return 'draft'
  return 'unknown'
}

export function titlesOf(yaml: any): Partial<Record<Lang, string>> {
  const out: Partial<Record<Lang, string>> = {}
  for (const t of yaml?.title ?? []) {
    if (!t?.content) continue
    const lang = t.language
    if (lang) (out as any)[lang] = String(t.content)
  }
  return out
}

export function tcOf(yaml: any): string | undefined {
  const contributors = Array.isArray(yaml?.contributor) ? yaml.contributor : []
  const isAuthor = (c: any) => Array.isArray(c?.role)
    ? c.role.some((r: any) => (typeof r === 'string' ? r : r?.type) === 'author')
    : c?.role === 'author'
  const c = contributors.find(isAuthor)
    ?? contributors.find((x: any) => x?.organization?.subdivision?.length)
  if (!c) return undefined
  const org = c.organization
  const subs = Array.isArray(org?.subdivision) ? org.subdivision : []
  const tc: string[] = []
  const sc: string[] = []
  for (const sub of subs) {
    const subType = sub?.type
    for (const id of sub?.identifier ?? []) {
      const type = id?.type ?? subType
      if (type === 'technical-committee' && id?.content) tc.push(String(id.content))
      if (type === 'subcommittee' && id?.content) sc.push(String(id.content))
    }
  }
  const combined = [...tc, ...sc].filter(Boolean)
  if (combined.length > 0) return combined.join('/')
  const subName = subs[0]?.name?.[0]?.content
  if (subName) return String(subName)
  return undefined
}

const RELATION_TYPES = new Set([
  'hasPart', 'partOf',
  'hasInstance', 'instanceOf',
  'updates', 'updatedBy', 'isUpdatedBy',
  'revises', 'revisedBy', 'isRevisedBy',
  'amends', 'amendedBy', 'isAmendedBy',
  'successorOf', 'hasSuccessor',
  'predecessorOf', 'hasPredecessor',
  'adoptedFrom', 'adoptedBy',
  'manifestationOf', 'hasManifestation',
  'translationOf', 'hasTranslation', 'translatedFrom',
  'related',
])

export function relationsOf(yaml: any): Relation[] {
  const out: Relation[] = []
  const seen = new Set<string>()
  const push = (type: string, target: string) => {
    target = target.trim()
    if (!target) return
    const key = `${type}|${target}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({ type, target })
  }
  for (const r of yaml?.relation ?? []) {
    const t = r?.type
    if (!t) continue
    const target = r?.bibitem?.docidentifier?.[0]?.content
      ?? r?.bibitem?.docid?.[0]?.id
      ?? r?.bibitem?.id
    if (!target) continue
    push(RELATION_TYPES.has(t) ? t : 'other', String(target))
  }
  const succ = yaml?.status?.relation?.bibitem?.docidentifier?.[0]?.content
  const succType = yaml?.status?.relation?.subtype
  if (succ && succType === 'supersedes') push('hasSuccessor', String(succ))
  return out
}

export function partNumberFromDocid(docid: string): string | undefined {
  const m = docid.match(/\b([A-Z])\s*(\d+)-(\d+):/)
  return m ? m[3] : undefined
}

export function yearFromDocid(docid: string): number | undefined {
  const m = docid.match(/:(\d{4})\b/)
  return m ? parseInt(m[1], 10) : undefined
}

interface PdfHit { path: string; size: number }
export type PdfIndex = Map<string, PdfHit>

export function buildPdfIndex(entries: Array<{ path: string; size: number }>): PdfIndex {
  const index: PdfIndex = new Map()
  for (const e of entries) {
    const rel = e.path.replace(/\\/g, '/')
    const base = rel.split('/').pop()
    if (!base || !base.endsWith('.pdf')) continue
    index.set(base.toLowerCase(), { path: rel, size: e.size })
  }
  return index
}

interface RawRec {
  id: string
  slug: string
  docid: string
  doctype: Doctype
  docnumber: string
  partNumber?: string
  year?: number
  title: Partial<Record<Lang, string>>
  scope?: string
  status: Status
  tc?: string
  sustainabilityFramework?: string
  highPriority: boolean
  upstreamDoi?: string
  publishedAt?: string
  relations: Relation[]
  yamlFile?: string
  language?: Lang
  sourceUrl?: string
  pdfPath?: string
  pdfR2Key?: string
  fileSize?: number
}

export interface YamlEntry { file?: string; yaml: any }
export interface BuildOptions {
  pdfIndex?: PdfIndex
  baseUrl?: string
  generatedAt?: string
}

export function parseRecord(yaml: any, yamlFile?: string, pdfIndex?: PdfIndex): RawRec | null {
  if (!yaml?.id) return null
  const dt = doctypeOf(yaml)
  if (dt === 'excluded' || dt === 'unknown') return null

  const id: string = String(yaml.id)
  const docid: string = yaml.docidentifier?.find((d: any) => d?.primary)?.content
    ?? yaml.docidentifier?.[0]?.content
    ?? id
  const docnumber = String(yaml.docnumber ?? '')

  const published = yaml.date?.find((d: any) => d?.type === 'published')?.from
  let year: number | undefined
  if (published) {
    const y = new Date(published).getFullYear()
    if (!Number.isNaN(y)) year = y
  }
  if (year === undefined) year = yearFromDocid(docid)

  const lang = languageFromId(id)
  const rec: RawRec = {
    id,
    slug: slugify(id),
    docid: String(docid),
    doctype: dt,
    docnumber,
    partNumber: partNumberFromDocid(String(docid)),
    year,
    title: titlesOf(yaml),
    scope: yaml?.ext?.scope,
    status: statusOf(yaml),
    tc: tcOf(yaml),
    sustainabilityFramework: yaml?.ext?.sustainability_framework,
    highPriority: yaml?.ext?.high_priority === true,
    upstreamDoi: yaml?.ext?.doi,
    publishedAt: published,
    relations: relationsOf(yaml),
    yamlFile,
  }

  if (lang) {
    rec.language = lang
    const sourceUrl: string | undefined = yaml.source?.find((s: any) => s?.type === 'website')?.content
    if (sourceUrl) {
      rec.sourceUrl = String(sourceUrl)
      if (pdfIndex && sourceUrl.includes('.pdf') && !sourceUrl.endsWith('/None')) {
        const basename = sourceUrl.split('/').pop()!
        const hit = pdfIndex.get(basename.toLowerCase())
        if (hit) {
          rec.pdfPath = hit.path
          rec.pdfR2Key = r2PdfKey(hit.path)
          rec.fileSize = hit.size
        }
      }
    }
  }
  return rec
}

function pubIdentity(docid: string): { letter: string; number: number; part?: string; year?: number } | undefined {
  const m = docid.match(/\b([A-Z])\s*0*(\d+)(?:-(\d+))?(?::(\d{4}))?\b/)
  if (!m) return undefined
  return {
    letter: m[1],
    number: parseInt(m[2], 10),
    part: m[3],
    year: m[4] ? parseInt(m[4], 10) : undefined,
  }
}

function pubKey(docid: string): string | undefined {
  const id = pubIdentity(docid)
  return id ? `${id.letter} ${id.number}` : undefined
}

function samePublication(
  a: { letter: string; number: number; part?: string; year?: number },
  b: { letter: string; number: number; part?: string; year?: number },
): boolean {
  if (a.letter !== b.letter || a.number !== b.number) return false
  if ((a.part ?? '') !== (b.part ?? '')) return false
  if (a.year !== undefined && b.year !== undefined && a.year !== b.year) return false
  return true
}

function isTranslationOfWork(
  inst: RawRec,
  workId: { letter: string; number: number; part?: string; year?: number },
): boolean {
  for (const rel of inst.relations) {
    if (rel.type !== 'translatedFrom') continue
    const t = pubIdentity(rel.target)
    if (t && samePublication(t, workId)) return true
  }
  const self = pubIdentity(inst.docid)
  return !!self && samePublication(self, workId)
}

function mergeTitles(editions: EditionRecord[]): Partial<Record<Lang, string>> {
  const sorted = [...editions].sort((a, b) => b.year - a.year)
  const out: Partial<Record<Lang, string>> = {}
  for (const ed of sorted) {
    for (const [lang, val] of Object.entries(ed.titles)) {
      if (!(lang in out) && val) (out as any)[lang] = val
    }
    for (const part of ed.parts) {
      for (const [lang, val] of Object.entries(part.titles)) {
        if (!(lang in out) && val) (out as any)[lang] = val
      }
    }
  }
  return out
}

function displayTitle(titles: Partial<Record<Lang, string>>, fallback: string): string {
  return titles.eng ?? titles.fra ?? fallback
}

function makeInstance(
  r: RawRec,
  parentSlug: string,
  parentTitles: Partial<Record<Lang, string>>,
  baseUrl: string,
): InstanceRecord {
  const identInput = {
    doctype: r.doctype,
    docnumber: r.docnumber,
    year: r.year,
    partNumber: r.partNumber,
    language: r.language,
  }
  const derivedDoi = r.upstreamDoi ? undefined : deriveDoi(identInput)
  const doi = r.upstreamDoi ?? derivedDoi
  const doiSource: DoiSource | undefined = r.upstreamDoi ? 'upstream' : derivedDoi ? 'derived' : undefined
  const titles = Object.keys(parentTitles).length ? { ...parentTitles } : { ...r.title }
  const own = r.language ? r.title[r.language] : undefined
  const title = (r.language && parentTitles[r.language])
    ?? parentTitles.eng ?? parentTitles.fra
    ?? own ?? r.title.eng ?? r.title.fra ?? r.docid
  const rec: InstanceRecord = {
    level: 'instance',
    id: r.slug,
    slug: r.slug,
    url: pubUrl(r.slug, baseUrl),
    urn: deriveUrn(identInput),
    docid: r.docid,
    language: r.language!,
    title,
    titles,
    publishedAt: r.publishedAt,
    doi,
    doiSource,
    isPartOf: parentSlug,
    relations: r.relations,
  }
  if (r.sourceUrl) rec.sourceUrl = r.sourceUrl
  if (r.pdfPath) {
    rec.pdf = pdfUrl(r.pdfPath, baseUrl)
    rec.pdfPath = r.pdfPath
  }
  if (r.pdfR2Key) rec.pdfKey = r.pdfR2Key
  if (r.fileSize !== undefined) rec.size = r.fileSize
  if (r.yamlFile) rec.yamlFile = r.yamlFile
  return rec
}

function findInstancesRaw(
  work: RawRec,
  byDocid: Map<string, RawRec>,
  instanceRaws: RawRec[],
  instanceById: Map<string, RawRec>,
  translationsByKey: Map<string, RawRec[]>,
): RawRec[] {
  const out: RawRec[] = []
  const seen = new Set<string>()

  for (const rel of work.relations) {
    if (rel.type !== 'hasInstance') continue
    const target = byDocid.get(rel.target)
    if (!target) continue
    const inst = instanceById.get(target.id)
    if (inst && !seen.has(inst.id)) {
      seen.add(inst.id)
      out.push(inst)
    }
  }

  if (out.length === 0) {
    for (const inst of instanceRaws) {
      for (const rel of inst.relations) {
        if (rel.type !== 'instanceOf') continue
        if (rel.target === work.docid) {
          if (!seen.has(inst.id)) {
            seen.add(inst.id)
            out.push(inst)
          }
          break
        }
      }
    }
  }

  const workId = pubIdentity(work.docid)
  const workKey = pubKey(work.docid)
  if (workId && workKey && translationsByKey.has(workKey)) {
    for (const inst of translationsByKey.get(workKey)!) {
      if (seen.has(inst.id)) continue
      if (!isTranslationOfWork(inst, workId)) continue
      seen.add(inst.id)
      out.push(inst)
    }
  }

  return out
}

export function buildDatasetFromEntries(
  entries: YamlEntry[],
  options: BuildOptions = {},
): Dataset {
  const baseUrl = normalizeBaseUrl(options.baseUrl)
  const pdfIndex = options.pdfIndex

  const raws: RawRec[] = []
  for (const e of entries) {
    const r = parseRecord(e.yaml, e.file, pdfIndex)
    if (r) raws.push(r)
  }

  const byDocid = new Map<string, RawRec>()
  for (const r of raws) byDocid.set(r.docid, r)

  const instanceRaws = raws.filter(r => r.language !== undefined)
  const works = raws.filter(r => r.language === undefined)
  const instanceById = new Map<string, RawRec>()
  for (const r of instanceRaws) instanceById.set(r.id, r)

  const translationsByKey = new Map<string, RawRec[]>()
  for (const inst of instanceRaws) {
    for (const rel of inst.relations) {
      if (rel.type !== 'translatedFrom') continue
      const key = pubKey(rel.target)
      if (!key) continue
      let arr = translationsByKey.get(key)
      if (!arr) translationsByKey.set(key, arr = [])
      arr.push(inst)
    }
  }

  const partWorks = works.filter(w => w.partNumber !== undefined)
  const editionWorks = works.filter(w => w.partNumber === undefined)
  const partWorkById = new Map<string, RawRec>()
  for (const w of partWorks) partWorkById.set(w.id, w)

  const editionsByWorkId = new Map<string, EditionRecord>()
  for (const w of editionWorks) {
    const seriesSlug = `${w.doctype[0]}${w.docnumber}`.toLowerCase()

    const editionParts: PartRecord[] = []
    for (const rel of w.relations) {
      if (rel.type !== 'hasPart') continue
      const target = byDocid.get(rel.target)
      if (!target) continue
      const partWork = partWorkById.get(target.id)
      if (!partWork) continue
      if (editionParts.some(p => p.slug === partWork.slug)) continue

      const partIdentInput = {
        doctype: partWork.doctype,
        docnumber: partWork.docnumber,
        year: partWork.year,
        partNumber: partWork.partNumber,
      }
      const partDerivedDoi = partWork.upstreamDoi ? undefined : deriveDoi(partIdentInput)
      const partDoi = partWork.upstreamDoi ?? partDerivedDoi
      const partDoiSource: DoiSource | undefined = partWork.upstreamDoi
        ? 'upstream' : partDerivedDoi ? 'derived' : undefined
      const partTitle = displayTitle(partWork.title, partWork.docid)

      const partInstRaws = findInstancesRaw(
        partWork, byDocid, instanceRaws, instanceById, translationsByKey,
      )
      const partInstances = partInstRaws
        .map(r => makeInstance(r, partWork.slug, partWork.title, baseUrl))
        .sort((a, b) => a.language.localeCompare(b.language))

      editionParts.push({
        level: 'part',
        id: partWork.slug,
        slug: partWork.slug,
        url: pubUrl(partWork.slug, baseUrl),
        urn: deriveUrn(partIdentInput),
        docid: partWork.docid,
        partNumber: partWork.partNumber!,
        title: partTitle,
        titles: partWork.title,
        scope: partWork.scope,
        status: partWork.status,
        doi: partDoi,
        doiSource: partDoiSource,
        isPartOf: w.slug,
        relations: partWork.relations,
        instances: partInstances,
      })
    }
    editionParts.sort((a, b) => a.partNumber.localeCompare(b.partNumber, undefined, { numeric: true }))

    const directRaws = findInstancesRaw(
      w, byDocid, instanceRaws, instanceById, translationsByKey,
    )
    const directInstances = directRaws
      .map(r => makeInstance(r, w.slug, w.title, baseUrl))
      .sort((a, b) => a.language.localeCompare(b.language))

    const edIdentInput = {
      doctype: w.doctype,
      docnumber: w.docnumber,
      year: w.year,
    }
    const edDerivedDoi = w.upstreamDoi ? undefined : deriveDoi(edIdentInput)
    const edDoi = w.upstreamDoi ?? edDerivedDoi
    const edDoiSource: DoiSource | undefined = w.upstreamDoi
      ? 'upstream' : edDerivedDoi ? 'derived' : undefined
    const edTitles = w.title
    const edition: EditionRecord = {
      level: 'edition',
      id: w.slug,
      slug: w.slug,
      url: pubUrl(w.slug, baseUrl),
      urn: deriveUrn(edIdentInput),
      docid: w.docid,
      year: w.year ?? 0,
      status: w.status,
      title: displayTitle(edTitles, w.docid),
      titles: edTitles,
      scope: w.scope,
      tc: w.tc,
      doi: edDoi,
      doiSource: edDoiSource,
      publishedAt: w.publishedAt,
      highPriority: w.highPriority,
      sustainabilityFramework: w.sustainabilityFramework,
      isPartOf: seriesSlug,
      relations: w.relations,
      parts: editionParts,
      instances: directInstances,
    }
    editionsByWorkId.set(w.id, edition)
  }

  const seriesMap = new Map<string, SeriesRecord>()
  for (const w of editionWorks) {
    const edition = editionsByWorkId.get(w.id)!
    const realKey = `${w.doctype}-${w.docnumber}`
    let series = seriesMap.get(realKey)
    if (!series) {
      series = {
        level: 'series',
        id: `${w.doctype[0]}${w.docnumber}`.toLowerCase(),
        slug: `${w.doctype[0]}${w.docnumber}`.toLowerCase(),
        key: realKey,
        url: pubUrl(`${w.doctype[0]}${w.docnumber}`.toLowerCase(), baseUrl),
        urn: deriveUrn({ doctype: w.doctype, docnumber: w.docnumber }),
        docid: `${w.doctype[0].toUpperCase()} ${w.docnumber}`,
        doctype: w.doctype,
        docnumber: w.docnumber,
        title: '',
        titles: {},
        editions: [],
      }
      seriesMap.set(realKey, series)
    }
    series.editions.push(edition)
  }

  const allSeries = [...seriesMap.values()]
  for (const s of allSeries) {
    s.editions.sort((a, b) => b.year - a.year || a.slug.localeCompare(b.slug))
    const current = s.editions.find(e => e.status === 'in-force') ?? s.editions[0]
    s.currentEdition = current?.slug
    s.titles = mergeTitles(s.editions)
    s.title = displayTitle(s.titles, s.docid)
    s.scope = current?.scope
    s.tc = current?.tc
    s.highPriority = s.editions.some(e => e.highPriority)
  }

  allSeries.sort((a, b) => {
    if (a.doctype !== b.doctype) return a.doctype.localeCompare(b.doctype)
    const diff = parseInt(a.docnumber, 10) - parseInt(b.docnumber, 10)
    if (!Number.isNaN(diff) && diff !== 0) return diff
    return a.slug.localeCompare(b.slug)
  })

  const stats = computeStats(allSeries)
  return {
    schema: DATASET_SCHEMA_ID,
    generated: options.generatedAt ?? new Date().toISOString(),
    stats,
    series: allSeries,
  }
}

function computeStats(series: SeriesRecord[]): DatasetStats {
  const byDoctype: Record<string, number> = {}
  for (const dt of ALL_DOCTYPES) byDoctype[dt] = 0
  const byStatus: Record<string, number> = {
    'in-force': 0, 'superseded': 0, 'withdrawn': 0, 'draft': 0, 'unknown': 0,
  }
  const byLanguage: Record<string, number> = {}
  let totalEditions = 0
  let totalParts = 0
  let totalInstances = 0
  let totalPdfsWithFile = 0

  for (const s of series) {
    byDoctype[s.doctype] = (byDoctype[s.doctype] ?? 0) + 1
    for (const ed of s.editions) {
      totalEditions++
      byStatus[ed.status] = (byStatus[ed.status] ?? 0) + 1
      for (const i of ed.instances) {
        totalInstances++
        if (i.language) byLanguage[i.language] = (byLanguage[i.language] ?? 0) + 1
        if (i.pdfPath) totalPdfsWithFile++
      }
      for (const p of ed.parts) {
        totalParts++
        for (const i of p.instances) {
          totalInstances++
          if (i.language) byLanguage[i.language] = (byLanguage[i.language] ?? 0) + 1
          if (i.pdfPath) totalPdfsWithFile++
        }
      }
    }
  }

  return {
    totalSeries: series.length,
    totalEditions,
    totalParts,
    totalInstances,
    totalPdfsWithFile,
    byDoctype,
    byStatus,
    byLanguage,
  }
}
