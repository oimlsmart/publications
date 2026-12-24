// Cloudflare Worker entrypoint for the OIML publications API.
//
// Routes:
//   GET  /healthz
//   GET  /v1/publications                (q, doctype, year, status, tc, limit, offset; facets)
//   GET  /v1/publications/:slug          (series, edition, part or instance)
//   GET  /v1/publications/:slug/sections (JSON / JSON-LD / Turtle / BibTeX / RIS)
//   GET  /pdfs/*                         (R2 PDF streaming with Range/ETag)
//   POST /mcp                            (JSON-RPC 2.0; MCP tools search_publications, get_publication)
//
// The store comes from the D1 binding `DB`; tests inject a MemoryStore via
// createFetchHandler({ store }).

import type {
  Found, ListResult, PublicationStore,
} from './types.ts'
import { parseListQuery } from './query.ts'
import { D1Store, type D1DatabaseLike } from './d1-store.ts'
import { sectionsOf, summarizeSections } from './sections.ts'
import {
  FORMAT_CONTENT_TYPE, negotiateFormat, toBibTeX, toJsonLdDocument,
  toJsonLdGraph, toRis, toTurtle,
} from './serialize.ts'
import { processMcpPayload } from './mcp.ts'
import { SCHEMA_ID, SERVICE_NAME, SERVICE_VERSION } from './config.ts'
import { handlePdfRequest, type PdfRightsMetadata, type R2Bucket } from './pdfs.ts'
import openapi from '../openapi.json' with { type: 'json' }
import mcpServerCard from '../mcp-server-card.json' with { type: 'json' }

export interface Env {
  DB?: D1DatabaseLike
  PUBLIC_BASE_URL?: string
  PDFS?: R2Bucket
  PDF_PUBLIC_ACCESS?: string
  PDF_RIGHTS?: string
  PDF_LICENSE?: string
  PDF_OWNER?: string
  ASSETS?: AssetFetcher
}

/** Workers Static Assets binding. */
export interface AssetFetcher {
  fetch(request: Request): Promise<Response>
}

export interface HandlerOptions {
  store?: PublicationStore
}

export interface RequestOptions {
  pdfs?: R2Bucket
  pdfPublicAccess?: boolean
  pdfRights?: Partial<PdfRightsMetadata>
  assets?: AssetFetcher
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Range, If-None-Match, If-Match, If-Range',
  'Access-Control-Expose-Headers':
    'ETag, Content-Range, Accept-Ranges, Content-Length, X-OIML-Rights, X-OIML-License, X-OIML-Distribution, X-Content-Type-Options',
}

function stripPublicationsPrefix(pathname: string): string {
  if (pathname === '/publications') return '/'
  if (pathname.startsWith('/publications/')) return pathname.slice('/publications'.length)
  return pathname
}

function jsonResponse(
  body: unknown,
  status = 200,
  cacheControl = 'public, max-age=300',
  extraHeaders: Record<string, string> = {},
): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': cacheControl,
    ...CORS_HEADERS,
    ...extraHeaders,
  })
  return new Response(`${JSON.stringify(body, null, 2)}\n`, { status, headers })
}

function textResponse(
  body: string,
  status: number,
  contentType: string,
  cacheControl = 'public, max-age=300',
): Response {
  const headers = new Headers({
    'Content-Type': contentType,
    'Cache-Control': cacheControl,
    ...CORS_HEADERS,
  })
  return new Response(body, { status, headers })
}

function errorResponse(status: number, error: string, message: string, extraHeaders: Record<string, string> = {}): Response {
  return jsonResponse({ error, message }, status, 'no-store', extraHeaders)
}

function methodNotAllowed(allow: string): Response {
  return errorResponse(405, 'method_not_allowed', `Method not allowed (allowed: ${allow})`, { Allow: allow })
}

function normalizePath(pathname: string): string {
  if (pathname.length > 1) return pathname.replace(/\/+$/, '')
  return pathname
}

function decodeSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment)
  } catch {
    return null
  }
}

function storeMissingResponse(): Response {
  return errorResponse(
    503,
    'service_unavailable',
    'Publication storage is not configured (bind a D1 database as DB)',
  )
}

function healthPayload(store: PublicationStore | undefined): Record<string, unknown> {
  let storage = 'unconfigured'
  if (store) storage = store instanceof D1Store ? 'd1' : 'memory'
  return {
    status: 'ok',
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    schema: SCHEMA_ID,
    storage,
  }
}

