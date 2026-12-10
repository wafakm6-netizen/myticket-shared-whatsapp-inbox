import type { SupabaseClient } from '@supabase/supabase-js'
import { createServerSupabaseClient } from '@/lib/supabase/server'
import { detectLanguage } from '@/lib/replies/intents'
import { DEFAULT_SHOWCASE, SHOWCASE_PREFIX, matchShowcase, showcaseReply, type ShowcaseSettings } from '@/lib/auto-reply/showcase-match'
export * from '@/lib/auto-reply/showcase-match'
import { SENDER_NAME, addTag, sendToWhatsApp, storeOutbound } from '@/lib/auto-reply/engine'

// "Coming soon" products: shown on myticket.om but not bookable yet (no agreement with the supplier). When a customer's
// message names one of them, WhatsApp answers at once that it isn't available to book yet. No AI: each product has
// its Arabic and English name and the other words customers use for it.
// Saved as JSON in the private media bucket, so no database change is needed.
// Not sent when someone from the team wrote to the customer this recently, and once per product per chat per day.
const HUMAN_QUIET_MS = 10 * 60 * 1000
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
export async function loadShowcase(): Promise<ShowcaseSettings> {
  lastReadError = ''
  try {
    const { data, error } = await (await bucket()).download(PATH)
    if (error || !data) { const message = String((error as any)?.message || ''); if (message && !/not.?found|object not found|404/i.test(message)) lastReadError = message; return DEFAULT_SHOWCASE }
    const saved = JSON.parse(await data.text())
    return { ...DEFAULT_SHOWCASE, ...saved, products: Array.isArray(saved?.products) ? saved.products : [] }
  } catch (error) { lastReadError = error instanceof Error ? error.message : 'unknown error'; return DEFAULT_SHOWCASE }
}

// Diagnostics: the last customer messages the coming-soon reply looked at, and what it decided (shown in the settings).
export type ShowcaseCheck = { at: string; text: string; product: string | null; result: 'sent' | 'skipped' | 'failed'; reason: string }
const CHECKS_PATH = 'auto-reply/showcase-checks.json'
export async function loadShowcaseChecks(): Promise<ShowcaseCheck[]> {
  try {
    const { data, error } = await (await bucket()).download(CHECKS_PATH)
    if (error || !data) return []
    const list = JSON.parse(await data.text())
    return Array.isArray(list) ? list : []
  } catch { return [] }
}
async function recordCheck(check: Omit<ShowcaseCheck, 'at'>) {
  try {
    const list = [{ at: new Date().toISOString(), ...check, text: check.text.slice(0, 90) }, ...(await loadShowcaseChecks())].slice(0, 15)
    await (await bucket()).upload(CHECKS_PATH, new Blob([JSON.stringify(list)], { type: 'application/json' }), { upsert: true, contentType: 'application/json', cacheControl: '0' })
  } catch (error) { console.error('[showcase] could not record the check', error) }
}

export async function saveShowcase(settings: ShowcaseSettings) {
  const { error } = await (await bucket()).upload(PATH, new Blob([JSON.stringify(settings)], { type: 'application/json' }), { upsert: true, contentType: 'application/json', cacheControl: '0' })
  if (error) throw error
}

// Called by the WhatsApp webhook for every customer text message (after Meta has its answer).
// Every decision is written to the diagnostics list, so "why didn't it reply?" has an answer in the settings.
export async function handleShowcase(supabase: SupabaseClient, conversationId: string, phone: string, text: string, externalId: string) {
  const settings = await loadShowcase()
  const skip = (reason: string, product: string | null = null) => { console.info('[showcase] skipped:', reason); return recordCheck({ text, product, result: 'skipped', reason }) }
  if (lastReadError) return recordCheck({ text, product: null, result: 'failed', reason: `Settings could not be read: ${lastReadError}` })
  if (!settings.enabled) return // off: nothing to record
  if (!settings.products.some((item) => item.enabled)) return skip('No product is switched on')
  const product = matchShowcase(text, settings.products)
  if (!product) return skip('No product name or keyword in the message')
  const name = product.name_ar || product.name_en
  const { data: conversation } = await supabase.from('whatsapp_conversations').select('whatsapp_contacts(contact_type)').eq('id', conversationId).maybeSingle()
  const contact: any = Array.isArray((conversation as any)?.whatsapp_contacts) ? (conversation as any).whatsapp_contacts[0] : (conversation as any)?.whatsapp_contacts
  if (['team', 'supplier'].includes(contact?.contact_type)) return skip(`This contact is marked ${contact.contact_type === 'team' ? 'Team' : 'Vendor'}`, name)
  const now = Date.now()
  const { data: outbound } = await supabase.from('whatsapp_messages').select('sender_name, attachment_name').eq('conversation_id', conversationId).eq('direction', 'outbound').gte('created_at', new Date(now - HUMAN_QUIET_MS).toISOString()).limit(20)
  if ((outbound ?? []).some((m: any) => m.sender_name !== SENDER_NAME && m.attachment_name !== 'reaction')) return skip('Someone from the team wrote to this customer in the last 10 minutes', name)
  const optionId = SHOWCASE_PREFIX + product.id
  // Only replies WhatsApp actually accepted count towards the once-a-day limit
  // (plus a claim from the last 2 minutes that may still be sending).
  const { data: recent, error: recentError } = await supabase.from('whatsapp_auto_reply_log').select('created_at').eq('conversation_id', conversationId).eq('option_id', optionId).gte('created_at', new Date(now - COOLDOWN_MS).toISOString())
    .or(`external_id.not.is.null,created_at.gte.${new Date(now - 2 * 60 * 1000).toISOString()}`).order('created_at', { ascending: false }).limit(1)
  if (recentError) return recordCheck({ text, product: name, result: 'failed', reason: `Auto reply log unavailable: ${recentError.message}` })
  if (recent?.length) return skip(`Already answered about this product in this chat at ${new Date(recent[0].created_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Muscat' })} (once a day per chat)`, name)
  const claim = await supabase.from('whatsapp_auto_reply_log').insert({ conversation_id: conversationId, trigger_external_id: externalId, kind: 'answer', option_id: optionId })
  if (claim.error) return recordCheck({ text, product: name, result: 'failed', reason: `Could not record the reply: ${claim.error.message}` })
  const body = showcaseReply(settings, product, detectLanguage(text))
  const sent = await sendToWhatsApp(phone, { type: 'text', text: { body } })
    .catch((error: unknown) => ({ ok: false, externalId: null as string | null, error: error instanceof Error ? error.message : String(error) }))
  if (!sent.ok) {
    // Free the claim so the next question about this product can try again.
    await supabase.from('whatsapp_auto_reply_log').delete().eq('trigger_external_id', externalId).eq('kind', 'answer')
    await storeOutbound(supabase, conversationId, body, sent)
    return recordCheck({ text, product: name, result: 'failed', reason: `WhatsApp did not send it: ${sent.error || 'unknown error'}` })
  }
  await supabase.from('whatsapp_auto_reply_log').update({ external_id: sent.externalId }).eq('trigger_external_id', externalId).eq('kind', 'answer')
  await storeOutbound(supabase, conversationId, body, sent)
  if (settings.tag.trim()) await addTag(supabase, conversationId, settings.tag.trim()).catch(() => {})
  return recordCheck({ text, product: name, result: 'sent', reason: 'Reply sent' })
}
