import { NextRequest, NextResponse } from 'next/server'
import { requireAgent } from '@/lib/auth'
import { createServerSupabaseClient } from '@/lib/supabase/server'
import { effectivePromo, loadAppPromo, saveAppPromo } from '@/lib/auto-reply/app-promo'
import { loadAutoReplySettings } from '@/lib/auto-reply/engine'

// App links under automatic answers. Everyone signed in can read the setting; only admins can change it.
export async function GET() {
  const auth = await requireAgent(); if (auth.error) return auth.error
  const [promo, settings] = await Promise.all([loadAppPromo(true), loadAutoReplySettings(createServerSupabaseClient())])
  return NextResponse.json({ promo: effectivePromo(promo, settings?.options ?? []) })
}

export async function PUT(request: NextRequest) {
  const auth = await requireAgent(); if (auth.error) return auth.error
  if (auth.agent.role !== 'admin') return NextResponse.json({ error: 'Only administrators can change this.' }, { status: 403 })
  const body = await request.json().catch(() => null)
  const text = (value: unknown) => (typeof value === 'string' ? value.trim().slice(0, 1000) : '')
  const codes = Array.isArray(body?.codes) ? [...new Set(body.codes.filter((code: unknown) => typeof code === 'string' && /^QR\d{1,3}$/i.test(code)).map((code: string) => code.toUpperCase()))] as string[] : []
  const promo = { enabled: body?.enabled === true, codes, text_ar: text(body?.text_ar), text_en: text(body?.text_en), button_ar: text(body?.button_ar).slice(0, 20) || 'حمّل التطبيق', button_en: text(body?.button_en).slice(0, 20) || 'Get the app', url: /^https:\/\/\S+$/.test(text(body?.url)) ? text(body?.url) : '' }
  if (text(body?.url) && !promo.url) return NextResponse.json({ error: 'The button link must start with https:// and have no spaces.' }, { status: 400 })
  if (promo.enabled && (!promo.text_ar || !promo.text_en)) return NextResponse.json({ error: 'Write the app message in Arabic and English.' }, { status: 400 })
  try { await saveAppPromo(promo) } catch (error) { console.error('[app-promo] save failed', error); return NextResponse.json({ error: 'Could not be saved.' }, { status: 500 }) }
  return NextResponse.json({ promo: { ...promo, saved: true } })
}