async function handleList(url: URL, store: PublicationStore | undefined): Promise<Response> {
  if (!store) return storeMissingResponse()
  const parsed = parseListQuery(url.searchParams)
  if (!parsed.ok) return errorResponse(400, parsed.error, parsed.message)
  const result: ListResult = await store.list(parsed.query)
  return jsonResponse({
    schema: SCHEMA_ID,
    generated: new Date().toISOString(),
    count: result.count,
    total: result.total,
    limit: result.limit,
    offset: result.offset,
    facets: result.facets,
    publications: result.items,
  })
}

async function handleDetail(
  request: Request,
  url: URL,
  slug: string,
  store: PublicationStore | undefined,
): Promise<Response> {
  if (!store) return storeMissingResponse()
  if (!slug) return errorResponse(400, 'bad_request', 'slug is required')
  const found: Found | null = await store.get(slug)
  if (!found) return errorResponse(404, 'not_found', `Publication not found: ${slug}`)

  const negotiated = negotiateFormat(
    url.searchParams.get('format'),
    request.headers.get('accept'),
    { allowed: ['json', 'jsonld'], defaultFormat: 'json' },
  )
  if (!negotiated.ok) return errorResponse(400, 'bad_request', negotiated.message)

  if (negotiated.format === 'jsonld') {
    return textResponse(
      `${JSON.stringify(toJsonLdDocument(found.record), null, 2)}\n`,
      200,
      FORMAT_CONTENT_TYPE.jsonld,
    )
  }
  return jsonResponse(found.record)
}

async function handleSections(
  request: Request,
  url: URL,
  slug: string,
  store: PublicationStore | undefined,
): Promise<Response> {
  if (!store) return storeMissingResponse()
  if (!slug) return errorResponse(400, 'bad_request', 'slug is required')
  const found = await store.get(slug)
  if (!found) return errorResponse(404, 'not_found', `Publication not found: ${slug}`)

  const negotiated = negotiateFormat(
    url.searchParams.get('format'),
    request.headers.get('accept'),
    { allowed: ['json', 'jsonld', 'turtle', 'bibtex', 'ris'], defaultFormat: 'json' },
  )
  if (!negotiated.ok) return errorResponse(400, 'bad_request', negotiated.message)

  const sections = sectionsOf(found.record)
  const format = negotiated.format
  if (format === 'json') {
    const body: Record<string, unknown> = {
      schema: SCHEMA_ID,
      slug: found.record.slug,
      level: found.record.level,
      count: sections.length,
      sections: summarizeSections(found.record),
    }
    if (found.record.urn) body.urn = found.record.urn
    return jsonResponse(body)
  }
  if (format === 'jsonld') {
    return textResponse(
      `${JSON.stringify(toJsonLdGraph(found.record, sections), null, 2)}\n`,
      200,
      FORMAT_CONTENT_TYPE.jsonld,
    )
  }
  if (format === 'turtle') {
    return textResponse(toTurtle(found.record, sections), 200, FORMAT_CONTENT_TYPE.turtle)
  }
  if (format === 'bibtex') {
    return textResponse(toBibTeX([found.record, ...sections]), 200, FORMAT_CONTENT_TYPE.bibtex)
  }
  return textResponse(toRis([found.record, ...sections]), 200, FORMAT_CONTENT_TYPE.ris)
}

async function handlePublications(
  request: Request,
  url: URL,
  path: string,
  store: PublicationStore | undefined,
): Promise<Response> {
  if (path === '/v1/publications') return handleList(url, store)

  const rest = path.slice('/v1/publications/'.length)
  if (!rest) return handleList(url, store)
  const segments = rest.split('/')
  if (segments.length === 1) {
    const slug = decodeSegment(segments[0])
    if (slug === null) return errorResponse(400, 'bad_request', 'malformed slug')
    return handleDetail(request, url, slug, store)
  }
  if (segments.length === 2 && segments[1] === 'sections') {
    const slug = decodeSegment(segments[0])
    if (slug === null) return errorResponse(400, 'bad_request', 'malformed slug')
    return handleSections(request, url, slug, store)
  }
  return errorResponse(404, 'not_found', `No route for ${path}`)
}

async function handleMcpHttp(request: Request, store: PublicationStore | undefined): Promise<Response> {
  let text: string
  try {
    text = await request.text()
  } catch {
    return jsonResponse({
      jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' },
    }, 400, 'no-store')
  }
  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch {
    return jsonResponse({
      jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' },
    }, 400, 'no-store')
  }
  const result = await processMcpPayload(payload, store)
  if (result.body === undefined) {
    const headers = new Headers({ 'Cache-Control': 'no-store', ...CORS_HEADERS })
    return new Response(null, { status: result.status, headers })
  }
  return jsonResponse(result.body, result.status, 'no-store')
}

