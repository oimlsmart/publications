import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildDatasetFromEntries, buildPdfIndex, doctypeOf, parseRecord, slugify, tcOf,
} from '../src/relaton.ts'
import { makeFixtureDataset, makeFixtureEntries } from './fixtures.mjs'

const dataset = makeFixtureDataset()
const bySlug = new Map(dataset.series.map(s => [s.slug, s]))

function series(slug) {
  const s = bySlug.get(slug)
  assert.ok(s, `missing series ${slug}`)
  return s
}

test('builds the series/edition/part/instance hierarchy', () => {
  assert.deepEqual(dataset.series.map(s => s.slug), ['d1', 'g19', 'r60', 'r100'])
  assert.deepEqual(dataset.stats, {
    totalSeries: 4,
    totalEditions: 6,
    totalParts: 2,
    totalInstances: 7,
    totalPdfsWithFile: 3,
    byDoctype: {
      recommendation: 2,
      'basic-publication': 0,
      document: 1,
      guide: 1,
      'expert-report': 0,
      'seminar-report': 0,
      vocabulary: 0,
    },
    byStatus: {
      'in-force': 3,
      superseded: 2,
      withdrawn: 1,
      draft: 0,
      unknown: 0,
    },
    byLanguage: { eng: 4, fra: 2, fas: 1 },
  })
})

test('series derives title, scope, tc, urn, current edition and sorted editions', () => {
  const r60 = series('r60')
  assert.equal(r60.docid, 'R 60')
  assert.equal(r60.doctype, 'recommendation')
  assert.equal(r60.docnumber, '60')
  assert.equal(r60.urn, 'urn:oiml:pub:r:60')
  assert.equal(r60.title, 'Metrological regulation for load cells')
  assert.equal(r60.titles.fra, 'Réglementation métrologique des cellules de pesée')
  assert.match(r60.scope, /principal metrological static requirements/)
  assert.equal(r60.tc, 'TC9')
  assert.equal(r60.highPriority, true)
  assert.equal(r60.currentEdition, 'r60-2021')
  assert.deepEqual(r60.editions.map(e => [e.slug, e.year, e.status]), [
    ['r60-2021', 2021, 'in-force'],
    ['r60-2017', 2017, 'superseded'],
    ['r60-2000', 2000, 'superseded'],
  ])
  assert.equal(r60.editions[0].urn, 'urn:oiml:pub:r:60:2021')
  assert.equal(r60.editions[0].doi, '10.63493/r060.2021.en')
  assert.equal(r60.editions[0].doiSource, 'upstream')
  assert.equal(r60.editions[0].sustainabilityFramework, 'People, Planet')
})

test('part and instance records carry hierarchy, URNs, DOIs and PDFs', () => {
  const r60 = series('r60')
  const ed2021 = r60.editions[0]
  assert.equal(ed2021.parts.length, 1)
  const part = ed2021.parts[0]
  assert.equal(part.slug, 'r60-1-2021')
  assert.equal(part.docid, 'OIML R 60-1:2021')
  assert.equal(part.partNumber, '1')
  assert.equal(part.status, 'in-force')
  assert.equal(part.urn, 'urn:oiml:pub:r:60-1:2021')
  assert.equal(part.isPartOf, 'r60-2021')
  assert.equal(part.instances.length, 2)
  assert.deepEqual(part.instances.map(i => i.language), ['eng', 'fra'])

  const eng = part.instances[0]
  assert.equal(eng.slug, 'r60-1-2021-eng')
  assert.equal(eng.url, 'https://www.oimlsmart.org/publications/pub/r60-1-2021-eng/')
  assert.equal(eng.urn, 'urn:oiml:pub:r:60-1:2021:en')
  assert.equal(eng.doi, '10.63493/r060-1.2021.en')
  assert.equal(eng.doiSource, 'upstream')
  assert.equal(eng.isPartOf, 'r60-1-2021')
  assert.equal(eng.title, 'Part 1: Metrological and technical requirements')
  assert.equal(eng.pdfPath, 'r60_2021/parts_eng/R060-1-E21.pdf')
  assert.equal(eng.pdfKey, 'pdfs/r60_2021/parts_eng/R060-1-E21.pdf')
  assert.equal(eng.pdf, 'https://www.oimlsmart.org/publications/pdfs/r60_2021/parts_eng/R060-1-E21.pdf')
  assert.equal(eng.size, 22222)

  const fra = part.instances[1]
  assert.equal(fra.language, 'fra')
  assert.equal(fra.pdf, undefined)
  assert.equal(fra.size, undefined)
})

