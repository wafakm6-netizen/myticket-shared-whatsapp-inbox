import type { SupabaseClient } from '@supabase/supabase-js'
import { detectLanguage } from '@/lib/replies/intents'
import { decideTopic, TYPED_PREFIX } from '@/lib/auto-reply/topics'
import { recordCheck } from '@/lib/auto-reply/checks'
import { appPromoFor, effectivePromo, loadAppPromo } from '@/lib/auto-reply/app-promo'

// Auto-reply (no AI). Two ways in:
// - Instant answers (`instant_answers`, on by default): every customer text message is answered right away. A clear
//   topic gets its approved quick reply (see topics.ts); a greeting or an unclear message gets the tappable menu.
// - Menu after a wait (instant answers off): if a customer waits `delay_seconds` without an answer, WhatsApp sends the
//   menu (runDueMenus, every minute).
// A topic gets an approved quick reply, or a "the team will follow up" message, and tags the chat.
// Money topics (payment, refund, cancellation) are always handed to the team: nothing here promises money back.

export type AutoReplyOption = {
  id: string
  title_ar: string; title_en: string
  description_ar?: string | null; description_en?: string | null
  reply_code?: string | null
  handoff: boolean
  tag?: string | null
}
export type AutoReplySettings = {
  enabled: boolean; delay_seconds: number; cooldown_hours: number
  intro_ar: string; intro_en: string; button_ar: string; button_en: string
  handoff_ar: string; handoff_en: string; options: AutoReplyOption[]
  // Missing until the 20261213000000 migration is run: then instant answers count as on.
  instant_answers?: boolean
}
export const instantAnswersOn = (settings: AutoReplySettings | null) => !!settings?.enabled && settings.instant_answers !== false
export const SENDER_NAME = 'Auto reply'
export const MENU_PREFIX = 'menu:'

export async function loadAutoReplySettings(supabase: SupabaseClient): Promise<AutoReplySettings | null> {
  const { data, error } = await supabase.from('whatsapp_auto_reply_settings').select('*').eq('id', 1).maybeSingle()
  if (error || !data) return null // table not created yet: the feature simply stays off
  return { ...data, options: Array.isArray(data.options) ? data.options : [] } as AutoReplySettings
}

const cut = (text: string, max: number) => (text.length > max ? text.slice(0, max - 1) + '…' : text)

export async function sendToWhatsApp(to: string, payload: Record<string, unknown>) {
  const token = process.env.WHATSAPP_ACCESS_TOKEN, phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID
  if (!token || !phoneNumberId) throw new Error('WhatsApp Cloud API is not configured.')
  const graph = process.env.META_GRAPH_VERSION ?? 'v23.0'
  const response = await fetch(`https://graph.facebook.com/${graph}/${phoneNumberId}/messages`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: to.replace(/[^0-9]/g, ''), ...payload }),
  })
  const result = await response.json().catch(() => null)
  const externalId: string | null = result?.messages?.[0]?.id ?? null
  return { ok: response.ok && !!externalId, externalId, error: result?.error?.message as string | undefined }
}

export async function storeOutbound(supabase: SupabaseClient, conversationId: string, body: string, sent: { ok: boolean; externalId: string | null; error?: string }) {
  await supabase.from('whatsapp_messages').insert({
    conversation_id: conversationId, external_id: sent.externalId, direction: 'outbound', sender_name: SENDER_NAME, body,
    status: sent.ok ? 'queued' : 'failed', failure_reason: sent.ok ? null : sent.error || 'Meta rejected this message.', sent_at: new Date().toISOString(),
  })
  await supabase.from('whatsapp_conversations').update({ last_message_at: new Date().toISOString() }).eq('id', conversationId)
}

