// Types shared by the publications worker, the ingest script, and tests.
// Runtime code (src/index.ts and what it imports) stays dependency-free;
// relaton.ts is Node-only and revisits the relaton YAML shape.

export type Doctype =
  | 'recommendation'
  | 'basic-publication'
  | 'document'
  | 'guide'
  | 'expert-report'
  | 'seminar-report'
  | 'vocabulary'

export const ALL_DOCTYPES: readonly Doctype[] = [
  'recommendation',
  'basic-publication',
  'document',
  'guide',
  'expert-report',
  'seminar-report',
  'vocabulary',
]

export const EXCLUDED_DOCTYPES: Set<string> = new Set([
  'article', 'issue', 'section', 'volume', 'periodical',
])

export type Status = 'in-force' | 'superseded' | 'withdrawn' | 'draft' | 'unknown'

export const ALL_STATUSES: readonly Status[] = [
  'in-force', 'superseded', 'withdrawn', 'draft', 'unknown',
]

export type Lang =
  | 'eng' | 'fra' | 'ara' | 'srp' | 'ukr'
  | 'zho' | 'deu' | 'rus' | 'pol' | 'por' | 'spa' | 'fas' | 'ron'

export type DoiSource = 'upstream' | 'derived'

export interface Relation {
  type: string
  target: string
}

export interface InstanceRecord {
  level: 'instance'
  id: string
  slug: string
  url: string
  urn?: string
  docid: string
  language: Lang
  title: string
  titles: Partial<Record<Lang, string>>
  sourceUrl?: string
  publishedAt?: string
  doi?: string
  doiSource?: DoiSource
  /** Site path for the mirrored PDF, e.g. https://www.oimlsmart.org/publications/pdfs/... */
  pdf?: string
  /** Relative path under pdfs/, e.g. r60_2017/parts_eng/R060-1-e17.pdf */
  pdfPath?: string
  /** Object key used in the R2 PDF bucket, e.g. pdfs/r60_2017/parts_eng/R060-1-e17.pdf */
  pdfKey?: string
  size?: number
  yamlFile?: string
  isPartOf: string
  relations: Relation[]
}

export interface PartRecord {
  level: 'part'
  id: string
  slug: string
  url: string
  urn?: string
  docid: string
  partNumber: string
  title: string
  titles: Partial<Record<Lang, string>>
  scope?: string
  status: Status
  doi?: string
  doiSource?: DoiSource
  isPartOf: string
  relations: Relation[]
  instances: InstanceRecord[]
}

export interface EditionRecord {
  level: 'edition'
  id: string
  slug: string
  url: string
  urn?: string
  docid: string
  year: number
  status: Status
  title: string
  titles: Partial<Record<Lang, string>>
  scope?: string
  tc?: string
  doi?: string
  doiSource?: DoiSource
  publishedAt?: string
  highPriority?: boolean
  sustainabilityFramework?: string
  isPartOf: string
  relations: Relation[]
  parts: PartRecord[]
  instances: InstanceRecord[]
}

export interface SeriesRecord {
  level: 'series'
  id: string
  slug: string
  key: string
  url: string
  urn?: string
  docid: string
  doctype: Doctype
  docnumber: string
  title: string
  titles: Partial<Record<Lang, string>>
  scope?: string
  tc?: string
  highPriority?: boolean
  currentEdition?: string
  editions: EditionRecord[]
}

export type PublicationRecord =
  | SeriesRecord
  | EditionRecord
  | PartRecord
  | InstanceRecord

export type RecordLevel = PublicationRecord['level']

export interface DatasetStats {
  totalSeries: number
  totalEditions: number
  totalParts: number
  totalInstances: number
  totalPdfsWithFile: number
  byDoctype: Record<string, number>
  byStatus: Record<string, number>
  byLanguage: Record<string, number>
}

export interface Dataset {
  schema: string
  generated: string
  stats: DatasetStats
  series: SeriesRecord[]
}

export interface Facets {
  doctype: Record<string, number>
  year: Record<string, number>
  status: Record<string, number>
  tc: Record<string, number>
}

export interface ListQuery {
  q: string
  qTokens: string[]
  doctypes: Doctype[]
  year?: number
  status?: Status
  tc?: string
  limit: number
  offset: number
}

export interface ListResult {
  total: number
  count: number
  limit: number
  offset: number
  facets: Facets
  items: SeriesRecord[]
}

export interface Found {
  level: RecordLevel
  record: PublicationRecord
}

export interface PublicationStore {
  list(query: ListQuery): Promise<ListResult>
  get(slug: string): Promise<Found | null>
}

export interface SectionSummary {
  level: RecordLevel
  id: string
  slug: string
  url: string
  urn?: string
  docid: string
  title: string
  year?: number
  status?: Status
  partNumber?: string
  language?: Lang
  doi?: string
  hasChildren: boolean
}