test('case-insensitive PDF basename matching and derived DOI fallback', () => {
  const r60 = series('r60')
  const ed2017 = r60.editions[1]
  const inst = ed2017.parts[0].instances[0]
  assert.equal(inst.slug, 'r60-1-2017-eng')
  assert.equal(inst.pdfPath, 'r60_2017/parts_eng/R060-1-E17.pdf')
  assert.equal(inst.doi, '10.63493/r060.2017.en')
  assert.equal(inst.doiSource, 'derived')
})

test('translations attach to the matching edition instance, not siblings', () => {
  const r60 = series('r60')
  const ed2000 = r60.editions[2]
  assert.equal(ed2000.slug, 'r60-2000')
  assert.equal(ed2000.instances.length, 2)
  const fas = ed2000.instances.find(i => i.slug === 'r60-2000-fas')
  assert.ok(fas)
  assert.equal(fas.language, 'fas')
  assert.equal(fas.isPartOf, 'r60-2000')
  assert.equal(fas.urn, 'urn:oiml:pub:r:60:2000:fa')
  const eng = ed2000.instances.find(i => i.slug === 'r60-2000-eng')
  assert.equal(eng.pdfPath, 'r60_2000/r060-e00.pdf')
})

test('TC extraction joins technical committee and subcommittee identifiers', () => {
  assert.equal(series('r60').tc, 'TC9')
  assert.equal(series('d1').tc, 'TC2/SC1')
  assert.equal(series('r100').tc, 'TC16/SC2')
  assert.equal(series('g19').tc, undefined)
  assert.equal(tcOf({
    contributor: [{
      role: [{ type: 'author' }],
      organization: {
        subdivision: [{ name: [{ content: 'Technical Committee 5' }], identifier: [{ type: 'technical-committee', content: 'TC5' }] }],
        abbreviation: { content: 'OIML' },
      },
    }],
  }), 'TC5')
})

test('excluded doctypes are dropped; translation doctype maps to the parent letter', () => {
  const bulletin = makeFixtureEntries().find(e => e.file === 'bulletin_1960-02-01.yaml')
  assert.equal(parseRecord(bulletin.yaml, bulletin.file), null)
  assert.equal(doctypeOf({ id: 'R4-1972-ara', ext: { doctype: { content: 'translation' } } }), 'recommendation')
  assert.equal(doctypeOf({ id: 'X1', ext: { doctype: 'article' } }), 'excluded')
  assert.equal(slugify('B10-1:2004+Amendment:2006'), 'b10-1-2004-amendment-2006')
})

test('pdf index is basename-lookup, case-insensitive', () => {
  const idx = buildPdfIndex([{ path: 'a/b/R060-1-E21.PDF.pdf', size: 5 }])
  assert.equal(idx.get('r060-1-e21.pdf.pdf').path, 'a/b/R060-1-E21.PDF.pdf')
})

test('buildDatasetFromEntries is deterministic with fixed generatedAt', () => {
  const again = buildDatasetFromEntries(makeFixtureEntries(), {
    pdfIndex: buildPdfIndex([]),
    generatedAt: '2026-12-20T00:00:00.000Z',
  })
  assert.equal(again.generated, '2026-12-20T00:00:00.000Z')
  assert.equal(again.stats.totalSeries, 4)
})
