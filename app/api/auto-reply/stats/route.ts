import { NextResponse } from 'next/server'
import { createServerSupabaseClient } from '@/lib/supabase/server'
import { requireAgent } from '@/lib/auth'

// Last 7 days of the auto reply, for the Workspace settings card: menus sent, which topic customers tapped, and typed
// questions answered instantly.
// Read-only: counts rows of whatsapp_auto_reply_log (one per menu sent, one per topic chosen).
export async function GET() {
  const auth = await requireAgent(); if (auth.error) return auth.error
  const since = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString()
  const { data, error } = await createServerSupabaseClient().from('whatsapp_auto_reply_log').select('kind, option_id, external_id').gte('created_at', since).limit(10000)
  if (error) return NextResponse.json({ error: 'Stats unavailable.' }, { status: 500 })
  const picks: Record<string, number> = {}
  let sent = 0, chosen = 0, comingSoon = 0, typed = 0
  for (const row of data ?? []) {
    if (row.kind === 'menu') sent++
    else if (row.kind === 'answer' && String(row.option_id || '').startsWith('showcase:')) { if (row.external_id) comingSoon++ }
    // Typed questions answered instantly (instant answers).
    else if (row.kind === 'answer' && String(row.option_id || '').startsWith('typed:')) { if (row.external_id) typed++ }
    else if (row.kind === 'answer') { chosen++; const id = row.option_id || 'unknown'; picks[id] = (picks[id] ?? 0) + 1 }
  }
  return NextResponse.json({ days: 7, sent, chosen, picks, comingSoon, typed })
}
