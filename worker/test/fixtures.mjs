// Shared test fixtures: a small multi-series relaton corpus, a MemoryStore,
// and a real SQLite-backed D1 adapter (node:sqlite) for schema/ingest tests.

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import {
  buildDatasetFromEntries, buildPdfIndex,
} from '../src/relaton.ts'
import { MemoryStore } from '../src/memory-store.ts'
import { buildSql } from '../scripts/ingest.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))

const PUBLISHER = {
  role: [{ type: 'publisher' }],
  organization: {
    name: [{ content: 'International Organization of Legal Metrology' }],
    abbreviation: { content: 'OIML' },
  },
}

function authorContributor(tc, sc) {
  const subdivisions = []
  if (tc) {
    subdivisions.push({
      name: [{ content: `Technical Committee ${tc.replace(/^TC/, '')}` }],
      identifier: [{ content: tc }],
      type: 'technical-committee',
    })
  }
  if (sc) {
    subdivisions.push({
      name: [{ content: `Subcommittee ${sc.replace(/^SC/, '')}` }],
      identifier: [{ content: sc }],
      type: 'subcommittee',
    })
  }
  return {
    role: [{ type: 'author', description: [{ content: 'committee' }] }],
    organization: {
      name: [{ content: 'International Organization of Legal Metrology' }],
      subdivision: subdivisions,
      abbreviation: { content: 'OIML' },
    },
  }
}

function rel(type, target) {
  return { type, bibitem: { docidentifier: [{ content: target, type: 'OIML' }] } }
}

function work({ id, docid, doctype, docnumber, year, status, titles, scope, tc, sc, relations = [], doi, highPriority, sustainability }) {
  return {
    id,
    docnumber: String(docnumber),
    title: Object.entries(titles).map(([language, content]) => ({ language, content, type: 'main' })),
    docidentifier: [{ content: docid, type: 'OIML', primary: true }],
    date: [{ type: 'published', from: `${year}-01-01` }],
    contributor: [PUBLISHER, authorContributor(tc, sc)],
    language: Object.keys(titles),
    status: { stage: { content: status } },
    relation: relations,
    ext: {
      doctype: { content: doctype },
      flavor: 'oiml',
      ...(scope ? { scope } : {}),
      ...(doi ? { doi } : {}),
      ...(highPriority ? { high_priority: true } : {}),
      ...(sustainability ? { sustainability_framework: sustainability } : {}),
    },
  }
}

function instance({ id, docid, language, title, sourceUrl, year, status, doctype, docnumber, relations = [], doi }) {
  return {
    id,
    docnumber: String(docnumber),
    title: [{ language, content: title, type: 'main' }],
    ...(sourceUrl ? { source: [{ type: 'website', content: sourceUrl }] } : {}),
    docidentifier: [{ content: docid, type: 'OIML', primary: true }],
    date: [{ type: 'published', from: `${year}-01-01` }],
    language: [language],
    status: { stage: { content: status } },
    relation: relations,
    ext: {
      doctype: { content: doctype },
      flavor: 'oiml',
      ...(doi ? { doi } : {}),
    },
  }
}

