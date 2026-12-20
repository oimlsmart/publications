#!/usr/bin/env node
// Parse relaton-data-oiml YAML into the publications dataset and emit
// (optionally) a D1 seed SQL file.
//
// Usage:
//   node worker/scripts/ingest.mjs \
//     --data-dir relaton-data-oiml/data \
//     --pdfs-dir pdfs \
//     --out worker/dist/dataset.json \
//     --sql worker/dist/seed.sql
//
// With no --out/--sql the dataset JSON is written to stdout and a summary to
// stderr. Requires the site's yaml dependency (npm install in site/).

import {
  existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import {
  buildDatasetFromEntries, buildPdfIndex,
} from '../src/relaton.ts'
import { seriesSearchText } from '../src/query.ts'
import { DATASET_SCHEMA_ID } from '../src/config.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..')
const DEFAULT_DATA_DIR = join(REPO_ROOT, 'relaton-data-oiml', 'data')
const DEFAULT_PDFS_DIR = join(REPO_ROOT, 'pdfs')

export const USAGE = `Usage: node worker/scripts/ingest.mjs [options]

Options:
  --data-dir <path>    relaton-data-oiml data directory (default: ${DEFAULT_DATA_DIR})
  --pdfs-dir <path>    mirrored PDFs directory (default: ${DEFAULT_PDFS_DIR})
  --out <path>         write dataset JSON to this path
  --sql <path>         write D1 seed SQL to this path
  --base-url <url>     canonical base URL baked into record URLs
  --generated-at <iso> fixed generation timestamp (for reproducible output)
  --no-pdfs            skip scanning the PDFs directory
  -h, --help           show this help

With neither --out nor --sql, dataset JSON is written to stdout.
`

export function loadYamlParser() {
  try {
    const require = createRequire(join(REPO_ROOT, 'site', 'package.json'))
    const { parse } = require('yaml')
    if (typeof parse !== 'function') throw new Error('yaml.parse is unavailable')
    return parse
  } catch (err) {
    throw new Error(`cannot load the site's yaml dependency (run npm install in site/): ${err.message}`)
  }
}

export function parseDataDirectory(dataDir) {
  if (!existsSync(dataDir)) throw new Error(`data directory not found: ${dataDir}`)
  const parse = loadYamlParser()
  const files = readdirSync(dataDir).filter(f => f.endsWith('.yaml')).sort()
  const entries = []
  let parseErrors = 0
  for (const file of files) {
    let yaml
    try {
      yaml = parse(readFileSync(join(dataDir, file), 'utf8'))
    } catch {
      parseErrors++
      continue
    }
    if (!yaml || typeof yaml !== 'object') continue
    entries.push({ file, yaml })
  }
  return { entries, filesRead: files.length, parseErrors }
}

