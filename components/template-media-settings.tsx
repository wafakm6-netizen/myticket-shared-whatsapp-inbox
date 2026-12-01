'use client'

import { useEffect, useState } from 'react'

type Item = { id: string; label: string; fileName: string; kind: 'image' | 'document'; createdBy: string; useCount: number; createdAt: string }
type List = { items: Item[]; defaultId: string | null }
type Template = { name: string; language: string; category: string; components: Array<{ type: string; format?: string }> }

const fileUrl = (template: string, id: string) => `/api/template-media?template=${encodeURIComponent(template)}&file=${encodeURIComponent(id)}`

// Workspace settings › Template images (admins): the files the team saved for templates that start with an
// image or document. Admins choose the default (attached automatically), remove files, and add new ones.
export function TemplateMediaSettings() {
  const [templates, setTemplates] = useState<Template[]>([])
  const [media, setMedia] = useState<Record<string, List>>({})
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')

  useEffect(() => {
    let active = true
    Promise.all([
      fetch('/api/whatsapp-templates', { cache: 'no-store' }).then((response) => response.ok ? response.json() : { templates: [] }),
      fetch('/api/template-media', { cache: 'no-store' }).then((response) => response.ok ? response.json() : { templates: {} }),
    ]).then(([templatePayload, mediaPayload]) => {
      if (!active) return
      setTemplates(templatePayload.templates ?? [])
      setMedia(mediaPayload.templates ?? {})
    }).catch(() => { if (active) setError('Template images could not be loaded.') }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])

  const headerOf = (template: Template) => template.components.find((part) => part.type === 'HEADER')?.format
  const withMedia = templates.filter((template) => ['IMAGE', 'DOCUMENT'].includes(headerOf(template) || ''))
  // Templates with saved files first, then the ones still missing one.
  const missing = (name: string) => (media[name]?.items.length ? 0 : 1)
  const names = Array.from(new Set([...withMedia.map((template) => template.name), ...Object.keys(media)])).sort((a, b) => missing(a) - missing(b) || a.localeCompare(b))
  const kindOf = (name: string) => { const template = withMedia.find((item) => item.name === name); return template ? (headerOf(template) === 'DOCUMENT' ? 'document' : 'image') : (media[name]?.items[0]?.kind ?? 'image') }

  const act = async (template: string, id: string, method: 'PATCH' | 'DELETE') => {
    if (method === 'DELETE' && !window.confirm('Remove this file for everyone? Agents will no longer see it on this template.')) return
    setBusy(`${template}/${id}`); setError('')
    try {
      const response = await fetch('/api/template-media', { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ template, id, ...(method === 'PATCH' ? { makeDefault: true } : {}) }) })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || 'That did not work.')
      setMedia((current) => ({ ...current, [template]: { items: result.items ?? [], defaultId: result.defaultId ?? null } }))
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'That did not work.') }
    finally { setBusy('') }
  }
  const add = async (template: string, file?: File) => {
    if (!file) return
    const label = window.prompt('Name for this file (agents see it under the template):', file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' '))
    if (label === null) return
    setBusy(`${template}/add`); setError('')
    try {
      const form = new FormData(); form.append('template', template); form.append('file', file); form.append('label', label)
      const response = await fetch('/api/template-media', { method: 'POST', body: form })
      const result = await response.json().catch(() => ({}))
      if (!response.ok || !result.item) throw new Error(result.error || 'The file could not be saved.')
      setMedia((current) => ({ ...current, [template]: { items: [...(current[template]?.items ?? []), result.item], defaultId: current[template]?.defaultId ?? result.item.id } }))
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'The file could not be saved.') }
    finally { setBusy('') }
  }

  const needle = query.trim().toLowerCase().replace(/\s+/g, '_')
  const shown = needle ? names.filter((name) => name.includes(needle) || media[name]?.items.some((item) => item.label.toLowerCase().includes(query.trim().toLowerCase()))) : names
  if (loading) return <p className="template-media-note">Loading templates…</p>
  return <div className="template-media-settings">
    <p className="template-media-note">Files every agent can attach to templates that start with an image or a document. The default is attached automatically. Any agent can save a new one from the template preview.</p>
    {error && <p className="template-error" role="alert">{error}</p>}
    {names.length > 0 && <input className="template-media-search" type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={`Search ${names.length} templates or image names`} aria-label="Search templates" />}
    {names.length === 0 && <p className="template-media-note">None of your approved templates start with an image or a document.</p>}
    {names.length > 0 && shown.length === 0 && <p className="template-media-note">No templates match.</p>}
    {shown.map((name) => {
      const list = media[name] ?? { items: [], defaultId: null }
      const kind = kindOf(name)
      return <div key={name} className="template-media-group">
        <div className="template-media-group-head"><b>{name}</b><span>{kind === 'document' ? 'Document' : 'Image'} header</span></div>
        {!list.items.length && <p className="template-media-empty">No saved {kind === 'document' ? 'file' : 'image'} yet: agents attach one each time.</p>}
        <div className="template-media-cards">
          {list.items.map((item) => <div key={item.id} className={`template-media-card ${list.defaultId === item.id ? 'is-default' : ''}`}>
            <a className="template-media-card-file" href={fileUrl(name, item.id)} target="_blank" rel="noreferrer" aria-label={`Open ${item.label}`}>{item.kind === 'image' ? <img src={fileUrl(name, item.id)} alt="" loading="lazy" /> : <span>PDF</span>}</a>
            <b title={item.label}>{item.label}</b>
            <small>{item.createdBy}{item.useCount ? ` · used ${item.useCount}×` : ''}</small>
            <span className="template-media-actions">{list.defaultId === item.id ? <span className="template-media-default">Default</span> : <button type="button" disabled={Boolean(busy)} onClick={() => void act(name, item.id, 'PATCH')}>Make default</button>}<button type="button" className="danger" disabled={Boolean(busy)} onClick={() => void act(name, item.id, 'DELETE')} aria-label={`Remove ${item.label}`}>Remove</button></span>
          </div>)}
          <label className="template-media-add">{busy === `${name}/add` ? 'Saving…' : <><span aria-hidden="true">+</span>Add {kind === 'document' ? 'PDF' : 'image'}</>}<input type="file" disabled={Boolean(busy)} accept={kind === 'document' ? 'application/pdf' : 'image/jpeg,image/png'} onChange={(event) => { void add(name, event.target.files?.[0]); event.target.value = '' }} /></label>
        </div>
      </div>
    })}
  </div>
}
