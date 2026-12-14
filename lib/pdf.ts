'use client'

import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'

// Shared PDF loading for the chat's document cards and the full-screen viewer:
// - pdf.js is loaded once, and starts loading while the file downloads (not after).
// - An opened PDF is kept for a while, so the viewer reuses what the card already read instead of
//   downloading and reading the file again.
// - First-page previews are kept as images, so going back to a chat shows them at once, and are saved on the server
//   (once drawn by anyone), so later views load a small image instead of the whole PDF.
// pdf.js's standard build needs browser features most iPhones don't have yet (it failed there, leaving no preview);
// the "legacy" build includes them.

let pdfjsPromise: Promise<typeof import('pdfjs-dist/legacy/build/pdf.mjs')> | null = null
export function loadPdfjs() {
  pdfjsPromise ??= import('pdfjs-dist/legacy/build/pdf.mjs').then((pdfjs) => { pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.legacy.min.mjs'; return pdfjs })
  pdfjsPromise.catch(() => { pdfjsPromise = null })
  return pdfjsPromise
}

type Opened = { doc: PDFDocumentProxy; size: number }
type Entry = { loading: Promise<Opened>; users: number }
const KEEP_OPEN = 4
const opened = new Map<string, Entry>()

// Each openPdf() must be paired with releasePdf() once the caller is done drawing. A PDF still in use is never closed;
// beyond the last few, released ones are closed (each holds the file in memory).
export function openPdf(url: string): Promise<Opened> {
  let entry = opened.get(url)
  if (entry) opened.delete(url) // re-added below as the most recently used
  else {
    const loading = (async () => {
      const [response, pdfjs] = await Promise.all([fetch(url), loadPdfjs()])
      if (!response.ok) throw new Error('unavailable')
      const data = await response.arrayBuffer()
      // Read the size first: pdf.js takes over the downloaded data (it's empty afterwards).
      const size = data.byteLength
      const doc = await pdfjs.getDocument({ data: new Uint8Array(data) }).promise
      return { doc, size }
    })()
    entry = { loading, users: 0 }
    loading.catch(() => { if (opened.get(url) === entry) opened.delete(url) })
  }
  entry.users++
  opened.set(url, entry)
  trim()
  return entry.loading
}
export function releasePdf(url: string) {
  const entry = opened.get(url)
  if (entry) entry.users = Math.max(0, entry.users - 1)
  trim()
}
function trim() {
  for (const [url, entry] of opened) {
    if (opened.size <= KEEP_OPEN) return
    if (entry.users > 0) continue
    opened.delete(url)
    void entry.loading.then(({ doc }) => doc.loadingTask.destroy()).catch(() => {})
  }
}

export type PdfThumb = { src: string; pages: number; size: number; ratio: number }
const thumbs = new Map<string, PdfThumb>()
const KEEP_THUMBS = 80
export const cachedThumb = (url: string) => thumbs.get(url)

// WhatsApp files are served as /api/media?mediaId=…; those previews can be saved on the server.
const mediaIdOf = (url: string) => { try { return new URL(url, location.href).pathname === '/api/media' ? new URL(url, location.href).searchParams.get('mediaId') : null } catch { return null } }

async function savedThumb(mediaId: string): Promise<PdfThumb | null> {
  try {
    const response = await fetch(`/api/media/preview?mediaId=${encodeURIComponent(mediaId)}`)
    if (!response.ok) return null
    const thumb = await response.json() as PdfThumb
    return typeof thumb?.src === 'string' && thumb.pages > 0 ? thumb : null
  } catch { return null }
}

const drawing = new Map<string, Promise<PdfThumb>>()
// The first page, `width` CSS pixels wide, as an image kept for the session.
export function pdfThumb(url: string, width: number): Promise<PdfThumb> {
  const known = thumbs.get(url)
  if (known) return Promise.resolve(known)
  let pending = drawing.get(url)
  if (!pending) {
    pending = (async () => {
      const mediaId = mediaIdOf(url)
      const thumb = (mediaId && await savedThumb(mediaId)) || await drawThumb(url, width, mediaId)
      thumbs.set(url, thumb)
      if (thumbs.size > KEEP_THUMBS) thumbs.delete(thumbs.keys().next().value as string)
      return thumb
    })()
    drawing.set(url, pending)
    void pending.finally(() => drawing.delete(url)).catch(() => {})
  }
  return pending
}

async function drawThumb(url: string, width: number, mediaId: string | null): Promise<PdfThumb> {
  const { doc, size } = await openPdf(url)
  const canvas = document.createElement('canvas')
  let base: { width: number; height: number }
  try {
    const page = await doc.getPage(1)
    base = page.getViewport({ scale: 1 })
    // Drawn for a sharp phone screen (2x) and at least a usual card width, since the saved copy is shared.
    const viewport = page.getViewport({ scale: Math.max(260, width || 280) * 2 / base.width })
    canvas.width = Math.round(viewport.width)
    canvas.height = Math.round(Math.min(viewport.height, viewport.width * 1.6))
    const context = canvas.getContext('2d')
    if (context) { context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height) }
    await page.render({ canvas, viewport }).promise
  } finally { releasePdf(url) }
  const thumb: PdfThumb = { src: canvas.toDataURL('image/jpeg', 0.78), pages: doc.numPages, size, ratio: base.height / base.width }
  if (mediaId) void fetch(`/api/media/preview?mediaId=${encodeURIComponent(mediaId)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(thumb) }).catch(() => {})
  return thumb
}
