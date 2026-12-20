-- D1 schema for the OIML publications API worker.
-- Apply with:
--   wrangler d1 execute oiml-publications --remote --file worker/schema.sql
-- then seed with the SQL produced by scripts/ingest.mjs.
--
-- D1 enforces foreign keys by default; ON DELETE CASCADE keeps the
-- normalized tables consistent if a work is ever removed.

CREATE TABLE IF NOT EXISTS works (
  slug TEXT PRIMARY KEY,
  key TEXT NOT NULL,
  docid TEXT NOT NULL,
  doctype TEXT NOT NULL,
  docnumber TEXT NOT NULL,
  docnumber_num INTEGER NOT NULL DEFAULT 0,
  title_eng TEXT,
  title_fra TEXT,
  titles_json TEXT NOT NULL DEFAULT '{}',
  scope TEXT,
  tc TEXT,
  high_priority INTEGER NOT NULL DEFAULT 0,
  urn TEXT,
  current_edition_slug TEXT,
  title_fts TEXT NOT NULL DEFAULT '',
  search_text TEXT NOT NULL DEFAULT '',
  document_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_works_doctype ON works(doctype);
CREATE INDEX IF NOT EXISTS idx_works_tc ON works(tc);
CREATE INDEX IF NOT EXISTS idx_works_docnumber ON works(docnumber_num);

CREATE TABLE IF NOT EXISTS editions (
  slug TEXT PRIMARY KEY,
  work_slug TEXT NOT NULL REFERENCES works(slug) ON DELETE CASCADE,
  docid TEXT NOT NULL,
  year INTEGER,
  status TEXT NOT NULL,
  title_eng TEXT,
  title_fra TEXT,
  titles_json TEXT NOT NULL DEFAULT '{}',
  scope TEXT,
  tc TEXT,
  doi TEXT,
  doi_source TEXT,
  urn TEXT,
  published_at TEXT,
  high_priority INTEGER NOT NULL DEFAULT 0,
  sustainability_framework TEXT,
  relations_json TEXT NOT NULL DEFAULT '[]'
);

CREATE INDEX IF NOT EXISTS idx_editions_work ON editions(work_slug);
CREATE INDEX IF NOT EXISTS idx_editions_year ON editions(year);
CREATE INDEX IF NOT EXISTS idx_editions_status ON editions(status);

CREATE TABLE IF NOT EXISTS parts (
  slug TEXT NOT NULL,
  edition_slug TEXT NOT NULL REFERENCES editions(slug) ON DELETE CASCADE,
  work_slug TEXT NOT NULL,
  docid TEXT NOT NULL,
  part_number TEXT NOT NULL,
  title_eng TEXT,
  title_fra TEXT,
  titles_json TEXT NOT NULL DEFAULT '{}',
  scope TEXT,
  status TEXT NOT NULL,
  doi TEXT,
  doi_source TEXT,
  urn TEXT,
  relations_json TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (edition_slug, slug)
);

CREATE INDEX IF NOT EXISTS idx_parts_edition ON parts(edition_slug);
CREATE INDEX IF NOT EXISTS idx_parts_slug ON parts(slug);
CREATE INDEX IF NOT EXISTS idx_parts_work ON parts(work_slug);

CREATE TABLE IF NOT EXISTS instances (
  slug TEXT NOT NULL,
  edition_slug TEXT NOT NULL REFERENCES editions(slug) ON DELETE CASCADE,
  part_slug TEXT,
  work_slug TEXT NOT NULL,
  docid TEXT NOT NULL,
  language TEXT NOT NULL,
  source_url TEXT,
  pdf_path TEXT,
  r2_key TEXT,
  file_size INTEGER,
  published_at TEXT,
  doi TEXT,
  doi_source TEXT,
  urn TEXT,
  relations_json TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (edition_slug, slug)
);

CREATE INDEX IF NOT EXISTS idx_instances_edition ON instances(edition_slug);
CREATE INDEX IF NOT EXISTS idx_instances_slug ON instances(slug);
CREATE INDEX IF NOT EXISTS idx_instances_part ON instances(part_slug);
CREATE INDEX IF NOT EXISTS idx_instances_work ON instances(work_slug);
CREATE INDEX IF NOT EXISTS idx_instances_language ON instances(language);

-- Full-text index for GET /v1/publications?q=...
-- External-content FTS5 table whose columns mirror works; queries search
-- titles, docid, scope, TC and the precomputed search_text (which includes
-- edition/part/instance titles and relations).

CREATE VIRTUAL TABLE IF NOT EXISTS works_fts USING fts5(
  slug UNINDEXED,
  docid,
  title_fts,
  scope,
  tc,
  search_text,
  content='works',
  content_rowid='rowid',
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS works_ai AFTER INSERT ON works BEGIN
  INSERT INTO works_fts(rowid, slug, docid, title_fts, scope, tc, search_text)
  VALUES (new.rowid, new.slug, new.docid, new.title_fts, new.scope, new.tc, new.search_text);
END;

CREATE TRIGGER IF NOT EXISTS works_ad AFTER DELETE ON works BEGIN
  INSERT INTO works_fts(works_fts, rowid, slug, docid, title_fts, scope, tc, search_text)
  VALUES ('delete', old.rowid, old.slug, old.docid, old.title_fts, old.scope, old.tc, old.search_text);
END;

CREATE TRIGGER IF NOT EXISTS works_au AFTER UPDATE ON works BEGIN
  INSERT INTO works_fts(works_fts, rowid, slug, docid, title_fts, scope, tc, search_text)
  VALUES ('delete', old.rowid, old.slug, old.docid, old.title_fts, old.scope, old.tc, old.search_text);
  INSERT INTO works_fts(rowid, slug, docid, title_fts, scope, tc, search_text)
  VALUES (new.rowid, new.slug, new.docid, new.title_fts, new.scope, new.tc, new.search_text);
END;
