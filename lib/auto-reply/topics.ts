import { suggestIntents, type Intent } from '@/lib/replies/intents'

// Typed questions (no AI): the customer's message is matched to a topic with the same approved Arabic/English
// keywords Smart Reply uses, and answered at once. Shared by the webhook and the settings page's "Try a message" box.
//
// - Topics that are also in the menu (ticket, price, booking, refund) behave exactly as if the customer had tapped
//   that topic, so the menu settings (quick reply, hand-off, tag) apply to typed questions too.
// - Other topics send their approved quick reply. Money problems are also handed to the team (chat kept open and
//   unread, tagged), because nothing automatic may promise money back.
// - A greeting, or a message with no clear topic, gets the menu. "Thanks" gets nothing.

export type TopicDecision =
  | { kind: 'menu-option'; intent: Intent; optionId: string; evidence: string }
  | { kind: 'quick-reply'; intent: Intent; code: string; handoff: boolean; tag: string | null; evidence: string }
  | { kind: 'menu'; reason: string }
  | { kind: 'none'; reason: string }

// Typed topic → the menu topic it stands for (by the menu option's id, as in the default menu).
export const MENU_OPTION_FOR: Partial<Record<Intent, string>> = {
  ticket_missing: 'ticket', price: 'price', booking_help: 'booking', cancellation: 'refund', refund_status: 'refund',
}
// Money problems that are not in the menu: answered with their quick reply (it only asks for the details) and handed over.
const MONEY: Partial<Record<Intent, string>> = { payment_deducted: 'Payment issue', duplicate_charge: 'Payment issue', cancellation: 'Cancel / refund', refund_status: 'Cancel / refund' }

export function decideTopic(message: string, menuOptionIds: string[]): TopicDecision {
  const { suggestions } = suggestIntents(message, 1)
  const top = suggestions[0]
  if (!top) return { kind: 'menu', reason: 'No clear topic in the message' }
  if (top.intent === 'closing') return { kind: 'none', reason: 'The customer is saying thanks' }
  if (top.intent === 'welcome') return { kind: 'menu', reason: 'Greeting only' }
  const optionId = MENU_OPTION_FOR[top.intent]
  if (optionId && menuOptionIds.includes(optionId)) return { kind: 'menu-option', intent: top.intent, optionId, evidence: top.evidence }
  const tag = MONEY[top.intent] ?? null
  return { kind: 'quick-reply', intent: top.intent, code: top.code, handoff: !!tag, tag, evidence: top.evidence }
}

export const TYPED_PREFIX = 'typed:'
