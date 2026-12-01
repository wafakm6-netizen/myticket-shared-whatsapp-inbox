import { NextRequest, NextResponse } from 'next/server'
import { requireAgent } from '@/lib/auth'
import {
  TEMPLATE_DOCUMENT_TYPES, TEMPLATE_IMAGE_TYPES, TEMPLATE_MEDIA_MAX_BYTES,
  listAllTemplateMedia, listTemplateMedia, readTemplateMediaFile, removeTemplateMedia, saveTemplateMedia,
  setTemplateMediaDefault, templateMediaForSending, validMediaId, validTemplateName,
} from '@/lib/template-media'

// Team images for templates that start with an image or document.
// GET ?template=<name>            the saved files for one template
// GET (no template)               every template that has saved files (Workspace settings)
// GET ?template=<name>&file=<id>  the file itself (thumbnails, preview)
// POST (form: template, file, label)   any agent saves a file for everyone
// POST (JSON: template, id, use: true) the WhatsApp media id to send it with
// PATCH (JSON: template, id, makeDefault: true)  admins only
// DELETE (JSON: template, id)                    admins only
export async function GET(request: NextRequest) {
  const auth = await requireAgent()
  if (auth.error) return auth.error
  const params = new URL(request.url).searchParams
  const template = params.get('template')
  const file = params.get('file')
  try {
    if (template !== null && !validTemplateName(template)) return NextResponse.json({ error: 'Unknown template.' }, { status: 400 })
    if (template && file) {
      if (!validMediaId(file)) return NextResponse.json({ error: 'Unknown file.' }, { status: 400 })
      const stored = await readTemplateMediaFile(template, file)
      if (!stored) return NextResponse.json({ error: 'File not found.' }, { status: 404 })
      return new NextResponse(stored.bytes, { headers: { 'Content-Type': stored.item.mime, 'Cache-Control': 'private, max-age=86400', 'Content-Length': String(stored.bytes.length) } })
    }
    if (template) return NextResponse.json(await listTemplateMedia(template))
    return NextResponse.json({ templates: await listAllTemplateMedia() })
  } catch (error) {
    console.error('[template-media] read failed', error)
    return NextResponse.json({ error: 'Template images are unavailable.' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireAgent()
  if (auth.error) return auth.error
  try {
    if ((request.headers.get('content-type') || '').includes('application/json')) {
      const body = await request.json().catch(() => ({}))
      if (!validTemplateName(body.template) || !validMediaId(body.id) || body.use !== true) return NextResponse.json({ error: 'Unknown file.' }, { status: 400 })
      const media = await templateMediaForSending(body.template, body.id)
      if (!media) return NextResponse.json({ error: 'This image was removed.' }, { status: 404 })
      return NextResponse.json(media)
    }
    const form = await request.formData()
    const template = form.get('template')
    const file = form.get('file')
    const label = form.get('label')
    if (!validTemplateName(template)) return NextResponse.json({ error: 'Unknown template.' }, { status: 400 })
    if (!(file instanceof File)) return NextResponse.json({ error: 'Choose a file.' }, { status: 400 })
    const mime = file.type.split(';')[0]
    const kind = TEMPLATE_IMAGE_TYPES.includes(mime) ? 'image' : TEMPLATE_DOCUMENT_TYPES.includes(mime) ? 'document' : null
    if (!kind) return NextResponse.json({ error: 'Use a JPG or PNG image, or a PDF.' }, { status: 400 })
    if (file.size > TEMPLATE_MEDIA_MAX_BYTES[kind]) return NextResponse.json({ error: kind === 'image' ? 'Images can be up to 5 MB.' : 'PDFs can be up to 15 MB.' }, { status: 400 })
    const item = await saveTemplateMedia(template, file, typeof label === 'string' ? label : '', auth.agent?.display_name || auth.agent?.email || 'Agent')
    return NextResponse.json({ item })
  } catch (error) {
    console.error('[template-media] save failed', error)
    return NextResponse.json({ error: error instanceof Error ? error.message : 'The file could not be saved.' }, { status: 500 })
  }
}

async function adminTarget(request: NextRequest) {
  const auth = await requireAgent()
  if (auth.error) return { error: auth.error }
  if (auth.agent?.role !== 'admin') return { error: NextResponse.json({ error: 'Only admins can change or remove team images.' }, { status: 403 }) }
  const body = await request.json().catch(() => ({}))
  if (!validTemplateName(body.template) || !validMediaId(body.id)) return { error: NextResponse.json({ error: 'Unknown file.' }, { status: 400 }) }
  return { template: body.template as string, id: body.id as string, body }
}

export async function PATCH(request: NextRequest) {
  const target = await adminTarget(request)
  if ('error' in target) return target.error
  if (target.body.makeDefault !== true) return NextResponse.json({ error: 'No change requested.' }, { status: 400 })
  try {
    if (!(await setTemplateMediaDefault(target.template, target.id))) return NextResponse.json({ error: 'File not found.' }, { status: 404 })
    return NextResponse.json(await listTemplateMedia(target.template))
  } catch (error) {
    console.error('[template-media] default failed', error)
    return NextResponse.json({ error: 'The default could not be changed.' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  const target = await adminTarget(request)
  if ('error' in target) return target.error
  try {
    await removeTemplateMedia(target.template, target.id)
    return NextResponse.json(await listTemplateMedia(target.template))
  } catch (error) {
    console.error('[template-media] remove failed', error)
    return NextResponse.json({ error: 'The file could not be removed.' }, { status: 500 })
  }
}
