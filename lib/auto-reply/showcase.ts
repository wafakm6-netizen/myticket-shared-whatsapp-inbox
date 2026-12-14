import type { SupabaseClient } from '@supabase/supabase-js'
import { createServerSupabaseClient } from '@/lib/supabase/server'
import { detectLanguage } from '@/lib/replies/intents'
import { DEFAULT_SHOWCASE, SHOWCASE_PREFIX, matchShowcase, showcaseReply, type ShowcaseSettings } from '@/lib/auto-reply/showcase-match'
export * from '@/lib/auto-reply/showcase-match'
import { addTag, sendToWhatsApp, storeOutbound } from '@/lib/auto-reply/engine'
import { loadChecks, recordCheck as record, type AutoReplyCheck } from '@/lib/auto-reply/checks'

// "Coming soon" products: shown on myticket.om but not bookable yet (no agreement with the supplier). When a customer's
// message names one of them, WhatsApp answers at once that it isn't available to book yet. No AI: each product has
// its Arabic and English name and the other words customers use for it.
// Saved as JSON in the private media bucket, so no database change is needed.
// Sent even when someone from the team is already talking to the customer (the agent may not know the product isn't
// bookable yet); once per product per chat per day.
const COOLDOWN_MS = 24 * 3600 * 1000

const BUCKET = 'whatsapp-media'
const PATH = 'auto-reply/showcase.json'
async function bucket() {
  const client = createServerSupabaseClient().storage
  const { data } = await client.getBucket(BUCKET)
  if (!data) await client.createBucket(BUCKET, { public: false }).catch(() => {})
  return client.from(BUCKET)
}
// readError: the saved settings exist but could not be read (so the feature looks off) — shown in the diagnostics.
let lastReadError = ''
// Read once a minute at most (per server instance) instead of on every customer message; saving clears it here,
// other instances pick the change up within a minute.
let cached: { at: number; settings: ShowcaseSettings } | null = null
const CACHE_MS = 60 * 1000
export async function loadShowcase(fresh = false): Promise<ShowcaseSettings> {
  if (!fresh && cached && Date.now() - cached.at < CACHE_MS) return cached.settings
  const settings = await readShowcase()
  cached = lastReadError ? null : { at: Date.now(), settings }
  return settings
}
async function readShowcase(): Promise<ShowcaseSettings> {
  lastReadError = ''
  try {
    const { data, error } = await (await bucket()).download(PATH)
    if (error || !data) { const message = String((error as any)?.message || ''); if (message && !/not.?found|object not found|404/i.test(message)) lastReadError = message; return DEFAULT_SHOWCASE }
    const saved = JSON.parse(await data.text())
    return { ...DEFAULT_SHOWCASE, ...saved, products: Array.isArray(saved?.products) ? saved.products : [] }
  } catch (error) { lastReadError = error instanceof Error ? error.message : 'unknown error'; return DEFAULT_SHOWCASE }
}

// Diagnostics: the last customer messages the coming-soon reply looked at, and what it decided (shown in the settings).
export type ShowcaseCheck = Omit<AutoReplyCheck, 'source'>
export const loadShowcaseChecks = (): Promise<ShowcaseCheck[]> => loadChecks('coming_soon')
const recordCheck = (check: Omit<ShowcaseCheck, 'at'>) => record({ source: 'coming_soon', ...check })

export async function saveShowcase(settings: ShowcaseSettings) {
  const { error } = await (await bucket()).upload(PATH, new Blob([JSON.stringify(settings)], { type: 'application/json' }), { upsert: true, contentType: 'application/json', cacheControl: '0' })
  if (error) throw error
  cached = { at: Date.now(), settings }
}

