import { randomUUID } from 'crypto'
import { createServerSupabaseClient } from '@/lib/supabase/server'

// Images and documents the team saves for WhatsApp templates that start with one (header IMAGE or DOCUMENT).
// Kept in the private media bucket, one folder per template:
//   template-media/<template name>/<id>        the file
//   template-media/<template name>/<id>.json   its details (name, who saved it, how often it was used, WhatsApp media id)
//   template-media/<template name>/default.json  which one is attached automatically
// No database table is needed.
const BUCKET = 'whatsapp-media'
const ROOT = 'template-media'

export const TEMPLATE_IMAGE_TYPES = ['image/jpeg', 'image/png']
export const TEMPLATE_DOCUMENT_TYPES = ['application/pdf']
// WhatsApp limits: images 5 MB, documents 100 MB (kept lower here so the inbox stays quick).
export const TEMPLATE_MEDIA_MAX_BYTES = { image: 5 * 1024 * 1024, document: 15 * 1024 * 1024 }
// WhatsApp keeps an uploaded file for 30 days; re-upload a little before that.
const META_MEDIA_TTL_MS = 25 * 24 * 3600 * 1000

export type TemplateMediaItem = {
  id: string
  template: string
  label: string
  fileName: string
  mime: string
  kind: 'image' | 'document'
  createdBy: string
  createdAt: string
  useCount: number
  metaMediaId?: string
  metaUploadedAt?: string
}

export function validTemplateName(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9_]{1,512}$/.test(value)
}
export function validMediaId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f-]{36}$/.test(value)
}

let bucketReady: Promise<void> | null = null
function storage() {
  const client = createServerSupabaseClient().storage
  if (!bucketReady) {
    bucketReady = (async () => {
      const { data } = await client.getBucket(BUCKET)
      if (!data) {
        const { error } = await client.createBucket(BUCKET, { public: false })
        if (error && !/exist/i.test(error.message)) throw error
      }
    })().catch((error) => { bucketReady = null; throw error })
  }
  return bucketReady.then(() => client.from(BUCKET))
}

async function readJson<T>(path: string): Promise<T | null> {
  const { data, error } = await (await storage()).download(path)
  if (error || !data) return null
  try { return JSON.parse(await data.text()) as T } catch { return null }
}
async function writeJson(path: string, value: unknown) {
  const { error } = await (await storage()).upload(path, new Blob([JSON.stringify(value)], { type: 'application/json' }), { upsert: true, contentType: 'application/json', cacheControl: '0' })
  if (error) throw error
}

const folder = (template: string) => `${ROOT}/${template}`

async function readDefault(template: string) {
  return (await readJson<{ id?: string }>(`${folder(template)}/default.json`))?.id ?? null
}

export async function listTemplateMedia(template: string): Promise<{ items: TemplateMediaItem[]; defaultId: string | null }> {
  const { data, error } = await (await storage()).list(folder(template), { limit: 200 })
  if (error || !data) return { items: [], defaultId: null }
  const ids = data.map((entry) => entry.name).filter((name) => name.endsWith('.json') && name !== 'default.json').map((name) => name.slice(0, -5)).filter(validMediaId)
  const items = (await Promise.all(ids.map((id) => readJson<TemplateMediaItem>(`${folder(template)}/${id}.json`)))).filter((item): item is TemplateMediaItem => Boolean(item))
  let defaultId = await readDefault(template)
  if (defaultId && !items.some((item) => item.id === defaultId)) defaultId = null
  if (!defaultId && items.length) defaultId = [...items].sort((a, b) => b.useCount - a.useCount || a.createdAt.localeCompare(b.createdAt))[0].id
  items.sort((a, b) => (a.id === defaultId ? -1 : b.id === defaultId ? 1 : 0) || b.useCount - a.useCount || b.createdAt.localeCompare(a.createdAt))
  return { items, defaultId }
}

export async function listAllTemplateMedia() {
  const { data, error } = await (await storage()).list(ROOT, { limit: 1000 })
  if (error || !data) return {}
  const templates = data.map((entry) => entry.name).filter(validTemplateName)
  const result: Record<string, { items: TemplateMediaItem[]; defaultId: string | null }> = {}
  await Promise.all(templates.map(async (template) => { const list = await listTemplateMedia(template); if (list.items.length) result[template] = list }))
  return result
}