export function makeFixtureEntries() {
  return [
    // R 60 — three editions: 2000 direct instances + Persian translation,
    // 2017 multi-part (superseded), 2021 multi-part (in force).
    { file: 'r60_2000.yaml', yaml: work({
      id: 'R60-2000', docid: 'OIML R 60:2000', doctype: 'recommendation', docnumber: 60,
      year: 2000, status: 'superseded', tc: 'TC9',
      titles: { eng: 'Load cells (2000 edition)', fra: 'Cellules de pesée (édition 2000)' },
      scope: 'Load cells, 2000 edition.',
    }) },
    { file: 'r60_2017.yaml', yaml: work({
      id: 'R60-2017', docid: 'OIML R 60:2017', doctype: 'recommendation', docnumber: 60,
      year: 2017, status: 'superseded', tc: 'TC9',
      titles: { eng: 'Old load cell regulation', fra: 'Ancienne réglementation des cellules de pesée' },
      scope: 'Load cells, 2017 edition.',
      relations: [rel('hasPart', 'OIML R 60-1:2017')],
    }) },
    { file: 'r60-1-2017.yaml', yaml: work({
      id: 'R60-1-2017', docid: 'OIML R 60-1:2017', doctype: 'recommendation', docnumber: 60,
      year: 2017, status: 'superseded', tc: 'TC9',
      titles: { eng: 'Part 1: Metrological and technical requirements' },
      scope: 'Load cell tests (2017).',
      relations: [rel('partOf', 'OIML R 60:2017')],
    }) },
    { file: 'r60-1-2017_eng.yaml', yaml: instance({
      id: 'R60-1-2017-eng', docid: 'OIML R 60-1:2017 (E)', language: 'eng',
      title: 'Metrological and technical requirements', year: 2017, status: 'superseded',
      doctype: 'recommendation', docnumber: 60,
      sourceUrl: 'https://example.org/files/r060-1-e17.pdf',
      relations: [rel('instanceOf', 'OIML R 60-1:2017')],
    }) },
    { file: 'r60-1-2017_fra.yaml', yaml: instance({
      id: 'R60-1-2017-fra', docid: 'OIML R 60-1:2017 (F)', language: 'fra',
      title: 'Exigences métrologiques et techniques', year: 2017, status: 'superseded',
      doctype: 'recommendation', docnumber: 60,
      relations: [rel('instanceOf', 'OIML R 60-1:2017')],
    }) },
    { file: 'r60_2021.yaml', yaml: work({
      id: 'R60-2021', docid: 'OIML R 60:2021', doctype: 'recommendation', docnumber: 60,
      year: 2021, status: 'in-force', tc: 'TC9',
      titles: { eng: 'Metrological regulation for load cells', fra: 'Réglementation métrologique des cellules de pesée' },
      scope: 'This Recommendation prescribes the principal metrological static requirements and static evaluation procedures for load cells.',
      relations: [rel('hasPart', 'OIML R 60-1:2021')],
      doi: '10.63493/r060.2021.en', highPriority: true, sustainability: 'People, Planet',
    }) },
    { file: 'r60-1-2021.yaml', yaml: work({
      id: 'R60-1-2021', docid: 'OIML R 60-1:2021', doctype: 'recommendation', docnumber: 60,
      year: 2021, status: 'in-force', tc: 'TC9',
      titles: { eng: 'Part 1: Metrological and technical requirements' },
      scope: 'Load cell tests (2021).',
      relations: [rel('partOf', 'OIML R 60:2021')],
    }) },
    { file: 'r60-1-2021_eng.yaml', yaml: instance({
      id: 'R60-1-2021-eng', docid: 'OIML R 60-1:2021 (E)', language: 'eng',
      title: 'Metrological and technical requirements', year: 2021, status: 'in-force',
      doctype: 'recommendation', docnumber: 60,
      sourceUrl: 'https://example.org/files/r060-1-e21.pdf',
      relations: [rel('instanceOf', 'OIML R 60-1:2021')],
      doi: '10.63493/r060-1.2021.en',
    }) },
    { file: 'r60-1-2021_fra.yaml', yaml: instance({
      id: 'R60-1-2021-fra', docid: 'OIML R 60-1:2021 (F)', language: 'fra',
      title: 'Exigences métrologiques et techniques', year: 2021, status: 'in-force',
      doctype: 'recommendation', docnumber: 60,
      relations: [rel('instanceOf', 'OIML R 60-1:2021')],
    }) },
    { file: 'r60_2000_eng.yaml', yaml: instance({
      id: 'R60-2000-eng', docid: 'OIML R 60:2000 (E)', language: 'eng',
      title: 'Load cells (2000 edition)', year: 2000, status: 'superseded',
      doctype: 'recommendation', docnumber: 60,
      sourceUrl: 'https://example.org/files/r060-e00.pdf',
      relations: [rel('instanceOf', 'OIML R 60:2000')],
    }) },
    { file: 'r60_2000_fas.yaml', yaml: instance({
      id: 'R60-2000-fas', docid: 'OIML R 60:2000 (PE)', language: 'fas',
      title: 'مقررات اندازه‌شناسی', year: 2000, status: 'superseded',
      doctype: 'recommendation', docnumber: 60,
      relations: [rel('translatedFrom', 'OIML R 60:2000 (E)')],
    }) },

    // R 100 — recommendation with TC + SC and no instances.
    { file: 'r100_2013.yaml', yaml: work({
      id: 'R100-2013', docid: 'OIML R 100:2013', doctype: 'recommendation', docnumber: 100,
      year: 2013, status: 'in-force', tc: 'TC16', sc: 'SC2',
      titles: { eng: 'Atomic absorption spectrometer systems for measuring metal pollutants' },
      scope: 'Requirements for atomic absorption spectrometer systems.',
    }) },

    // D 1 — document with one direct instance.
    { file: 'd1_2020.yaml', yaml: work({
      id: 'D1-2020', docid: 'OIML D 1:2020', doctype: 'document', docnumber: 1,
      year: 2020, status: 'in-force', tc: 'TC2', sc: 'SC1',
      titles: { eng: 'Measurement management systems — Requirements for measurement processes' },
      scope: 'Requirements for measurement management systems.',
    }) },
    { file: 'd1_2020_eng.yaml', yaml: instance({
      id: 'D1-2020-eng', docid: 'OIML D 1:2020 (E)', language: 'eng',
      title: 'Measurement management systems', year: 2020, status: 'in-force',
      doctype: 'document', docnumber: 1,
      relations: [rel('instanceOf', 'OIML D 1:2020')],
    }) },

    // G 19 — withdrawn guide, no instances.
    { file: 'g19_2019.yaml', yaml: work({
      id: 'G19-2019', docid: 'OIML G 19:2019', doctype: 'guide', docnumber: 19,
      year: 2019, status: 'withdrawn',
      titles: { eng: 'Policy for the establishment and operation of OIML Issuing Authorities' },
      scope: 'Policy for OIML Issuing Authorities.',
    }) },

    // Excluded bulletin-internal doctype (must be filtered out).
    { file: 'bulletin_1960-02-01.yaml', yaml: {
      id: 'Bulletin-1960-02-01',
      docidentifier: [{ content: 'OIML Bulletin 1960-02-01', type: 'OIML', primary: true }],
      ext: { doctype: { content: 'article' } },
    } },
  ]
}