// The menu itself. Claims the log row first, so two runs at the same moment can't both send it.
export async function sendMenu(supabase: SupabaseClient, settings: AutoReplySettings, conversationId: string, phone: string, trigger: { externalId: string; text: string }) {
  const options = settings.options.filter((option) => option.id && option.title_ar && option.title_en).slice(0, 10)
  if (!options.length) return false
  const claim = await supabase.from('whatsapp_auto_reply_log').insert({ conversation_id: conversationId, trigger_external_id: trigger.externalId, kind: 'menu' })
  if (claim.error) return false
  const lang = detectLanguage(trigger.text || '')
  const ar = lang === 'ar'
  const intro = ar ? settings.intro_ar : settings.intro_en
  const rows = options.map((option) => {
    const description = (ar ? option.description_ar : option.description_en) || ''
    return { id: MENU_PREFIX + option.id, title: cut(ar ? option.title_ar : option.title_en, 24), ...(description ? { description: cut(description, 72) } : {}) }
  })
  const sent = await sendToWhatsApp(phone, { type: 'interactive', interactive: { type: 'list', body: { text: cut(intro, 1024) }, action: { button: cut(ar ? settings.button_ar : settings.button_en, 20), sections: [{ title: cut(ar ? 'المواضيع' : 'Topics', 24), rows }] } } })
  await supabase.from('whatsapp_auto_reply_log').update({ external_id: sent.externalId }).eq('trigger_external_id', trigger.externalId).eq('kind', 'menu')
  const listed = options.map((option, index) => `${index + 1}. ${ar ? option.title_ar : option.title_en}`).join('\n')
  await storeOutbound(supabase, conversationId, `${intro}\n\n${listed}`, sent)
  return sent.ok
}

export async function addTag(supabase: SupabaseClient, conversationId: string, name: string) {
  let { data: tag } = await supabase.from('whatsapp_tags').select('id').ilike('name', name).maybeSingle()
  if (!tag) {
    const created = await supabase.from('whatsapp_tags').insert({ name, color: '#ff5a1f' }).select('id').maybeSingle()
    tag = created.data ?? (await supabase.from('whatsapp_tags').select('id').ilike('name', name).maybeSingle()).data
  }
  if (tag?.id) await supabase.from('whatsapp_conversation_tags').upsert({ conversation_id: conversationId, tag_id: tag.id }, { onConflict: 'conversation_id,tag_id' })
}

export async function loadQuickReply(supabase: SupabaseClient, code: string, lang: 'ar' | 'en') {
  const { data } = await supabase.from('saved_replies').select('body').eq('is_active', true).ilike('title', `${code}-${lang === 'ar' ? 'AR' : 'EN'}%`).limit(1).maybeSingle()
  return (data?.body as string | undefined) || ''
}

// Sends one answer: claims the log row first (so a retried webhook can't answer twice), sends, records it in the
// chat, tags it, and on a hand-off keeps the chat open and unread so it stands out to the team.
// A missing quick reply falls back to the hand-off message.
async function sendAnswer(supabase: SupabaseClient, settings: AutoReplySettings, conversationId: string, phone: string, answer: { code?: string | null; handoff: boolean; tag?: string | null; logOptionId: string; lang: 'ar' | 'en'; triggerExternalId: string }) {
  const claim = await supabase.from('whatsapp_auto_reply_log').insert({ conversation_id: conversationId, trigger_external_id: answer.triggerExternalId, kind: 'answer', option_id: answer.logOptionId })
  if (claim.error) return { ok: false, duplicate: true, error: claim.error.message }
  let text = !answer.handoff && answer.code ? await loadQuickReply(supabase, answer.code, answer.lang) : ''
  const handoff = answer.handoff || !text
  // A money topic sends its quick reply (it asks for the booking details) and is still handed over.
  if (!text && answer.code && answer.handoff) text = await loadQuickReply(supabase, answer.code, answer.lang)
  // A quick reply about booking, tickets or prices gets the app line and button (not the hand-off message).
  const promo = text && answer.code ? appPromoFor(text, answer.code, answer.lang, effectivePromo(await loadAppPromo(), settings.options)) : null
  if (!text) text = answer.lang === 'ar' ? settings.handoff_ar : settings.handoff_en
  // With the app promotion: one message (the answer, the app line under it, and the "Get the app" button).
  const { sent, shown } = promo ? await sendWithAppButton(phone, text, promo) : { sent: await sendText(phone, text), shown: text }
  await supabase.from('whatsapp_auto_reply_log').update({ external_id: sent.externalId }).eq('trigger_external_id', answer.triggerExternalId).eq('kind', 'answer')
  await storeOutbound(supabase, conversationId, shown, sent)
  if (answer.tag) await addTag(supabase, conversationId, answer.tag).catch(() => {})
  if (handoff) await supabase.from('whatsapp_conversations').update({ status: 'open', unread_count: 1 }).eq('id', conversationId)
  return { ok: sent.ok, duplicate: false, error: sent.error, handoff }
}

