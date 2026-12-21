'use client'

import { useEffect, useMemo, useState } from 'react'
import { TYPED_ANSWERS } from '@/lib/replies/intents'

// Workspace settings → App links in answers: automatic answers about booking, tickets and prices go out as one message
// with a short app line under the answer and a "Get the app" button (opens /app: App Store on iPhone, Google Play on Android). Admins choose the text and the
// button (Arabic and English) and which answers get it.
type Promo = { enabled: boolean; codes: string[]; text_ar: string; text_en: string; button_ar: string; button_en: string; url: string }
const pick = (promo: Promo): Promo => ({ enabled: promo.enabled, codes: promo.codes, text_ar: promo.text_ar, text_en: promo.text_en, button_ar: promo.button_ar ?? 'حمّل التطبيق', button_en: promo.button_en ?? 'Get the app', url: promo.url ?? '' })
type Reply = { title: string }

export function AppPromoSettingsCard() {
  const [promo, setPromo] = useState<Promo | null>(null)
  const [saved, setSaved] = useState('')
  const [labels, setLabels] = useState<Map<string, string>>(new Map())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [lang, setLang] = useState<'ar' | 'en'>('ar')
  useEffect(() => {
    fetch('/api/auto-reply/app-promo', { cache: 'no-store' }).then((r) => r.ok ? r.json() : Promise.reject())
      .then((payload) => { const value = pick(payload.promo); setPromo(value); setSaved(JSON.stringify(value)) })
      .catch(() => setError('This setting is unavailable right now.'))
    fetch('/api/saved-replies', { cache: 'no-store' }).then((r) => r.json()).then((payload) => {
      const map = new Map<string, string>()
      for (const reply of (payload.replies ?? []) as Reply[]) { const match = reply.title.match(/^(QR\d+)-(AR|EN)\s*\|\s*(.+)$/i); if (match && (!map.has(match[1].toUpperCase()) || match[2].toUpperCase() === 'EN')) map.set(match[1].toUpperCase(), match[3]) }
      setLabels(map)
    }).catch(() => {})
  }, [])
  // Every quick reply the auto reply can send, plus any other QR saved reply (a menu topic may use one).
  const answers = useMemo(() => {
    const list = new Map<string, string>()
    for (const typed of TYPED_ANSWERS) list.set(typed.code, labels.get(typed.code) || typed.label.en)
    for (const [code, label] of labels) if (!list.has(code)) list.set(code, label)
    for (const code of promo?.codes ?? []) if (!list.has(code)) list.set(code, code)
    return [...list.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))
  }, [labels, promo?.codes])

  if (!promo) return <p className="auto-reply-note">{error || 'Loading…'}</p>
  const dirty = JSON.stringify(promo) !== saved
  const set = (patch: Partial<Promo>) => setPromo({ ...promo, ...patch })
  const save = async (next: Promo) => {
    setBusy(true); setError('')
    try {
      const response = await fetch('/api/auto-reply/app-promo', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(next) })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(payload.error || 'Could not be saved.')
      const value = pick(payload.promo)
      setPromo(value); setSaved(JSON.stringify(value))
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not be saved.') } finally { setBusy(false) }
  }
  const toggleCode = (code: string) => set({ codes: promo.codes.includes(code) ? promo.codes.filter((item) => item !== code) : [...promo.codes, code] })

  return <div className="apc">
    <div className="arc-head">
      <div><span>Automatic answers about booking, tickets and prices get this line under them and a button that opens the App Store on iPhone or Google Play on Android, in the same message. {promo.codes.length} {promo.codes.length === 1 ? 'answer' : 'answers'}.</span></div>
      <label className="arf-switch"><span>{promo.enabled ? 'On' : 'Off'}</span><input type="checkbox" role="switch" checked={promo.enabled} disabled={busy} onChange={(event) => void save({ ...(JSON.parse(saved) as Promo), enabled: event.target.checked })} /></label>
    </div>
    <div className="apc-lang arf-lang" role="tablist"><button type="button" className={lang === 'ar' ? 'on' : ''} onClick={() => setLang('ar')}>عربي</button><button type="button" className={lang === 'en' ? 'on' : ''} onClick={() => setLang('en')}>English</button></div>
    <div className="apc-edit">
      <div className="apc-fields">
        <label className="apc-text"><span>Line under the answer · {lang === 'ar' ? 'Arabic' : 'English'}</span>
          <textarea dir={lang === 'ar' ? 'rtl' : 'ltr'} rows={3} value={lang === 'ar' ? promo.text_ar : promo.text_en} onChange={(event) => set(lang === 'ar' ? { text_ar: event.target.value } : { text_en: event.target.value })} /></label>
        <label className="apc-text"><span>Button · {lang === 'ar' ? 'Arabic' : 'English'} <em>{(lang === 'ar' ? promo.button_ar : promo.button_en).length}/20</em></span>
          <input dir={lang === 'ar' ? 'rtl' : 'ltr'} maxLength={20} value={lang === 'ar' ? promo.button_ar : promo.button_en} onChange={(event) => set(lang === 'ar' ? { button_ar: event.target.value } : { button_en: event.target.value })} /></label>
        <label className="apc-text"><span>Button link <em>optional</em></span>
          <input dir="ltr" inputMode="url" placeholder="whatsapp.myticketom.com/app" value={promo.url} onChange={(event) => set({ url: event.target.value.trim() })} />
          <small className="apc-help">Empty: our short link, which opens the right store for the phone. To hide this inbox’s address, use an app link on myticket.om (e.g. https://myticket.om/app) that does the same.</small></label>
      </div>
      <div className="apc-preview" dir={lang === 'ar' ? 'rtl' : 'ltr'} aria-label="Preview">
        <div className="apc-bubble"><p><span className="apc-answer">{lang === 'ar' ? 'الحجز سهل! ادخل myticket.om، اختر التجربة…' : 'Booking is easy! Open myticket.om, choose the experience…'}</span>{'\n\n'}{(lang === 'ar' ? promo.text_ar : promo.text_en) || '—'}</p><small>{lang === 'ar' ? 'iPhone و Android' : 'iPhone & Android'}</small>
          <span className="apc-button"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M14 3h7v7"/><path d="M10 14 21 3"/><path d="M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5"/></svg>{(lang === 'ar' ? promo.button_ar : promo.button_en) || '—'}</span></div>
        <small className="apc-link">One message: the answer, this line and the button</small>
      </div>
    </div>
    <div className="apc-codes"><span>Added below these answers</span>
      <div>{answers.map(([code, label]) => <label key={code} className={promo.codes.includes(code) ? 'on' : ''}><input type="checkbox" checked={promo.codes.includes(code)} onChange={() => toggleCode(code)} />{code} · {label}</label>)}</div>
    </div>
    {error && <p className="login-error" role="alert">{error}</p>}
    {dirty && <div className="apc-actions"><button type="button" className="secondary-btn" disabled={busy} onClick={() => setPromo(JSON.parse(saved))}>Undo</button><button type="button" className="arc-edit" disabled={busy} onClick={() => void save(promo)}>{busy ? 'Saving…' : 'Save'}</button></div>}
  </div>
}
