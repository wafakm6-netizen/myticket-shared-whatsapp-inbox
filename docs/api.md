# Myticket Inbox API (v1)

For systems that work with the shared inbox: the myticket.om platform (booking confirmations), the AI assistant, and team tools.
Everything goes through the inbox, so the team sees every message and change in the chat, attributed to the client's own agent.

Base URL: `https://whatsapp.myticketom.com/api/v1`

## Authentication

Every request sends an API key:

```
Authorization: Bearer mti_...
```

Each key belongs to one client, acts as one agent (a row in `whatsapp_agents`, e.g. "myticket.om" or "AI Assistant"), and only has the scopes it was given. API clients are never admins.

| Scope | Allows |
|---|---|
| `conversations:read` | List conversations, read a conversation and its messages |
| `conversations:write` | Change status, assignment and tags |
| `messages:send` | Send messages and templates, list templates |
| `notes:write` | Add internal notes (team only, never sent to the customer) |
| `agents:read` | List team members |

### Creating a key (admin)

1. Create an agent for the client in the inbox (Team), e.g. "myticket.om". Copy its id.
2. Run `node scripts/create-api-key.mjs myticket-platform <agent-id> messages:send conversations:read notes:write`.
3. Give the printed key to the client once. Add the printed JSON object to the `INBOX_API_KEYS` array in Vercel (Production) and redeploy. If `INBOX_API_KEYS` already exists as a secret, add a new variable named `INBOX_API_KEYS_<CLIENT>` (e.g. `INBOX_API_KEYS_MYTICKET`) with the object (or an array of objects) instead; every `INBOX_API_KEYS_*` variable is read.

Only the SHA-256 of each key is stored. To revoke a key, remove its object from `INBOX_API_KEYS` and redeploy.

## Endpoints

### Send a message — `POST /messages` (`messages:send`)

```json
{ "to": "96891234567", "text": "مرحبا! تم تأكيد حجزك." }
```

or by conversation, or as a WhatsApp template (required when the customer has not written in the last 24 hours):

```json
{ "conversation_id": "…", "template": { "name": "booking_confirmed", "languageCode": "ar", "parameters": ["محمد", "مهرجان صلالة", "8:00 م"] } }
```

`template.parameters` is required for templates (use `[]` when the template has none). Add `template.buttonUrlSuffix` for a template with a URL button (the dynamic part of the link), and `template.header` for a template that starts with an image or document (see below).
Optional: `reply_to_message_id`.

Response: `{ "success": true, "metaMessageId": "wamid…", "message": {…} }`. Save `metaMessageId` (the wamid) to match `message.status` events later.

#### Booking confirmation from myticket.om

Four templates (Utility). Each has 7 body values, in this order: customer name, event, date, time, venue, tickets, booking number. Each has a URL button `https://myticket.om/t/{{1}}`: send the part after `/t/` as `buttonUrlSuffix`.

| Template | Language | Starts with |
|---|---|---|
| `booking_confirm_app_ar` | `ar` | text only (ticket is in the app) |
| `booking_confirm_app_en` | `en` | text only (ticket is in the app) |
| `booking_confirm_pdf_ar` | `ar` | the ticket PDF |
| `booking_confirm_pdf_en` | `en` | the ticket PDF |

Ticket in the app:

```json
POST /api/v1/messages
{
  "to": "96893943130",
  "template": {
    "name": "booking_confirm_app_ar",
    "languageCode": "ar",
    "parameters": ["Mohammed Almaashani", "Horse Riding", "10/11/2026", "7:00 PM", "Sifah", "1 × Seat", "MT-2026118-L4N9D"],
    "buttonUrlSuffix": "MT-2026118-L4N9D"
  }
}
```

Ticket PDF attached: add `template.header` with a **public https URL** to that booking's PDF. WhatsApp downloads the file from the URL when the message is sent, so there is no separate upload step.

