import { NextResponse } from 'next/server'

// GET /api/v1  A public "the API is up" answer, so opening the base URL in a browser doesn't look broken.
// It needs no key and shows nothing about the inbox's data or settings.
export function GET() {
  return NextResponse.json({
    status: 'ok',
    message: 'Myticket Inbox API is working.',
    docs: 'https://github.com/wafakm6-netizen/myticket-shared-whatsapp-inbox/blob/main/docs/api.md',
    authentication: 'Send your API key in every request: Authorization: Bearer <API key>',
    endpoints: ['GET /api/v1/templates', 'POST /api/v1/messages', 'GET /api/v1/conversations', 'GET /api/v1/conversations/:id', 'PATCH /api/v1/conversations/:id', 'POST /api/v1/conversations/:id/notes', 'GET /api/v1/agents'],
  }, { headers: { 'Cache-Control': 'no-store' } })
}
