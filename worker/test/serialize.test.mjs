import test from 'node:test'
import assert from 'node:assert/strict'
import {
  FORMAT_CONTENT_TYPE, jsonLdNode, negotiateFormat, toBibTeX, toJsonLdDocument,
  toJsonLdGraph, toRis, toTurtle,
} from '../src/serialize.ts'
import { sectionsOf } from '../src/sections.ts'
import { makeFixtureDataset } from './fixtures.mjs'

const dataset = makeFixtureDataset()
const r60 = dataset.series.find(s => s.slug === 'r60')
const ed2021 = r60.editions[0]
const part2021 = ed2021.parts[0]
const eng2021 = part2021.instances[0]
const d1 = dataset.series.find(s => s.slug === 'd1')
const d1Inst = d1.editions[0].instances[0]

test('negotiateFormat resolves format aliases and Accept media types', () => {
  const allowed = ['json', 'jsonld', 'turtle', 'bibtex', 'ris']
  assert.deepEqual(negotiateFormat('json-ld', null, { allowed }), { ok: true, format: 'jsonld' })
  assert.deepEqual(negotiateFormat('TTL', null, { allowed }), { ok: true, format: 'turtle' })
  assert.deepEqual(negotiateFormat('bib', null, { allowed }), { ok: true, format: 'bibtex' })
  assert.deepEqual(negotiateFormat('RIS', null, { allowed }), { ok: true, format: 'ris' })
  assert.equal(negotiateFormat('pdf', null, { allowed }).ok, false)

  assert.deepEqual(
    negotiateFormat(null, 'application/ld+json', { allowed }),
    { ok: true, format: 'jsonld' },
  )
  assert.deepEqual(
    negotiateFormat(null, 'text/turtle;q=0.9, application/json;q=0.5', { allowed }),
    { ok: true, format: 'turtle' },
  )
  assert.deepEqual(
    negotiateFormat(null, 'application/x-bibtex', { allowed }),
    { ok: true, format: 'bibtex' },
  )
  assert.deepEqual(
    negotiateFormat(null, 'application/x-research-info-systems', { allowed }),
    { ok: true, format: 'ris' },
  )
  assert.deepEqual(
    negotiateFormat(null, 'text/html, */*;q=0.1', { allowed, defaultFormat: 'json' }),
    { ok: true, format: 'json' },
  )
  // format= wins over Accept
  assert.deepEqual(
    negotiateFormat('ris', 'application/ld+json', { allowed }),
    { ok: true, format: 'ris' },
  )
  // detail endpoint restricts to json/jsonld
  assert.equal(negotiateFormat('turtle', null, { allowed: ['json', 'jsonld'] }).ok, false)
})

test('JSON-LD document mirrors schema.org for all four levels', () => {
  const series = toJsonLdDocument(r60)
  assert.equal(series['@context'], 'https://schema.org')
  assert.deepEqual(series['@type'], ['Standard', 'CreativeWork'])
  assert.equal(series.publisher.name, 'OIML')
  assert.equal(series['@id'], 'urn:oiml:pub:r:60')
  assert.equal(series.identifier, 'R 60')
  assert.equal(series.name, 'Metrological regulation for load cells')
  assert.match(series.description, /load cells/)
  assert.equal(series.urn, 'urn:oiml:pub:r:60')
  assert.equal(series.hasEdition.length, 3)
  assert.ok(series.hasEdition.includes('https://www.oimlsmart.org/publications/pub/r60-2021/'))

  const edition = toJsonLdDocument(ed2021)
  assert.equal(edition['@id'], 'urn:oiml:pub:r:60:2021')
  assert.equal(edition.datePublished, '2021-01-01')
  assert.deepEqual(edition.inLanguage, ['eng', 'fra'])
  assert.equal(edition.doi, '10.63493/r060.2021.en')
  assert.equal(edition.isPartOf, 'https://www.oimlsmart.org/publications/pub/r60/')
  assert.deepEqual(edition.hasPart, ['https://www.oimlsmart.org/publications/pub/r60-1-2021/'])

  const part = toJsonLdDocument(part2021)
  assert.equal(part['@id'], 'urn:oiml:pub:r:60-1:2021')
  assert.equal(part.isPartOf, 'https://www.oimlsmart.org/publications/pub/r60-2021/')
  assert.equal(part.hasInstance.length, 2)

  const inst = toJsonLdDocument(eng2021)
  assert.equal(inst['@id'], 'urn:oiml:pub:r:60-1:2021:en')
  assert.equal(inst.inLanguage, 'eng')
  assert.equal(inst.encoding[0].encodingFormat, 'application/pdf')
  assert.equal(
    inst.encoding[0].contentUrl,
    'https://www.oimlsmart.org/publications/pdfs/r60_2021/parts_eng/R060-1-E21.pdf',
  )
  assert.equal(inst.isPartOf, 'https://www.oimlsmart.org/publications/pub/r60-1-2021/')

  const d1Node = jsonLdNode(d1Inst, false)
  assert.equal(d1Node['@context'], undefined)
  assert.equal(d1Node.isPartOf, 'https://www.oimlsmart.org/publications/pub/d1-2020/')
})

