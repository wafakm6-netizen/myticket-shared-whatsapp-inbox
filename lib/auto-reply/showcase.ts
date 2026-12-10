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
const HUMAN_QUIET_MS = 2 * 3600 * 1000
const COOLDOWN_MS = 24 * 3600 * 1000

const BUCKET = 'whatsapp-media'
const PATH = 'auto-reply/showcase.json'
async function bucket() {
  const client = createServerSupabaseClient().storage
  const { data } = await client.getBucket(BUCKET)
  if (!data) await client.createBucket(BUCKET, { public: false }).catch(() => {})
  return client.from(BUCKET)
}
export async function loadShowcase(): Promise<ShowcaseSettings> {
  try {
    const { data, error } = await (await bucket()).download(PATH)
    if (error || !data) return DEFAULT_SHOWCASE
    const saved = JSON.parse(await data.text())
    return { ...DEFAULT_SHOWCASE, ...saved, products: Array.isArray(saved?.products) ? saved.products : [] }
  } catch { return DEFAULT_SHOWCASE }
}
export async function saveShowcase(settings: ShowcaseSettings) {
  const { error } = await (await bucket()).upload(PATH, new Blob([JSON.stringify(settings)], { type: 'application/json' }), { upsert: true, contentType: 'application/json', cacheControl: '0' })
  if (error) throw error
}

// Called by the WhatsApp webhook for every customer text message (after Meta has its answer).
export async function handleShowcase(supabase: SupabaseClient, conversationId: string, phone: string, text: string, externalId: string) {
  const settings = await loadShowcase()
  if (!settings.enabled || !settings.products.length) return
  const product = matchShowcase(text, settings.products)
  if (!product) return
  const { data: conversation } = await supabase.from('whatsapp_conversations').select('whatsapp_contacts(contact_type)').eq('id', conversationId).maybeSingle()
  const contact: any = Array.isArray((conversation as any)?.whatsapp_contacts) ? (conversation as any).whatsapp_contacts[0] : (conversation as any)?.whatsapp_contacts
  if (['team', 'supplier'].includes(contact?.contact_type)) return
  const now = Date.now()
  const { data: outbound } = await supabase.from('whatsapp_messages').select('sender_name, attachment_name').eq('conversation_id', conversationId).eq('direction', 'outbound').gte('created_at', new Date(now - HUMAN_QUIET_MS).toISOString()).limit(20)
  if ((outbound ?? []).some((m: any) => m.sender_name !== SENDER_NAME && m.attachment_name !== 'reaction')) return
  const optionId = SHOWCASE_PREFIX + product.id
  const { data: recent } = await supabase.from('whatsapp_auto_reply_log').select('id').eq('conversation_id', conversationId).eq('option_id', optionId).gte('created_at', new Date(now - COOLDOWN_MS).toISOString()).limit(1)
  if (recent?.length) return
  const claim = await supabase.from('whatsapp_auto_reply_log').insert({ conversation_id: conversationId, trigger_external_id: externalId, kind: 'answer', option_id: optionId })
  if (claim.error) return // already answered (webhook retried) or the auto reply tables are not set up
  const body = showcaseReply(settings, product, detectLanguage(text))
  const sent = await sendToWhatsApp(phone, { type: 'text', text: { body } })
  await supabase.from('whatsapp_auto_reply_log').update({ external_id: sent.externalId }).eq('trigger_external_id', externalId).eq('kind', 'answer')
  await storeOutbound(supabase, conversationId, body, sent)
  if (settings.tag.trim()) await addTag(supabase, conversationId, settings.tag.trim()).catch(() => {})
}
