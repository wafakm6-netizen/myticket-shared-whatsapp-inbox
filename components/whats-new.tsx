'use client'

import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { WHATS_NEW_TARGETS, type WhatsNewItem } from '@/lib/whats-new-targets'

// "What's new" guided tour: after an update, each teammate sees the new announcements once. The screen dims and the
// place of each new feature lights up with a short Arabic explanation, step by step. Announcements are written by
// admins in Workspace settings (WhatsNewSettingsCard below).
const LOCAL_KEY = 'whats-new-seen'
const MAX_AGE_MS = 60 * 24 * 3600 * 1000
const PREVIEW_EVENT = 'whats-new-preview'

const localSeen = (): string[] => { try { return JSON.parse(localStorage.getItem(LOCAL_KEY) || '[]') } catch { return [] } }
const rememberLocal = (ids: string[]) => { try { localStorage.setItem(LOCAL_KEY, JSON.stringify([...new Set([...localSeen(), ...ids])].slice(-100))) } catch {} }

// The first element for this target that is actually on screen.
function findTarget(targetId: string): DOMRect | null {
  const selector = WHATS_NEW_TARGETS.find((option) => option.id === targetId)?.selector
  if (!selector) return null
  for (const element of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
    if ((element as any).checkVisibility && !(element as any).checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue
    const rect = element.getBoundingClientRect()
    if (rect.width < 4 || rect.height < 4) continue
    if (rect.bottom < 0 || rect.right < 0 || rect.top > window.innerHeight || rect.left > window.innerWidth) continue
    return rect
  }
  return null
}

export function WhatsNewTour() {
  const [steps, setSteps] = useState<WhatsNewItem[]>([])
  const [index, setIndex] = useState(0)
  const [preview, setPreview] = useState(false)
  const [rect, setRect] = useState<DOMRect | null>(null)
  const [viewport, setViewport] = useState({ w: 0, h: 0 })

  // Load the unseen announcements a moment after the inbox shows.
  useEffect(() => {
    let cancelled = false
    const timer = window.setTimeout(() => {
      fetch('/api/whats-new', { cache: 'no-store' }).then((r) => r.ok ? r.json() : null).then((payload) => {
        if (cancelled || !payload) return
        const seen = new Set<string>([...(payload.seen ?? []), ...localSeen()])
        const fresh = (payload.items as WhatsNewItem[] ?? [])
          .filter((item) => !seen.has(item.id) && Date.now() - Date.parse(item.published_at) < MAX_AGE_MS)
          .sort((a, b) => Date.parse(a.published_at) - Date.parse(b.published_at)).slice(-6)
        if (fresh.length) { setPreview(false); setIndex(0); setSteps(fresh) }
      }).catch(() => {})
    }, 1500)
    const onPreview = (event: Event) => { const items = (event as CustomEvent<WhatsNewItem[]>).detail; if (items?.length) { setPreview(true); setIndex(0); setSteps(items) } }
    window.addEventListener(PREVIEW_EVENT, onPreview)
    return () => { cancelled = true; window.clearTimeout(timer); window.removeEventListener(PREVIEW_EVENT, onPreview) }
  }, [])

  const step = steps[index]
  // Follow the target while the layout settles (and on resize / keyboard).
  useLayoutEffect(() => {
    if (!step) return
    const update = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight })
      const next = findTarget(step.target)
      setRect((previous) => (previous && next && Math.abs(previous.left - next.left) < 1 && Math.abs(previous.top - next.top) < 1 && Math.abs(previous.width - next.width) < 1 && Math.abs(previous.height - next.height) < 1) ? previous : next)
    }
    update()
    const timer = window.setInterval(update, 500)
    window.addEventListener('resize', update)
    return () => { window.clearInterval(timer); window.removeEventListener('resize', update) }
  }, [step])

  const finish = useCallback(() => {
    if (!preview && steps.length) {
      const ids = steps.map((item) => item.id)
      rememberLocal(ids)
      void fetch('/api/whats-new', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ seen: ids }) }).catch(() => {})
    }
    setSteps([]); setIndex(0); setRect(null)
  }, [preview, steps])

  useEffect(() => {
    if (!step) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') finish() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [step, finish])

  if (!step || typeof document === 'undefined') return null
  const last = index === steps.length - 1
  const pad = 6
  const tipWidth = Math.min(300, viewport.w - 32)
  let tipStyle: React.CSSProperties
  if (rect) {
    const below = viewport.h - rect.bottom > 210 || rect.top < 210
    const left = Math.min(Math.max(rect.left + rect.width / 2 - tipWidth / 2, 16), viewport.w - tipWidth - 16)
    tipStyle = below ? { top: rect.bottom + pad + 14, left, width: tipWidth } : { bottom: viewport.h - rect.top + pad + 14, left, width: tipWidth }
  } else {
    tipStyle = { top: '50%', left: '50%', width: tipWidth, transform: 'translate(-50%, -50%)' }
  }

  return createPortal(<div className="wn-layer" role="dialog" aria-modal="true" aria-label="ما الجديد" dir="rtl">
    {rect
      ? <div className="wn-ring" style={{ left: rect.left - pad, top: rect.top - pad, width: rect.width + pad * 2, height: rect.height + pad * 2 }} />
      : <div className="wn-dim" />}
    <div className={`wn-tip ${rect ? '' : 'wn-tip-center'}`} style={tipStyle} key={step.id}>
      <div className="wn-tip-head"><span className="wn-badge">جديد في الواتساب ✨</span>{steps.length > 1 && <span className="wn-count">{index + 1} / {steps.length}</span>}</div>
      {!rect && <div className="wn-hero" aria-hidden="true">{step.emoji}</div>}
      <strong className="wn-title">{rect && <span className="wn-emoji">{step.emoji}</span>}{step.title}</strong>
      {step.body && <p className="wn-body">{step.body}</p>}
      <div className="wn-actions">
        <button type="button" className="wn-next" onClick={() => last ? finish() : setIndex(index + 1)} autoFocus>{last ? 'فهمت 👍' : 'التالي'}</button>
        {steps.length > 1 && <div className="wn-dots" aria-hidden="true">{steps.map((item, i) => <i key={item.id} className={i === index ? 'on' : ''} />)}</div>}
        {!last && <button type="button" className="wn-skip" onClick={finish}>تخطي</button>}
      </div>
      {preview && <small className="wn-preview-note">معاينة — لن تُسجَّل كمقروءة</small>}
    </div>
  </div>, document.body)
}

// Workspace settings card: admins write, preview and publish the announcements.
const blank = (): WhatsNewItem => ({ id: '', emoji: '✨', title: '', body: '', target: 'none', published_at: '' })
const targetLabel = (id: string) => WHATS_NEW_TARGETS.find((option) => option.id === id)?.label ?? ''

export function WhatsNewSettingsCard({ onPreview }: { onPreview?: () => void }) {
  const [items, setItems] = useState<WhatsNewItem[] | null>(null)
  const [draft, setDraft] = useState<WhatsNewItem | null>(null)
  const [editIndex, setEditIndex] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    fetch('/api/whats-new', { cache: 'no-store' }).then((r) => r.ok ? r.json() : null).then((payload) => setItems(payload?.items ?? [])).catch(() => setError('Updates are unavailable.'))
  }, [])

  const save = async (next: WhatsNewItem[], message: string) => {
    setBusy(true); setError(''); setNote('')
    try {
      const response = await fetch('/api/whats-new', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items: next }) })
      const payload = await response.json().catch(() => null)
      if (!response.ok) throw new Error(payload?.error || 'Could not save.')
      setItems(payload.items); setNote(message)
      return payload.items as WhatsNewItem[]
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save.'); return null } finally { setBusy(false) }
  }

  const publish = async () => {
    if (!draft || !items) return
    if (!draft.title.trim()) { setError('اكتب عنواناً للتحديث.'); return }
    const next = editIndex === null ? [...items, { ...draft, published_at: new Date().toISOString() }] : items.map((item, i) => i === editIndex ? draft : item)
    const saved = await save(next, editIndex === null ? 'تم النشر — سيظهر للفريق عند فتح الواتساب.' : 'تم الحفظ.')
    if (saved) {
      // The publisher has already seen it.
      if (editIndex === null) { const id = saved[saved.length - 1]?.id; if (id) { rememberLocal([id]); void fetch('/api/whats-new', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ seen: [id] }) }).catch(() => {}) } }
      setDraft(null); setEditIndex(null)
    }
  }

  const preview = (list: WhatsNewItem[]) => {
    if (!list.length) return
    onPreview?.()
    window.setTimeout(() => window.dispatchEvent(new CustomEvent(PREVIEW_EVENT, { detail: list })), 250)
  }

  if (!items) return <p className="form-help">{error || 'Loading…'}</p>
  const recent = [...items].sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at))

  return <div className="wn-card" dir="rtl">
    <p className="form-help">يظهر كل تحديث مرة واحدة لكل شخص في الفريق: تُظلَم الشاشة ويُضاء مكان الميزة مع شرح قصير.</p>
    {recent.length > 0 && <ul className="wn-list">{recent.map((item) => { const i = items.indexOf(item); return <li key={item.id}>
      <span className="wn-list-emoji">{item.emoji}</span>
      <span className="wn-list-text"><b>{item.title}</b><small>{targetLabel(item.target)} · {new Date(item.published_at).toLocaleDateString('ar-OM', { day: 'numeric', month: 'short' })}</small></span>
      <button type="button" className="team-toggle" onClick={() => preview([item])}>معاينة</button>
      <button type="button" className="team-toggle" onClick={() => { setDraft({ ...item }); setEditIndex(i); setNote(''); setError('') }}>تعديل</button>
      <button type="button" className="team-toggle wn-del" disabled={busy} onClick={() => { if (window.confirm('حذف هذا التحديث؟')) void save(items.filter((_, j) => j !== i), 'تم الحذف.') }}>حذف</button>
    </li> })}</ul>}
    {draft ? <div className="wn-form">
      <div className="wn-form-row">
        <label>رمز<input value={draft.emoji} maxLength={8} onChange={(e) => setDraft({ ...draft, emoji: e.target.value })} className="wn-emoji-input" /></label>
        <label className="wn-grow">العنوان<input value={draft.title} maxLength={80} placeholder="مثال: قوالب بالصور في الرسائل الجماعية" onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></label>
      </div>
      <label>الشرح<textarea rows={3} value={draft.body} maxLength={300} placeholder="جملة أو جملتين: ماذا تفعل الميزة وكيف تُستخدم" onChange={(e) => setDraft({ ...draft, body: e.target.value })} /></label>
      <label>أين يشير؟<select value={draft.target} onChange={(e) => setDraft({ ...draft, target: e.target.value })}>{WHATS_NEW_TARGETS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}</select></label>
      <p className="form-help">إذا لم يكن المكان ظاهراً على شاشة الشخص (مثلاً على الجوال) يظهر التحديث كبطاقة في الوسط.</p>
      <div className="wn-form-actions">
        <button type="button" className="send-btn wn-publish" disabled={busy} onClick={() => void publish()}>{busy ? 'جارٍ الحفظ…' : editIndex === null ? 'نشر للفريق' : 'حفظ'}</button>
        <button type="button" className="secondary-btn" disabled={!draft.title.trim()} onClick={() => preview([{ ...draft, id: draft.id || 'preview', published_at: new Date().toISOString() }])}>معاينة</button>
        <button type="button" className="secondary-btn" onClick={() => { setDraft(null); setEditIndex(null); setError('') }}>إلغاء</button>
      </div>
    </div> : <div className="wn-form-actions">
      <button type="button" className="secondary-btn" onClick={() => { setDraft(blank()); setEditIndex(null); setNote(''); setError('') }}>+ إضافة تحديث</button>
      {recent.length > 1 && <button type="button" className="secondary-btn" onClick={() => preview([...items].sort((a, b) => Date.parse(a.published_at) - Date.parse(b.published_at)).slice(-6))}>معاينة الجولة كاملة</button>}
    </div>}
    {note && <p className="wn-note" role="status">{note}</p>}
    {error && <p className="wn-error" role="alert">{error}</p>}
  </div>
}
