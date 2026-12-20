import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseListQuery, tcMatches, validateListInput,
} from '../src/query.ts'
import { MemoryStore } from '../src/memory-store.ts'
import { makeFixtureDataset } from './fixtures.mjs'

const store = new MemoryStore(makeFixtureDataset())

function q(overrides = {}) {
  const parsed = validateListInput(overrides)
  assert.equal(parsed.ok, true, parsed.ok ? '' : parsed.message)
  return parsed.query
}

function slugs(result) {
  return result.items.map(s => s.slug)
}

test('validateListInput parses and defaults', () => {
  const parsed = parseListQuery(new URLSearchParams())
  assert.equal(parsed.ok, true)
  assert.equal(parsed.query.limit, 25)
  assert.equal(parsed.query.offset, 0)
  assert.deepEqual(parsed.query.doctypes, [])
  assert.equal(parsed.query.q, '')

  const parsed2 = parseListQuery(new URLSearchParams(
    'q=load+cells&doctype=recommendation, document&year=2021&status=in-force&tc=TC9&limit=10&offset=5',
  ))
  assert.equal(parsed2.ok, true)
  assert.equal(parsed2.query.q, 'load cells')
  assert.deepEqual(parsed2.query.qTokens, ['load', 'cells'])
  assert.deepEqual(parsed2.query.doctypes, ['recommendation', 'document'])
  assert.equal(parsed2.query.year, 2021)
  assert.equal(parsed2.query.status, 'in-force')
  assert.equal(parsed2.query.tc, 'TC9')
  assert.equal(parsed2.query.limit, 10)
  assert.equal(parsed2.query.offset, 5)

  const repeated = parseListQuery(new URLSearchParams('doctype=recommendation&doctype=document'))
  assert.equal(repeated.ok, true)
  assert.deepEqual(repeated.query.doctypes, ['recommendation', 'document'])
})

test('validateListInput rejects invalid values', () => {
  const cases = [
    [{ doctype: 'not-a-doctype' }, /unsupported doctype/],
    [{ year: '21' }, /four-digit year/],
    [{ year: 'abc' }, /four-digit year/],
    [{ status: 'active' }, /unsupported status/],
    [{ tc: 'TC9%' }, /committee code/],
    [{ limit: '0' }, /limit must be an integer between 1 and 200/],
    [{ limit: '201' }, /limit must be an integer between 1 and 200/],
    [{ limit: 'abc' }, /limit must be an integer/],
    [{ offset: '-1' }, /offset must be an integer/],
    [{ q: 42 }, /q must be a string/],
    [{ q: 'x'.repeat(501) }, /at most 500/],
  ]
  for (const [input, re] of cases) {
    const parsed = validateListInput(input)
    assert.equal(parsed.ok, false, JSON.stringify(input))
    assert.equal(parsed.error, 'bad_request')
    assert.match(parsed.message, re)
  }
  assert.equal(validateListInput({ limit: 100 }).ok, true)
  assert.equal(validateListInput({ limit: 200 }).ok, true)
  assert.equal(validateListInput({ offset: 0 }).ok, true)
})

test('list returns sorted series and baseline facets', async () => {
  const result = await store.list(q({}))
  assert.equal(result.total, 4)
  assert.equal(result.count, 4)
  assert.deepEqual(slugs(result), ['d1', 'g19', 'r60', 'r100'])
  assert.deepEqual(result.facets, {
    doctype: { document: 1, guide: 1, recommendation: 2 },
    year: { 2021: 1, 2020: 1, 2019: 1, 2017: 1, 2013: 1, 2000: 1 },
    status: { 'in-force': 3, superseded: 1, withdrawn: 1 },
    tc: { 'TC16/SC2': 1, 'TC2/SC1': 1, TC9: 1 },
  })
})

