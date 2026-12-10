import { NextRequest, NextResponse } from 'next/server'
import { requireAgent } from '@/lib/auth'
import { loadShowcase, loadShowcaseChecks, saveShowcase, type ShowcaseProduct } from '@/lib/auto-reply/showcase'

// "Coming soon" products for the auto reply. Everyone signed in can read them; only admins can change them.
export async function GET() {
  const auth = await requireAgent(); if (auth.error) return auth.error
  const [settings, checks] = await Promise.all([loadShowcase(), loadShowcaseChecks()])
  return NextResponse.json({ settings, checks })
}

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

export async function PUT(request: NextRequest) {
  const auth = await requireAgent(); if (auth.error) return auth.error
  if (auth.agent.role !== 'admin') return NextResponse.json({ error: 'Only administrators can change the auto reply.' }, { status: 403 })
  const body = await request.json().catch(() => null)
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Invalid settings.' }, { status: 400 })
  const seen = new Set<string>()
  const products: ShowcaseProduct[] = []
  for (const [index, raw] of (Array.isArray(body.products) ? body.products.slice(0, 100) : []).entries()) {
    const name_ar = text(raw?.name_ar, 80), name_en = text(raw?.name_en, 80)
    if (!name_ar && !name_en) return NextResponse.json({ error: `Product ${index + 1} needs a name.` }, { status: 400 })
    let id = text(raw?.id, 40).replace(/[^a-z0-9_-]/gi, '') || `p${index + 1}`
    while (seen.has(id)) id += 'x'
    seen.add(id)
    const keywords = (Array.isArray(raw?.keywords) ? raw.keywords : []).map((word: unknown) => text(word, 60)).filter(Boolean).slice(0, 20)
    products.push({ id, name_ar, name_en, keywords, enabled: raw?.enabled !== false })
  }
  const settings = { enabled: body.enabled === true, reply_ar: text(body.reply_ar, 900), reply_en: text(body.reply_en, 900), tag: text(body.tag, 40), products }
  if (!settings.reply_ar || !settings.reply_en) return NextResponse.json({ error: 'The reply is needed in Arabic and English.' }, { status: 400 })
  if (settings.enabled && !products.some((product) => product.enabled)) return NextResponse.json({ error: 'Add at least one product before turning it on.' }, { status: 400 })
  try { await saveShowcase(settings) } catch (error) { console.error('[showcase] save failed', error); return NextResponse.json({ error: 'Settings could not be saved.' }, { status: 500 }) }
  return NextResponse.json({ settings })
}
