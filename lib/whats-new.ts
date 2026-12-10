import { createServerSupabaseClient } from '@/lib/supabase/server'
import type { WhatsNewItem } from '@/lib/whats-new-targets'
export * from '@/lib/whats-new-targets'

// "What's new" announcements, written by admins in Workspace settings and shown once to each teammate as a short
// guided tour. The list and who has seen what are JSON files in the private media bucket, so no database change.
const BUCKET = 'whatsapp-media'
const ITEMS_PATH = 'announcements/whats-new.json'
const SEEN_PATH = 'announcements/seen.json'

async function bucket() {
  const client = createServerSupabaseClient().storage
  const { data } = await client.getBucket(BUCKET)
  if (!data) await client.createBucket(BUCKET, { public: false }).catch(() => {})
  return client.from(BUCKET)
}
async function readJson<T>(path: string, fallback: T): Promise<T> {
  try {
    const { data, error } = await (await bucket()).download(path)
    if (error || !data) return fallback
    return JSON.parse(await data.text()) as T
  } catch { return fallback }
}
async function writeJson(path: string, value: unknown) {
  const { error } = await (await bucket()).upload(path, new Blob([JSON.stringify(value)], { type: 'application/json' }), { upsert: true, contentType: 'application/json', cacheControl: '0' })
  if (error) throw error
}

export async function loadWhatsNew(): Promise<WhatsNewItem[]> {
  const saved = await readJson<{ items?: WhatsNewItem[] }>(ITEMS_PATH, {})
  return Array.isArray(saved.items) ? saved.items : []
}
export const saveWhatsNew = (items: WhatsNewItem[]) => writeJson(ITEMS_PATH, { items })

export async function loadSeen(agentId: string): Promise<string[]> {
  const seen = await readJson<Record<string, string[]>>(SEEN_PATH, {})
  return Array.isArray(seen[agentId]) ? seen[agentId] : []
}
export async function markSeen(agentId: string, ids: string[], known: string[]) {
  const seen = await readJson<Record<string, string[]>>(SEEN_PATH, {})
  // Keep only ids that still exist, so the file doesn't grow forever.
  seen[agentId] = [...new Set([...(seen[agentId] ?? []), ...ids])].filter((id) => known.includes(id))
  await writeJson(SEEN_PATH, seen)
}