const sendText = (phone: string, body: string) => sendToWhatsApp(phone, { type: 'text', text: { body } })
  .catch((error: unknown) => ({ ok: false, externalId: null as string | null, error: error instanceof Error ? error.message : String(error) }))

// The answer and the app promotion in one message: a WhatsApp button opens the app link, so no long links show.
// WhatsApp allows 1024 characters there; a longer answer goes as text with the app line and the link under it, and so
// does everything if WhatsApp refuses the button message.
async function sendWithAppButton(phone: string, answer: string, promo: { body: string; button: string; footer: string; url: string }) {
  const body = `${answer.trim()}\n\n${promo.body}`
  if (body.length <= 1024) {
    const sent = await sendToWhatsApp(phone, { type: 'interactive', interactive: { type: 'cta_url', body: { text: body }, footer: { text: promo.footer }, action: { name: 'cta_url', parameters: { display_text: promo.button, url: promo.url } } } })
      .catch((error: unknown) => ({ ok: false, externalId: null as string | null, error: error instanceof Error ? error.message : String(error) }))
    if (sent.ok) return { sent, shown: `${body}\n\n[${promo.button}] ${promo.url}` }
  }
  const shown = `${body}\n📲 ${promo.url}`
  return { sent: await sendText(phone, shown.slice(0, 4096)), shown }
}

// The customer tapped a topic in the menu.
export async function handleMenuChoice(supabase: SupabaseClient, conversationId: string, phone: string, choiceId: string, choiceExternalId: string) {
  const settings = await loadAutoReplySettings(supabase)
  if (!settings) return
  const option = settings.options.find((item) => MENU_PREFIX + item.id === choiceId)
  if (!option) return
  // The menu was sent in the customer's language; answer in the same one.
  const { data: menuRow } = await supabase.from('whatsapp_messages').select('body').eq('conversation_id', conversationId).eq('sender_name', SENDER_NAME).order('created_at', { ascending: false }).limit(1).maybeSingle()
  const lang = detectLanguage(menuRow?.body || option.title_ar)
  // Already answered this topic (typed or tapped) within the cooldown: the answer is just above in the chat, so a
  // second identical copy is not sent (e.g. the customer typed "how to book?" and then also tapped "I want to book").
  const { data: answered } = await supabase.from('whatsapp_auto_reply_log').select('id').eq('conversation_id', conversationId).eq('kind', 'answer').not('external_id', 'is', null)
    .in('option_id', [option.id, TYPED_PREFIX + option.id]).gte('created_at', new Date(Date.now() - settings.cooldown_hours * 3600 * 1000).toISOString()).limit(1)
  if (answered?.length) { await recordCheck({ source: 'topic', text: `Menu: ${option.title_en}`, product: option.title_en, result: 'skipped', reason: `Already answered this topic in the last ${settings.cooldown_hours} hours` }); return }
  await sendAnswer(supabase, settings, conversationId, phone, { code: option.reply_code, handoff: option.handoff, tag: option.tag, logOptionId: option.id, lang, triggerExternalId: choiceExternalId })
}

