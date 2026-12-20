import test from 'node:test'
import assert from 'node:assert/strict'
import worker, {
  createFetchHandler, handleRequest,
} from '../src/index.ts'
import { MemoryStore } from '../src/memory-store.ts'
import { makeFixtureDataset, makeFixtureStore } from './fixtures.mjs'

const store = makeFixtureStore()
const app = createFetchHandler({ store })
const dataset = makeFixtureDataset()

function request(path, init = {}) {
  return app(new Request(`https://api.example.test${path}`, init))
}

async function json(res) {
  return JSON.parse(await res.text())
}

test('healthz reports service and storage', async () => {
  const res = await request('/healthz')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('Cache-Control'), 'no-store')
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*')
  const body = await json(res)
  assert.equal(body.status, 'ok')
  assert.equal(body.service, 'oiml-publications-api')
  assert.equal(body.schema, 'oiml-publications-api/2')
  assert.equal(body.storage, 'memory')

  const defaultRes = await worker.fetch(new Request('https://api.example.test/healthz'), {})
  assert.equal(defaultRes.status, 200)
  const defaultBody = await json(defaultRes)
  assert.equal(defaultBody.storage, 'unconfigured')
})

test('GET /v1/publications lists, filters, paginates and returns facets', async () => {
  const res = await request('/v1/publications')
  assert.equal(res.status, 200)
  assert.match(res.headers.get('Content-Type'), /^application\/json/)
  assert.equal(res.headers.get('Cache-Control'), 'public, max-age=300')
  const body = await json(res)
  assert.equal(body.schema, 'oiml-publications-api/2')
  assert.equal(body.total, 4)
  assert.equal(body.count, 4)
  assert.equal(body.limit, 25)
  assert.equal(body.offset, 0)
  assert.deepEqual(body.publications.map(p => p.slug), ['d1', 'g19', 'r60', 'r100'])
  assert.deepEqual(body.facets.doctype, { document: 1, guide: 1, recommendation: 2 })

  const filtered = await json(await request(
    '/v1/publications?q=load+cells&doctype=recommendation&year=2021&status=in-force&tc=TC9',
  ))
  assert.equal(filtered.total, 1)
  assert.equal(filtered.publications[0].slug, 'r60')

  const paged = await json(await request('/v1/publications?limit=2&offset=1'))
  assert.equal(paged.total, 4)
  assert.equal(paged.count, 2)
  assert.deepEqual(paged.publications.map(p => p.slug), ['g19', 'r60'])

  const invalid = await request('/v1/publications?doctype=not-real')
  assert.equal(invalid.status, 400)
  const invalidBody = await json(invalid)
  assert.equal(invalidBody.error, 'bad_request')
  assert.match(invalidBody.message, /unsupported doctype/)

  assert.equal((await request('/v1/publications?limit=0')).status, 400)
  assert.equal((await request('/v1/publications?limit=500')).status, 400)
  assert.equal((await request('/v1/publications?offset=-1')).status, 400)
  assert.equal((await request('/v1/publications?year=20')).status, 400)
})

test('GET /v1/publications/:slug resolves every level', async () => {
  const series = await request('/v1/publications/r60')
  assert.equal(series.status, 200)
  const s = await json(series)
  assert.equal(s.level, 'series')
  assert.equal(s.slug, 'r60')
  assert.equal(s.editions.length, 3)

  const edition = await json(await request('/v1/publications/r60-2021'))
  assert.equal(edition.level, 'edition')
  assert.equal(edition.slug, 'r60-2021')
  assert.equal(edition.year, 2021)

  const part = await json(await request('/v1/publications/r60-1-2021'))
  assert.equal(part.level, 'part')
  assert.equal(part.partNumber, '1')

  const instance = await json(await request('/v1/publications/r60-1-2021-eng'))
  assert.equal(instance.level, 'instance')
  assert.equal(instance.language, 'eng')
  assert.equal(instance.pdfKey, 'pdfs/r60_2021/parts_eng/R060-1-E21.pdf')

  // slug lookup is case-insensitive
  const upper = await json(await request('/v1/publications/R60-2021'))
  assert.equal(upper.slug, 'r60-2021')

  const missing = await request('/v1/publications/no-such-slug')
  assert.equal(missing.status, 404)
  assert.equal((await json(missing)).error, 'not_found')

  const malformed = await request('/v1/publications/%E0%A4%A')
  assert.equal(malformed.status, 400)
})

test('GET /v1/publications/:slug supports JSON-LD content negotiation', async () => {
  const res = await request('/v1/publications/r60?format=jsonld')
  assert.equal(res.status, 200)
  assert.match(res.headers.get('Content-Type'), /^application\/ld\+json/)
  const body = await json(res)
  assert.equal(body['@context'], 'https://schema.org')
  assert.equal(body['@id'], 'urn:oiml:pub:r:60')

  const accept = await request('/v1/publications/r60-1-2021', {
    headers: { Accept: 'application/ld+json' },
  })
  assert.equal(accept.status, 200)
  assert.match(accept.headers.get('Content-Type'), /^application\/ld\+json/)
  assert.equal((await json(accept))['@id'], 'urn:oiml:pub:r:60-1:2021')

  const badFormat = await request('/v1/publications/r60?format=bibtex')
  assert.equal(badFormat.status, 400)
})

