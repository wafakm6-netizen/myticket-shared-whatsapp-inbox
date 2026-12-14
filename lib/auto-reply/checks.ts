import { createServerSupabaseClient } from '@/lib/supabase/server'

// Diagnostics: the last customer messages the auto reply looked at, and what it decided ("why did / didn't it
// reply?"), shown in the settings. One row per decision in whatsapp_auto_reply_checks (kept 30 days).
// Until the 20261213000000 migration is run, the coming-soon list falls back to the JSON file it used before.
export type CheckSource = 'coming_soon' | 'topic'
export type AutoReplyCheck = { at: string; source: CheckSource; text: string; product: string | null; result: 'sent' | 'skipped' | 'failed'; reason: string }

const BUCKET = 'whatsapp-media'
const FILE = 'auto-reply/showcase-checks.json'
const KEEP_DAYS = 30

async function fromFile(): Promise<AutoReplyCheck[]> {
  try {
    const { data, error } = await createServerSupabaseClient().storage.from(BUCKET).download(FILE)
    if (error || !data) return []
    const list = JSON.parse(await data.text())
    return Array.isArray(list) ? list.map((item) => ({ source: 'coming_soon' as const, ...item })) : []
  } catch { return [] }
}

export async function loadChecks(source: CheckSource, limit = 15): Promise<AutoReplyCheck[]> {
  const { data, error } = await createServerSupabaseClient().from('whatsapp_auto_reply_checks')
    .select('created_at, source, text, product, result, reason').eq('source', source).order('created_at', { ascending: false }).limit(limit)
  if (error) return source === 'coming_soon' ? fromFile() : []
  return (data ?? []).map((row: any) => ({ at: row.created_at, source: row.source, text: row.text, product: row.product, result: row.result, reason: row.reason }))
}

export async function recordCheck(check: Omit<AutoReplyCheck, 'at'>) {
  const supabase = createServerSupabaseClient()
  const row = { ...check, text: check.text.slice(0, 90) }
  const { error } = await supabase.from('whatsapp_auto_reply_checks').insert(row)
  if (!error) {
    // Old rows go now and then (about 1 write in 50), so the table stays small without a scheduled job.
    if (Math.random() < 0.02) await supabase.from('whatsapp_auto_reply_checks').delete().lt('created_at', new Date(Date.now() - KEEP_DAYS * 86400000).toISOString())
    return
  }
  if (check.source !== 'coming_soon') return
  // Table not created yet: keep the coming-soon list in its file, as before.
  try {
    const list = [{ at: new Date().toISOString(), ...row }, ...(await fromFile())].slice(0, 15)
    await supabase.storage.from(BUCKET).upload(FILE, new Blob([JSON.stringify(list)], { type: 'application/json' }), { upsert: true, contentType: 'application/json', cacheControl: '0' })
  } catch (fileError) { console.error('[auto-reply] could not record the check', fileError) }
}
