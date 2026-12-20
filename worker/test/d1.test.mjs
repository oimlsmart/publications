import test from 'node:test'
import assert from 'node:assert/strict'
import { D1Store } from '../src/d1-store.ts'
import { MemoryStore } from '../src/memory-store.ts'
import { validateListInput } from '../src/query.ts'
import worker from '../src/index.ts'
import { SqliteD1, makeFixtureDataset } from './fixtures.mjs'

const dataset = makeFixtureDataset()
const memory = new MemoryStore(dataset)

function normalized(value) {
  return JSON.parse(JSON.stringify(value))
}

function makeStores(t) {
  const d1 = new SqliteD1(dataset)
  t.after(() => d1.close())
  return { d1, store: new D1Store(d1) }
}

test('schema.sql + ingest SQL populate normalized tables and FTS index', (t) => {
  const { d1 } = makeStores(t)
  const names = d1.db.prepare(
    "SELECT name FROM sqlite_master WHERE type IN ('table', 'trigger') ORDER BY name",
  ).all().map(r => r.name)
  for (const expected of ['works', 'editions', 'parts', 'instances', 'works_fts', 'works_ai', 'works_ad', 'works_au']) {
    assert.ok(names.includes(expected), `missing ${expected}`)
  }
  const count = table => d1.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n
  assert.equal(count('works'), 4)
  assert.equal(count('editions'), 6)
  assert.equal(count('parts'), 2)
  assert.equal(count('instances'), 7)
  assert.equal(count('works_fts'), 4)

  const works = d1.db.prepare(
    'SELECT slug, docid, doctype, docnumber, docnumber_num, title_eng, tc, urn FROM works ORDER BY docnumber_num, doctype',
  ).all()
  assert.deepEqual(works.map(w => w.slug), ['d1', 'g19', 'r60', 'r100'])
  assert.equal(works.find(w => w.slug === 'r60').urn, 'urn:oiml:pub:r:60')
  assert.equal(works.find(w => w.slug === 'r60').tc, 'TC9')

  const inst = d1.db.prepare(
    "SELECT slug, edition_slug, part_slug, work_slug, language, r2_key FROM instances WHERE slug = 'r60-1-2021-eng'",
  ).get()
  assert.equal(inst.edition_slug, 'r60-2021')
  assert.equal(inst.part_slug, 'r60-1-2021')
  assert.equal(inst.work_slug, 'r60')
  assert.equal(inst.language, 'eng')
  assert.equal(inst.r2_key, 'pdfs/r60_2021/parts_eng/R060-1-E21.pdf')
})

test('D1Store list matches MemoryStore across filters, search, facets and pages', async (t) => {
  const { store } = makeStores(t)
  const inputs = [
    {},
    { q: 'load cells' },
    { q: 'reglementation' },
    { q: 'spectrometer' },
    { q: 'r060-1-e21' },
    { q: 'zzzznotfound' },
    { doctype: 'recommendation' },
    { doctype: ['document', 'guide'] },
    { status: 'in-force' },
    { status: 'withdrawn' },
    { year: 2000 },
    { year: 2000, status: 'in-force' },
    { year: 2021, status: 'in-force' },
    { tc: 'TC16' },
    { tc: 'tc9' },
    { doctype: 'recommendation', year: 2021, status: 'in-force', tc: 'TC9', q: 'load' },
    { limit: 2, offset: 1 },
    { limit: 1, offset: 3 },
    { limit: 100 },
  ]
  for (const input of inputs) {
    const parsed = validateListInput(input)
    assert.equal(parsed.ok, true, JSON.stringify(input))
    const mem = normalized(await memory.list(parsed.query))
    const d1 = normalized(await store.list(parsed.query))
    assert.deepEqual(d1, mem, `D1 parity failed for ${JSON.stringify(input)}`)
  }
})

test('D1Store resolves every level by slug with the same document as MemoryStore', async (t) => {
  const { store } = makeStores(t)
  for (const slug of ['r60', 'R60-2021', 'r60-1-2021', 'r60-1-2021-eng', 'd1', 'd1-2020-eng']) {
    const found = await store.get(slug)
    assert.ok(found, slug)
    const mem = await memory.get(slug)
    assert.deepEqual(normalized(found), normalized(mem), slug)
  }
  assert.equal(await store.get('does-not-exist'), null)
})

test('re-running the seed SQL is idempotent and keeps FTS in sync', async (t) => {
  const { d1, store } = makeStores(t)
  const before = normalized(await store.list(validateListInput({}).query))
  d1.reseed()
  const after = normalized(await store.list(validateListInput({}).query))
  assert.deepEqual(after, before)
  assert.equal(d1.db.prepare('SELECT COUNT(*) AS n FROM works').get().n, 4)
  assert.equal(d1.db.prepare('SELECT COUNT(*) AS n FROM works_fts').get().n, 4)

  const search = await store.list(validateListInput({ q: 'reglementation' }).query)
  assert.deepEqual(search.items.map(s => s.slug), ['r60'])
})

test('worker default export uses the D1 binding from env.DB', async (t) => {
  const { d1 } = makeStores(t)
  const health = await worker.fetch(new Request('https://api.example.test/healthz'), { DB: d1 })
  assert.equal(health.status, 200)
  assert.equal((await health.json()).storage, 'd1')

  const list = await worker.fetch(
    new Request('https://api.example.test/v1/publications?q=spectrometer'),
    { DB: d1 },
  )
  assert.equal(list.status, 200)
  const body = await list.json()
  assert.equal(body.total, 1)
  assert.equal(body.publications[0].slug, 'r100')

  const detail = await worker.fetch(
    new Request('https://api.example.test/v1/publications/r60-1-2021-eng'),
    { DB: d1 },
  )
  assert.equal(detail.status, 200)
  assert.equal((await detail.json()).urn, 'urn:oiml:pub:r:60-1:2021:en')

  const sections = await worker.fetch(
    new Request('https://api.example.test/v1/publications/r60/sections?format=turtle'),
    { DB: d1 },
  )
  assert.equal(sections.status, 200)
  assert.match(await sections.text(), /dcterms:hasPart <urn:oiml:pub:r:60:2021>/)
})