test('sections endpoint returns structural children in JSON', async () => {
  const res = await request('/v1/publications/r60/sections')
  assert.equal(res.status, 200)
  const body = await json(res)
  assert.equal(body.schema, 'oiml-publications-api/2')
  assert.equal(body.slug, 'r60')
  assert.equal(body.level, 'series')
  assert.equal(body.urn, 'urn:oiml:pub:r:60')
  assert.equal(body.count, 3)
  assert.deepEqual(body.sections.map(x => x.slug), ['r60-2021', 'r60-2017', 'r60-2000'])
  assert.equal(body.sections[0].level, 'edition')
  assert.equal(body.sections[0].hasChildren, true)
  assert.equal(body.sections[0].status, 'in-force')
  assert.equal(body.sections[0].year, 2021)

  const partSections = await json(await request('/v1/publications/r60-1-2021/sections'))
  assert.equal(partSections.level, 'part')
  assert.equal(partSections.count, 2)
  assert.deepEqual(partSections.sections.map(x => x.slug), ['r60-1-2021-eng', 'r60-1-2021-fra'])
  assert.equal(partSections.sections[0].level, 'instance')
  assert.equal(partSections.sections[0].language, 'eng')
  assert.equal(partSections.sections[0].hasChildren, false)

  const leaf = await json(await request('/v1/publications/r60-1-2021-eng/sections'))
  assert.equal(leaf.level, 'instance')
  assert.equal(leaf.count, 0)
  assert.deepEqual(leaf.sections, [])

  assert.equal((await request('/v1/publications/nope/sections')).status, 404)
  assert.equal((await request('/v1/publications/r60/sections/')).status, 200)
})

test('sections endpoint negotiates JSON-LD, Turtle, BibTeX and RIS', async () => {
  const jsonld = await request('/v1/publications/r60/sections?format=jsonld')
  assert.equal(jsonld.status, 200)
  assert.match(jsonld.headers.get('Content-Type'), /^application\/ld\+json/)
  const graph = await json(jsonld)
  assert.equal(graph['@context'], 'https://schema.org')
  assert.equal(graph['@graph'].length, 4)
  assert.equal(graph['@graph'][1]['@id'], 'urn:oiml:pub:r:60:2021')

  const turtle = await request('/v1/publications/r60/sections?format=turtle')
  assert.equal(turtle.status, 200)
  assert.match(turtle.headers.get('Content-Type'), /^text\/turtle/)
  const turtleText = await turtle.text()
  assert.match(turtleText, /@prefix fabio:/)
  assert.match(turtleText, /<urn:oiml:pub:r:60> a fabio:Standard/)

  const bibtex = await request('/v1/publications/r60/sections?format=bibtex')
  assert.equal(bibtex.status, 200)
  assert.match(bibtex.headers.get('Content-Type'), /^application\/x-bibtex/)
  const bibtexText = await bibtex.text()
  assert.match(bibtexText, /@techreport\{oiml-r60,/)
  assert.match(bibtexText, /@techreport\{oiml-r60-2021,/)

  const ris = await request('/v1/publications/r60/sections', {
    headers: { Accept: 'application/x-research-info-systems' },
  })
  assert.equal(ris.status, 200)
  assert.match(ris.headers.get('Content-Type'), /^application\/x-research-info-systems/)
  const risText = await ris.text()
  assert.match(risText, /TY  - STD/)
  assert.match(risText, /ID  - r60-2021/)

  // Accept negotiation paths
  const acceptTurtle = await request('/v1/publications/r60/sections', {
    headers: { Accept: 'text/turtle' },
  })
  assert.match(acceptTurtle.headers.get('Content-Type'), /^text\/turtle/)
  const acceptJsonLd = await request('/v1/publications/r60/sections', {
    headers: { Accept: 'application/ld+json' },
  })
  assert.match(acceptJsonLd.headers.get('Content-Type'), /^application\/ld\+json/)
  const acceptBib = await request('/v1/publications/r60/sections', {
    headers: { Accept: 'application/x-bibtex' },
  })
  assert.match(acceptBib.headers.get('Content-Type'), /^application\/x-bibtex/)

  // ?format= overrides Accept
  const override = await request('/v1/publications/r60/sections?format=ris', {
    headers: { Accept: 'text/turtle' },
  })
  assert.match(override.headers.get('Content-Type'), /^application\/x-research-info-systems/)

  const bad = await request('/v1/publications/r60/sections?format=pdf')
  assert.equal(bad.status, 400)
  assert.match((await json(bad)).message, /unsupported format/)
})

test('method, route, OPTIONS and missing-binding behavior', async () => {
  const postList = await request('/v1/publications', { method: 'POST' })
  assert.equal(postList.status, 405)
  assert.equal(postList.headers.get('Allow'), 'GET, HEAD')
  assert.equal((await json(postList)).error, 'method_not_allowed')

  const postHealth = await request('/healthz', { method: 'POST' })
  assert.equal(postHealth.status, 405)

  const getMcp = await request('/mcp')
  assert.equal(getMcp.status, 405)
  assert.equal(getMcp.headers.get('Allow'), 'POST')

  const options = await request('/v1/publications', { method: 'OPTIONS' })
  assert.equal(options.status, 204)
  assert.equal(options.headers.get('Access-Control-Allow-Origin'), '*')

  const head = await request('/healthz', { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(await head.text(), '')

  const unknown = await request('/v2/publications')
  assert.equal(unknown.status, 404)
  assert.equal((await json(unknown)).error, 'not_found')

  const unconfigured = createFetchHandler()
  const noStore = await unconfigured(new Request('https://api.example.test/v1/publications'), {})
  assert.equal(noStore.status, 503)
  assert.equal((await json(noStore)).error, 'service_unavailable')

  // handleRequest can be called directly with a store
  const direct = await handleRequest(new Request('https://api.example.test/v1/publications?limit=1'), store)
  assert.equal(direct.status, 200)
  assert.equal((await json(direct)).count, 1)
  assert.equal(dataset.series.length, 4)
})
