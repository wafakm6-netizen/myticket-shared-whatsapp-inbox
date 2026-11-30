import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabaseClient } from '@/lib/supabase/server'
import { sendBrowserPush } from '@/lib/notifications/push'
import { waitingSince, type FollowUpRow } from '@/lib/follow-ups'

// 9:00 Oman time (05:00 UTC, vercel.json): one notification per agent who has follow-ups due today or vendors waiting
// for a reply. Agents with nothing due get nothing, and nobody gets it twice in a day.
export const dynamic = 'force-dynamic'
const FIELDS = 'id, conversation_id, due_at, note, created_by, snooze_count, done_at, created_at'

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  const authorized = secret ? request.headers.get('authorization') === `Bearer ${secret}` : /vercel-cron/i.test(request.headers.get('user-agent') || '')
  if (!authorized) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  try {
    const supabase = createServerSupabaseClient()
    const now = Date.now()
    // "Today" in Oman (UTC+4): ends at 20:00 UTC.
    const oman = new Date(now + 4 * 3600 * 1000)
    const day = oman.toISOString().slice(0, 10)
    const endOfToday = Date.UTC(oman.getUTCFullYear(), oman.getUTCMonth(), oman.getUTCDate(), 20, 0, 0)

    const [{ data: agents }, { data: rows, error: rowsError }, { data: vendors }] = await Promise.all([
      supabase.from('whatsapp_agents').select('id, display_name').eq('is_active', true),
      supabase.from('whatsapp_follow_ups').select(FIELDS).gte('created_at', new Date(now - 180 * 24 * 3600 * 1000).toISOString()).limit(5000),
      supabase.from('whatsapp_conversations').select('id, assigned_agent_id, whatsapp_contacts!inner(contact_type), whatsapp_messages(direction, sender_name, attachment_name, created_at)')
        .eq('whatsapp_contacts.contact_type', 'supplier').order('created_at', { referencedTable: 'whatsapp_messages', ascending: false }).limit(5, { referencedTable: 'whatsapp_messages' }).limit(2000),
    ])
    if (rowsError) return NextResponse.json({ skipped: 'follow-up tables not created yet' })
    const byName = new Map((agents ?? []).map((agent) => [agent.display_name, agent.id]))
    const rowsFor = new Map<string, FollowUpRow[]>()
    for (const row of (rows ?? []) as FollowUpRow[]) rowsFor.set(row.conversation_id, [...(rowsFor.get(row.conversation_id) ?? []), row])
    const assigned = new Map<string, string | null>()
    const due = new Map<string, number>(), waiting = new Map<string, number>()
    for (const conversation of vendors ?? []) {
      assigned.set(conversation.id, conversation.assigned_agent_id)
      const messages = [...(conversation.whatsapp_messages ?? [])].reverse().map((m: any) => ({ outbound: m.direction === 'outbound', at: m.created_at, sender: m.sender_name, reaction: m.attachment_name === 'reaction' || m.attachment_name === 'reaction attachment' }))
      if (!waitingSince(messages, rowsFor.get(conversation.id) ?? [], now)) continue
      const lastSender = [...messages].reverse().find((m) => m.outbound)?.sender
      const owner = conversation.assigned_agent_id || (lastSender ? byName.get(lastSender) : undefined)
      if (owner) waiting.set(owner, (waiting.get(owner) ?? 0) + 1)
    }
    // Manual follow-ups due today or earlier. Owner: the chat's assignee, else whoever set it.
    const openDue = ((rows ?? []) as FollowUpRow[]).filter((row) => !row.done_at && new Date(row.due_at).getTime() < endOfToday)
    if (openDue.length) {
      const missing = openDue.map((row) => row.conversation_id).filter((id) => !assigned.has(id))
      if (missing.length) {
        const { data: more } = await supabase.from('whatsapp_conversations').select('id, assigned_agent_id').in('id', missing)
        for (const conversation of more ?? []) assigned.set(conversation.id, conversation.assigned_agent_id)
      }
      for (const row of openDue) { const owner = assigned.get(row.conversation_id) || row.created_by; if (owner) due.set(owner, (due.get(owner) ?? 0) + 1) }
    }

    const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://whatsapp.myticketom.com'
    let sent = 0
    for (const agentId of new Set([...due.keys(), ...waiting.keys()])) {
      const dueCount = due.get(agentId) ?? 0, waitingCount = waiting.get(agentId) ?? 0
      const claim = await supabase.from('whatsapp_follow_up_digests').insert({ agent_id: agentId, day })
      if (claim.error) continue // already sent today
      const parts = [dueCount ? `${dueCount} follow-up${dueCount === 1 ? '' : 's'} due today` : '', waitingCount ? `${waitingCount} vendor${waitingCount === 1 ? '' : 's'} waiting for a reply` : ''].filter(Boolean)
      const { data: subscriptions } = await supabase.from('whatsapp_push_subscriptions').select('endpoint,p256dh,auth').eq('agent_id', agentId)
      await Promise.allSettled((subscriptions ?? []).map(async (subscription) => {
        const outcome = await sendBrowserPush(subscription, { title: '⏰ Your follow-ups', body: parts.join(' · '), tag: 'myticket-follow-ups', url: `${appUrl}/?followups=1` })
        if (outcome === 'expired') await supabase.from('whatsapp_push_subscriptions').delete().eq('endpoint', subscription.endpoint)
      }))
      sent++
    }
    return NextResponse.json({ day, agentsNotified: sent })
  } catch (error) {
    console.error('[follow-ups] digest failed', error)
    return NextResponse.json({ error: 'Digest failed.' }, { status: 500 })
  }
}
