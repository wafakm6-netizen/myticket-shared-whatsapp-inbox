import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabaseClient } from '@/lib/supabase/server'
import { requireAgent } from '@/lib/auth'

// Follow-up reminders. GET: open follow-ups, and recent rows (the page uses them to know which "waiting for a reply"
// reminders were already handled). POST { conversationId, action }:
//   set    { dueAt, note }  create or change the chat's reminder
//   snooze { dueAt }        move it (or the automatic "waiting" reminder) to a later date
//   done                    close it (or dismiss the automatic "waiting" reminder)
const FIELDS = 'id, conversation_id, due_at, note, created_by, snooze_count, done_at, created_at'

export async function GET() {
  const auth = await requireAgent(); if (auth.error) return auth.error
  const supabase = createServerSupabaseClient()
  const since = new Date(Date.now() - 180 * 24 * 3600 * 1000).toISOString()
  const [open, recent] = await Promise.all([
    supabase.from('whatsapp_follow_ups').select(FIELDS).is('done_at', null).limit(2000),
    supabase.from('whatsapp_follow_ups').select(FIELDS).not('done_at', 'is', null).gte('created_at', since).order('created_at', { ascending: false }).limit(3000),
  ])
  // Table not created yet: the feature stays hidden until the SQL has been run.
  if (open.error) return NextResponse.json({ followUps: [], setupNeeded: true })
  return NextResponse.json({ followUps: [...(open.data ?? []), ...(recent.data ?? [])] })
}

const validDate = (value: unknown) => { const date = typeof value === 'string' ? new Date(value) : null; return date && Number.isFinite(date.getTime()) && date.getTime() > Date.now() - 24 * 3600 * 1000 && date.getTime() < Date.now() + 366 * 24 * 3600 * 1000 ? date.toISOString() : null }

export async function POST(request: NextRequest) {
  const auth = await requireAgent(); if (auth.error) return auth.error
  const body = await request.json().catch(() => null)
  const conversationId = typeof body?.conversationId === 'string' && /^[0-9a-f-]{36}$/i.test(body.conversationId) ? body.conversationId : ''
  const action = body?.action
  if (!conversationId || !['set', 'snooze', 'done'].includes(action)) return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })
  const supabase = createServerSupabaseClient()
  try {
    const { data: current, error } = await supabase.from('whatsapp_follow_ups').select(FIELDS).eq('conversation_id', conversationId).is('done_at', null).maybeSingle()
    if (error) throw error
    const now = new Date().toISOString()
    if (action === 'done') {
      if (current) await supabase.from('whatsapp_follow_ups').update({ done_at: now, updated_at: now }).eq('id', current.id)
      else await supabase.from('whatsapp_follow_ups').insert({ conversation_id: conversationId, due_at: now, note: 'No reply (dismissed)', created_by: auth.agent!.id, done_at: now })
      return NextResponse.json({ ok: true })
    }
    const dueAt = validDate(body?.dueAt)
    if (!dueAt) return NextResponse.json({ error: 'Choose a valid date.' }, { status: 400 })
    if (action === 'set') {
      const note = typeof body?.note === 'string' ? body.note.trim().slice(0, 140) || null : null
      const result = current
        ? await supabase.from('whatsapp_follow_ups').update({ due_at: dueAt, note, updated_at: now }).eq('id', current.id)
        : await supabase.from('whatsapp_follow_ups').insert({ conversation_id: conversationId, due_at: dueAt, note, created_by: auth.agent!.id })
      if (result.error) throw result.error
      return NextResponse.json({ ok: true })
    }
    // snooze
    const result = current
      ? await supabase.from('whatsapp_follow_ups').update({ due_at: dueAt, snooze_count: (current.snooze_count ?? 0) + 1, updated_at: now }).eq('id', current.id)
      : await supabase.from('whatsapp_follow_ups').insert({ conversation_id: conversationId, due_at: dueAt, note: 'No reply yet', created_by: auth.agent!.id, snooze_count: 1 })
    if (result.error) throw result.error
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('[follow-ups] update failed', err)
    return NextResponse.json({ error: 'The follow-up could not be saved.' }, { status: 500 })
  }
}