// Someone from the team (not the auto reply) wrote to this customer in the last 24 hours. null: could not tell.
// Filtered here, not in the query: in SQL "attachment_name <> 'reaction'" is never true for a plain text reply
// (attachment_name is empty), so the query version missed exactly the replies it was meant to find.
async function teamIsTalking(supabase: SupabaseClient, conversationId: string): Promise<boolean | null> {
  const dayAgo = new Date(Date.now() - 24 * 3600 * 1000).toISOString()
  const { data, error } = await supabase.from('whatsapp_messages').select('sender_name, attachment_name')
    .eq('conversation_id', conversationId).eq('direction', 'outbound').gte('created_at', dayAgo).order('created_at', { ascending: false }).limit(50)
  if (error) return null
  return (data ?? []).some((message: any) => message.sender_name !== SENDER_NAME && message.attachment_name !== 'reaction' && message.attachment_name !== 'reaction attachment')
}

// After an automatic answer the customer usually replies with what it asked for (booking number, email…): that reply
// must not get the menu. The team sees it in the chat.
const ANSWER_QUIET_MS = 30 * 60 * 1000

// Instant answers: a customer typed a message (not about a coming-soon product). Answers its topic, or sends the menu.
// Every decision is written to the diagnostics list, so "why did / didn't it reply?" has an answer in the settings.
export async function handleTypedMessage(supabase: SupabaseClient, conversationId: string, phone: string, text: string, externalId: string) {
  const settings = await loadAutoReplySettings(supabase)
  if (!instantAnswersOn(settings) || !settings) return
  const check = (result: 'sent' | 'skipped' | 'failed', reason: string, topic: string | null = null) => recordCheck({ source: 'topic', text: text || '(photo, voice note or file)', product: topic, result, reason })
  const { data: conversation } = await supabase.from('whatsapp_conversations').select('whatsapp_contacts(contact_type)').eq('id', conversationId).maybeSingle()
  const contact: any = Array.isArray((conversation as any)?.whatsapp_contacts) ? (conversation as any).whatsapp_contacts[0] : (conversation as any)?.whatsapp_contacts
  if (['team', 'supplier'].includes(contact?.contact_type)) return check('skipped', `This contact is marked ${contact.contact_type === 'team' ? 'Team' : 'Vendor'}`)
  const talking = await teamIsTalking(supabase, conversationId)
  if (talking === null) return check('failed', 'Could not check whether the team is already in this chat')
  if (talking) return check('skipped', 'Someone from the team replied in the last 24 hours')
  const lang = detectLanguage(text)
  const now = Date.now()
  // A photo, voice note or file without a caption has no words to read: it gets the menu.
  const decision = text.trim() ? decideTopic(text, settings.options.map((option) => option.id)) : { kind: 'menu' as const, reason: 'No text (photo, voice note or file)' }
  if (decision.kind === 'none') return check('skipped', decision.reason)
  if (decision.kind === 'menu') {
    const { data: recentAnswer } = await supabase.from('whatsapp_auto_reply_log').select('id').eq('conversation_id', conversationId).eq('kind', 'answer').not('external_id', 'is', null).gte('created_at', new Date(now - ANSWER_QUIET_MS).toISOString()).limit(1)
    if (recentAnswer?.length) return check('skipped', `${decision.reason}; an automatic answer went out in the last 30 minutes (the customer is probably replying to it)`)
    const { data: recentMenu } = await supabase.from('whatsapp_auto_reply_log').select('id').eq('conversation_id', conversationId).eq('kind', 'menu').gte('created_at', new Date(now - settings.cooldown_hours * 3600 * 1000).toISOString()).limit(1)
    if (recentMenu?.length) return check('skipped', `${decision.reason}; the menu was already sent in the last ${settings.cooldown_hours} hours`)
    const sent = await sendMenu(supabase, settings, conversationId, phone, { externalId, text }).catch(() => false)
    return check(sent ? 'sent' : 'failed', sent ? `${decision.reason}: sent the menu` : 'The menu could not be sent')
  }
  // A clear topic. The same topic is answered once per cooldown, whether it was typed or tapped in the menu.
  const option = decision.kind === 'menu-option' ? settings.options.find((item) => item.id === decision.optionId)! : null
  const topicKey = option ? option.id : decision.intent
  const label = option ? option.title_en : decision.intent.replace(/_/g, ' ')
  const { data: answered } = await supabase.from('whatsapp_auto_reply_log').select('id').eq('conversation_id', conversationId).eq('kind', 'answer').not('external_id', 'is', null)
    .in('option_id', [topicKey, TYPED_PREFIX + topicKey]).gte('created_at', new Date(now - settings.cooldown_hours * 3600 * 1000).toISOString()).limit(1)
  if (answered?.length) return check('skipped', `Already answered this topic in the last ${settings.cooldown_hours} hours`, label)
  const result = option
    ? await sendAnswer(supabase, settings, conversationId, phone, { code: option.reply_code, handoff: option.handoff, tag: option.tag, logOptionId: TYPED_PREFIX + option.id, lang, triggerExternalId: externalId })
    : decision.kind === 'quick-reply' ? await sendAnswer(supabase, settings, conversationId, phone, { code: decision.code, handoff: decision.handoff, tag: decision.tag, logOptionId: TYPED_PREFIX + decision.intent, lang, triggerExternalId: externalId }) : null
  if (!result || result.duplicate) return
  if (!result.ok) return check('failed', `WhatsApp did not send it: ${result.error || 'unknown error'}`, label)
  const evidence = 'evidence' in decision ? ` (matched “${decision.evidence}”)` : ''
  return check('sent', `${result.handoff ? 'Answered and handed to the team' : 'Answered'}${evidence}`, label)
}

