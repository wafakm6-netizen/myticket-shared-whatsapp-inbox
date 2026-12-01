'use client'

import { useEffect, useRef, useState } from 'react'

// Follow-up reminders on a chat: the ⏰ button in the chat header (set, change or clear a reminder) and the strip under
// the header when a reminder is due or a vendor hasn't replied (Snooze / Done). See lib/follow-ups.ts.
export type FollowUpInfo = {
  kind: 'overdue' | 'due' | 'upcoming' | 'waiting'
  dueAt?: Date
  note?: string | null
  waitingSince?: Date
  ownerId?: string | null
  setBy?: string | null
  snoozes: number
}

// Reminders land at 9:00 on the chosen day (the phone's own time zone).
export const at9 = (daysFromToday: number) => { const date = new Date(); date.setDate(date.getDate() + daysFromToday); date.setHours(9, 0, 0, 0); return date }
const nextMonday = () => { const date = new Date(); const add = ((8 - date.getDay()) % 7) || 7; return at9(add) }
const dayLabel = (date: Date) => {
  const today = new Date(); today.setHours(0, 0, 0, 0)
  const diff = Math.round((new Date(date).setHours(0, 0, 0, 0) - today.getTime()) / 86400000)
  if (diff === 0) return 'Today'
  if (diff === 1) return 'Tomorrow'
  if (diff === -1) return 'Yesterday'
  if (diff > 1 && diff < 7) return date.toLocaleDateString('en-GB', { weekday: 'short' })
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}
const daysAgo = (date: Date) => Math.max(1, Math.floor((Date.now() - date.getTime()) / 86400000))

export function followUpLabel(info: FollowUpInfo) {
  if (info.kind === 'waiting' && info.waitingSince) return `Waiting ${daysAgo(info.waitingSince)} days for a reply`
  if (!info.dueAt) return ''
  const when = info.kind === 'overdue' ? `Overdue · ${dayLabel(info.dueAt)}` : info.kind === 'due' ? 'Due today' : dayLabel(info.dueAt)
  return info.note ? `${when} · ${info.note}` : when
}

export function FollowUpChip({ info }: { info: FollowUpInfo }) {
  return <span className={`follow-up-chip ${info.kind}`} title={followUpLabel(info)}>{info.kind === 'waiting' ? '💬' : '⏰'} {followUpLabel(info)}</span>
}

