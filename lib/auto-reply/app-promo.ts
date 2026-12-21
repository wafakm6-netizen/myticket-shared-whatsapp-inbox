import { createServerSupabaseClient } from '@/lib/supabase/server'

// App promotion in automatic answers about booking, tickets and prices: the answer goes out as one message with a short
// app line under it and a "Get the app" button (WhatsApp shows the button, not a long link). By default the button
// opens /app on this site, which sends iPhones to the App Store and Android phones to Google Play straight away
// (next.config.mjs, before anything else runs); admins can set another link, e.g. one on myticket.om.
// Saved as JSON in the private media bucket, so no database change is needed. Admins edit it in Workspace settings.
export type AppPromo = { enabled: boolean; codes: string[]; text_ar: string; text_en: string; button_ar: string; button_en: string; url?: string; saved?: boolean }

export const IOS_URL = 'https://apps.apple.com/app/id6828928386'
export const ANDROID_URL = 'https://play.google.com/store/apps/details?id=om.myticket.app'
export const APP_LINK = `${(process.env.NEXT_PUBLIC_APP_URL || 'https://whatsapp.myticketom.com').replace(/\/$/, '')}/app`
// Ticket not received, how to book, QR scanning, availability, price (see lib/replies/intents.ts).
export const DEFAULT_PROMO_CODES = ['QR02', 'QR06', 'QR11', 'QR12', 'QR16']
export const DEFAULT_APP_PROMO: AppPromo = {
  enabled: true,
  codes: DEFAULT_PROMO_CODES,
  text_ar: '📲 أسرع من التطبيق: احجز بلمسة، وتذاكرك دايماً في جيبك 🎟️',
  text_en: '📲 Faster in the app: book in one tap, tickets always in your pocket 🎟️',
  button_ar: 'حمّل التطبيق',
  button_en: 'Get the app',
}

const BUCKET = 'whatsapp-media'
const PATH = 'auto-reply/app-promo.json'
let cached: { at: number; promo: AppPromo } | null = null

// The first version put the two store links in the text; links now live behind the button, so those lines are dropped.
const withoutLinks = (text: string) => text.split('\n').filter((line) => !/apps\.apple\.com|play\.google\.com/.test(line)).join('\n').trim()

export async function loadAppPromo(fresh = false): Promise<AppPromo> {
  if (!fresh && cached && Date.now() - cached.at < 60_000) return cached.promo
  let promo = DEFAULT_APP_PROMO
  try {
    const { data, error } = await createServerSupabaseClient().storage.from(BUCKET).download(PATH)
    if (!error && data) {
      const saved = JSON.parse(await data.text())
      const text_ar = withoutLinks(String(saved?.text_ar ?? '')), text_en = withoutLinks(String(saved?.text_en ?? ''))
      // Texts from earlier versions (the links line, then the separate 4-line message) get the new one-line default.
      const old = (text: string) => !text || /^📱 /.test(text) && text.split('\n').length === 1 || /^✨ (جرّب تطبيق|Try the) myticket\.om( app)?\n⚡/.test(text)
      promo = { ...DEFAULT_APP_PROMO, ...saved, codes: Array.isArray(saved?.codes) ? saved.codes : DEFAULT_PROMO_CODES,
        text_ar: old(text_ar) ? DEFAULT_APP_PROMO.text_ar : text_ar, text_en: old(text_en) ? DEFAULT_APP_PROMO.text_en : text_en,
        button_ar: saved?.button_ar || DEFAULT_APP_PROMO.button_ar, button_en: saved?.button_en || DEFAULT_APP_PROMO.button_en, saved: true }
    }
  } catch { /* not saved yet, or unreadable: defaults */ }
  cached = { at: Date.now(), promo }
  return promo
}

export async function saveAppPromo(promo: AppPromo) {
  const { error } = await createServerSupabaseClient().storage.from(BUCKET).upload(PATH, new Blob([JSON.stringify({ ...promo, saved: undefined })], { type: 'application/json' }), { upsert: true, contentType: 'application/json', cacheControl: '0' })
  if (error) throw error
  cached = { at: Date.now(), promo: { ...promo, saved: true } }
}

// Until an admin saves a choice, the menu's booking, ticket and price topics get it too, whatever quick reply
// they are set to send.
export function effectivePromo(promo: AppPromo, options: { id: string; reply_code?: string | null }[]): AppPromo {
  if (promo.saved) return promo
  const menu = options.filter((item) => ['booking', 'ticket', 'price'].includes(item.id) && item.reply_code).map((item) => item.reply_code!.toUpperCase())
  return { ...promo, codes: [...new Set([...promo.codes, ...menu])] }
}

// The app message to send after this answer, or null. Not sent when the answer itself already links to the apps.
export function appPromoFor(answerText: string, code: string | null | undefined, lang: 'ar' | 'en', promo: AppPromo) {
  const body = (lang === 'ar' ? promo.text_ar : promo.text_en).trim()
  if (!promo.enabled || !code || !body || !promo.codes.includes(code.toUpperCase())) return null
  if (/apps\.apple\.com|play\.google\.com|\/app\b/.test(answerText)) return null
  const url = /^https:\/\/\S+$/.test(promo.url || '') ? promo.url! : APP_LINK
  return { url, body: body.slice(0, 600), button: ((lang === 'ar' ? promo.button_ar : promo.button_en).trim() || (lang === 'ar' ? 'حمّل التطبيق' : 'Get the app')).slice(0, 20), footer: lang === 'ar' ? 'iPhone و Android' : 'iPhone & Android' }
}
