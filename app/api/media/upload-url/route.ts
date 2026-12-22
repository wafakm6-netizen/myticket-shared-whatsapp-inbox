import { NextRequest, NextResponse } from 'next/server'
import { requireAgent } from '@/lib/auth'
import { createServerSupabaseClient } from '@/lib/supabase/server'
import { ATTACHMENT_TYPES, UPLOAD_BUCKET, attachmentType, maxBytesFor } from '@/lib/media-upload'

// A one-time upload link for an attachment too big to pass through the server (Vercel's 4.5 MB request limit).
// The browser puts the file in storage with it, then POST /api/media { storagePath } sends it on to WhatsApp.
export async function POST(request: NextRequest) {
  const auth = await requireAgent(); if (auth.error) return auth.error
  const body = await request.json().catch(() => null)
  const name = typeof body?.name === 'string' ? body.name.slice(0, 180) : ''
  const size = Number(body?.size) || 0
  const mime = attachmentType(name, typeof body?.type === 'string' ? body.type : '')
  if (!name || !ATTACHMENT_TYPES.has(mime)) return NextResponse.json({ error: 'Only images and documents (PDF, Word, Excel, PowerPoint, text) are supported.' }, { status: 415 })
  const max = maxBytesFor(mime)
  if (size <= 0 || size > max) return NextResponse.json({ error: `This file is too big: WhatsApp allows up to ${Math.round(max / 1024 / 1024)} MB for ${mime.startsWith('image/') ? 'images' : 'documents'}.` }, { status: 413 })
  try {
    const storage = createServerSupabaseClient().storage
    const { data: bucket } = await storage.getBucket(UPLOAD_BUCKET)
    if (!bucket) await storage.createBucket(UPLOAD_BUCKET, { public: false }).catch(() => {})
    const safe = name.replace(/[^\w.\- ]+/g, '_').slice(-120) || 'file'
    const path = `outgoing/${crypto.randomUUID()}/${safe}`
    const { data, error } = await storage.from(UPLOAD_BUCKET).createSignedUploadUrl(path)
    if (error || !data?.signedUrl) throw error ?? new Error('No upload link.')
    return NextResponse.json({ path, uploadUrl: data.signedUrl, type: mime })
  } catch (error) {
    console.error('[media] upload link failed', error)
    return NextResponse.json({ error: 'Could not prepare the upload. Please try again.' }, { status: 500 })
  }
}
