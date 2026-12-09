import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabaseClient } from '@/lib/supabase/server'
import { requireAgent } from '@/lib/auth'

function normalizeWhatsAppNumber(value: string) {
  return value.trim().replace(/[^0-9]/g, '')
}

// Download a WhatsApp media item and upload it again, giving a new media ID this business number can send.
async function copyWhatsAppMedia(sourceId: string, token: string, phoneNumberId: string, name: string) {
  const graph = process.env.META_GRAPH_VERSION ?? 'v23.0'
  try {
    const metaResponse = await fetch(`https://graph.facebook.com/${graph}/${encodeURIComponent(sourceId)}`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' })
    const meta = await metaResponse.json().catch(() => null)
    if (!metaResponse.ok || typeof meta?.url !== 'string') return null
    const fileResponse = await fetch(meta.url, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' })
    if (!fileResponse.ok) return null
    const mimeType = String(meta.mime_type || fileResponse.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim()
    const extension = mimeType.split('/')[1]?.replace('mpeg', 'mp3').replace('quicktime', 'mov') || 'bin'
    const fileName = name && /\.[a-z0-9]{2,5}$/i.test(name) ? name : `forwarded.${extension}`
    const upload = new FormData()
    upload.append('messaging_product', 'whatsapp')
    upload.append('type', mimeType)
    upload.append('file', new File([await fileResponse.arrayBuffer()], fileName, { type: mimeType }), fileName)
    const uploadResponse = await fetch(`https://graph.facebook.com/${graph}/${phoneNumberId}/media`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: upload })
    const uploaded = await uploadResponse.json().catch(() => null)
    if (!uploadResponse.ok || typeof uploaded?.id !== 'string') { console.error('[send] forward media upload rejected', uploaded?.error?.message); return null }
    return { id: uploaded.id as string, mimeType }
  } catch (error) {
    console.error('[send] forward media copy failed', error)
    return null
  }
}

function maskPhone(value: string) {
  return value.length <= 4 ? '****' : `${'*'.repeat(Math.max(4, value.length - 4))}${value.slice(-4)}`
}

export async function POST(request: NextRequest) {
  const auth = await requireAgent()
  if (auth.error) return auth.error

  // eslint-disable-next-line prefer-const
  let { to, text, conversationId, attachmentUrl, attachmentName, attachmentType, mediaId, template, replyToMessageId, reaction, forwardAttachmentUrl } = await request.json().catch(() => ({}))
  const messageText = typeof text === 'string' ? text.trim() : ''
  const reactionEmoji = typeof reaction?.emoji === 'string' ? reaction.emoji.trim() : ''
  if (reaction && (typeof reaction.emoji !== 'string' || reactionEmoji.length > 16 || typeof reaction.messageId !== 'string')) return NextResponse.json({ error: 'Invalid reaction.' }, { status: 400 })
  if (typeof to !== 'string' || !to.trim() || (!reaction && !template && !mediaId && !attachmentUrl && !forwardAttachmentUrl && (typeof text !== 'string' || !text.trim()))) {
    return NextResponse.json({ error: 'Both recipient and message are required.' }, { status: 400 })
  }

  try {
    const supabase = createServerSupabaseClient()
    const recipient = normalizeWhatsAppNumber(to)
    if (!recipient) return NextResponse.json({ error: 'Recipient phone number is invalid.' }, { status: 400 })

    let conversation = conversationId
    if (!conversation) {
      // Keep an existing contact's saved name; only a new contact gets the number as its name.
      const { data: existing, error: lookupError } = await supabase.from('whatsapp_contacts').select('id').eq('external_id', recipient).maybeSingle()
      if (lookupError) throw lookupError
      const { data: contact, error: contactError } = existing ? { data: existing, error: null } : await supabase
        .from('whatsapp_contacts')
        .upsert({ external_id: recipient, display_name: to.trim(), phone: to.trim() }, { onConflict: 'external_id' })
        .select('id')
        .single()
      if (contactError) throw contactError

      const { data: created, error: conversationError } = await supabase
        .from('whatsapp_conversations')
        .upsert({ contact_id: contact.id }, { onConflict: 'contact_id' })
        .select('id')
        .single()
      if (conversationError) throw conversationError
      conversation = created.id
    }

    // Meta only allows free-form replies within 24 hours of the customer's
    // latest inbound message. An accepted API request may still fail later
    // through a delivery-status webhook if this window is closed.
    if (!template) {
      const { data: latestInbound, error: inboundError } = await supabase
        .from('whatsapp_messages')
        .select('sent_at')
        .eq('conversation_id', conversation)
        .eq('direction', 'inbound')
        .order('sent_at', { ascending: false })
        .limit(1)
      if (inboundError) throw inboundError
      const lastCustomerMessage = latestInbound?.[0]?.sent_at
      if (!lastCustomerMessage || Date.now() - new Date(lastCustomerMessage).getTime() >= 24 * 60 * 60 * 1000) {
        return NextResponse.json({
          error: 'The WhatsApp 24-hour reply window has expired. Send an approved Meta WhatsApp template to reopen this conversation. Normal messages can be sent after the customer replies.',
          code: 'WHATSAPP_WINDOW_CLOSED',
        }, { status: 409 })
      }
    }

    const token = process.env.WHATSAPP_ACCESS_TOKEN
    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID
    if (!token || !phoneNumberId) {
      console.error('[send] WhatsApp configuration missing', { hasAccessToken: Boolean(token), hasPhoneNumberId: Boolean(phoneNumberId) })
      return NextResponse.json({ error: 'WhatsApp Cloud API is not configured.' }, { status: 503 })
    }

    // Reactions go to Meta as their own message type and are stored as a small row pointing at the reacted message.
    if (reaction) {
      const { data: target, error: targetError } = await supabase.from('whatsapp_messages').select('external_id').eq('id', reaction.messageId).eq('conversation_id', conversation).maybeSingle()
      if (targetError) throw targetError
      if (!target?.external_id) return NextResponse.json({ error: 'This message cannot be reacted to because its WhatsApp ID is unavailable.' }, { status: 400 })
      const graphVersion = process.env.META_GRAPH_VERSION ?? 'v23.0'
      const response = await fetch(`https://graph.facebook.com/${graphVersion}/${phoneNumberId}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: recipient, type: 'reaction', reaction: { message_id: target.external_id, emoji: reactionEmoji } }),
      })
      const result = await response.json().catch(() => null)
      const externalId = result?.messages?.[0]?.id ?? null
      if (!response.ok || !externalId) return NextResponse.json({ error: result?.error?.message || 'Meta rejected this reaction.' }, { status: 502 })
      const { data: message, error } = await supabase
        .from('whatsapp_messages')
        .insert({ conversation_id: conversation, external_id: externalId, reply_to_external_id: target.external_id, direction: 'outbound', body: reactionEmoji, attachment_name: 'reaction', status: 'queued', sent_at: new Date().toISOString() })
        .select('id')
        .single()
      if (error) throw error
      return NextResponse.json({ message })
    }

    // Forwarding an attachment: media stored with WhatsApp (shown through /api/media) is downloaded and uploaded again,
    // because a received media ID cannot be sent on; a public link is passed on as it is.
    if (typeof forwardAttachmentUrl === 'string' && forwardAttachmentUrl && !template) {
      const sourceId = /^\/api\/media\?mediaId=([^&]+)$/.exec(forwardAttachmentUrl)?.[1]
      if (sourceId) {
        const copied = await copyWhatsAppMedia(decodeURIComponent(sourceId), token, phoneNumberId, typeof attachmentName === 'string' ? attachmentName : '')
        if (!copied) return NextResponse.json({ error: 'This attachment could not be copied for forwarding.' }, { status: 502 })
        mediaId = copied.id
        attachmentType = copied.mimeType
        attachmentUrl = undefined
      } else if (/^https:\/\//.test(forwardAttachmentUrl)) {
        attachmentUrl = forwardAttachmentUrl
      } else return NextResponse.json({ error: 'This attachment cannot be forwarded.' }, { status: 400 })
    }

    if (template && (mediaId || attachmentUrl)) return NextResponse.json({ error: 'Template messages cannot include a separate attachment.' }, { status: 400 })
    if (template && (typeof template.name !== 'string' || !/^[a-z0-9_]{1,512}$/.test(template.name) || typeof template.languageCode !== 'string' || !/^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(template.languageCode) || !Array.isArray(template.parameters) || template.parameters.some((p: unknown) => typeof p !== 'string' || !p.trim()))) return NextResponse.json({ error: 'Invalid template selection or missing variables.' }, { status: 400 })
    if (template?.buttonUrlSuffix !== undefined && (typeof template.buttonUrlSuffix !== 'string' || !template.buttonUrlSuffix.trim() || template.buttonUrlSuffix.length > 200 || /[\r\n\t]/.test(template.buttonUrlSuffix))) return NextResponse.json({ error: 'Invalid template button value.' }, { status: 400 })
    // A template's image or document header: a file already uploaded to WhatsApp (id), or a public https link that
    // WhatsApp downloads itself (link; used by API clients such as the booking backend for each booking's ticket PDF).
    const headerLink = typeof template?.header?.link === 'string' ? template.header.link.trim() : ''
    const validHeaderLink = (() => { try { const url = new URL(headerLink); return url.protocol === 'https:' && headerLink.length <= 2000 && !/[\s]/.test(headerLink) } catch { return false } })()
    if (template?.header && (!['image', 'document'].includes(template.header.type) || (headerLink ? !validHeaderLink : (typeof template.header.id !== 'string' || !/^\d{8,30}$/.test(template.header.id))))) return NextResponse.json({ error: headerLink ? 'The template file link must be a public https URL.' : 'Invalid template media attachment.' }, { status: 400 })
    if (template?.header?.filename !== undefined && (typeof template.header.filename !== 'string' || !template.header.filename.trim() || template.header.filename.length > 200 || /[\r\n\t]/.test(template.header.filename))) return NextResponse.json({ error: 'Invalid template file name.' }, { status: 400 })
    const type = template ? 'template' : mediaId ? (attachmentType === 'sticker' || attachmentType === 'image/webp' ? 'sticker' : attachmentType?.startsWith('image/') ? 'image' : attachmentType?.startsWith('video/') ? 'video' : attachmentType?.startsWith('audio/') || !attachmentType ? 'audio' : 'document') : attachmentUrl ? (attachmentType?.startsWith('image/') ? 'image' : 'document') : 'text'
    const messageBody = type === 'template' ? { messaging_product: 'whatsapp', recipient_type: 'individual', to: recipient, type: 'template', template: { name: template.name, language: { code: template.languageCode }, ...((template.header || template.parameters.length || template.buttonUrlSuffix) ? { components: [...(template.header ? [{ type: 'header', parameters: [{ type: template.header.type, [template.header.type]: { ...(headerLink ? { link: headerLink } : { id: template.header.id }), ...(template.header.type === 'document' && template.header.filename ? { filename: template.header.filename.trim() } : {}) } }] }] : []), ...(template.parameters.length ? [{ type: 'body', parameters: template.parameters.map((value: string) => ({ type: 'text', text: value.trim() })) }] : []), ...(template.buttonUrlSuffix ? [{ type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: template.buttonUrlSuffix.trim() }] }] : [])] } : {}) } } : type === 'sticker' ? { messaging_product: 'whatsapp', recipient_type: 'individual', to: recipient, type: 'sticker', sticker: { id: mediaId } } : type === 'audio' ? { messaging_product: 'whatsapp', recipient_type: 'individual', to: recipient, type: 'audio', audio: { id: mediaId } } : type === 'text'
      ? { messaging_product: 'whatsapp', recipient_type: 'individual', to: recipient, type, text: { body: text.trim() } }
      : { messaging_product: 'whatsapp', recipient_type: 'individual', to: recipient, type, [type]: { ...(mediaId ? { id: mediaId } : { link: attachmentUrl }), ...(type === 'document' && attachmentName ? { filename: attachmentName } : {}), ...(messageText && ['image', 'video', 'document'].includes(type) ? { caption: messageText } : {}) } }

    let replyToExternalId: string | null = null
    if (replyToMessageId) {
      const { data: original, error: originalError } = await supabase.from('whatsapp_messages').select('external_id').eq('id', replyToMessageId).eq('conversation_id', conversation).maybeSingle()
      if (originalError) throw originalError
      if (!original?.external_id) return NextResponse.json({ error: 'This message cannot be replied to because its WhatsApp ID is unavailable.' }, { status: 400 })
      replyToExternalId = original.external_id
      if (!template) Object.assign(messageBody, { context: { message_id: replyToExternalId } })
    }

    // Diagnostic: send uploaded Ogg/Opus as a regular audio attachment, not a voice note.
    // Deliberately omit audio.voice; Meta webhook delivery status remains authoritative.
    const graphVersion = process.env.META_GRAPH_VERSION ?? 'v23.0'
    console.info('[send] sending WhatsApp message', { recipient: maskPhone(recipient), phoneNumberId, graphVersion, type, audioMode: type === 'audio' ? 'regular-attachment' : undefined, voiceFlagPresent: type === 'audio' ? Object.prototype.hasOwnProperty.call((messageBody as { audio?: Record<string, unknown> }).audio ?? {}, 'voice') : undefined })

    const response = await fetch(
      `https://graph.facebook.com/${graphVersion}/${phoneNumberId}/messages`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(messageBody),
      },
    )
    const result = await response.json().catch(() => null)
    const externalId = result?.messages?.[0]?.id ?? null
    const accepted = response.ok && Boolean(externalId)
    const status = accepted ? 'queued' : 'failed'

    console.info('[send] Meta WhatsApp response', {
      httpStatus: response.status,
      accepted,
      messageId: externalId,
      recipient: maskPhone(recipient),
      contacts: Array.isArray(result?.contacts) ? result.contacts.map((contact: any) => ({ input: contact?.input ? maskPhone(String(contact.input)) : undefined, waId: contact?.wa_id ? maskPhone(String(contact.wa_id)) : undefined })) : undefined,
      error: result?.error ? { message: result.error.message, type: result.error.type, code: result.error.code, errorSubcode: result.error.error_subcode, errorData: result.error.error_data } : undefined,
    })

    const { data: message, error } = await supabase
      .from('whatsapp_messages')
      .insert({
        conversation_id: conversation,
        external_id: externalId,
        reply_to_external_id: replyToExternalId,
        direction: 'outbound',
        sender_name: auth.agent?.display_name ?? null,
        body: template ? `[Template] ${template.name}` : messageText || null,
        attachment_url: mediaId ? `/api/media?mediaId=${encodeURIComponent(mediaId)}` : attachmentUrl ?? null,
        attachment_name: type === 'sticker' ? 'sticker attachment' : mediaId && type === 'audio' ? 'Voice message' : attachmentName ?? null,
        status,
        failure_reason: accepted ? null : (result?.error?.message || 'Meta rejected this message.'),
        sent_at: new Date().toISOString(),
      })
      .select('id, conversation_id, body, attachment_url, attachment_name, status, created_at, external_id')
      .single()
    if (error) throw error

    const { error: conversationUpdateError } = await supabase
      .from('whatsapp_conversations')
      .update({ last_message_at: new Date().toISOString() })
      .eq('id', conversation)
    if (conversationUpdateError) throw conversationUpdateError

    if (!accepted) {
      const metaMessage = result?.error?.message || 'Meta did not accept the WhatsApp message.'
      const metaCode = result?.error?.code
      console.error('[send] Meta rejected message', { code: metaCode, message: metaMessage, recipient: maskPhone(recipient) })
      return NextResponse.json(
        { success: false, error: metaMessage, metaCode, message },
        { status: response.ok ? 502 : response.status >= 400 && response.status < 600 ? response.status : 502 },
      )
    }

    const { error: resetError } = await supabase.from('whatsapp_notification_cycles').upsert({ conversation_id: conversation, notified_since_reply: false, updated_at: new Date().toISOString() }, { onConflict: 'conversation_id' })
    if (resetError) console.error('[send] notification reset failed',resetError)
    return NextResponse.json({ success: true, message, metaMessageId: externalId }, { status: 200 })
  } catch (error) {
    console.error('[send] failed', error)
    return NextResponse.json({ error: 'Message could not be sent.' }, { status: 500 })
  }
}
