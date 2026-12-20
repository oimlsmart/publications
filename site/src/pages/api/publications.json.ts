import type { APIRoute } from 'astro'
import { BASE_PATH, loadDataset, deriveUrn } from '../../data/publications.js'
import { pubUrl } from '../../data/urls'

export const GET: APIRoute = () => {
  const data = loadDataset()
  const records = data.series.map(s => ({
    id: s.slug,
    slug: s.slug,
    url: pubUrl(s.slug),
    urn: deriveUrn({ doctype: s.doctype, docnumber: s.docnumber }),
    docid: s.docid,
    doctype: s.doctype,
    docnumber: s.docnumber,
    title: s.title.eng ?? s.title.fra ?? s.docid,
    scope: s.scope,
    tc: s.tc,
    highPriority: s.highPriority,
    editions: s.editions.map(ed => ({
      id: ed.slug,
      slug: ed.slug,
      url: pubUrl(ed.slug),
      urn: deriveUrn({ doctype: s.doctype, docnumber: s.docnumber, year: ed.year }),
      docid: ed.docid,
      year: ed.year,
      status: ed.status,
      doi: ed.doi,
      parts: ed.parts.map(p => ({
        id: p.slug,
        slug: p.slug,
        url: pubUrl(p.slug),
        urn: deriveUrn({ doctype: s.doctype, docnumber: s.docnumber, year: ed.year, partNumber: p.partNumber }),
        docid: p.docid,
        partNumber: p.partNumber,
        title: p.title.eng ?? p.title.fra ?? p.docid,
        instances: p.instances.map(i => ({
          id: i.slug, slug: i.slug, url: pubUrl(i.slug),
          urn: deriveUrn({ doctype: s.doctype, docnumber: s.docnumber, year: ed.year, partNumber: p.partNumber, language: i.language }),
          docid: i.docid, language: i.language,
          pdf: i.localPdfPath, size: i.fileSize,
        })),
      })),
      instances: ed.instances.map(i => ({
        id: i.slug, slug: i.slug, url: pubUrl(i.slug),
        urn: deriveUrn({ doctype: s.doctype, docnumber: s.docnumber, year: ed.year, language: i.language }),
        docid: i.docid, language: i.language,
        pdf: i.localPdfPath, size: i.fileSize,
      })),
    })),
  }))
  return new Response(
    JSON.stringify({
      schema: 'oiml-publications-api/1',
      generated: new Date().toISOString(),
      count: records.length,
      publications: records,
    }, null, 2),
    {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=3600',
      },
    },
  )
}
