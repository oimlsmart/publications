import type { BrandConfig } from '@oimlsmart/site-shell/config'
import SITE, { SITE_HOME, SITE_URL } from './site-meta.ts'

export const BRAND: BrandConfig = {
  brandName: SITE.title,
  logoLight: `${SITE_URL}/smart-logo-light.svg`,
  logoDark: `${SITE_URL}/smart-logo-dark.svg`,
  homeHref: SITE_HOME,
  themeColor: '#004996',
}
