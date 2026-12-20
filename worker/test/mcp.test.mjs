import test from 'node:test'
import assert from 'node:assert/strict'
import { createFetchHandler } from '../src/index.ts'
import { MemoryStore } from '../src/memory-store.ts'
import { makeFixtureDataset } from './fixtures.mjs'

const app = createFetchHandler({ store: new MemoryStore(makeFixtureDataset()) })

function postMcp(payload) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload)
  return app(new Request('https://api.example.test/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  }))
}

async function rpc(method, params, id = 1) {
  const res = await postMcp({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) })
  assert.equal(res.status, 200)
  const body = JSON.parse(await res.text())
  return body
}

test('initialize and tools/list', async () => {
  const init = await rpc('initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'test', version: '1' },
  }, 'init-1')
  assert.equal(init.jsonrpc, '2.0')
  assert.equal(init.id, 'init-1')
  assert.equal(init.result.protocolVersion, '2025-03-26')
  assert.deepEqual(init.result.capabilities, { tools: {} })
  assert.equal(init.result.serverInfo.name, 'oiml-publications')

  const initNew = await rpc('initialize', { protocolVersion: '2025-06-18' })
  assert.equal(initNew.result.protocolVersion, '2025-06-18')
  const initUnknown = await rpc('initialize', { protocolVersion: '1999-01-01' })
  assert.equal(initUnknown.result.protocolVersion, '2025-03-26')

  const listed = await rpc('tools/list')
  assert.equal(listed.result.tools.length, 2)
  assert.deepEqual(listed.result.tools.map(t => t.name), ['search_publications', 'get_publication'])
  const search = listed.result.tools[0]
  assert.equal(search.inputSchema.type, 'object')
  assert.ok(search.inputSchema.properties.q)
  assert.ok(search.inputSchema.properties.doctype)
  assert.ok(search.inputSchema.properties.year)
  assert.ok(search.inputSchema.properties.status)
  assert.ok(search.inputSchema.properties.tc)
  assert.deepEqual(search.inputSchema.properties.status.enum, [
    'in-force', 'superseded', 'withdrawn', 'draft', 'unknown',
  ])
  const getPub = listed.result.tools[1]
  assert.deepEqual(getPub.inputSchema.required, ['slug'])
  assert.ok(getPub.inputSchema.properties.includeSections)
})

test('tools/call search_publications returns compact summaries and facets', async () => {
  const resp = await rpc('tools/call', {
    name: 'search_publications',
    arguments: { q: 'load cells' },
  })
  assert.equal(resp.error, undefined)
  const result = resp.result
  assert.equal(result.isError, false)
  const structured = result.structuredContent
  assert.equal(structured.total, 1)
  assert.equal(structured.count, 1)
  assert.equal(structured.limit, 25)
  assert.equal(structured.offset, 0)
  assert.equal(structured.publications[0].slug, 'r60')
  assert.equal(structured.publications[0].title, 'Metrological regulation for load cells')
  assert.equal(structured.publications[0].year, 2021)
  assert.equal(structured.publications[0].status, 'in-force')
  assert.equal(structured.publications[0].urn, 'urn:oiml:pub:r:60')
  assert.equal(structured.publications[0].editions.length, 3)
  assert.deepEqual(structured.publications[0].editions.map(e => e.slug), ['r60-2021', 'r60-2017', 'r60-2000'])
  assert.ok(structured.facets.doctype)
  assert.deepEqual(JSON.parse(result.content[0].text), structured)

  const filtered = await rpc('tools/call', {
    name: 'search_publications',
    arguments: { doctype: 'recommendation', year: 2021, status: 'in-force', tc: 'TC9' },
  })
  assert.equal(filtered.result.structuredContent.total, 1)
  assert.equal(filtered.result.structuredContent.publications[0].slug, 'r60')
})

test('tools/call search_publications validates arguments', async () => {
  const bad = await rpc('tools/call', {
    name: 'search_publications',
    arguments: { doctype: 'bogus' },
  }, 7)
  assert.equal(bad.id, 7)
  assert.equal(bad.error.code, -32602)
  assert.match(bad.error.message, /unsupported doctype/)

  const badLimit = await rpc('tools/call', {
    name: 'search_publications',
    arguments: { limit: 0 },
  })
  assert.equal(badLimit.error.code, -32602)
})

