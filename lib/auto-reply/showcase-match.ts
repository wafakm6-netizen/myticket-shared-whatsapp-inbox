import { normalize } from '@/lib/replies/intents'

// "Coming soon" products, shared by the server (webhook) and the settings page (its "Try a message" box).
export type ShowcaseProduct = { id: string; name_ar: string; name_en: string; keywords: string[]; enabled: boolean }
export type ShowcaseSettings = { enabled: boolean; reply_ar: string; reply_en: string; tag: string; products: ShowcaseProduct[] }

export const SHOWCASE_PREFIX = 'showcase:'
export const DEFAULT_SHOWCASE: ShowcaseSettings = {
  enabled: false,
  reply_ar: 'أهلاً بك 🧡\nتذاكر {product} غير متاحة للحجز حالياً على myticket.om، وإن شاء الله تكون متاحة قريباً.',
  reply_en: 'Hi 🧡\nTickets for {product} aren\'t available to book on myticket.om yet. We hope to have them soon!',
  tag: 'Coming soon',
  products: [],
}
// Words that identify a product: its names and keywords, folded the same way as the message (أ/إ/ا, ة/ه, ى/ي…).
const termsOf = (product: ShowcaseProduct) => [product.name_ar, product.name_en, ...product.keywords].map((term) => normalize(term || '')).filter((term) => term.length >= 3)
// English words match at the start of a word, so "go kart" also finds "go karting" (short words: whole word only).
const latin = /^[a-z0-9 '&.-]+$/
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// Arabic words match whole words only, so a short keyword can't hit inside an unrelated word. The usual letters
// written onto a word still count: و/ف, ب/ل/ك, ال (and لل), and endings like ـات ـه ـها ـي ("السبيدواي", "بالسبيدواي",
// "للسبيدواي" all find "سبيدواي").
const AR_LETTER = 'a-z0-9\u0621-\u064a\u0671-\u06d3'
const arabicPattern = (term: string) => {
  const core = escape(term.startsWith('ال') && term.length > 4 ? term.slice(2) : term)
  return new RegExp(`(^|[^${AR_LETTER}])(?:و|ف)?(?:لل|(?:ب|ل|ك)?(?:ال)?)${core}(?:ات|ها|هم|نا|ين|ون|ه|ي)?(?=$|[^${AR_LETTER}])`)
}
export function matchShowcase(message: string, products: ShowcaseProduct[]): ShowcaseProduct | null {
  const text = normalize(message || '')
  if (!text) return null
  let best: { product: ShowcaseProduct; length: number } | null = null
  for (const product of products) {
    if (!product.enabled) continue
    for (const term of termsOf(product)) {
      // Short English words (under 5 letters, like "zoo") must be the whole word (or its plural), so "zookeeper" doesn't count.
      const hit = latin.test(term) ? new RegExp(`(^|[^a-z0-9])${escape(term)}${term.length < 5 ? '(?:e?s)?(?![a-z0-9])' : ''}`).test(text) : arabicPattern(term).test(text)
      // The longest matching word wins, so "Muscat speedway" beats a shorter word another product shares.
      if (hit && (!best || term.length > best.length)) best = { product, length: term.length }
    }
  }
  return best?.product ?? null
}
export const showcaseReply = (settings: ShowcaseSettings, product: ShowcaseProduct, lang: 'ar' | 'en') =>
  (lang === 'ar' ? settings.reply_ar : settings.reply_en).replaceAll('{product}', lang === 'ar' ? product.name_ar || product.name_en : product.name_en || product.name_ar)

