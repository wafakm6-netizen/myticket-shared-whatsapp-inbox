'use client'

import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { DEFAULT_SHOWCASE, matchShowcase, showcaseReply, type ShowcaseProduct, type ShowcaseSettings } from '@/lib/auto-reply/showcase-match'

// Workspace settings → Auto reply → "Coming soon" products: shown on myticket.om but not bookable yet. A customer message
// that names one gets an automatic "not available to book yet, coming soon" reply. Admins edit the list here.
const detectLang = (text: string) => ((text.match(/[؀-ۿ]/g) || []).length >= (text.match(/[a-zA-Z]/g) || []).length ? 'ar' : 'en')

export function ShowcaseSettingsCard({ isAdmin = true }: { isAdmin?: boolean }) {
  const [settings, setSettings] = useState<ShowcaseSettings | null>(null)
  const [saved, setSaved] = useState('')
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<number | null>(null)
  const [trial, setTrial] = useState('')
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [sent, setSent] = useState<number | null>(null)
  type Check = { at: string; text: string; product: string | null; result: 'sent' | 'skipped' | 'failed'; reason: string }
  const [checks, setChecks] = useState<Check[]>([])
  const loadChecks = () => fetch('/api/auto-reply/showcase', { cache: 'no-store' }).then((r) => r.ok ? r.json() : null).then((payload) => setChecks(payload?.checks ?? [])).catch(() => {})

  useEffect(() => {
    fetch('/api/auto-reply/showcase', { cache: 'no-store' }).then((r) => r.ok ? r.json() : null).then((payload) => {
      const value = payload?.settings ?? DEFAULT_SHOWCASE
      setSettings(value); setSaved(JSON.stringify(value)); setChecks(payload?.checks ?? [])
    }).catch(() => setError('Coming-soon products are unavailable.'))
    fetch('/api/auto-reply/stats', { cache: 'no-store' }).then((r) => r.ok ? r.json() : null).then((payload) => { if (typeof payload?.comingSoon === 'number') setSent(payload.comingSoon) }).catch(() => {})
  }, [])

  const tried = useMemo(() => {
    if (!settings || !trial.trim()) return null
    const product = matchShowcase(trial, settings.products)
    return product ? { product, reply: showcaseReply(settings, product, detectLang(trial)) } : { product: null, reply: '' }
  }, [settings, trial])

  if (!settings) return error ? <p className="auto-reply-note">{error}</p> : null
  const dirty = JSON.stringify(settings) !== saved
  const set = (patch: Partial<ShowcaseSettings>) => { setSettings({ ...settings, ...patch }); setConfirmDiscard(false) }
  const setProduct = (index: number, patch: Partial<ShowcaseProduct>) => set({ products: settings.products.map((item, i) => i === index ? { ...item, ...patch } : item) })
  const save = async (next: ShowcaseSettings) => {
    setBusy(true); setError('')
    try {
      const response = await fetch('/api/auto-reply/showcase', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(next) })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(payload.error || 'Settings could not be saved.')
      setSettings(payload.settings); setSaved(JSON.stringify(payload.settings))
      return true
    } catch (err) { setError(err instanceof Error ? err.message : 'Settings could not be saved.'); return false } finally { setBusy(false) }
  }
  const toggle = async (enabled: boolean) => { await save({ ...(JSON.parse(saved) as ShowcaseSettings), enabled }) }
  const close = () => {
    if (dirty && !confirmDiscard) { setConfirmDiscard(true); return }
    if (dirty) setSettings(JSON.parse(saved))
    setConfirmDiscard(false); setOpen(false); setError(''); setEditing(null)
  }
  const add = () => { const products = [...settings.products, { id: `p${Date.now().toString(36)}`, name_ar: '', name_en: '', keywords: [], enabled: true }]; set({ products }); setEditing(products.length - 1) }
  const active = settings.products.filter((item) => item.enabled).length

  const card = (
    <div className="scs">
      <div className="arc-head">
        <div><span>Shown on myticket.om but not bookable yet: a question about one gets an automatic “not available yet, coming soon” reply. {active} {active === 1 ? 'product' : 'products'}{sent !== null ? ` · ${sent} replies in 7 days` : ''}</span></div>
        <label className="arf-switch"><span>{settings.enabled ? 'On' : 'Off'}</span><input type="checkbox" role="switch" checked={settings.enabled} disabled={busy || !isAdmin} onChange={(event) => void toggle(event.target.checked)} /></label>
      </div>
      {settings.products.length > 0 && <div className="scs-chips">{settings.products.map((item) => <span key={item.id} className={item.enabled ? '' : 'off'}>{item.name_ar || item.name_en}</span>)}</div>}
      {settings.enabled && <div className="scs-checks">
        <div className="scs-checks-head"><b>Recent checks</b><button type="button" onClick={() => void loadChecks()}>Refresh</button></div>
        {checks.length ? checks.slice(0, 6).map((check) => <div key={check.at + check.text} className={`scs-check ${check.result}`}>
          <span className="scs-check-dot" aria-hidden="true" />
          <span className="scs-check-body"><span dir="auto" className="scs-check-text">“{check.text}”</span><small>{new Date(check.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}{check.product ? ` · ${check.product}` : ''} · <b>{check.reason}</b></small></span>
        </div>) : <p className="arf-hint">No customer message has been checked since it was turned on. Send a test message from a customer number, then tap Refresh.</p>}
      </div>}
      {error && !open && <p className="login-error" role="alert">{error}</p>}
      {isAdmin && <button type="button" className="arc-edit" onClick={() => { setOpen(true); setEditing(settings.products.length ? null : null) }}>Edit products</button>}
    </div>
  )

  const editor = open && typeof document !== 'undefined' ? createPortal(
    <div className="ar-editor scs-editor" role="dialog" aria-modal="true" aria-label="Coming-soon products">
      <header className="ar-editor-bar">
        <button type="button" className={`ar-editor-close${confirmDiscard ? ' danger' : ''}`} onClick={close}>{confirmDiscard ? 'Discard changes?' : 'Close'}</button>
        <strong>Coming-soon products</strong>
        <button type="button" className="ar-editor-save" disabled={busy || !dirty} onClick={() => void save(settings)}>{busy ? 'Saving…' : dirty ? 'Save' : 'Saved ✓'}</button>
      </header>
      {error && <p className="ar-editor-error" role="alert">{error}</p>}
      <div className="scs-body">
        <section className="arf-node scs-side">
          <label className="arf-switch"><span>{settings.enabled ? 'On' : 'Off'}</span><input type="checkbox" role="switch" checked={settings.enabled} onChange={(event) => set({ enabled: event.target.checked })} /></label>
          <ul className="arf-rules"><li>Sent right away when a customer’s message names a product below</li><li>Once per product per chat a day</li><li>Not sent if someone from the team wrote to the customer in the last 10 minutes, or to team / supplier contacts</li></ul>
          <label className="scs-field"><span>Reply · Arabic</span><textarea dir="rtl" rows={4} value={settings.reply_ar} onChange={(event) => set({ reply_ar: event.target.value })} /></label>
          <label className="scs-field"><span>Reply · English</span><textarea rows={4} value={settings.reply_en} onChange={(event) => set({ reply_en: event.target.value })} /></label>
          <p className="arf-hint">{'{product}'} is replaced by the product’s name in the customer’s language.</p>
          <label className="scs-field"><span>Tag the chat with <em>optional</em></span><input maxLength={40} value={settings.tag} placeholder="e.g. Coming soon" onChange={(event) => set({ tag: event.target.value })} /></label>
          <div className="scs-try">
            <span className="arf-k">Try a message</span>
            <input dir="auto" value={trial} placeholder="e.g. كم سعر تذاكر حديقة النباتات؟" onChange={(event) => setTrial(event.target.value)} />
            {tried && (tried.product ? <div className="scs-try-out"><b>→ {tried.product.name_ar || tried.product.name_en}</b><p dir="auto">{tried.reply}</p></div> : <p className="arf-hint">No product matched; the message is left to the team (and the topic menu).</p>)}
          </div>
        </section>
        <section className="arf-topics scs-list">
          <span className="arf-k">Products · {settings.products.length} · tap one to edit</span>
          {settings.products.map((item, index) => {
            const isOpen = editing === index
            return <div key={item.id} className={`arf-topic${isOpen ? ' open' : ''}`}>
              <button type="button" className="arf-topic-row scs-row" aria-expanded={isOpen} onClick={() => setEditing(isOpen ? null : index)}>
                <span className="arf-n">{index + 1}</span>
                <span className="arf-titles"><b><span dir="rtl">{item.name_ar || 'بدون اسم'}</span><em>·</em>{item.name_en || 'No name'}</b><small>{item.keywords.length ? `Also: ${item.keywords.join(', ')}` : 'No other words yet'}</small></span>
                <span className={`arf-action ${item.enabled ? 'reply' : 'team'}`}>{item.enabled ? 'Replies “coming soon”' : 'Off'}</span>
              </button>
              {isOpen && <div className="arf-edit">
                <div className="arf-grid">
                  <label><span>Arabic name</span><input dir="rtl" maxLength={80} placeholder="مثال: حديقة النباتات العمانية" value={item.name_ar} onChange={(event) => setProduct(index, { name_ar: event.target.value })} /></label>
                  <label><span>English name</span><input maxLength={80} placeholder="e.g. Oman Botanic Garden" value={item.name_en} onChange={(event) => setProduct(index, { name_en: event.target.value })} /></label>
                </div>
                <label><span>Other words customers use <em>comma between them</em></span><input dir="auto" placeholder="e.g. حديقة النباتات, botanic garden, botanical" defaultValue={item.keywords.join(', ')} onBlur={(event) => setProduct(index, { keywords: event.target.value.split(/[,،\n]/).map((word) => word.trim()).filter(Boolean) })} /></label>
                <p className="arf-hint">Short words work best (e.g. “تلفريك” also finds “التلفريك”). Spelling like ة/ه, أ/ا and ى/ي is matched either way.</p>
                <div className="arf-edit-foot">
                  <label className="arf-switch"><span>{item.enabled ? 'Replying' : 'Off'}</span><input type="checkbox" role="switch" checked={item.enabled} onChange={(event) => setProduct(index, { enabled: event.target.checked })} /></label>
                  <button type="button" className="arf-remove" onClick={() => { set({ products: settings.products.filter((_, i) => i !== index) }); setEditing(null) }}>Remove (now bookable)</button>
                </div>
              </div>}
            </div>
          })}
          <button type="button" className="arf-add" onClick={add}>+ Add product</button>
        </section>
      </div>
    </div>,
    document.body,
  ) : null

  return <>{card}{editor}</>
}
