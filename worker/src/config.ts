// Shared constants and canonical URL construction.

export const SCHEMA_ID = 'oiml-publications-api/2'
export const DATASET_SCHEMA_ID = 'oiml-publications-dataset/2'
export const SERVICE_NAME = 'oiml-publications-api'
export const SERVICE_VERSION = '1.0.0'

export const DEFAULT_BASE_URL = 'https://www.oimlsmart.org/publications'

export function normalizeBaseUrl(baseUrl: string | undefined): string {
  return (baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '')
}

export function pubUrl(slug: string, baseUrl?: string): string {
  return `${normalizeBaseUrl(baseUrl)}/pub/${slug}/`
}

export function pdfUrl(pdfPath: string, baseUrl?: string): string {
  return `${normalizeBaseUrl(baseUrl)}/pdfs/${pdfPath.replace(/^\/+/, '')}`
}

export function r2PdfKey(pdfPath: string): string {
  return `pdfs/${pdfPath.replace(/^\/+/, '')}`
}