test('JSON-LD graph for sections has one shared context', () => {
  const sections = sectionsOf(r60)
  assert.equal(sections.length, 3)
  const graph = toJsonLdGraph(r60, sections)
  assert.equal(graph['@context'], 'https://schema.org')
  assert.equal(graph['@graph'].length, 4)
  assert.equal(graph['@graph'][0]['@id'], 'urn:oiml:pub:r:60')
  assert.equal(graph['@graph'][0]['@context'], undefined)
  assert.equal(graph['@graph'][1]['@id'], 'urn:oiml:pub:r:60:2021')
})

test('Turtle serializes prefixes, relationships, languages and PDFs', () => {
  const ttl = toTurtle(r60, sectionsOf(r60))
  assert.match(ttl, /@prefix dcterms: <http:\/\/purl\.org\/dc\/terms\/> \./)
  assert.match(ttl, /@prefix fabio: <http:\/\/purl\.org\/spar\/fabio\/> \./)
  assert.match(ttl, /<urn:oiml:pub:r:60> a fabio:Standard, bibo:Document/)
  assert.match(ttl, /dcterms:identifier "R 60"/)
  assert.match(ttl, /dcterms:title "Metrological regulation for load cells"@eng/)
  assert.match(ttl, /dcterms:title "Réglementation métrologique des cellules de pesée"@fra/)
  assert.match(ttl, /dcterms:hasPart <urn:oiml:pub:r:60:2021>/)
  assert.match(ttl, /<urn:oiml:pub:r:60:2021>[\s\S]*dcterms:isPartOf <urn:oiml:pub:r:60>/)
  assert.match(ttl, /<urn:oiml:pub:r:60:2021>[\s\S]*oiml:status "in-force"/)
  assert.match(ttl, /<urn:oiml:pub:r:60:2021>[\s\S]*bibo:doi "10\.63493\/r060\.2021\.en"/)

  const partTtl = toTurtle(part2021, sectionsOf(part2021))
  assert.match(partTtl, /<urn:oiml:pub:r:60-1:2021>[\s\S]*dcterms:isPartOf <https:\/\/www\.oimlsmart\.org\/publications\/pub\/r60-2021\/>/)
  assert.match(partTtl, /oiml:partNumber "1"/)
  assert.match(partTtl, /<urn:oiml:pub:r:60-1:2021:en>[\s\S]*dcterms:language "eng"/)
  assert.match(partTtl, /oiml:pdf <https:\/\/www\.oimlsmart\.org\/publications\/pdfs\/r60_2021\/parts_eng\/R060-1-E21\.pdf>/)
  assert.match(partTtl, /dcterms:hasPart <urn:oiml:pub:r:60-1:2021:en>/)
  assert.match(partTtl, /<urn:oiml:pub:r:60-1:2021:en>[\s\S]*dcterms:isPartOf <urn:oiml:pub:r:60-1:2021>/)

  // Escaping of literal special characters.
  const weirdTitle = 'Line "quote" \\ dash\nnewline'
  const weird = {
    ...eng2021,
    title: weirdTitle,
    titles: { eng: weirdTitle },
  }
  const weirdTtl = toTurtle(weird, [])
  assert.match(weirdTtl, /dcterms:title "Line \\"quote\\" \\\\ dash\\nnewline"@eng/)
})

