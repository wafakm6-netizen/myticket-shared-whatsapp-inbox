// Follow-ups (shared by the inbox page, the API and the 9:00 summary).
// - A manual follow-up: "remind me on <date>" with an optional note. It stays until Done, even if the vendor replies.
// - An automatic "waiting for a reply": a Vendor chat whose last message is ours (sent by a person) and is older than
//   WAIT_DAYS. It disappears when the vendor writes, or when someone presses Done or Snooze on it (stored as a row).
// Whose reminder it is: the agent the chat is assigned to; otherwise whoever set it (manual) or sent our last
// message (automatic).
export const WAIT_DAYS = 3
export const AUTO_REPLY_SENDER = 'Auto reply'

export type FollowUpRow = { id: string; conversation_id: string; due_at: string; note: string | null; created_by: string | null; snooze_count: number; done_at: string | null; created_at: string }
export type LiteMessage = { outbound: boolean; at: string; sender?: string | null; reaction?: boolean }

// When our unanswered message was sent, if the chat should show "waiting for a reply".
export function waitingSince(messages: LiteMessage[], rows: FollowUpRow[], now = Date.now()): Date | null {
  const last = messages.filter((message) => !message.reaction).at(-1)
  if (!last || !last.outbound || last.sender === AUTO_REPLY_SENDER) return null
  const sent = new Date(last.at)
  if (!Number.isFinite(sent.getTime()) || now - sent.getTime() < WAIT_DAYS * 24 * 3600 * 1000) return null
  // Someone already dealt with it after that message (Done, Snooze or a new reminder).
  if (rows.some((row) => new Date(row.created_at).getTime() >= sent.getTime())) return null
  return sent
}

export const openRow = (rows: FollowUpRow[]) => rows.find((row) => !row.done_at) ?? null