test('q matches titles, French accents, scope, child records and reports facets', async () => {
  assert.deepEqual(slugs(await store.list(q({ q: 'load cells' }))), ['r60'])
  assert.deepEqual(slugs(await store.list(q({ q: 'reglementation' }))), ['r60'])
  assert.deepEqual(slugs(await store.list(q({ q: 'RÉGLEMENTATION' }))), ['r60'])
  assert.deepEqual(slugs(await store.list(q({ q: 'measurement processes' }))), ['d1'])
  assert.deepEqual(slugs(await store.list(q({ q: 'spectrometer' }))), ['r100'])
  assert.deepEqual(slugs(await store.list(q({ q: 'r060-1-e21' }))), ['r60'])
  assert.deepEqual(slugs(await store.list(q({ q: 'cellules' }))), ['r60'])
  const none = await store.list(q({ q: 'zzzznotfound' }))
  assert.equal(none.total, 0)
  assert.deepEqual(none.facets, { doctype: {}, year: {}, status: {}, tc: {} })
})

test('doctype and pagination filters', async () => {
  const docs = await store.list(q({ doctype: 'document' }))
  assert.deepEqual(slugs(docs), ['d1'])
  assert.equal(docs.facets.doctype.document, 1)

  const recs = await store.list(q({ doctype: ['recommendation'] }))
  assert.deepEqual(slugs(recs), ['r60', 'r100'])
  assert.equal(recs.total, 2)

  const page = await store.list(q({ limit: 2, offset: 1 }))
  assert.equal(page.total, 4)
  assert.equal(page.count, 2)
  assert.equal(page.limit, 2)
  assert.equal(page.offset, 1)
  assert.deepEqual(slugs(page), ['g19', 'r60'])
})

test('year and status filters combine on the same edition', async () => {
  assert.deepEqual(slugs(await store.list(q({ year: 2021 }))), ['r60'])
  assert.deepEqual(slugs(await store.list(q({ year: 2020 }))), ['d1'])
  assert.deepEqual(slugs(await store.list(q({ status: 'withdrawn' }))), ['g19'])
  assert.deepEqual(slugs(await store.list(q({ status: 'in-force' }))), ['d1', 'r60', 'r100'])
  assert.deepEqual(slugs(await store.list(q({ year: 2000, status: 'superseded' }))), ['r60'])
  const none = await store.list(q({ year: 2000, status: 'in-force' }))
  assert.equal(none.total, 0, '2000 edition is superseded; 2021 in-force must not satisfy both filters')
  assert.deepEqual(slugs(await store.list(q({ year: 2021, status: 'in-force' }))), ['r60'])
})

test('tc filter is case-insensitive and matches committee prefixes', async () => {
  assert.deepEqual(slugs(await store.list(q({ tc: 'TC9' }))), ['r60'])
  assert.deepEqual(slugs(await store.list(q({ tc: 'tc9' }))), ['r60'])
  assert.deepEqual(slugs(await store.list(q({ tc: 'TC16' }))), ['r100'])
  assert.deepEqual(slugs(await store.list(q({ tc: 'TC16/SC2' }))), ['r100'])
  assert.deepEqual(slugs(await store.list(q({ tc: 'TC2/SC1' }))), ['d1'])
  assert.equal(tcMatches('TC16/SC2', 'TC16'), true)
  assert.equal(tcMatches('TC16/SC2', 'TC1'), false)
  assert.equal(tcMatches(undefined, 'TC9'), false)
})

test('facets are disjunctive across dimensions', async () => {
  const recs = await store.list(q({ doctype: 'recommendation' }))
  assert.deepEqual(recs.facets, {
    doctype: { document: 1, guide: 1, recommendation: 2 },
    year: { 2021: 1, 2017: 1, 2013: 1, 2000: 1 },
    status: { 'in-force': 2, superseded: 1 },
    tc: { 'TC16/SC2': 1, TC9: 1 },
  })

  const inForce = await store.list(q({ status: 'in-force' }))
  assert.equal(inForce.total, 3)
  assert.deepEqual(inForce.facets, {
    doctype: { document: 1, recommendation: 2 },
    year: { 2021: 1, 2020: 1, 2013: 1 },
    status: { 'in-force': 3, superseded: 1, withdrawn: 1 },
    tc: { 'TC16/SC2': 1, 'TC2/SC1': 1, TC9: 1 },
  })

  const y2000 = await store.list(q({ year: 2000 }))
  assert.equal(y2000.total, 1)
  assert.deepEqual(y2000.facets, {
    doctype: { recommendation: 1 },
    year: { 2021: 1, 2020: 1, 2019: 1, 2017: 1, 2013: 1, 2000: 1 },
    status: { superseded: 1 },
    tc: { TC9: 1 },
  })
})
