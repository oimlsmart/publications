#!/usr/bin/env node
// Mirror pdfs/ into the R2 bucket used by the publications API.
//
// Dry-run is the default and needs no credentials:
//   node worker/scripts/upload-pdfs.mjs --pdfs-dir pdfs \
//     --manifest worker/dist/pdfs-manifest.json [--checksums]
//
// Apply (requires Cloudflare credentials via `wrangler login`/CLOUDFLARE_API_TOKEN,
// or AWS-compatible R2 keys + R2_ENDPOINT for --tool aws):
//   node worker/scripts/upload-pdfs.mjs --apply --bucket oiml-publications-pdfs
//   node worker/scripts/upload-pdfs.mjs --apply --tool aws
//
// Object keys are `<prefix>/<relative-path-under-pdfs>` (default prefix
// "pdfs"), matching instance.pdfKey emitted by scripts/ingest.mjs.

import {
  createReadStream, existsSync, mkdirSync, readdirSync, statSync, writeFileSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..')
const DEFAULT_PDFS_DIR = join(REPO_ROOT, 'pdfs')
const DEFAULT_BUCKET = 'oiml-publications-pdfs'
const DEFAULT_PREFIX = 'pdfs'

export const USAGE = `Usage: node worker/scripts/upload-pdfs.mjs [options]

Options:
  --pdfs-dir <path>   local PDF mirror (default: ${DEFAULT_PDFS_DIR})
  --bucket <name>     R2 bucket name (default: ${DEFAULT_BUCKET})
  --prefix <key>      R2 key prefix (default: ${DEFAULT_PREFIX})
  --manifest <path>   write a JSON upload manifest (sizes, optional sha256)
  --checksums         include sha256 in the manifest (dry-run friendly)
  --limit <n>         process only the first n PDFs
  --apply             perform uploads (default is dry-run)
  --tool <name>       upload backend: wrangler (default) or aws
  -h, --help          show this help

Environment when --apply:
  wrangler: CLOUDFLARE_API_TOKEN (or a prior \`wrangler login\`)
  aws:      AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, R2_ENDPOINT
            (endpoint like https://<account_id>.r2.cloudflarestorage.com)
`

export function scanPdfs(pdfsDir) {
  if (!existsSync(pdfsDir)) throw new Error(`pdfs directory not found: ${pdfsDir}`)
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
        out.push({ relativePath: childRel, absolutePath: childAbs, size: st.size })
      }
    }
  }
  out.sort((a, b) => (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0))
  return out
}

export function buildKey(prefix, relativePath) {
  const cleanPrefix = String(prefix ?? '').replace(/^\/+|\/+$/g, '')
  const cleanRel = String(relativePath).replace(/^\/+/, '')
  return cleanPrefix ? `${cleanPrefix}/${cleanRel}` : cleanRel
}

function parseArgs(argv) {
  const opts = {
    pdfsDir: DEFAULT_PDFS_DIR,
    bucket: DEFAULT_BUCKET,
    prefix: DEFAULT_PREFIX,
    manifest: null,
    checksums: false,
    limit: null,
    apply: false,
    tool: 'wrangler',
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
    else if (key === '--apply') opts.apply = true
    else if (key === '--checksums') opts.checksums = true
    else if (key === '--pdfs-dir') { const [v, ni] = valueFor(arg, i); opts.pdfsDir = resolve(v); i = ni }
    else if (key === '--bucket') { const [v, ni] = valueFor(arg, i); opts.bucket = v; i = ni }
    else if (key === '--prefix') { const [v, ni] = valueFor(arg, i); opts.prefix = v; i = ni }
    else if (key === '--manifest') { const [v, ni] = valueFor(arg, i); opts.manifest = resolve(v); i = ni }
    else if (key === '--limit') { const [v, ni] = valueFor(arg, i); opts.limit = parseInt(v, 10); i = ni }
    else if (key === '--tool') { const [v, ni] = valueFor(arg, i); opts.tool = v; i = ni }
    else throw new Error(`unknown option: ${arg}`)
  }
  if (opts.limit !== null && (!Number.isInteger(opts.limit) || opts.limit < 1)) {
    throw new Error('--limit must be a positive integer')
  }
  if (opts.tool !== 'wrangler' && opts.tool !== 'aws') {
    throw new Error('--tool must be wrangler or aws')
  }
  return opts
}