test('BibTeX emits one techreport per record with escaping', () => {
  const entries = toBibTeX([r60, ...sectionsOf(r60)])
  assert.equal((entries.match(/@techreport\{/g) ?? []).length, 4)
  assert.match(entries, /@techreport\{oiml-r60,/)
  assert.match(entries, /title = \{Metrological regulation for load cells\}/)
  assert.match(entries, /institution = \{International Organization of Legal Metrology\}/)
  assert.match(entries, /number = \{R 60\}/)
  assert.match(entries, /year = \{2021\}/)
  assert.match(entries, /note = \{Status: in-force; URN: urn:oiml:pub:r:60:2021\}/)
  assert.match(entries, /@techreport\{oiml-r60-2021,/)
  assert.match(entries, /doi = \{10\.63493\/r060\.2021\.en\}/)
  assert.match(entries, /url = \{https:\/\/www\.oimlsmart\.org\/publications\/pub\/r60-2021\/\}/)

  const special = {
    ...part2021,
    title: 'A & B 50% {x} _y #1 $2 ~3 ^4 \\z',
  }
  const bib = toBibTeX([special])
  assert.match(bib, /A \\& B 50\\% \\\{x\\\} \\_y \\#1 \\\$2 \\textasciitilde\{\}3 \\textasciicircum\{\}4 \\textbackslash\{\}z/)
})

test('RIS emits STD records with section metadata', () => {
  const ris = toRis([r60, ...sectionsOf(r60)])
  const blocks = ris.trim().split(/\r\n\r\n/)
  assert.equal(blocks.length, 4)
  assert.match(ris, /^TY  - STD\r\n/)
  assert.match(ris, /\r\nID  - r60\r\n/)
  assert.match(ris, /\r\nTI  - Metrological regulation for load cells\r\n/)
  assert.match(ris, /\r\nA1  - International Organization of Legal Metrology\r\n/)
  assert.match(ris, /\r\nPY  - 2021\r\n/)
  assert.match(ris, /\r\nSN  - R 60\r\n/)
  assert.match(ris, /\r\nUR  - https:\/\/www\.oimlsmart\.org\/publications\/pub\/r60\/\r\n/)
  assert.match(ris, /\r\nM1  - urn:oiml:pub:r:60\r\n/)
  assert.match(ris, /\r\nN1  - Status: in-force\r\n/)
  assert.match(ris, /\r\nER  - \r\n/)

  const partRis = toRis([part2021, ...sectionsOf(part2021)])
  assert.match(partRis, /\r\nLA  - eng\r\n/)
  assert.match(partRis, /\r\nDO  - 10\.63493\/r060\.2021\.en\r\n/)
  assert.match(partRis, /\r\nAB  - Load cell tests \(2021\)\.\r\n/)
})

test('content-type map covers all negotiated formats', () => {
  assert.equal(FORMAT_CONTENT_TYPE.json, 'application/json; charset=utf-8')
  assert.equal(FORMAT_CONTENT_TYPE.jsonld, 'application/ld+json; charset=utf-8')
  assert.equal(FORMAT_CONTENT_TYPE.turtle, 'text/turtle; charset=utf-8')
  assert.equal(FORMAT_CONTENT_TYPE.bibtex, 'application/x-bibtex; charset=utf-8')
  assert.equal(FORMAT_CONTENT_TYPE.ris, 'application/x-research-info-systems; charset=utf-8')
})