export async function saveTemplateMedia(template: string, file: File, label: string, createdBy: string): Promise<TemplateMediaItem> {
  const mime = file.type.split(';')[0]
  const kind: TemplateMediaItem['kind'] = TEMPLATE_IMAGE_TYPES.includes(mime) ? 'image' : 'document'
  const id = randomUUID()
  const bytes = new Uint8Array(await file.arrayBuffer())
  const { error } = await (await storage()).upload(`${folder(template)}/${id}`, bytes, { contentType: mime, upsert: false, cacheControl: '31536000' })
  if (error) throw error
  const item: TemplateMediaItem = { id, template, label: label.trim().slice(0, 80) || file.name.replace(/\.[^.]+$/, '').slice(0, 80) || 'Image', fileName: file.name.slice(0, 200) || `${id}`, mime, kind, createdBy, createdAt: new Date().toISOString(), useCount: 0 }
  await writeJson(`${folder(template)}/${id}.json`, item)
  if (!(await readDefault(template))) await writeJson(`${folder(template)}/default.json`, { id })
  return item
}

export async function readTemplateMediaFile(template: string, id: string) {
  const item = await readJson<TemplateMediaItem>(`${folder(template)}/${id}.json`)
  if (!item) return null
  const { data, error } = await (await storage()).download(`${folder(template)}/${id}`)
  if (error || !data) return null
  return { item, bytes: new Uint8Array(await data.arrayBuffer()) }
}

export async function setTemplateMediaDefault(template: string, id: string) {
  if (!(await readJson(`${folder(template)}/${id}.json`))) return false
  await writeJson(`${folder(template)}/default.json`, { id })
  return true
}

export async function removeTemplateMedia(template: string, id: string) {
  const bucket = await storage()
  const { error } = await bucket.remove([`${folder(template)}/${id}`, `${folder(template)}/${id}.json`])
  if (error) throw error
  if ((await readDefault(template)) === id) {
    const { items } = await listTemplateMedia(template)
    if (items[0]) await writeJson(`${folder(template)}/default.json`, { id: items[0].id })
    else await bucket.remove([`${folder(template)}/default.json`])
  }
}

// The WhatsApp media id to send this file with: the one from the last upload while WhatsApp still has it,
// otherwise the file is uploaded to WhatsApp again. Also counts the use.
export async function templateMediaForSending(template: string, id: string) {
  const stored = await readTemplateMediaFile(template, id)
  if (!stored) return null
  const { item, bytes } = stored
  let metaMediaId = item.metaMediaId
  const fresh = metaMediaId && item.metaUploadedAt && Date.now() - new Date(item.metaUploadedAt).getTime() < META_MEDIA_TTL_MS
  if (!fresh) {
    const token = process.env.WHATSAPP_ACCESS_TOKEN
    const numberId = process.env.WHATSAPP_PHONE_NUMBER_ID
    if (!token || !numberId) throw new Error('WhatsApp media upload is not configured.')
    const payload = new FormData()
    payload.append('messaging_product', 'whatsapp')
    payload.append('file', new Blob([bytes], { type: item.mime }), item.fileName)
    const graph = process.env.META_GRAPH_VERSION ?? 'v23.0'
    const response = await fetch(`https://graph.facebook.com/${graph}/${numberId}/media`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: payload })
    const result = await response.json().catch(() => null)
    if (!response.ok || !result?.id) throw new Error(result?.error?.message || 'WhatsApp did not accept the file.')
    metaMediaId = String(result.id)
  }
  const updated: TemplateMediaItem = { ...item, useCount: (item.useCount || 0) + 1, metaMediaId, metaUploadedAt: fresh ? item.metaUploadedAt : new Date().toISOString() }
  await writeJson(`${folder(template)}/${id}.json`, updated).catch(() => {})
  return { mediaId: metaMediaId!, kind: item.kind, fileName: item.fileName }
}
