export const SITE_URL = 'https://www.oimlsmart.org'
export const SITE_PATH = '/publications'
export const SITE_HOME = `${SITE_URL}${SITE_PATH}/`

export interface SiteMeta {
  title: string
  description: string
  lang: string
  basePath: string
}

const SITE: SiteMeta = {
  title: 'OIML Publications',
  description:
    'A public archive of OIML International Recommendations, Documents, Guides, Vocabularies, Basic Publications, Expert Reports, and Seminar Reports — bibliographic data and PDFs for every OIML publication.',
  lang: 'en',
  basePath: '/publications',
}

export default SITE
