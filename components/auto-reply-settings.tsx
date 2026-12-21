'use client'

import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { TYPED_ANSWERS } from '@/lib/replies/intents'

// Workspace settings → Auto reply menu (admins). The settings card shows the last 7 days (menus sent, what customers
// picked, typed questions answered) and the last decisions; "Edit menu" opens a full-screen flow editor: when it
// sends → what the customer gets → what each topic does (tap a topic to edit it in place). Save is always in the top
// bar. The answers themselves (the QRxx-AR / QRxx-EN quick replies) can be edited here too, under each topic and in
// "Automatic answers"; they are the same saved replies the team uses. "App button" sets the App Store / Google Play
// button added to answers about booking, tickets and prices. Starts switched off. "Answer typed questions instantly" (on by default) answers each message as it arrives.
type Option = { id: string; title_ar: string; title_en: string; description_ar?: string | null; description_en?: string | null; reply_code?: string | null; handoff: boolean; tag?: string | null }
type Settings = { enabled: boolean; instant_answers: boolean; delay_seconds: number; cooldown_hours: number; intro_ar: string; intro_en: string; button_ar: string; button_en: string; handoff_ar: string; handoff_en: string; options: Option[] }
type Reply = { id: string; title: string; body: string }
type Lang = 'ar' | 'en'
// The app button (see lib/auto-reply/app-promo.ts): saved with the editor's Save, like the rest.
type Promo = { enabled: boolean; codes: string[]; text_ar: string; text_en: string; button_ar: string; button_en: string; url: string }
const pickPromo = (promo: Partial<Promo>): Promo => ({ enabled: !!promo.enabled, codes: promo.codes ?? [], text_ar: promo.text_ar ?? '', text_en: promo.text_en ?? '', button_ar: promo.button_ar ?? 'حمّل التطبيق', button_en: promo.button_en ?? 'Get the app', url: promo.url ?? '' })
type Check = { at: string; text: string; product: string | null; result: 'sent' | 'skipped' | 'failed'; reason: string }

const DELAYS = [[30, '30 seconds'], [60, '1 minute'], [120, '2 minutes'], [300, '5 minutes'], [600, '10 minutes']] as const

