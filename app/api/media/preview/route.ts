import { NextRequest, NextResponse } from 'next/server'
import { requireAgent } from '@/lib/auth'
import { readPreview, storePreview } from '@/lib/media-cache'

// GET: the saved first-page preview of a PDF (404 when none is saved yet).
// PUT: save a preview drawn on a teammate's device.
export async function GET(request: NextRequest) {
  const auth = await requireAgent(); if (auth.error) return auth.error
  const mediaId = request.nextUrl.searchParams.get('mediaId')
  if (!mediaId) return NextResponse.json({ error: 'mediaId is required.' }, { status: 400 })
  const preview = await readPreview(mediaId)
  if (!preview) return NextResponse.json({ error: 'No preview yet.' }, { status: 404, headers: { 'Cache-Control': 'no-store' } })
  // A file's first page never changes, so the phone can keep the preview.
  return NextResponse.json(preview, { headers: { 'Cache-Control': 'private, max-age=2592000, immutable' } })
}

export async function PUT(request: NextRequest) {
  const auth = await requireAgent(); if (auth.error) return auth.error
  const mediaId = request.nextUrl.searchParams.get('mediaId')
  const body = await request.json().catch(() => null)
  const valid = mediaId && body && typeof body.src === 'string' && body.src.startsWith('data:image/jpeg;base64,') && body.src.length < 600_000
    && Number.isInteger(body.pages) && body.pages > 0 && Number.isFinite(body.size) && body.size >= 0 && Number.isFinite(body.ratio) && body.ratio > 0 && body.ratio < 20
  if (!valid) return NextResponse.json({ error: 'Invalid preview.' }, { status: 400 })
  try {
    await storePreview(mediaId, { src: body.src, pages: body.pages, size: body.size, ratio: body.ratio })
    return NextResponse.json({ ok: true })
  } catch (error) {
    console.error('[media-preview] store failed', error)
    return NextResponse.json({ error: 'Could not save the preview.' }, { status: 500 })
  }
}
