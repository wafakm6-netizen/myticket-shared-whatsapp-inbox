import { createServerSupabaseClient } from '@/lib/supabase/server'

// App links under automatic answers about booking, tickets and prices: the answer's text gets the app message added
// below it (one WhatsApp message), in the customer's language. Saved as JSON in the private media bucket, so no
// database change is needed. Admins choose the text and which answers get it in Workspace settings.
export type AppPromo = { enabled: boolean; codes: string[]; text_ar: string; text_en: string; saved?: boolean }

export const IOS_URL = 'https://apps.apple.com/app/id6828928386'
export const ANDROID_URL = 'https://play.google.com/store/apps/details?id=om.myticket.app'
// Ticket not received, QR scanning, availability, how to book, price (see lib/replies/intents.ts).
export const DEFAULT_PROMO_CODES = ['QR02', 'QR06', 'QR11', 'QR12', 'QR16']
export const DEFAULT_APP_PROMO: AppPromo = {
  enabled: true,
  codes: DEFAULT_PROMO_CODES,
  text_ar: `📱 احجز أسرع من تطبيق myticket.om، وتلقى تذاكرك دايماً فيه:\niPhone: ${IOS_URL}\nAndroid: ${ANDROID_URL}`,
  text_en: `📱 Book faster with the myticket.om app, and always find your tickets in it:\niPhone: ${IOS_URL}\nAndroid: ${ANDROID_URL}`,
}

const BUCKET = 'whatsapp-media'
const PATH = 'auto-reply/app-promo.json'
let cached: { at: number; promo: AppPromo } | null = null

export async function loadAppPromo(fresh = false): Promise<AppPromo> {
  if (!fresh && cached && Date.now() - cached.at < 60_000) return cached.promo
  let promo = DEFAULT_APP_PROMO
  try {
    const { data, error } = await createServerSupabaseClient().storage.from(BUCKET).download(PATH)
    if (!error && data) { const saved = JSON.parse(await data.text()); promo = { ...DEFAULT_APP_PROMO, ...saved, codes: Array.isArray(saved?.codes) ? saved.codes : DEFAULT_PROMO_CODES, saved: true } }
  } catch { /* not saved yet, or unreadable: defaults */ }
  cached = { at: Date.now(), promo }
  return promo
}

export async function saveAppPromo(promo: AppPromo) {
  const { error } = await createServerSupabaseClient().storage.from(BUCKET).upload(PATH, new Blob([JSON.stringify({ ...promo, saved: undefined })], { type: 'application/json' }), { upsert: true, contentType: 'application/json', cacheControl: '0' })
  if (error) throw error
  cached = { at: Date.now(), promo: { ...promo, saved: true } }
}

// Until an admin saves a choice, the menu's booking, ticket and price topics get the links too, whatever quick reply
// they are set to send.
export function effectivePromo(promo: AppPromo, options: { id: string; reply_code?: string | null }[]): AppPromo {
  if (promo.saved) return promo
  const menu = options.filter((item) => ['booking', 'ticket', 'price'].includes(item.id) && item.reply_code).map((item) => item.reply_code!.toUpperCase())
  return { ...promo, codes: [...new Set([...promo.codes, ...menu])] }
}

// The answer with the app message below it, when this answer is one that gets it (and doesn't already have the links).
export function withAppPromo(text: string, code: string | null | undefined, lang: 'ar' | 'en', promo: AppPromo) {
  const extra = (lang === 'ar' ? promo.text_ar : promo.text_en).trim()
  if (!promo.enabled || !code || !extra || !promo.codes.includes(code.toUpperCase())) return text
  if (text.includes('apps.apple.com') || text.includes('play.google.com')) return text
  return `${text.trim()}\n\n${extra}`.slice(0, 4096)
}