export function AutoReplySettings() {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [saved, setSaved] = useState('')
  const [setupNeeded, setSetupNeeded] = useState(false)
  const [replies, setReplies] = useState<Reply[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [editorOpen, setEditorOpen] = useState(false)
  const [selected, setSelected] = useState<number | 'messages' | 'answers' | 'app' | null>(0)
  const [previewLang, setPreviewLang] = useState<'ar' | 'en'>('ar')
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [stats, setStats] = useState<{ sent: number; chosen: number; picks: Record<string, number>; typed?: number } | null>(null)
  const [checks, setChecks] = useState<Check[]>([])
  const [instantSetupNeeded, setInstantSetupNeeded] = useState(false)
  const loadSettings = (initial: boolean) => fetch('/api/auto-reply', { cache: 'no-store' }).then((r) => r.json()).then((payload) => {
    if (payload.setupNeeded) { setSetupNeeded(true); return }
    if (initial) { setSettings(payload.settings); setSaved(JSON.stringify(payload.settings)) }
    setChecks(payload.checks ?? []); setInstantSetupNeeded(!!payload.instantSetupNeeded)
  })

  useEffect(() => {
    void loadSettings(true).catch(() => setError('Auto reply settings are unavailable.'))
    void fetch('/api/auto-reply/stats', { cache: 'no-store' }).then((r) => r.ok ? r.json() : null).then((payload) => payload && setStats(payload)).catch(() => {})
    void loadReplies()
    void fetch('/api/auto-reply/app-promo', { cache: 'no-store' }).then((r) => r.ok ? r.json() : null).then((payload) => { if (payload?.promo) { const value = pickPromo(payload.promo); setPromo(value); setPromoSaved(JSON.stringify(value)) } }).catch(() => {})
  }, [])
  const [promo, setPromo] = useState<Promo | null>(null)
  const [promoSaved, setPromoSaved] = useState('')
  const loadReplies = () => fetch('/api/saved-replies', { cache: 'no-store' }).then((r) => r.json()).then((payload) => setReplies(payload.replies ?? [])).catch(() => {})
  // Edited answer texts, keyed "QR02-ar", saved with the rest of the menu.
  const [answerEdits, setAnswerEdits] = useState<Record<string, string>>({})
  const replyFor = (code: string, lang: Lang) => replies.find((reply) => new RegExp(`^${code}-${lang}\\b`, 'i').test(reply.title))
  const answerText = (code: string, lang: Lang) => answerEdits[`${code}-${lang}`] ?? replyFor(code, lang)?.body ?? ''
  const changedAnswers = Object.entries(answerEdits).filter(([key, text]) => { const [code, lang] = key.split('-') as [string, Lang]; return text.trim() !== (replyFor(code, lang)?.body ?? '').trim() })

  const codes = useMemo(() => {
    const map = new Map<string, string>()
    for (const reply of replies) { const match = reply.title.match(/^(QR\d+)-(AR|EN)\s*\|\s*(.+)$/i); if (match && (!map.has(match[1].toUpperCase()) || match[2].toUpperCase() === 'EN')) map.set(match[1].toUpperCase(), match[3]) }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))
  }, [replies])

  if (setupNeeded) return <p className="auto-reply-note">To use the auto reply menu, run <code>supabase/migrations/20261213000000_auto_reply_instant.sql</code> once in Supabase → SQL Editor, then open this page again.</p>
  if (!settings) return <p className="auto-reply-note">{error || 'Loading…'}</p>

  const settingsDirty = JSON.stringify(settings) !== saved
  const promoDirty = !!promo && JSON.stringify(promo) !== promoSaved
  const dirty = settingsDirty || changedAnswers.length > 0 || promoDirty
  const setP = (patch: Partial<Promo>) => { if (promo) { setPromo({ ...promo, ...patch }); setConfirmDiscard(false) } }
  const promoHas = (code: string) => !!promo?.codes.includes(code)
  const togglePromoCode = (code: string) => promo && setP({ codes: promoHas(code) ? promo.codes.filter((item) => item !== code) : [...promo.codes, code] })
  const set = (patch: Partial<Settings>) => { setSettings({ ...settings, ...patch }); setConfirmRemove(false); setConfirmDiscard(false) }
  const setOption = (index: number, patch: Partial<Option>) => set({ options: settings.options.map((option, i) => (i === index ? { ...option, ...patch } : option)) })
  const move = (index: number, by: number) => { const options = [...settings.options]; const [item] = options.splice(index, 1); options.splice(index + by, 0, item); set({ options }); setSelected(index + by) }
  const actionText = (option: Option) => {
    if (option.handoff || !option.reply_code) return 'Hands the chat to the team'
    const label = codes.find(([code]) => code === option.reply_code)?.[1]
    return `Sends ${option.reply_code}${label ? ' · ' + label : ''}`
  }

  const save = async (next: Settings) => {
    setBusy(true); setError('')
    try {
      const response = await fetch('/api/auto-reply', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(next) })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(payload.error || 'Settings could not be saved.')
      setSettings(payload.settings); setSaved(JSON.stringify(payload.settings))
      return true
    } catch (err) { setError(err instanceof Error ? err.message : 'Settings could not be saved.'); return false } finally { setBusy(false) }
  }
  // Editor Save: the menu settings, then each answer text that changed (an answer missing in one language is created).
  const saveAll = async () => {
    if (changedAnswers.some(([, text]) => !text.trim())) { setError('An answer can\'t be empty. Write a text or undo the change.'); return }
    if (settingsDirty && !(await save(settings))) return
    setBusy(true); setError('')
    try {
      for (const [key, text] of changedAnswers) {
        const [code, lang] = key.split('-') as [string, Lang]
        const existing = replyFor(code, lang)
        const label = codes.find(([known]) => known === code)?.[1] || TYPED_ANSWERS.find((item) => item.code === code)?.label.en || code
        const response = await fetch('/api/saved-replies', existing
          ? { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: existing.id, body: text.trim() }) }
          : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: `${code}-${lang.toUpperCase()} | ${label}`, body: text.trim() }) })
        if (!response.ok) throw new Error(`${code} (${lang === 'ar' ? 'Arabic' : 'English'}) could not be saved.`)
      }
      await loadReplies(); setAnswerEdits({})
      if (promo && promoDirty) {
        const response = await fetch('/api/auto-reply/app-promo', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(promo) })
        const payload = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(payload.error || 'The app button could not be saved.')
        const value = pickPromo(payload.promo); setPromo(value); setPromoSaved(JSON.stringify(value))
      }
    } catch (err) { setError(err instanceof Error ? err.message : 'Answers could not be saved.') } finally { setBusy(false) }
  }
  // The On/Off switch on the settings page saves only the switch, never half-finished edits.
  const toggle = async (enabled: boolean) => { await save({ ...(JSON.parse(saved) as Settings), enabled }) }
  const toggleInstant = async (instant_answers: boolean) => { await save({ ...(JSON.parse(saved) as Settings), instant_answers }) }
  const close = () => {
    if (dirty && !confirmDiscard) { setConfirmDiscard(true); return }
    if (dirty) { setSettings(JSON.parse(saved)); setAnswerEdits({}); if (promoSaved) setPromo(JSON.parse(promoSaved)) }
    setConfirmDiscard(false); setEditorOpen(false); setError('')
  }
  const addTopic = () => {
    const options = [...settings.options, { id: `opt${Date.now().toString(36)}`, title_ar: '', title_en: '', handoff: true, reply_code: null, tag: null }]
    set({ options }); setSelected(options.length - 1)
  }

  const ar = previewLang === 'ar'
  const delayLabel = DELAYS.find(([value]) => value === settings.delay_seconds)?.[1] || `${settings.delay_seconds} seconds`
  const sends = (item: Option) => !item.handoff && !!item.reply_code
  const answerFields = (code: string) => <div className="arf-answer">
    {(['ar', 'en'] as Lang[]).map((lang) => <label key={lang}><span>{lang === 'ar' ? 'Arabic' : 'English'} answer{answerEdits[`${code}-${lang}`] !== undefined && answerText(code, lang).trim() !== (replyFor(code, lang)?.body ?? '').trim() ? <em className="arf-changed">changed</em> : !replyFor(code, lang) ? <em>missing: write one to add it</em> : null}</span>
      <textarea dir={lang === 'ar' ? 'rtl' : 'ltr'} rows={4} value={answerText(code, lang)} onChange={(event) => { setAnswerEdits((edits) => ({ ...edits, [`${code}-${lang}`]: event.target.value })); setConfirmDiscard(false) }} /></label>)}
  </div>
  const promoBox = (code: string) => promo && <label className={`arf-promo-box${promoHas(code) ? ' on' : ''}`}><input type="checkbox" checked={promoHas(code)} onChange={() => togglePromoCode(code)} />📲 Add the app button to this answer{promoHas(code) && !promo.enabled ? ' (the app button is off)' : ''}</label>
  // Every answer the auto reply can send: the menu topics' quick replies, then the ones for typed questions.
  const allAnswers = (() => {
    const list = new Map<string, { label: string; uses: string[] }>()
    for (const item of settings.options) if (item.reply_code) { const entry = list.get(item.reply_code) ?? { label: codes.find(([code]) => code === item.reply_code)?.[1] || '', uses: [] }; entry.uses.push(`Menu: ${item.title_en || item.title_ar}`); list.set(item.reply_code, entry) }
    for (const typed of TYPED_ANSWERS) { const entry = list.get(typed.code) ?? { label: codes.find(([code]) => code === typed.code)?.[1] || typed.label.en, uses: [] }; entry.uses.push(`Typed: ${typed.label.en.toLowerCase()}`); list.set(typed.code, entry) }
    return [...list.entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))
  })()
  const removeTopic = (i: number) => { set({ options: settings.options.filter((_, n) => n !== i) }); setSelected(null) }

  // C: the Workspace settings card shows whether the menu is helping (last 7 days), then "Edit menu".
  const picks = stats ? settings.options.map((item) => ({ item, count: stats.picks[item.id] ?? 0 })).sort((a, b) => b.count - a.count) : []
  const maxPick = Math.max(1, ...picks.map((pick) => pick.count))
  const answeredAuto = stats ? picks.reduce((sum, pick) => sum + (sends(pick.item) ? pick.count : 0), 0) : 0
  const pct = (part: number, whole: number) => whole ? `${Math.round(part / whole * 100)}%` : '—'
  const summary = (
    <div className="arc">
      <div className="arc-head">
        <div><span>{settings.instant_answers ? 'Answers every message as it arrives' : `Sent after ${delayLabel} without an answer`} · {settings.options.length} {settings.options.length === 1 ? 'topic' : 'topics'}</span></div>
        <label className="arf-switch" title={settings.enabled ? 'On: customers get the menu' : 'Off'}><span>{settings.enabled ? 'On' : 'Off'}</span><input type="checkbox" role="switch" checked={settings.enabled} disabled={busy} onChange={(event) => void toggle(event.target.checked)} /></label>
      </div>
      <div className="arc-instant">
        <label className="arf-switch" title="Typed questions get their topic's quick reply right away; unclear messages get the menu"><span>Answer typed questions instantly</span><input type="checkbox" role="switch" checked={settings.instant_answers} disabled={busy || instantSetupNeeded} onChange={(event) => void toggleInstant(event.target.checked)} /></label>
        <p className="arf-hint">{instantSetupNeeded
          ? <>On while the auto reply is on. To be able to switch it off, run <code>supabase/migrations/20261213000000_auto_reply_instant.sql</code> once in Supabase → SQL Editor.</>
          : settings.instant_answers ? 'A clear question (ticket, price, booking, location, refund…) gets its quick reply at once; a greeting or an unclear message gets the menu at once.' : `Only the menu, after ${delayLabel} without an answer.`}</p>
      </div>
      {stats && <>
        <div className="arc-stats">
          <div><span>Menus sent</span><b>{stats.sent}</b><small>last 7 days</small></div>
          <div><span>Topic chosen</span><b>{stats.chosen}</b><small>{pct(stats.chosen, stats.sent)} of menus</small></div>
          <div><span>Answered automatically</span><b>{answeredAuto}</b><small>{pct(answeredAuto, stats.chosen)} of choices</small></div>
          {stats.typed !== undefined && <div><span>Typed questions answered</span><b>{stats.typed}</b><small>last 7 days</small></div>}
        </div>
        {stats.chosen > 0 ? <div className="arc-bars"><p>What customers picked</p>{picks.map(({ item, count }) => <div key={item.id} className="arc-bar"><span title={item.title_ar}>{item.title_en || item.title_ar}</span><i><em style={{ width: `${Math.round(count / maxPick * 100)}%` }} className={count === maxPick ? 'top' : ''} /></i><b>{count}</b></div>)}</div>
          : <p className="arc-empty">{settings.enabled ? 'No topic has been chosen in the last 7 days.' : 'Turn it on to start seeing what customers pick.'}</p>}
      </>}
      {settings.enabled && settings.instant_answers && <div className="scs-checks">
        <div className="scs-checks-head"><b>Latest check</b><button type="button" onClick={() => void loadSettings(false).catch(() => {})}>Refresh</button></div>
        {checks.length ? checks.slice(0, 1).map((check) => <div key={check.at + check.text} className={`scs-check ${check.result}`}>
          <span className="scs-check-dot" aria-hidden="true" />
          <span className="scs-check-body"><span dir="auto" className="scs-check-text">“{check.text}”</span><small>{new Date(check.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}{check.product ? ` · ${check.product}` : ''} · <b>{check.reason}</b></small></span>
        </div>) : <p className="arf-hint">{instantSetupNeeded ? 'The list of checks appears once the migration above has run.' : 'No customer message has been checked yet. Send a test message from a customer number, then tap Refresh.'}</p>}
      </div>}
      {promo && <p className="arc-promo"><b>📲 App button</b> {promo.enabled ? `On · added to ${promo.codes.length} ${promo.codes.length === 1 ? 'answer' : 'answers'}` : 'Off'} · edit it in Edit menu</p>}
      {error && !editorOpen && <p className="login-error" role="alert">{error}</p>}
      <button type="button" className="arc-edit" onClick={() => { setEditorOpen(true); setSelected(settings.options.length ? 0 : null) }}>Edit menu</button>
    </div>
  )

  // A: the editor shows the whole journey left to right: when it sends → what the customer gets → what each topic does.
  const editor = editorOpen && typeof document !== 'undefined' ? createPortal(
    <div className="ar-editor arf" role="dialog" aria-modal="true" aria-label="Edit auto reply menu">
      <header className="ar-editor-bar">
        <button type="button" className={`ar-editor-close${confirmDiscard ? ' danger' : ''}`} onClick={close}>{confirmDiscard ? 'Discard changes?' : 'Close'}</button>
        <strong>Auto reply menu</strong>
        <button type="button" className="ar-editor-save" disabled={busy || !dirty} onClick={() => void saveAll()}>{busy ? 'Saving…' : dirty ? 'Save' : 'Saved ✓'}</button>
      </header>
      {error && <p className="ar-editor-error" role="alert">{error}</p>}
      <div className="arf-flow">
        <section className="arf-node arf-when">
          <span className="arf-k">When</span>
          {settings.instant_answers ? <b>A customer writes (answered at once)</b> : <>
          <b>No reply for</b>
          <select value={settings.delay_seconds} onChange={(event) => set({ delay_seconds: Number(event.target.value) })}>{DELAYS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></>}
          <label className="arf-switch"><span>{settings.enabled ? 'On' : 'Off'}</span><input type="checkbox" role="switch" checked={settings.enabled} onChange={(event) => set({ enabled: event.target.checked })} /></label>
          <ul className="arf-rules">{settings.instant_answers && <><li>A clear question gets its topic's reply; a greeting or an unclear message gets this menu</li><li>Each topic answered at most once every {settings.cooldown_hours} hours per customer; “thanks” gets nothing</li><li>No menu right after an automatic answer (the customer is replying to it)</li></>}<li>Not sent when someone from the team replied in the last 24 hours</li><li>{settings.instant_answers ? 'The menu' : 'At most'} once every {settings.cooldown_hours} hours per customer</li><li>Never to team or supplier contacts</li></ul>
        </section>
        <span className="arf-arrow" aria-hidden="true">→</span>
        <section className="arf-node arf-gets">
          <div className="arf-gets-head"><span className="arf-k">Customer gets</span><div className="arf-lang" role="tablist"><button type="button" className={ar ? 'on' : ''} onClick={() => setPreviewLang('ar')}>عربي</button><button type="button" className={!ar ? 'on' : ''} onClick={() => setPreviewLang('en')}>English</button></div></div>
          <div className="arf-phone" dir={ar ? 'rtl' : 'ltr'}>
            <div className="arf-bubble"><p>{(ar ? settings.intro_ar : settings.intro_en) || '—'}</p><span>☰ {ar ? settings.button_ar : settings.button_en}</span></div>
            <div className="arf-sheet">{settings.options.map((item, i) => <button type="button" key={item.id} className={selected === i ? 'on' : ''} onClick={() => { setSelected(i); setConfirmRemove(false); requestAnimationFrame(() => document.getElementById(`arf-topic-${i}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })) }}><span><b>{(ar ? item.title_ar : item.title_en) || '—'}</b>{(ar ? item.description_ar : item.description_en) && <small>{ar ? item.description_ar : item.description_en}</small>}</span><i aria-hidden="true" /></button>)}</div>
          </div>
          <button type="button" className={`arf-messages-btn${selected === 'messages' ? ' on' : ''}`} onClick={() => setSelected(selected === 'messages' ? null : 'messages')}>{selected === 'messages' ? 'Done editing messages' : 'Edit welcome & hand-off messages'}</button>
          <button type="button" className={`arf-messages-btn${selected === 'answers' ? ' on' : ''}`} onClick={() => setSelected(selected === 'answers' ? null : 'answers')}>{selected === 'answers' ? 'Done editing answers' : `Edit automatic answers (${allAnswers.length})`}</button>
          {promo && <button type="button" className={`arf-messages-btn${selected === 'app' ? ' on' : ''}`} onClick={() => setSelected(selected === 'app' ? null : 'app')}>{selected === 'app' ? 'Done editing the app button' : `📲 App button · ${promo.enabled ? 'On' : 'Off'}`}</button>}
          {selected === 'app' && promo && <div className="arf-messages arf-app">
            <label className="arf-switch"><span>{promo.enabled ? 'On: added to answers about booking, tickets and prices' : 'Off'}</span><input type="checkbox" role="switch" checked={promo.enabled} onChange={(event) => setP({ enabled: event.target.checked })} /></label>
            <p className="arf-hint">The answer, this line and a button in one message. The button opens the App Store on iPhone and Google Play on Android. Choose the answers with “Add the app button” under each topic or in the automatic answers ({promo.codes.length} now).</p>
            <label><span>Line under the answer · Arabic</span><textarea dir="rtl" rows={2} value={promo.text_ar} onChange={(event) => setP({ text_ar: event.target.value })} /></label>
            <label><span>Line under the answer · English</span><textarea rows={2} value={promo.text_en} onChange={(event) => setP({ text_en: event.target.value })} /></label>
            <div className="arf-grid">
              <label><span>Button · Arabic <em>{promo.button_ar.length}/20</em></span><input dir="rtl" maxLength={20} value={promo.button_ar} onChange={(event) => setP({ button_ar: event.target.value })} /></label>
              <label><span>Button · English <em>{promo.button_en.length}/20</em></span><input maxLength={20} value={promo.button_en} onChange={(event) => setP({ button_en: event.target.value })} /></label>
            </div>
            <label><span>Button link <em>optional</em></span><input dir="ltr" inputMode="url" placeholder="whatsapp.myticketom.com/app" value={promo.url} onChange={(event) => setP({ url: event.target.value.trim() })} /></label>
            <p className="arf-hint">Empty: our short link, which opens the right store. To hide this inbox’s address, use an app link on myticket.om that does the same.</p>
            <div className="apc-preview" dir={ar ? 'rtl' : 'ltr'} aria-label="Preview">
              <div className="apc-bubble"><p><span className="apc-answer">{ar ? 'الحجز سهل! ادخل myticket.om، اختر التجربة…' : 'Booking is easy! Open myticket.om, choose the experience…'}</span>{'\n\n'}{(ar ? promo.text_ar : promo.text_en) || '—'}</p><small>{ar ? 'iPhone و Android' : 'iPhone & Android'}</small>
                <span className="apc-button"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M14 3h7v7"/><path d="M10 14 21 3"/><path d="M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5"/></svg>{(ar ? promo.button_ar : promo.button_en) || '—'}</span></div>
              <small className="apc-link">Preview · {ar ? 'Arabic' : 'English'} (switch with عربي / English above)</small>
            </div>
          </div>}
          {selected === 'answers' && <div className="arf-messages arf-answers">
            <p className="arf-hint">Every answer the auto reply can send, for a menu tap or a typed question. They are the team's saved replies, so changes show there too.</p>
            {allAnswers.map(([code, entry]) => <section key={code} className="arf-answer-item"><b>{code}{entry.label ? ` · ${entry.label}` : ''}</b><small>{entry.uses.join(' · ')}</small>{answerFields(code)}{promoBox(code)}</section>)}
          </div>}
          {selected === 'messages' && <div className="arf-messages">
            <label><span>Welcome · Arabic</span><textarea dir="rtl" rows={4} value={settings.intro_ar} onChange={(event) => set({ intro_ar: event.target.value })} /></label>
            <label><span>Welcome · English</span><textarea rows={4} value={settings.intro_en} onChange={(event) => set({ intro_en: event.target.value })} /></label>
            <label><span>When a topic goes to the team · Arabic</span><textarea dir="rtl" rows={3} value={settings.handoff_ar} onChange={(event) => set({ handoff_ar: event.target.value })} /></label>
            <label><span>When a topic goes to the team · English</span><textarea rows={3} value={settings.handoff_en} onChange={(event) => set({ handoff_en: event.target.value })} /></label>
          </div>}
        </section>
        <span className="arf-arrow" aria-hidden="true">→</span>
        <section className="arf-topics">
          <span className="arf-k">Topics · {settings.options.length} of 10</span>
          <p className="arf-hint arf-topics-hint">Tap a topic to change its title, what it sends, its tag, or to remove it.</p>
          {settings.options.map((item, i) => {
            const open = selected === i
            return <div key={item.id} id={`arf-topic-${i}`} className={`arf-topic${open ? ' open' : ''}`}>
              <button type="button" className="arf-topic-row" aria-expanded={open} onClick={() => { setSelected(open ? null : i); setConfirmRemove(false) }}>
                <span className="arf-n">{i + 1}</span>
                <span className="arf-titles"><b><span dir="rtl">{item.title_ar || 'بدون عنوان'}</span><em>·</em>{item.title_en || 'No title'}</b>{(item.description_en || item.description_ar) && <small>{item.description_en || item.description_ar}</small>}</span>
                <span className="arf-to" aria-hidden="true">→</span>
                <span className={`arf-action ${sends(item) ? 'reply' : 'team'}`}>{sends(item) ? '💬 ' : '👤 '}{actionText(item)}</span>
                {item.tag ? <span className="arf-tag">{item.tag}</span> : <span className="arf-tag none">No tag</span>}
                <span className="arf-pen">{open ? 'Close' : '✎ Edit'}</span>
              </button>
              {open && <div className="arf-edit">
                <div className="arf-grid">
                  <label><span>Arabic title <em>{item.title_ar.length}/24</em></span><input dir="rtl" maxLength={24} placeholder="مثال: أبي أحجز" value={item.title_ar} onChange={(event) => setOption(i, { title_ar: event.target.value })} /></label>
                  <label><span>English title <em>{item.title_en.length}/24</em></span><input maxLength={24} placeholder="e.g. I want to book" value={item.title_en} onChange={(event) => setOption(i, { title_en: event.target.value })} /></label>
                </div>
                <div className="arf-field"><span>When the customer taps it</span>
                  <div className="arf-seg"><button type="button" className={sends(item) ? 'on' : ''} disabled={!codes.length} onClick={() => setOption(i, { reply_code: item.reply_code || codes[0]?.[0] || null, handoff: false })}>💬 Send a quick reply</button><button type="button" className={!sends(item) ? 'on' : ''} onClick={() => setOption(i, { handoff: true, reply_code: null })}>👤 Hand to the team</button></div>
                  {sends(item) && <select value={item.reply_code || ''} onChange={(event) => setOption(i, { reply_code: event.target.value, handoff: false })}>{codes.map(([code, label]) => <option key={code} value={code}>{code} · {label}</option>)}</select>}
                  {sends(item) && item.reply_code && <>{answerFields(item.reply_code)}{promoBox(item.reply_code)}<p className="arf-hint">This is the {item.reply_code} saved reply, so the team's copy changes too. Saved with the Save button at the top.</p></>}
                  {!sends(item) && <p className="arf-hint">The customer gets the hand-off message, and the chat stays open and unread for the team.</p>}
                </div>
                <div className="arf-grid">
                  <label><span>Tag the chat with <em>optional</em></span><input maxLength={40} placeholder="e.g. Booking" value={item.tag || ''} onChange={(event) => setOption(i, { tag: event.target.value })} /></label>
                  <span />
                </div>
                <div className="arf-grid">
                  <label><span>Line under the title · Arabic <em>optional</em></span><input dir="rtl" maxLength={72} value={item.description_ar || ''} onChange={(event) => setOption(i, { description_ar: event.target.value })} /></label>
                  <label><span>Line under the title · English <em>optional</em></span><input maxLength={72} value={item.description_en || ''} onChange={(event) => setOption(i, { description_en: event.target.value })} /></label>
                </div>
                <div className="arf-edit-foot">
                  <button type="button" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
                  <button type="button" aria-label="Move down" disabled={i === settings.options.length - 1} onClick={() => move(i, 1)}>↓</button>
                  <button type="button" className="arf-remove" onClick={() => { if (!confirmRemove) { setConfirmRemove(true); return } removeTopic(i) }}>{confirmRemove ? 'Tap again to remove' : 'Remove topic'}</button>
                </div>
              </div>}
            </div>
          })}
          {settings.options.length < 10 && <button type="button" className="arf-add" onClick={addTopic}>+ Add topic</button>}
        </section>
      </div>
    </div>,
    document.body,
  ) : null

  return <>{summary}{editor}</>
}
