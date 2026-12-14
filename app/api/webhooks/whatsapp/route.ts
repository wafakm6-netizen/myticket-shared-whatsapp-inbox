import { createHmac, timingSafeEqual } from 'crypto'
import { NextRequest, NextResponse, after } from 'next/server'
import { getMedia } from '@/lib/media-cache'
import { createServerSupabaseClient } from '@/lib/supabase/server'
import { notifyFirstInbound } from '@/lib/notifications/deliver'
import { emitEvent } from '@/lib/api/events'
import { broadcastInboxChange } from '@/lib/realtime/broadcast'
import { handleMenuChoice, MENU_PREFIX } from '@/lib/auto-reply/engine'
import { handleCustomerText } from '@/lib/auto-reply/customer-text'

function verifyMetaSignature(rawBody: string, signature: string | null) {
  const appSecret = process.env.META_APP_SECRET
  if (!appSecret || !signature?.startsWith('sha256=')) return false

  const expected = `sha256=${createHmac('sha256', appSecret).update(rawBody, 'utf8').digest('hex')}`
  const receivedBuffer = Buffer.from(signature, 'utf8')
  const expectedBuffer = Buffer.from(expected, 'utf8')

  return receivedBuffer.length === expectedBuffer.length && timingSafeEqual(receivedBuffer, expectedBuffer)
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  if (searchParams.get('hub.mode') === 'subscribe' && searchParams.get('hub.verify_token') === process.env.WHATSAPP_VERIFY_TOKEN && searchParams.get('hub.challenge')) return new NextResponse(searchParams.get('hub.challenge'), { status: 200 })
  return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
}