export function scanPdfEntries(pdfsDir) {
  if (!existsSync(pdfsDir)) return []
  const out = []
  const stack = ['']
  while (stack.length > 0) {
    const rel = stack.pop()
    const abs = join(pdfsDir, rel)
    let entries
    try {
      entries = readdirSync(abs, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      const childAbs = join(pdfsDir, childRel)
      let st
      try {
        st = statSync(childAbs)
      } catch {
        continue
      }
      if (st.isDirectory()) stack.push(childRel)
      else if (entry.name.toLowerCase().endsWith('.pdf')) {
        out.push({ path: childRel, size: st.size })
      }
    }
  }
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return out
}

export function ingestDirectory(options = {}) {
  const dataDir = options.dataDir ?? DEFAULT_DATA_DIR
  const pdfsDir = options.pdfsDir ?? DEFAULT_PDFS_DIR
  const parsed = parseDataDirectory(dataDir)
  let pdfIndex = new Map()
  let pdfCount = 0
  if (options.includePdfs !== false && existsSync(pdfsDir)) {
    const pdfEntries = scanPdfEntries(pdfsDir)
    pdfCount = pdfEntries.length
    pdfIndex = buildPdfIndex(pdfEntries)
  }
  const dataset = buildDatasetFromEntries(parsed.entries, {
    pdfIndex,
    baseUrl: options.baseUrl,
    generatedAt: options.generatedAt,
  })
  return {
    dataset,
    filesRead: parsed.filesRead,
    parseErrors: parsed.parseErrors,
    pdfCount,
  }
}

function sqlValue(value) {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL'
  if (typeof value === 'boolean') return value ? '1' : '0'
  return `'${String(value).replace(/'/g, "''")}'`
}

function emitInserts(out, table, columns, rows) {
  if (rows.length === 0) return
  const maxRows = 50
  const maxChars = 60000
  let batch = []
  let size = 0
  const flush = () => {
    if (batch.length === 0) return
    out.push(`INSERT INTO ${table} (${columns.join(', ')}) VALUES\n${batch.join(',\n')};`)
    batch = []
    size = 0
  }
  for (const row of rows) {
    const tuple = `(${row.map(sqlValue).join(', ')})`
    if (batch.length > 0 && (batch.length >= maxRows || size + tuple.length > maxChars)) flush()
    batch.push(tuple)
    size += tuple.length
  }
  flush()
}

function titleEng(record) {
  return record.titles?.eng ?? null
}

function titleFra(record) {
  return record.titles?.fra ?? null
}

function titleFtsOf(series) {
  const vals = []
  const addTitles = (titles) => {
    for (const v of Object.values(titles ?? {})) if (v) vals.push(String(v))
  }
  addTitles(series.titles)
  for (const ed of series.editions) {
    addTitles(ed.titles)
    vals.push(ed.docid)
    for (const part of ed.parts) {
      addTitles(part.titles)
      vals.push(part.docid)
    }
  }
  return [...new Set(vals)].join(' ')
}

function instanceRow(instance, editionSlug, partSlug, workSlug) {
  return [
    instance.slug,
    editionSlug,
    partSlug ?? null,
    workSlug,
    instance.docid,
    instance.language,
    instance.sourceUrl ?? null,
    instance.pdfPath ?? null,
    instance.pdfKey ?? null,
    instance.size ?? null,
    instance.publishedAt ?? null,
    instance.doi ?? null,
    instance.doiSource ?? null,
    instance.urn ?? null,
    JSON.stringify(instance.relations ?? []),
  ]
}

const WORK_COLUMNS = [
  'slug', 'key', 'docid', 'doctype', 'docnumber', 'docnumber_num',
  'title_eng', 'title_fra', 'titles_json', 'scope', 'tc', 'high_priority',
  'urn', 'current_edition_slug', 'title_fts', 'search_text', 'document_json',
]

const EDITION_COLUMNS = [
  'slug', 'work_slug', 'docid', 'year', 'status', 'title_eng', 'title_fra',
  'titles_json', 'scope', 'tc', 'doi', 'doi_source', 'urn', 'published_at',
  'high_priority', 'sustainability_framework', 'relations_json',
]

const PART_COLUMNS = [
  'slug', 'edition_slug', 'work_slug', 'docid', 'part_number',
  'title_eng', 'title_fra', 'titles_json', 'scope', 'status',
  'doi', 'doi_source', 'urn', 'relations_json',
]

const INSTANCE_COLUMNS = [
  'slug', 'edition_slug', 'part_slug', 'work_slug', 'docid', 'language',
  'source_url', 'pdf_path', 'r2_key', 'file_size', 'published_at',
  'doi', 'doi_source', 'urn', 'relations_json',
]

/** Build the D1 seed SQL (data-only; apply schema.sql first). */
export function buildSql(dataset) {
  const out = []
  out.push('-- OIML publications D1 seed generated by worker/scripts/ingest.mjs')
  out.push(`-- dataset schema: ${dataset.schema ?? DATASET_SCHEMA_ID}`)
  out.push(`-- generated: ${dataset.generated ?? ''}`)
  out.push('-- Apply worker/schema.sql before this file.')
  out.push('')
  out.push('DELETE FROM instances;')
  out.push('DELETE FROM parts;')
  out.push('DELETE FROM editions;')
  out.push('DELETE FROM works;')
  out.push('')

  const workRows = []
  const editionRows = []
  const partRows = []
  const instanceRows = []

  for (const series of dataset.series) {
    const searchText = seriesSearchText(series)
    workRows.push([
      series.slug,
      series.key,
      series.docid,
      series.doctype,
      series.docnumber,
      Number.parseInt(series.docnumber, 10) || 0,
      titleEng(series),
      titleFra(series),
      JSON.stringify(series.titles ?? {}),
      series.scope ?? null,
      series.tc ?? null,
      series.highPriority ? 1 : 0,
      series.urn ?? null,
      series.currentEdition ?? null,
      titleFtsOf(series),
      searchText,
      JSON.stringify(series),
    ])
    for (const ed of series.editions) {
      editionRows.push([
        ed.slug,
        series.slug,
        ed.docid,
        ed.year,
        ed.status,
        titleEng(ed),
        titleFra(ed),
        JSON.stringify(ed.titles ?? {}),
        ed.scope ?? null,
        ed.tc ?? null,
        ed.doi ?? null,
        ed.doiSource ?? null,
        ed.urn ?? null,
        ed.publishedAt ?? null,
        ed.highPriority ? 1 : 0,
        ed.sustainabilityFramework ?? null,
        JSON.stringify(ed.relations ?? []),
      ])
      for (const part of ed.parts) {
        partRows.push([
          part.slug,
          ed.slug,
          series.slug,
          part.docid,
          part.partNumber,
          titleEng(part),
          titleFra(part),
          JSON.stringify(part.titles ?? {}),
          part.scope ?? null,
          part.status,
          part.doi ?? null,
          part.doiSource ?? null,
          part.urn ?? null,
          JSON.stringify(part.relations ?? []),
        ])
        for (const inst of part.instances) {
          instanceRows.push(instanceRow(inst, ed.slug, part.slug, series.slug))
        }
      }
      for (const inst of ed.instances) {
        instanceRows.push(instanceRow(inst, ed.slug, null, series.slug))
      }
    }
  }

  emitInserts(out, 'works', WORK_COLUMNS, workRows)
  out.push('')
  emitInserts(out, 'editions', EDITION_COLUMNS, editionRows)
  out.push('')
  emitInserts(out, 'parts', PART_COLUMNS, partRows)
  out.push('')
  emitInserts(out, 'instances', INSTANCE_COLUMNS, instanceRows)
  out.push('')
  return out.join('\n')
}

export function parseArgs(argv) {
  const opts = {
    dataDir: DEFAULT_DATA_DIR,
    pdfsDir: DEFAULT_PDFS_DIR,
    out: null,
    sql: null,
    baseUrl: undefined,
    generatedAt: undefined,
    includePdfs: true,
    help: false,
  }
  const valueFor = (arg, index) => {
    if (arg.includes('=')) return [arg.slice(arg.indexOf('=') + 1), index]
    const next = argv[index + 1]
    if (next === undefined) throw new Error(`missing value for ${arg}`)
    return [next, index + 1]
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const key = arg.split('=')[0]
    if (key === '-h' || key === '--help') opts.help = true
    else if (key === '--no-pdfs') opts.includePdfs = false
    else if (key === '--data-dir') { const [v, ni] = valueFor(arg, i); opts.dataDir = resolve(v); i = ni }
    else if (key === '--pdfs-dir') { const [v, ni] = valueFor(arg, i); opts.pdfsDir = resolve(v); i = ni }
    else if (key === '--out') { const [v, ni] = valueFor(arg, i); opts.out = resolve(v); i = ni }
    else if (key === '--sql') { const [v, ni] = valueFor(arg, i); opts.sql = resolve(v); i = ni }
    else if (key === '--base-url') { const [v, ni] = valueFor(arg, i); opts.baseUrl = v; i = ni }
    else if (key === '--generated-at') { const [v, ni] = valueFor(arg, i); opts.generatedAt = v; i = ni }
    else throw new Error(`unknown option: ${arg}`)
  }
  return opts
}

export async function main(argv = process.argv.slice(2)) {
  let opts
  try {
    opts = parseArgs(argv)
  } catch (err) {
    console.error(`[ingest] ${err.message}\n\n${USAGE}`)
    process.exitCode = 2
    return
  }
  if (opts.help) {
    process.stdout.write(USAGE)
    return
  }
  const result = ingestDirectory(opts)
  const { dataset } = result
  if (!opts.out && !opts.sql) {
    process.stdout.write(`${JSON.stringify(dataset, null, 2)}\n`)
  }
  if (opts.out) {
    mkdirSync(dirname(opts.out), { recursive: true })
    writeFileSync(opts.out, `${JSON.stringify(dataset)}\n`)
  }
  if (opts.sql) {
    const sql = buildSql(dataset)
    mkdirSync(dirname(opts.sql), { recursive: true })
    writeFileSync(opts.sql, sql)
  }
  const s = dataset.stats
  console.error(
    `[ingest] files=${result.filesRead} parseErrors=${result.parseErrors} pdfs=${result.pdfCount} `
    + `series=${s.totalSeries} editions=${s.totalEditions} parts=${s.totalParts} instances=${s.totalInstances}`
    + (opts.out ? ` out=${opts.out}` : '')
    + (opts.sql ? ` sql=${opts.sql}` : ''),
  )
}

const invokedDirectly = process.argv[1]
  && pathToFileURL(resolve(process.argv[1])).href === import.meta.url
if (invokedDirectly) {
  main().catch(err => {
    console.error(err?.stack ?? String(err))
    process.exitCode = 1
  })
}