```json
POST /api/v1/messages
{
  "to": "96893943130",
  "template": {
    "name": "booking_confirm_pdf_en",
    "languageCode": "en",
    "header": { "type": "document", "link": "https://myticket.om/tickets/8f3k2q9xw7.pdf", "filename": "MT-2026118-L4N9D.pdf" },
    "parameters": ["Mohammed Almaashani", "Horse Riding", "10/11/2026", "7:00 PM", "Sifah", "1 × Seat", "MT-2026118-L4N9D"],
    "buttonUrlSuffix": "MT-2026118-L4N9D"
  }
}
```

- The URL must be `https`, open without signing in, and return the PDF itself (`Content-Type: application/pdf`, not a web page or a redirect to a login). Keep it reachable for at least a few minutes after sending.
- Use an unguessable address per ticket (a long random code, or a signed link that expires after a day or so), not just the booking number.
- `filename` (optional) is the name the customer sees on the file.
- WhatsApp's limit for documents is 100 MB.
- If WhatsApp cannot download the file, the message fails. You get `message.status` = `failed` (see Events), and the message shows as failed in the inbox.

Sent this way, the confirmation also appears in the customer's chat in the inbox, so an agent sees it when the customer replies. The booking backend needs no Meta token: only its Inbox API key.

### List templates — `GET /templates` (`messages:send`)

### List conversations — `GET /conversations` (`conversations:read`)

Query: `status` (open | pending | closed), `phone` (digits, e.g. 96891234567), `limit` (≤100, default 50), `before` (use `next_before` from the previous page).
Each conversation has its `contact` and `last_message` only.

### Read a conversation — `GET /conversations/:id` (`conversations:read`)

Query: `limit` (≤200, default 50), `before` (page back with `next_before`). Messages are oldest → newest; includes `contact` and `tags`.

### Update a conversation — `PATCH /conversations/:id` (`conversations:write`)

```json
{ "status": "pending", "assigned_agent_id": "…", "add_tags": ["Refund", "Urgent"], "remove_tags": ["Solved"] }
```

Tags by name (case-insensitive) or id; unknown names in `add_tags` are rejected.

### Add an internal note — `POST /conversations/:id/notes` (`notes:write`)

```json
{ "body": "Booking #4821 — 2 tickets, Salalah Festival, paid." }
```

### List team members — `GET /agents` (`agents:read`)

## Events (webhooks out)

The inbox POSTs events to the URLs in `INBOX_WEBHOOKS` (Vercel):

```json
[{ "url": "https://ai.myticketom.com/inbox-events", "secret": "<long random secret>", "events": ["message.received", "message.status"] }]
```

`message.received` — a customer sent a message:

```json
{ "id": "…", "type": "message.received", "created_at": "…",
  "data": { "conversation_id": "…", "message_id": "wamid…", "type": "text", "from": "96891234567", "contact_name": "…", "body": "…", "assigned_agent_id": null } }
```

`message.status` — WhatsApp reported a delivery status for a message sent through the inbox:

```json
{ "id": "…", "type": "message.status", "created_at": "…",
  "data": { "message_id": "wamid…", "status": "delivered", "timestamp": "1795091234", "recipient": "96891234567", "error_code": null } }
```

`status` is sent, delivered, read or failed (`error_code` set on failed, e.g. 131026 = not on WhatsApp → email fallback). Statuses can arrive out of order: never move a status backwards.

Headers: `X-Inbox-Event`, `X-Inbox-Delivery` (unique id; ignore repeats), `X-Inbox-Signature: sha256=<HMAC-SHA256 of the raw body with your secret>`. Always verify the signature.
Delivery is best-effort with a 5-second timeout and never affects the inbox; to catch anything missed, read `GET /conversations`.

## Errors

JSON `{ "error": "…" }` with 400 (bad input), 401 (missing/invalid key), 403 (missing scope), 404, 503 (temporarily unavailable).
