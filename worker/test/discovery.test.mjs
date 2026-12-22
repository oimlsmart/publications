import test from 'node:test'
import assert from 'node:assert/strict'
import { createFetchHandler } from '../src/index.ts'
import { MCP_SUPPORTED_PROTOCOL_VERSIONS, MCP_TOOLS } from '../src/mcp.ts'
import { makeFixtureStore } from './fixtures.mjs'
import openapi from '../openapi.json' with { type: 'json' }
import mcpServerCard from '../mcp-server-card.json' with { type: 'json' }

const app = createFetchHandler({ store: makeFixtureStore() })

function request(path, init = {}) {
  return app(new Request(`https://api.example.test${path}`, init))
}

function collectRefs(node, out = []) {
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, out)
  } else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === '$ref' && typeof value === 'string') out.push(value)
      else collectRefs(value, out)
    }
  }
  return out
}

function resolvePointer(doc, pointer) {
  return pointer
    .replace(/^#\//, '')
    .split('/')
    .reduce((node, part) => node?.[part], doc)
}

test('openapi.json is an OpenAPI 3.1 document covering every worker route', () => {
  assert.equal(openapi.openapi, '3.1.0')
  assert.ok(openapi.info.title)
  assert.ok(openapi.info.version)
  const paths = Object.keys(openapi.paths)
  for (const path of [
    '/healthz',
    '/v1/publications',
    '/v1/publications/{slug}',
    '/v1/publications/{slug}/sections',
    '/pdfs/{path}',
    '/pdfs-manifest.json',
    '/mcp',
    '/openapi.json',
    '/.well-known/mcp',
  ]) {
    assert.ok(paths.includes(path), `missing path ${path}`)
  }
  for (const ref of collectRefs(openapi)) {
    assert.ok(ref.startsWith('#/'), `unexpected external $ref ${ref}`)
    assert.ok(resolvePointer(openapi, ref) !== undefined, `unresolved $ref ${ref}`)
  }
})

test('GET /openapi.json serves the OpenAPI document', async () => {
  const res = await request('/openapi.json')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('Content-Type'), 'application/json; charset=utf-8')
  assert.deepEqual(await res.json(), openapi)
  const post = await request('/openapi.json', { method: 'POST' })
  assert.equal(post.status, 405)
})

test('GET /.well-known/mcp serves the MCP server card matching tools/list', async () => {
  const res = await request('/.well-known/mcp')
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), mcpServerCard)
  assert.equal(mcpServerCard.endpoint, '/mcp')
  assert.deepEqual(
    mcpServerCard.tools,
    MCP_TOOLS.map((tool) => tool.name),
  )
  assert.deepEqual(mcpServerCard.protocol_versions, [...MCP_SUPPORTED_PROTOCOL_VERSIONS].reverse())
})
