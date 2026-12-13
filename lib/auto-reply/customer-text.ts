import type { SupabaseClient } from '@supabase/supabase-js'
import { handleShowcase } from '@/lib/auto-reply/showcase'
import { handleTypedMessage } from '@/lib/auto-reply/engine'

// Every customer message with words (text, or a caption) or media, right after the webhook has answered Meta. One
// after another, so a message gets at most one automatic reply: a coming-soon product it names comes first; otherwise
// the instant topic answer (or the menu).
export async function handleCustomerText(supabase: SupabaseClient, conversationId: string, phone: string, text: string, externalId: string) {
  const aboutComingSoon = text.trim() ? await handleShowcase(supabase, conversationId, phone, text, externalId)
    .catch((error) => { console.error('[auto-reply] coming-soon reply failed', error); return false }) : false
  if (aboutComingSoon) return
  await handleTypedMessage(supabase, conversationId, phone, text, externalId)
    .catch((error) => console.error('[auto-reply] instant answer failed', error))
}
