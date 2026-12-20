// Minimal MCP JSON-RPC 2.0 handler (POST /mcp) exposing two tools:
//   search_publications -> filtered/faceted list of compact summaries
//   get_publication     -> full canonical record (+ optional sections)

import type {
  ListResult, PublicationRecord, PublicationStore, SeriesRecord,
} from './types.ts'
import { ALL_STATUSES } from './types.ts'
import { validateListInput } from './query.ts'
import { SCHEMA_ID, SERVICE_VERSION } from './config.ts'
import { summarizeSections } from './sections.ts'

export const MCP_PROTOCOL_VERSION = '2025-03-26'
export const MCP_SUPPORTED_PROTOCOL_VERSIONS = [
  '2024-11-05',
  '2025-03-26',
  '2025-06-18',
]

export const MCP_TOOLS = [
  {
    name: 'search_publications',
    description:
      'Search and filter the OIML publications archive. Returns compact series summaries with nested edition identifiers plus facet counts. Use get_publication for the full record.',
    inputSchema: {
      type: 'object',
      properties: {
        q: {
          type: 'string',
          description: 'Free-text query matched against docids, titles (EN/FR/translations), scope, TC/SC and child records.',
        },
        doctype: {
          type: 'string',
          description: 'OIML doctype (recommendation, basic-publication, document, guide, expert-report, seminar-report, vocabulary) or comma-separated list.',
        },
        year: {
          type: 'integer',
          description: 'Four-digit publication year; matches any edition of the series.',
        },
        status: {
          type: 'string',
          enum: [...ALL_STATUSES],
          description: 'Edition status filter.',
        },
        tc: {
          type: 'string',
          description: 'Technical committee code, e.g. TC9 or TC16/SC2.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          default: 25,
          description: 'Maximum number of series records to return.',
        },
        offset: {
          type: 'integer',
          minimum: 0,
          default: 0,
          description: 'Number of matching series records to skip.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_publication',
    description:
      'Fetch one publication record by slug (series, edition, part or instance slug — e.g. r60, r60-2021, r60-1-2021, r60-1-2021-eng). Optionally include its direct sections.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: {
          type: 'string',
          description: 'Publication slug.',
        },
        includeSections: {
          type: 'boolean',
          default: false,
          description: 'Include direct child sections (editions/parts/instances) in the result.',
        },
      },
      required: ['slug'],
      additionalProperties: false,
    },
  },
]

type JsonRpcId = string | number | null

export interface JsonRpcResponse {
  jsonrpc: '2.0'
  id: JsonRpcId
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

export interface McpHttpResult {
  status: number
  body?: unknown
}

function rpcResult(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id, result }
}

function rpcError(id: JsonRpcId, code: number, message: string, data?: unknown): JsonRpcResponse {
  const error: { code: number; message: string; data?: unknown } = { code, message }
  if (data !== undefined) error.data = data
  return { jsonrpc: '2.0', id, error }
}

function summarizeSeries(record: SeriesRecord): Record<string, unknown> {
  const current = record.editions.find(e => e.slug === record.currentEdition) ?? record.editions[0]
  const out: Record<string, unknown> = {
    slug: record.slug,
    docid: record.docid,
    title: record.title,
    doctype: record.doctype,
    docnumber: record.docnumber,
    url: record.url,
    highPriority: Boolean(record.highPriority),
    editions: record.editions.map(e => ({
      slug: e.slug,
      docid: e.docid,
      year: e.year,
      status: e.status,
      ...(e.urn ? { urn: e.urn } : {}),
      ...(e.doi ? { doi: e.doi } : {}),
    })),
  }
  if (record.urn) out.urn = record.urn
  if (record.tc) out.tc = record.tc
  if (record.scope) out.scope = record.scope
  if (current) {
    out.year = current.year
    out.status = current.status
  }
  return out
}

function toolResult(structured: unknown): Record<string, unknown> {
  return {
    content: [{ type: 'text', text: JSON.stringify(structured, null, 2) }],
    structuredContent: structured,
    isError: false,
  }
}

function toolError(message: string, structured: unknown = { error: message }): Record<string, unknown> {
  return {
    content: [{ type: 'text', text: message }],
    structuredContent: structured,
    isError: true,
  }
}

