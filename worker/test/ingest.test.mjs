import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { buildSql, ingestDirectory, parseArgs } from '../scripts/ingest.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const WORKER_ROOT = join(HERE, '..')
const REPO_ROOT = join(WORKER_ROOT, '..')

const WORK_YAML = `---
id: R99-2020
docnumber: '99'
title:
  - language: eng
    content: "Measurement officer's handbook & guide"
docidentifier:
  - content: OIML R 99:2020
    type: OIML
    primary: true
date:
  - type: published
    from: '2020-01-01'
contributor:
  - role:
      - type: publisher
    organization:
      name:
        - content: International Organization of Legal Metrology
      abbreviation:
        content: OIML
  - role:
      - type: author
    organization:
      name:
        - content: International Organization of Legal Metrology
      subdivision:
        - name:
            - content: Technical Committee 7
          identifier:
            - content: TC7
              type: technical-committee
      abbreviation:
        content: OIML
language: [eng]
status:
  stage:
    content: in-force
ext:
  doctype:
    content: recommendation
  flavor: oiml
`

const INSTANCE_YAML = `---
id: R99-2020-eng
docnumber: '99'
title:
  - language: eng
    content: "Measurement officer's handbook & guide"
source:
  - type: website
    content: https://example.org/files/r099-e20.pdf
docidentifier:
  - content: OIML R 99:2020 (E)
    type: OIML
    primary: true
date:
  - type: published
    from: '2020-01-01'
language: [eng]
status:
  stage:
    content: in-force
relation:
  - type: instanceOf
    bibitem:
      docidentifier:
        - content: OIML R 99:2020
          type: OIML
ext:
  doctype:
    content: recommendation
`

const EXCLUDED_YAML = `---
id: Bulletin-1960-02-01
docidentifier:
  - content: OIML Bulletin 1960-02-01
    type: OIML
    primary: true
ext:
  doctype:
    content: article
`

const PDF_BYTES = '%PDF-1.4\n% dummy fixture\n'

