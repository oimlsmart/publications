import test from 'node:test'
import assert from 'node:assert/strict'
import { createFetchHandler } from '../src/index.ts'
import { createMemoryR2Bucket } from '../src/pdfs.ts'
import { makeFixtureStore } from './fixtures.mjs'

const pdfKey = 'pdfs/r60_2021/parts_eng/R060-1-E21.pdf'
const bucket = createMemoryR2Bucket({ [pdfKey]: '%PDF-1.4 test bytes' })
const env = { PDFS: bucket, PDF_PUBLIC_ACCESS: 'true' }
const app = createFetchHandler({ store: makeFixtureStore() })

function request(path, init = {}, targetEnv = env) {
  return app(new Request(`https://api.example.test${path}`, init), targetEnv)
}

test('GET /pdfs/* streams the R2 object with PDF headers and ETag', async () => {
  const res = await request(`/pdfs/r60_2021/parts_eng/R060-1-E21.pdf`)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'application/pdf')
  assert.equal(res.headers.get('accept-ranges'), 'bytes')
  assert.equal(res.headers.get('x-oiml-distribution'), 'public')
  assert.ok(res.headers.get('etag'))
  assert.equal(await res.text(), '%PDF-1.4 test bytes')

  const head = await request(`/pdfs/r60_2021/parts_eng/R060-1-E21.pdf`, { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('content-length'), String('%PDF-1.4 test bytes'.length))
})

test('GET /pdfs/* supports byte ranges, ETag revalidation and prefix mounting', async () => {
  const range = await request(`/publications/pdfs/r60_2021/parts_eng/R060-1-E21.pdf`, { headers: { Range: 'bytes=0-3' } })
  assert.equal(range.status, 206)
  assert.equal(range.headers.get('content-range'), 'bytes 0-3/19')
  assert.equal(await range.text(), '%PDF')

  const full = await request(`/pdfs/r60_2021/parts_eng/R060-1-E21.pdf`)
  const etag = full.headers.get('etag')
  const cached = await request(`/pdfs/r60_2021/parts_eng/R060-1-E21.pdf`, { headers: { 'If-None-Match': etag } })
  assert.equal(cached.status, 304)

  const traversal = await request(`/pdfs/a%5cb.pdf`)
  assert.equal(traversal.status, 400)
  const missing = await request(`/pdfs/no-such.pdf`)
  assert.equal(missing.status, 404)
})

test('PDF distribution is restricted unless PDF_PUBLIC_ACCESS is true', async () => {
  const res = await request(`/pdfs/r60_2021/parts_eng/R060-1-E21.pdf`, {}, { PDFS: bucket })
  assert.equal(res.status, 403)
  assert.equal((await res.json()).error, 'pdf_distribution_restricted')
})

test('front-door /publications prefix is stripped for API routes', async () => {
  const res = await request('/publications/v1/publications?q=spectrometer')
  assert.equal(res.status, 200)
  assert.equal((await res.json()).total, 1)
})

test('custom domain root falls back to the static site while API routes remain 404 JSON', async () => {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url) => { calls.push(String(url)); return new Response('<html>Publications</html>', { status: 200, headers: { 'content-type': 'text/html' } }) }
  try {
    const app = createFetchHandler({ store: makeFixtureStore() })
    const res = await app(new Request('https://publications.oimlsmart.org/'), { PAGES_ORIGIN: 'https://publications-ae1.pages.dev' })
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type'), /text\/html/)
    assert.equal(calls[0], 'https://publications-ae1.pages.dev/')
    const missing = await app(new Request('https://publications.oimlsmart.org/v1/nope'), { PAGES_ORIGIN: 'https://publications-ae1.pages.dev' })
    assert.equal(missing.status, 404)
    assert.equal((await missing.json()).error, 'not_found')
  } finally { globalThis.fetch = original }
})
