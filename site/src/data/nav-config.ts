import type { NavModel } from '@oimlsmart/site-shell/config'
import { SITE_URL } from './site-meta.ts'

export const NAV_MODEL: NavModel = {
  origin: SITE_URL,
  items: [
    { type: 'link', label: 'Browse', href: '/publications/browse/', matchPrefix: '/publications/browse/' },
    { type: 'link', label: 'Search', href: '/publications/search/', matchPrefix: '/publications/search/' },
  ],
}

export const MINISITE_SECTIONS: { label: string; href: string }[] = [
  { label: 'About', href: '/' },
  { label: 'Browse', href: '/browse/' },
  { label: 'Search', href: '/search/' },
]