function sha256File(path) {
  return new Promise((resolveHash, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    stream.on('data', chunk => hash.update(chunk))
    stream.on('end', () => resolveHash(hash.digest('hex')))
    stream.on('error', reject)
  })
}

function formatBytes(n) {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`
  return `${(n / (1024 * 1024)).toFixed(1)} MiB`
}

async function applyWrangler(files, bucket) {
  for (const file of files) {
    const target = `${bucket}/${file.key}`
    process.stderr.write(`upload ${target} (${formatBytes(file.size)})\n`)
    const res = spawnSync(
      'npx',
      ['wrangler', 'r2', 'object', 'put', target, '--file', file.absolutePath, '--remote'],
      { stdio: 'inherit' },
    )
    if (res.error) throw res.error
    if (res.status !== 0) {
      throw new Error(`wrangler r2 object put failed for ${file.key} (exit ${res.status})`)
    }
  }
}

function applyAws(pdfsDir, bucket, prefix) {
  const endpoint = process.env.R2_ENDPOINT
  if (!endpoint) throw new Error('R2_ENDPOINT is required for --tool aws')
  if (!process.env.AWS_ACCESS_KEY_ID || !process.env.AWS_SECRET_ACCESS_KEY) {
    throw new Error('AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY are required for --tool aws')
  }
  const destination = `s3://${bucket}${prefix ? `/${prefix.replace(/^\/+|\/+$/g, '')}` : ''}/`
  const res = spawnSync(
    'aws',
    ['s3', 'sync', pdfsDir, destination, '--endpoint-url', endpoint, '--only-show-errors'],
    { stdio: 'inherit' },
  )
  if (res.error) throw res.error
  if (res.status !== 0) throw new Error(`aws s3 sync failed (exit ${res.status})`)
}

export async function main(argv = process.argv.slice(2)) {
  let opts
  try {
    opts = parseArgs(argv)
  } catch (err) {
    console.error(`[upload-pdfs] ${err.message}\n\n${USAGE}`)
    process.exitCode = 2
    return
  }
  if (opts.help) {
    process.stdout.write(USAGE)
    return
  }

  const scanned = scanPdfs(opts.pdfsDir)
  const limited = opts.limit ? scanned.slice(0, opts.limit) : scanned
  const files = limited.map(f => ({
    ...f,
    key: buildKey(opts.prefix, f.relativePath),
    bucket: opts.bucket,
  }))

  if (opts.checksums) {
    for (const file of files) {
      file.sha256 = await sha256File(file.absolutePath)
    }
  }

  const totalBytes = files.reduce((sum, f) => sum + f.size, 0)
  console.log(
    `[upload-pdfs] ${opts.apply ? 'apply' : 'dry-run'}: ${files.length} PDFs, ${formatBytes(totalBytes)}, `
    + `bucket=${opts.bucket}, prefix=${opts.prefix || '(none)'}, tool=${opts.tool}`,
  )
  for (const file of files.slice(0, 10)) {
    console.log(`  ${file.key}${file.sha256 ? ` sha256=${file.sha256}` : ''}`)
  }
  if (files.length > 10) console.log(`  ... and ${files.length - 10} more`)

  if (opts.manifest) {
    const manifest = {
      bucket: opts.bucket,
      prefix: opts.prefix,
      generated: new Date().toISOString(),
      count: files.length,
      totalBytes,
      files: files.map(f => ({
        key: f.key,
        path: f.relativePath,
        size: f.size,
        ...(f.sha256 ? { sha256: f.sha256 } : {}),
      })),
    }
    mkdirSync(dirname(opts.manifest), { recursive: true })
    writeFileSync(opts.manifest, `${JSON.stringify(manifest, null, 2)}\n`)
    console.log(`[upload-pdfs] manifest written: ${opts.manifest}`)
  }

  if (!opts.apply) {
    console.log('[upload-pdfs] dry-run only; pass --apply to upload (no credentials were needed for this run).')
    return
  }

  if (opts.tool === 'wrangler') {
    await applyWrangler(files, opts.bucket)
  } else {
    applyAws(opts.pdfsDir, opts.bucket, opts.prefix)
  }
  console.log('[upload-pdfs] upload complete')
}

const invokedDirectly = process.argv[1]
  && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) {
  main().catch(err => {
    console.error(`[upload-pdfs] ${err?.message ?? err}`)
    process.exitCode = 1
  })
}