// openSignal: bump it to open the reminder picker from elsewhere (the phone header's ⋯ menu, where this button is hidden).
export function FollowUpButton({ info, busy, onSet, onClear, openSignal = 0 }: { info?: FollowUpInfo; busy: boolean; onSet: (dueAt: Date, note: string) => Promise<boolean>; onClear: () => void; openSignal?: number }) {
  const [open, setOpen] = useState(false)
  useEffect(() => { if (openSignal) setOpen(true) }, [openSignal])
  const [choice, setChoice] = useState<Date | null>(null)
  const [custom, setCustom] = useState('')
  const [note, setNote] = useState('')
  const wrap = useRef<HTMLDivElement>(null)
  const manual = info && info.kind !== 'waiting' ? info : undefined
  useEffect(() => {
    if (!open) return
    setChoice(manual?.dueAt ?? null); setNote(manual?.note ?? ''); setCustom('')
    const close = (event: Event) => { if (!wrap.current?.contains(event.target as Node)) setOpen(false) }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', close, true); document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('pointerdown', close, true); document.removeEventListener('keydown', onKey) }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const quick: Array<[string, Date]> = [['Tomorrow', at9(1)], ['In 3 days', at9(3)], ['Next week', nextMonday()]]
  const same = (a: Date | null, b: Date) => !!a && a.toDateString() === b.toDateString()
  const save = async () => {
    const due = custom ? (() => { const [y, m, d] = custom.split('-').map(Number); const date = new Date(y, m - 1, d, 9, 0, 0, 0); return date })() : choice
    if (!due) return
    if (await onSet(due, note)) setOpen(false)
  }
  return <div className="follow-up-wrap" ref={wrap}>
    <button type="button" className={`follow-up-btn${manual ? ' set' : ''}${manual && manual.kind !== 'upcoming' ? ' due' : ''}`} onClick={() => setOpen((value) => !value)} aria-haspopup="dialog" aria-expanded={open} title="Remind me to follow up">
      <span aria-hidden="true">⏰</span><span className="follow-up-btn-text">{manual?.dueAt ? `Follow up · ${dayLabel(manual.dueAt)}` : 'Follow up'}</span>
    </button>
    {open && <div className="follow-up-pop" role="dialog" aria-label="Remind me to follow up">
      <b>Remind me to follow up</b>
      <div className="follow-up-quick">{quick.map(([label, date]) => <button type="button" key={label} className={!custom && same(choice, date) ? 'on' : ''} onClick={() => { setChoice(date); setCustom('') }}>{label}<small>{date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}</small></button>)}
        <label className={custom ? 'on' : ''}>Pick a date<input type="date" value={custom} min={new Date().toISOString().slice(0, 10)} onChange={(event) => setCustom(event.target.value)} /></label>
      </div>
      <input className="follow-up-note" maxLength={140} placeholder="Note (optional), e.g. Add their products" value={note} onChange={(event) => setNote(event.target.value)} />
      <p className="follow-up-help">Shows at the top of your Follow up list at 9:00 that day. Goes to whoever this chat is assigned to.</p>
      <div className="follow-up-actions">
        {manual && <button type="button" className="follow-up-clear" disabled={busy} onClick={() => { onClear(); setOpen(false) }}>Remove reminder</button>}
        <button type="button" className="follow-up-save" disabled={busy || (!choice && !custom)} onClick={() => void save()}>{busy ? 'Saving…' : manual ? 'Update' : 'Set follow-up'}</button>
      </div>
    </div>}
  </div>
}

export function FollowUpStrip({ info, busy, onSnooze, onDone, onCloseChat }: { info: FollowUpInfo; busy: boolean; onSnooze: (dueAt: Date) => void; onDone: () => void; onCloseChat: () => void }) {
  const [snoozeOpen, setSnoozeOpen] = useState(false)
  const lead = info.kind === 'waiting' ? `No reply for ${daysAgo(info.waitingSince!)} days` : info.kind === 'overdue' ? `Follow up was due ${dayLabel(info.dueAt!)}` : 'Follow up today'
  const tired = info.snoozes >= 2 && info.kind !== 'upcoming'
  return <div className={`follow-up-strip ${info.kind}`} role="status">
    <span aria-hidden="true">{info.kind === 'waiting' ? '💬' : '⏰'}</span>
    <span className="follow-up-strip-text"><b>{lead}</b>{info.kind !== 'waiting' && info.note ? `: ${info.note}` : ''}{info.setBy ? <small> · {info.kind === 'waiting' ? 'for' : 'set by'} {info.setBy}</small> : null}{tired && <small className="follow-up-tired"> · Snoozed {info.snoozes} times with no reply</small>}</span>
    <span className="follow-up-strip-actions">
      {tired && <button type="button" disabled={busy} onClick={onCloseChat}>Close chat</button>}
      <span className="follow-up-snooze"><button type="button" disabled={busy} onClick={() => setSnoozeOpen((value) => !value)}>Snooze ▾</button>
        {snoozeOpen && <span className="follow-up-snooze-menu"><button type="button" onClick={() => { setSnoozeOpen(false); onSnooze(at9(1)) }}>Tomorrow</button><button type="button" onClick={() => { setSnoozeOpen(false); onSnooze(at9(3)) }}>In 3 days</button><button type="button" onClick={() => { setSnoozeOpen(false); onSnooze(nextMonday()) }}>Next week</button></span>}
      </span>
      <button type="button" className="done" disabled={busy} onClick={onDone}>✓ Done</button>
    </span>
  </div>
}