export async function handleRequest(
  request: Request,
  store: PublicationStore | undefined,
  options: RequestOptions = {},
): Promise<Response> {
  const method = request.method.toUpperCase()
  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS })
  }
  if (method === 'HEAD') {
    const getRequest = new Request(request.url, { method: 'GET', headers: request.headers })
    const res = await handleRequest(getRequest, store, options)
    return new Response(null, { status: res.status, headers: res.headers })
  }

  const url = new URL(request.url)
  const strippedPath = stripPublicationsPrefix(url.pathname)
  const path = normalizePath(strippedPath)
  let routedRequest = request
  if (strippedPath !== url.pathname) {
    const routedUrl = new URL(url.toString())
    routedUrl.pathname = strippedPath
    routedRequest = new Request(routedUrl.toString(), request)
  }

  if (path === '/pdfs-manifest.json') {
    if (!options.pdfs) return errorResponse(503, 'service_unavailable', 'R2 PDF storage is not configured')
    try {
      const obj = await options.pdfs.get('manifests/pdfs-manifest.json')
      if (!obj) return errorResponse(404, 'not_found', 'PDF manifest not found')
      const body = obj.body ? await new Response(obj.body).text() : await obj.text()
      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=300',
          ...CORS_HEADERS,
        },
      })
    } catch {
      return errorResponse(503, 'service_unavailable', 'R2 PDF storage unavailable')
    }
  }
  if (path === '/pdfs' || path.startsWith('/pdfs/')) {
    return handlePdfRequest(routedRequest, {
      bucket: options.pdfs,
      publicAccess: options.pdfPublicAccess,
      rights: options.pdfRights,
      corsHeaders: CORS_HEADERS,
    })
  }

  if (path === '/openapi.json') {
    if (method !== 'GET') return methodNotAllowed('GET, HEAD')
    return jsonResponse(openapi)
  }

  if (path === '/.well-known/mcp') {
    if (method !== 'GET') return methodNotAllowed('GET, HEAD')
    return jsonResponse(mcpServerCard)
  }

  if (path === '/healthz') {
    if (method !== 'GET') return methodNotAllowed('GET, HEAD')
    return jsonResponse(healthPayload(store), 200, 'no-store')
  }

  if (path === '/mcp') {
    if (method !== 'POST') return methodNotAllowed('POST')
    return handleMcpHttp(request, store)
  }

  if (path === '/v1/publications' || path.startsWith('/v1/publications/')) {
    if (method !== 'GET') return methodNotAllowed('GET, HEAD')
    return handlePublications(request, url, path, store)
  }

  if ((method === 'GET' || method === 'HEAD') && options.assets) {
    const first = path.split('/').filter(Boolean)[0] ?? ''
    const apiFirst = ['v1', 'pdfs', 'pdfs-manifest.json', 'mcp', 'healthz', 'openapi.json'].includes(first)
      || path === '/.well-known/mcp'
    if (!apiFirst) {
      const assetUrl = new URL(`${strippedPath || '/'}${url.search}`, request.url)
      const res = await options.assets.fetch(new Request(assetUrl.toString(), request))
      const location = res.headers.get('location')
      const prefixed = strippedPath !== url.pathname
      if (location && (prefixed || res.status === 307)) {
        const headers = new Headers(res.headers)
        if (prefixed) {
          // Keep asset redirects inside the mounted /publications prefix.
          const target = new URL(location, assetUrl)
          headers.set('location', `/publications${target.pathname}${target.search}${target.hash}`)
        }
        // Assets answer canonical trailing-slash redirects with 307; the site
        // has always advertised them as permanent (308).
        const status = res.status === 307 ? 308 : res.status
        return new Response(res.body, { status, statusText: res.statusText, headers })
      }
      return res
    }
  }

  return errorResponse(404, 'not_found', `No route for ${method} ${url.pathname}`)
}

function parsePublicAccess(value: string | undefined): boolean {
  return String(value ?? '').trim().toLowerCase() === 'true'
}

export function createFetchHandler(options: HandlerOptions = {}) {
  return async function fetch(request: Request, env: Env = {}): Promise<Response> {
    const store = options.store ?? (env.DB ? new D1Store(env.DB) : undefined)
    const pdfRights: Partial<PdfRightsMetadata> = {}
    if (env.PDF_RIGHTS) pdfRights.rights = env.PDF_RIGHTS
    if (env.PDF_LICENSE) pdfRights.license = env.PDF_LICENSE
    if (env.PDF_OWNER) pdfRights.owner = env.PDF_OWNER
    return handleRequest(request, store, {
      pdfs: env.PDFS,
      pdfPublicAccess: parsePublicAccess(env.PDF_PUBLIC_ACCESS),
      pdfRights,
      assets: env.ASSETS,
    })
  }
}

export default {
  fetch: createFetchHandler(),
}