export async function POST(request: NextRequest) {
  try {
    const rawBody = await request.text()
    const signature = request.headers.get('x-hub-signature-256')

    if (!process.env.META_APP_SECRET) {
      console.error('[whatsapp webhook] META_APP_SECRET is not configured')
      return NextResponse.json({ received: false, error: 'Webhook verification is not configured' }, { status: 503 })
    }

    if (!verifyMetaSignature(rawBody, signature)) {
      console.warn('[whatsapp webhook] rejected request with invalid Meta signature')
      return NextResponse.json({ received: false, error: 'Invalid webhook signature' }, { status: 401 })
    }

    let payload: any
    try {
      payload = JSON.parse(rawBody)
    } catch {
      return NextResponse.json({ received: false, error: 'Invalid webhook payload' }, { status: 400 })
    }

    const supabase = createServerSupabaseClient()
    let stored = 0
    for (const entry of payload?.entry ?? []) for (const change of entry.changes ?? []) {
      const value = change.value ?? {}
      const profileByPhone = new Map((value.contacts ?? []).map((contact: any) => [contact.wa_id, contact.profile?.name]))
      for (const item of value.messages ?? []) {
        const phone = item.from
        if (!phone) continue
        const profileName = profileByPhone.get(phone)
        // A WhatsApp profile name must never overwrite a name saved by an inbox agent.
        // Create the contact only when it does not exist; preserve existing contact details.
        const { data: existingContact, error: lookupError } = await supabase.from('whatsapp_contacts')
          .select('id, display_name').eq('external_id', phone).maybeSingle()
        if (lookupError) throw lookupError
        let contact = existingContact
        if (!contact) {
          const { data: createdContact, error: contactError } = await supabase.from('whatsapp_contacts')
            .upsert({ external_id: phone, display_name: profileName || phone, phone }, { onConflict: 'external_id', ignoreDuplicates: true })
            .select('id, display_name').maybeSingle()
          if (contactError) throw contactError
          contact = createdContact
          if (!contact) {
            const { data: concurrentContact, error: concurrentError } = await supabase.from('whatsapp_contacts')
              .select('id, display_name').eq('external_id', phone).single()
            if (concurrentError) throw concurrentError
            contact = concurrentContact
          }
        }
        const { data: conversation, error: conversationError } = await supabase.from('whatsapp_conversations').upsert({ contact_id: contact.id, status: 'open', last_message_at: new Date().toISOString() }, { onConflict: 'contact_id' }).select('id, unread_count, assigned_agent_id').single()
        if (conversationError) throw conversationError
        const { data: existingMessage, error: existingMessageError } = await supabase.from('whatsapp_messages').select('id').eq('external_id',item.id).maybeSingle()
        if (existingMessageError) throw existingMessageError
        if (existingMessage) continue
        // A customer's reaction is stored as a small row pointing at the reacted message (an empty emoji removes it);
        // it shows as a badge on that message, not as a new message, so it doesn't add to the unread count.
        if (item.type === 'reaction' && item.reaction?.message_id) {
          const { error: reactionError } = await supabase.from('whatsapp_messages').upsert({ conversation_id: conversation.id, external_id: item.id, reply_to_external_id: item.reaction.message_id, direction: 'inbound', sender_name: profileName || contact.display_name, body: item.reaction.emoji ?? '', attachment_name: 'reaction', status: 'delivered', sent_at: new Date(Number(item.timestamp ?? 0) * 1000).toISOString() }, { onConflict: 'external_id' })
          if (reactionError) throw reactionError
          stored++
          await broadcastInboxChange(conversation.id)
          continue
        }
        const media = item.image || item.document || item.video || item.audio || item.sticker
        // Meta delivers template quick-reply buttons as type "button" and
        // interactive buttons as type "interactive", not as text messages.
        const buttonReply = item.button?.text ?? item.interactive?.button_reply?.title ?? item.interactive?.list_reply?.title ?? null
        const incomingBody = item.text?.body ?? buttonReply ?? item.image?.caption ?? item.video?.caption ?? item.document?.caption ?? item.caption ?? media?.filename ?? null
        const { error: messageError } = await supabase.from('whatsapp_messages').upsert({ conversation_id: conversation.id, external_id: item.id, reply_to_external_id: item.context?.id ?? null, direction: 'inbound', sender_name: profileName || contact.display_name, body: incomingBody, attachment_url: media?.id ? `/api/media?mediaId=${encodeURIComponent(media.id)}` : null, attachment_name: media?.filename ?? (item.type === 'text' ? null : `${item.type || 'unknown'} attachment`), status: 'delivered', sent_at: new Date(Number(item.timestamp ?? 0) * 1000).toISOString() }, { onConflict: 'external_id' })
        if (messageError) throw messageError
        await supabase.from('whatsapp_conversations').update({ unread_count: (conversation.unread_count ?? 0) + 1, last_message_at: new Date().toISOString() }).eq('id', conversation.id)
        stored++
        // Open inboxes fetch the chat now, before the push notification goes out.
        await broadcastInboxChange(conversation.id)
        // A tap on the auto-reply menu: answer it right after the webhook has replied to Meta.
        { const choiceId = item.interactive?.list_reply?.id
          if (item.type === 'interactive' && typeof choiceId === 'string' && choiceId.startsWith(MENU_PREFIX)) { const conversationId = conversation.id; after(() => handleMenuChoice(supabase, conversationId, phone, choiceId, item.id).catch((error) => console.error('[auto-reply] choice failed', error))) } }
        // Typed text gets its automatic answer at once: a coming-soon product it names ("not bookable yet"), or its topic
        // (instant answers), or the menu.
        // Photos, voice notes and files count too (their caption is read; without one they get the menu).
        { const text = item.type === 'text' ? (typeof item.text?.body === 'string' ? item.text.body : '') : (media && typeof media.caption === 'string' ? media.caption : (typeof item.caption === 'string' ? item.caption : ''))
          if (item.type === 'text' ? !!text : !!media) { const conversationId = conversation.id; const messageId = item.id; after(() => handleCustomerText(supabase, conversationId, phone, text, messageId)) } }
        // Keep a permanent copy of the media (WhatsApp deletes it after ~30 days); runs after the webhook has answered.
        if (typeof media?.id === 'string') { const mediaId = media.id; after(async () => { await getMedia(mediaId) }) }
        // Tell API clients (myticket.om, the AI assistant) about the new message, after the webhook has answered.
        { const event = { conversation_id: conversation.id, message_id: item.id, type: item.type, from: phone, contact_name: profileName || contact.display_name, body: incomingBody, assigned_agent_id: conversation.assigned_agent_id ?? null }; after(() => emitEvent('message.received', event)) }
        try { await notifyFirstInbound(supabase,conversation.id,item.id,contact.display_name,conversation.assigned_agent_id,incomingBody ?? (item.type === 'image' ? '📷 Photo' : item.type === 'video' ? '🎥 Video' : item.type === 'audio' ? '🎤 Voice message' : item.type === 'sticker' ? 'Sticker' : 'Attachment')) } catch (notificationError) { console.error('[whatsapp webhook] notification failed',notificationError) }
      }
      for (const status of value.statuses ?? []) {
        if (status.status === 'failed') {
          const errors = Array.isArray(status.errors) ? status.errors : []
          console.error('[whatsapp webhook] delivery failed', {
            messageId: status.id ?? null,
            status: status.status,
            errors: errors.map((error: any) => ({
              code: error.code ?? null,
              title: error.title ?? null,
              message: error.message ?? null,
              details: error.error_data?.details ?? null,
            })),
          })
        }
        const mapped = ['sent', 'delivered', 'read', 'failed'].includes(status.status) ? status.status : null
        if (mapped) {
          const failureReason = mapped === 'failed' && Array.isArray(status.errors)
            ? status.errors.map((error: any) => [error.code ? `Meta ${error.code}` : '', error.title, error.error_data?.details || error.message].filter(Boolean).join(': ')).join('; ').slice(0, 1500)
            : null
          const patch = mapped === 'failed' ? { status: mapped, failure_reason: failureReason || 'WhatsApp delivery failed; check the Meta delivery status.' } : { status: mapped }
          const { error: statusError } = await supabase.from('whatsapp_messages').update(patch).eq('external_id', status.id)
          if (statusError) throw statusError
          // Pass delivery statuses on to API clients (e.g. the booking backend matching its saved wamid).
          { const event = { message_id: status.id, status: mapped, timestamp: status.timestamp ?? null, recipient: status.recipient_id ?? null, error_code: mapped === 'failed' && Array.isArray(status.errors) ? status.errors[0]?.code ?? null : null }; after(() => emitEvent('message.status', event)) }
        }
      }
    }
    return NextResponse.json({ received: true, stored })
  } catch (error) {
    console.error('[whatsapp webhook] failed', error)
    return NextResponse.json({ received: false, error: 'Invalid webhook payload' }, { status: 400 })
  }
}