function makeTempCorpus(t) {
  const root = mkdtempSync(join(tmpdir(), 'oiml-worker-ingest-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dataDir = join(root, 'data')
  const pdfsDir = join(root, 'pdfs')
  mkdirSync(dataDir, { recursive: true })
  mkdirSync(join(pdfsDir, 'r99_2020'), { recursive: true })
  writeFileSync(join(dataDir, 'r99_2020.yaml'), WORK_YAML)
  writeFileSync(join(dataDir, 'r99_2020_eng.yaml'), INSTANCE_YAML)
  writeFileSync(join(dataDir, 'bulletin_1960-02-01.yaml'), EXCLUDED_YAML)
  writeFileSync(join(pdfsDir, 'r99_2020', 'R099-E20.pdf'), PDF_BYTES)
  return { root, dataDir, pdfsDir }
}

test('parseArgs handles flags, =values and defaults', () => {
  const opts = parseArgs([
    '--data-dir', '/tmp/a', '--pdfs-dir=/tmp/b', '--out', '/tmp/o.json',
    '--sql=/tmp/s.sql', '--base-url', 'https://example.test/p',
    '--generated-at', '2026-01-01T00:00:00.000Z', '--no-pdfs',
  ])
  assert.equal(opts.dataDir, '/tmp/a')
  assert.equal(opts.pdfsDir, '/tmp/b')
  assert.equal(opts.out, '/tmp/o.json')
  assert.equal(opts.sql, '/tmp/s.sql')
  assert.equal(opts.baseUrl, 'https://example.test/p')
  assert.equal(opts.generatedAt, '2026-01-01T00:00:00.000Z')
  assert.equal(opts.includePdfs, false)
  assert.throws(() => parseArgs(['--bogus']), /unknown option/)
  assert.throws(() => parseArgs(['--out']), /missing value/)
  assert.equal(parseArgs(['--help']).help, true)
})

test('ingestDirectory parses YAML, resolves PDFs and ignores excluded doctypes', (t) => {
  const { dataDir, pdfsDir } = makeTempCorpus(t)
  const result = ingestDirectory({
    dataDir,
    pdfsDir,
    generatedAt: '2026-12-20T00:00:00.000Z',
    baseUrl: 'https://www.oimlsmart.org/publications',
  })
  assert.equal(result.filesRead, 3)
  assert.equal(result.parseErrors, 0)
  assert.equal(result.pdfCount, 1)
  assert.equal(result.dataset.schema, 'oiml-publications-dataset/2')
  assert.equal(result.dataset.stats.totalSeries, 1)
  assert.equal(result.dataset.stats.totalInstances, 1)
  assert.equal(result.dataset.stats.totalPdfsWithFile, 1)
  const [s] = result.dataset.series
  assert.equal(s.slug, 'r99')
  assert.equal(s.title, "Measurement officer's handbook & guide")
  assert.equal(s.tc, 'TC7')
  const inst = s.editions[0].instances[0]
  assert.equal(inst.slug, 'r99-2020-eng')
  assert.equal(inst.pdfPath, 'r99_2020/R099-E20.pdf')
  assert.equal(inst.pdfKey, 'pdfs/r99_2020/R099-E20.pdf')
  assert.equal(inst.size, Buffer.byteLength(PDF_BYTES))

  const sql = buildSql(result.dataset)
  assert.match(sql, /DELETE FROM instances;/)
  assert.match(sql, /INSERT INTO works /)
  assert.match(sql, /INSERT INTO editions /)
  assert.match(sql, /INSERT INTO instances /)
  assert.match(sql, /officer''s handbook/)
  assert.match(sql, /pdfs\/r99_2020\/R099-E20\.pdf/)

  const schema = readFileSync(join(WORKER_ROOT, 'schema.sql'), 'utf8')
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec('PRAGMA foreign_keys = ON')
  db.exec(schema)
  db.exec(sql)
  const row = db.prepare('SELECT title_eng FROM works WHERE slug = ?').get('r99')
  assert.equal(row.title_eng, "Measurement officer's handbook & guide")
  const instRow = db.prepare('SELECT r2_key FROM instances WHERE slug = ?').get('r99-2020-eng')
  assert.equal(instRow.r2_key, 'pdfs/r99_2020/R099-E20.pdf')
})

test('ingest CLI writes dataset JSON and seed SQL', (t) => {
  const { root, dataDir, pdfsDir } = makeTempCorpus(t)
  const out = join(root, 'gen', 'dataset.json')
  const sqlFile = join(root, 'gen', 'seed.sql')
  const res = spawnSync(process.execPath, [
    join(WORKER_ROOT, 'scripts', 'ingest.mjs'),
    '--data-dir', dataDir,
    '--pdfs-dir', pdfsDir,
    '--out', out,
    '--sql', sqlFile,
    '--generated-at', '2026-12-20T00:00:00.000Z',
  ], { cwd: REPO_ROOT, encoding: 'utf8' })
  assert.equal(res.status, 0, res.stderr)
  const dataset = JSON.parse(readFileSync(out, 'utf8'))
  assert.equal(dataset.generated, '2026-12-20T00:00:00.000Z')
  assert.equal(dataset.series[0].slug, 'r99')
  const sql = readFileSync(sqlFile, 'utf8')
  assert.match(sql, /INSERT INTO works /)
  assert.match(res.stderr, /\[ingest\] files=3 parseErrors=0 pdfs=1 series=1/)
})

test('upload-pdfs dry-run writes a manifest with checksums without credentials', (t) => {
  const { root, pdfsDir } = makeTempCorpus(t)
  const manifestPath = join(root, 'manifest.json')
  const res = spawnSync(process.execPath, [
    join(WORKER_ROOT, 'scripts', 'upload-pdfs.mjs'),
    '--pdfs-dir', pdfsDir,
    '--bucket', 'test-bucket',
    '--manifest', manifestPath,
    '--checksums',
  ], { cwd: REPO_ROOT, encoding: 'utf8', env: { PATH: process.env.PATH } })
  assert.equal(res.status, 0, res.stderr)
  assert.match(res.stdout, /dry-run: 1 PDFs/)
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  assert.equal(manifest.bucket, 'test-bucket')
  assert.equal(manifest.prefix, 'pdfs')
  assert.equal(manifest.count, 1)
  assert.equal(manifest.files[0].key, 'pdfs/r99_2020/R099-E20.pdf')
  assert.equal(manifest.files[0].path, 'r99_2020/R099-E20.pdf')
  assert.equal(manifest.files[0].size, Buffer.byteLength(PDF_BYTES))
  assert.equal(
    manifest.files[0].sha256,
    createHash('sha256').update(PDF_BYTES).digest('hex'),
  )

  const help = spawnSync(process.execPath, [
    join(WORKER_ROOT, 'scripts', 'upload-pdfs.mjs'), '--help',
  ], { encoding: 'utf8' })
  assert.equal(help.status, 0)
  assert.match(help.stdout, /--apply/)
  assert.match(help.stdout, /R2_ENDPOINT/)
})