async function callTool(
  name: unknown,
  args: unknown,
  store: PublicationStore | undefined,
): Promise<{ result?: unknown; error?: { code: number; message: string } }> {
  if (typeof name !== 'string' || !name) {
    return { error: { code: -32602, message: 'Invalid params: tool name is required' } }
  }
  if (args === undefined || args === null) args = {}
  if (typeof args !== 'object' || Array.isArray(args)) {
    return { error: { code: -32602, message: 'Invalid params: arguments must be an object' } }
  }
  const input = args as Record<string, unknown>

  if (name === 'search_publications') {
    const validated = validateListInput({
      q: input.q,
      doctype: input.doctype,
      year: input.year,
      status: input.status,
      tc: input.tc,
      limit: input.limit,
      offset: input.offset,
    })
    if (!validated.ok) {
      return { error: { code: -32602, message: `Invalid params: ${validated.message}` } }
    }
    if (!store) {
      return { error: { code: -32000, message: 'Publication store is not configured' } }
    }
    const result: ListResult = await store.list(validated.query)
    const structured = {
      schema: SCHEMA_ID,
      total: result.total,
      count: result.count,
      limit: result.limit,
      offset: result.offset,
      facets: result.facets,
      publications: result.items.map(summarizeSeries),
    }
    return { result: toolResult(structured) }
  }

  if (name === 'get_publication') {
    if (typeof input.slug !== 'string' || !input.slug.trim()) {
      return { error: { code: -32602, message: 'Invalid params: slug is required' } }
    }
    if (input.includeSections !== undefined && typeof input.includeSections !== 'boolean') {
      return { error: { code: -32602, message: 'Invalid params: includeSections must be a boolean' } }
    }
    if (!store) {
      return { error: { code: -32000, message: 'Publication store is not configured' } }
    }
    const found = await store.get(input.slug)
    if (!found) {
      return {
        result: toolError(
          `Publication not found: ${input.slug}`,
          { error: 'not_found', slug: input.slug },
        ),
      }
    }
    const structured: Record<string, unknown> = { publication: found.record }
    if (input.includeSections === true) {
      structured.sections = summarizeSections(found.record as PublicationRecord)
    }
    return { result: toolResult(structured) }
  }

  return { error: { code: -32602, message: `Invalid params: unknown tool ${name}` } }
}

async function handleMessage(
  message: unknown,
  store: PublicationStore | undefined,
): Promise<JsonRpcResponse | null> {
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return rpcError(null, -32600, 'Invalid Request')
  }
  const msg = message as Record<string, any>
  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id')
  const id: JsonRpcId = hasId ? (msg.id ?? null) : null
  if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return rpcError(hasId ? id : null, -32600, 'Invalid Request')
  }
  if (!hasId) return null // notification

  const method = msg.method
  const params = msg.params ?? {}

  if (method === 'initialize') {
    const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : ''
    const protocolVersion = MCP_SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
      ? requested
      : MCP_PROTOCOL_VERSION
    return rpcResult(id, {
      protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'oiml-publications', version: SERVICE_VERSION },
      instructions: 'Search the OIML publications archive (relaton metadata, PDFs, URNs and DOIs). Use search_publications to discover slugs and get_publication for full records.',
    })
  }

  if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
    return rpcResult(id, {})
  }

  if (method === 'ping') {
    return rpcResult(id, {})
  }

  if (method === 'tools/list') {
    return rpcResult(id, { tools: MCP_TOOLS })
  }

  if (method === 'tools/call') {
    if (!params || typeof params !== 'object' || Array.isArray(params)) {
      return rpcError(id, -32602, 'Invalid params: params must be an object')
    }
    const called = await callTool((params as any).name, (params as any).arguments, store)
    if (called.error) return rpcError(id, called.error.code, called.error.message)
    return rpcResult(id, called.result)
  }

  return rpcError(id, -32601, `Method not found: ${method}`)
}

/** Process a parsed JSON-RPC payload (single message or batch). */
export async function processMcpPayload(
  payload: unknown,
  store: PublicationStore | undefined,
): Promise<McpHttpResult> {
  if (Array.isArray(payload)) {
    if (payload.length === 0) {
      return { status: 200, body: rpcError(null, -32600, 'Invalid Request') }
    }
    const responses: JsonRpcResponse[] = []
    for (const item of payload) {
      const response = await handleMessage(item, store)
      if (response) responses.push(response)
    }
    if (responses.length === 0) return { status: 202 }
    return { status: 200, body: responses }
  }
  const response = await handleMessage(payload, store)
  if (response === null) return { status: 202 }
  return { status: 200, body: response }
}