// Called by the WhatsApp webhook for every customer text message (after Meta has its answer).
// Every decision about a named product is written to the diagnostics list, so "why didn't it reply?" has an answer
// in the settings. Returns true when the message named a coming-soon product (answered now or earlier today), so the
// instant topic answer stays out of it.
export async function handleShowcase(supabase: SupabaseClient, conversationId: string, phone: string, text: string, externalId: string): Promise<boolean> {
  const settings = await loadShowcase()
  const done = async (check: Promise<void>) => { await check; return true }
  const skip = (reason: string, product: string | null = null) => { console.info('[showcase] skipped:', reason); return done(recordCheck({ text, product, result: 'skipped', reason })) }
  if (lastReadError) { await recordCheck({ text, product: null, result: 'failed', reason: `Settings could not be read: ${lastReadError}` }); return false }
  if (!settings.enabled) return false // off: nothing to record
  if (!settings.products.some((item) => item.enabled)) { await recordCheck({ text, product: null, result: 'skipped', reason: 'No product is switched on' }); return false }
  const product = matchShowcase(text, settings.products)
  if (!product) { await recordCheck({ text, product: null, result: 'skipped', reason: 'No product name or keyword in the message' }); return false }
  const name = product.name_ar || product.name_en
  const { data: conversation } = await supabase.from('whatsapp_conversations').select('whatsapp_contacts(contact_type)').eq('id', conversationId).maybeSingle()
  const contact: any = Array.isArray((conversation as any)?.whatsapp_contacts) ? (conversation as any).whatsapp_contacts[0] : (conversation as any)?.whatsapp_contacts
  if (['team', 'supplier'].includes(contact?.contact_type)) return skip(`This contact is marked ${contact.contact_type === 'team' ? 'Team' : 'Vendor'}`, name)
  const now = Date.now()
  const optionId = SHOWCASE_PREFIX + product.id
  // Only replies WhatsApp actually accepted count towards the once-a-day limit
  // (plus a claim from the last 2 minutes that may still be sending).
  const { data: recent, error: recentError } = await supabase.from('whatsapp_auto_reply_log').select('created_at').eq('conversation_id', conversationId).eq('option_id', optionId).gte('created_at', new Date(now - COOLDOWN_MS).toISOString())
    .or(`external_id.not.is.null,created_at.gte.${new Date(now - 2 * 60 * 1000).toISOString()}`).order('created_at', { ascending: false }).limit(1)
  if (recentError) return done(recordCheck({ text, product: name, result: 'failed', reason: `Auto reply log unavailable: ${recentError.message}` }))
  if (recent?.length) return skip(`Already answered about this product in this chat at ${new Date(recent[0].created_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Muscat' })} (once a day per chat)`, name)
  const claim = await supabase.from('whatsapp_auto_reply_log').insert({ conversation_id: conversationId, trigger_external_id: externalId, kind: 'answer', option_id: optionId })
  if (claim.error) return done(recordCheck({ text, product: name, result: 'failed', reason: `Could not record the reply: ${claim.error.message}` }))
  const body = showcaseReply(settings, product, detectLanguage(text))
  const sent = await sendToWhatsApp(phone, { type: 'text', text: { body } })
    .catch((error: unknown) => ({ ok: false, externalId: null as string | null, error: error instanceof Error ? error.message : String(error) }))
  if (!sent.ok) {
    // Free the claim so the next question about this product can try again.
    await supabase.from('whatsapp_auto_reply_log').delete().eq('trigger_external_id', externalId).eq('kind', 'answer')
    await storeOutbound(supabase, conversationId, body, sent)
    return done(recordCheck({ text, product: name, result: 'failed', reason: `WhatsApp did not send it: ${sent.error || 'unknown error'}` }))
  }
  await supabase.from('whatsapp_auto_reply_log').update({ external_id: sent.externalId }).eq('trigger_external_id', externalId).eq('kind', 'answer')
  await storeOutbound(supabase, conversationId, body, sent)
  if (settings.tag.trim()) await addTag(supabase, conversationId, settings.tag.trim()).catch(() => {})
  return done(recordCheck({ text, product: name, result: 'sent', reason: 'Reply sent' }))
}