// Runs every minute (Vercel cron): customers whose latest message has waited `delay_seconds` with no answer.
export async function runDueMenus(supabase: SupabaseClient) {
  const settings = await loadAutoReplySettings(supabase)
  if (!settings?.enabled) return { checked: 0, sent: 0 }
  // Instant answers handle every message as it arrives (webhook), so the timed menu stays out of it.
  if (instantAnswersOn(settings)) return { checked: 0, sent: 0, instant: true }
  const now = Date.now()
  const windowStart = new Date(now - Math.max(15 * 60, settings.delay_seconds + 10 * 60) * 1000).toISOString()
  const { data: rows, error } = await supabase.from('whatsapp_conversations')
    .select('id, last_message_at, whatsapp_contacts(phone, contact_type), whatsapp_messages(external_id, direction, body, attachment_name, sender_name, created_at)')
    .gte('last_message_at', windowStart)
    .order('created_at', { referencedTable: 'whatsapp_messages', ascending: false })
    .limit(6, { referencedTable: 'whatsapp_messages' })
    .limit(200)
  if (error) throw error
  let sent = 0
  for (const row of rows ?? []) {
    const contact: any = Array.isArray(row.whatsapp_contacts) ? row.whatsapp_contacts[0] : row.whatsapp_contacts
    if (!contact?.phone || ['team', 'supplier'].includes(contact.contact_type)) continue
    const messages = (row.whatsapp_messages ?? []).filter((m: any) => m.attachment_name !== 'reaction' && m.attachment_name !== 'reaction attachment')
    const latest: any = messages[0]
    if (!latest || latest.direction !== 'inbound' || !latest.external_id) continue
    const waited = now - new Date(latest.created_at).getTime()
    if (waited < settings.delay_seconds * 1000) continue
    // A person from the team is already talking to this customer (replied in the last 24 hours): stay out of it.
    // Unsure (the check failed): stay quiet rather than interrupt a conversation.
    if ((await teamIsTalking(supabase, row.id)) !== false) continue
    const since = new Date(now - settings.cooldown_hours * 3600 * 1000).toISOString()
    const { data: recent } = await supabase.from('whatsapp_auto_reply_log').select('id').eq('conversation_id', row.id).eq('kind', 'menu').gte('created_at', since).limit(1)
    if (recent?.length) continue
    if (await sendMenu(supabase, settings, row.id, contact.phone, { externalId: latest.external_id, text: latest.body || '' })) sent++
  }
  return { checked: rows?.length ?? 0, sent }
}