test('tools/call get_publication returns a record and optional sections', async () => {
  const resp = await rpc('tools/call', {
    name: 'get_publication',
    arguments: { slug: 'r60-2021' },
  })
  assert.equal(resp.result.isError, false)
  const structured = resp.result.structuredContent
  assert.equal(structured.publication.level, 'edition')
  assert.equal(structured.publication.slug, 'r60-2021')
  assert.equal(structured.sections, undefined)

  const withSections = await rpc('tools/call', {
    name: 'get_publication',
    arguments: { slug: 'r60', includeSections: true },
  })
  const s = withSections.result.structuredContent
  assert.equal(s.publication.level, 'series')
  assert.equal(s.sections.length, 3)
  assert.deepEqual(s.sections.map(x => x.slug), ['r60-2021', 'r60-2017', 'r60-2000'])
  assert.equal(s.sections[0].level, 'edition')

  const missing = await rpc('tools/call', {
    name: 'get_publication',
    arguments: { slug: 'does-not-exist' },
  })
  assert.equal(missing.result.isError, true)
  assert.match(missing.result.content[0].text, /Publication not found/)
  assert.equal(missing.result.structuredContent.error, 'not_found')

  const missingSlug = await rpc('tools/call', {
    name: 'get_publication',
    arguments: {},
  })
  assert.equal(missingSlug.error.code, -32602)

  const badSections = await rpc('tools/call', {
    name: 'get_publication',
    arguments: { slug: 'r60', includeSections: 'yes' },
  })
  assert.equal(badSections.error.code, -32602)

  const unknown = await rpc('tools/call', { name: 'no_such_tool', arguments: {} })
  assert.equal(unknown.error.code, -32602)
  assert.match(unknown.error.message, /unknown tool/)
})

test('JSON-RPC protocol: notifications, errors, batches and parse errors', async () => {
  const initialized = await postMcp({ jsonrpc: '2.0', method: 'notifications/initialized' })
  assert.equal(initialized.status, 202)
  assert.equal(await initialized.text(), '')

  const notificationList = await postMcp({ jsonrpc: '2.0', method: 'tools/list' })
  assert.equal(notificationList.status, 202)

  const ping = await rpc('ping', {}, 0)
  assert.equal(ping.id, 0)
  assert.deepEqual(ping.result, {})

  const unknownMethod = await rpc('resources/list', {}, 'x')
  assert.equal(unknownMethod.id, 'x')
  assert.equal(unknownMethod.error.code, -32601)
  assert.match(unknownMethod.error.message, /Method not found/)

  const invalid = await rpc('tools/call', { name: 'search_publications', arguments: [] })
  assert.equal(invalid.error.code, -32602)

  const invalidRequestRes = await postMcp({ jsonrpc: '1.0', id: 9, method: 'ping' })
  assert.equal(invalidRequestRes.status, 200)
  const invalidRequest = JSON.parse(await invalidRequestRes.text())
  assert.equal(invalidRequest.error.code, -32600)

  const parseErrorRes = await postMcp('{not json')
  assert.equal(parseErrorRes.status, 400)
  const parseError = JSON.parse(await parseErrorRes.text())
  assert.equal(parseError.jsonrpc, '2.0')
  assert.equal(parseError.id, null)
  assert.equal(parseError.error.code, -32700)

  const batchRes = await postMcp([
    { jsonrpc: '2.0', id: 1, method: 'ping' },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  ])
  assert.equal(batchRes.status, 200)
  const batch = JSON.parse(await batchRes.text())
  assert.equal(Array.isArray(batch), true)
  assert.equal(batch.length, 2)
  assert.equal(batch[0].id, 1)
  assert.equal(batch[1].result.tools.length, 2)

  const emptyBatchRes = await postMcp([])
  assert.equal(emptyBatchRes.status, 200)
  const emptyBatch = JSON.parse(await emptyBatchRes.text())
  assert.equal(emptyBatch.error.code, -32600)

  const notifOnly = await postMcp([{ jsonrpc: '2.0', method: 'notifications/initialized' }])
  assert.equal(notifOnly.status, 202)
})

test('MCP tool calls report missing storage without breaking discovery', async () => {
  const noStore = createFetchHandler()
  const initRes = await noStore(new Request('https://api.example.test/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  }), {})
  assert.equal(initRes.status, 200)
  assert.equal(JSON.parse(await initRes.text()).result.tools.length, 2)

  const callRes = await noStore(new Request('https://api.example.test/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'search_publications', arguments: {} },
    }),
  }), {})
  assert.equal(callRes.status, 200)
  const call = JSON.parse(await callRes.text())
  assert.equal(call.error.code, -32000)
})
