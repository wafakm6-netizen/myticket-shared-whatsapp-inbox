import { NextRequest, NextResponse } from 'next/server'
import { requireAgent } from '@/lib/auth'
import { WHATS_NEW_TARGETS, loadSeen, loadWhatsNew, markSeen, saveWhatsNew, type WhatsNewItem } from '@/lib/whats-new'

// "What's new" tour. GET: the announcements and which ones this teammate has already seen.
// POST { seen: [ids] }: mark them seen. PUT { items }: admins publish the list.
export async function GET() {
  const auth = await requireAgent(); if (auth.error) return auth.error
  const [items, seen] = await Promise.all([loadWhatsNew(), loadSeen(auth.agent.id)])
  return NextResponse.json({ items, seen })
}

export async function POST(request: NextRequest) {
  const auth = await requireAgent(); if (auth.error) return auth.error
  const body = await request.json().catch(() => null)
  const ids = (Array.isArray(body?.seen) ? body.seen : []).filter((id: unknown): id is string => typeof id === 'string').slice(0, 50)
  const items = await loadWhatsNew()
  try { await markSeen(auth.agent.id, ids, items.map((item) => item.id)) } catch (error) { console.error('[whats-new] mark seen failed', error); return NextResponse.json({ error: 'Could not save.' }, { status: 500 }) }
  return NextResponse.json({ ok: true })
}

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

export async function PUT(request: NextRequest) {
  const auth = await requireAgent(); if (auth.error) return auth.error
  if (auth.agent.role !== 'admin') return NextResponse.json({ error: 'Only administrators can publish updates.' }, { status: 403 })
  const body = await request.json().catch(() => null)
  const items: WhatsNewItem[] = []
  const ids = new Set<string>()
  for (const [index, raw] of (Array.isArray(body?.items) ? body.items.slice(0, 30) : []).entries()) {
    const title = text(raw?.title, 80), itemBody = text(raw?.body, 300)
    if (!title) return NextResponse.json({ error: `Update ${index + 1} needs a title.` }, { status: 400 })
    let id = text(raw?.id, 40).replace(/[^a-z0-9_-]/gi, '') || `n${Date.now().toString(36)}${index}`
    while (ids.has(id)) id += 'x'
    ids.add(id)
    const target = WHATS_NEW_TARGETS.some((option) => option.id === raw?.target) ? raw.target : 'none'
    const published = typeof raw?.published_at === 'string' && !Number.isNaN(Date.parse(raw.published_at)) ? raw.published_at : new Date().toISOString()
    items.push({ id, emoji: text(raw?.emoji, 8) || '✨', title, body: itemBody, target, published_at: published })
  }
  try { await saveWhatsNew(items) } catch (error) { console.error('[whats-new] save failed', error); return NextResponse.json({ error: 'Updates could not be saved.' }, { status: 500 }) }
  return NextResponse.json({ items })
}