export function makeFixturePdfIndex() {
  return buildPdfIndex([
    { path: 'r60_2017/parts_eng/R060-1-E17.pdf', size: 11111 },
    { path: 'r60_2021/parts_eng/R060-1-E21.pdf', size: 22222 },
    { path: 'r60_2000/r060-e00.pdf', size: 33333 },
  ])
}

export function makeFixtureDataset() {
  return buildDatasetFromEntries(makeFixtureEntries(), {
    pdfIndex: makeFixturePdfIndex(),
    baseUrl: 'https://www.oimlsmart.org/publications',
    generatedAt: '2026-12-20T00:00:00.000Z',
  })
}

export function makeFixtureStore() {
  return new MemoryStore(makeFixtureDataset())
}

class SqliteStatement {
  constructor(db, sql) {
    this.db = db
    this.sql = sql
    this.params = []
  }

  bind(...params) {
    this.params = params.map(p => (p === undefined ? null : p))
    return this
  }

  all() {
    try {
      const stmt = this.db.prepare(this.sql)
      const results = stmt.all(...this.params)
      return Promise.resolve({ results, success: true })
    } catch (err) {
      return Promise.reject(err)
    }
  }

  first(column) {
    try {
      const stmt = this.db.prepare(this.sql)
      const row = stmt.get(...this.params)
      if (!row) return Promise.resolve(null)
      return Promise.resolve(column ? row[column] : row)
    } catch (err) {
      return Promise.reject(err)
    }
  }

  run() {
    try {
      const stmt = this.db.prepare(this.sql)
      return Promise.resolve(stmt.run(...this.params))
    } catch (err) {
      return Promise.reject(err)
    }
  }
}

/** A minimal D1-compatible adapter over an in-memory node:sqlite database. */
export class SqliteD1 {
  constructor(dataset = makeFixtureDataset()) {
    this.db = new DatabaseSync(':memory:')
    this.db.exec('PRAGMA foreign_keys = ON')
    const schema = readFileSync(join(HERE, '..', 'schema.sql'), 'utf8')
    this.db.exec(schema)
    this.dataset = dataset
    this.db.exec(buildSql(dataset))
  }

  prepare(sql) {
    return new SqliteStatement(this.db, sql)
  }

  reseed() {
    this.db.exec(buildSql(this.dataset))
  }

  close() {
    this.db.close()
  }
}
