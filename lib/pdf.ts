'use client'

import type { PDFDocumentProxy } from 'pdfjs-dist'

// Shared PDF loading for the chat's document cards and the full-screen viewer:
// - pdf.js is loaded once, and starts loading while the file downloads (not after).
// - An opened PDF is kept for a while, so the viewer reuses what the card already read instead of
//   downloading and reading the file again.
// - First-page previews are kept as images, so going back to a chat shows them at once.

let pdfjsPromise: Promise<typeof import('pdfjs-dist')> | null = null
export function loadPdfjs() {
  pdfjsPromise ??= import('pdfjs-dist').then((pdfjs) => { pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs'; return pdfjs })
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

// The first page drawn `width` CSS pixels wide, as an image kept for the session.
export async function pdfThumb(url: string, width: number): Promise<PdfThumb> {
  const known = thumbs.get(url)
  if (known) return known
  const { doc, size } = await openPdf(url)
  const canvas = document.createElement('canvas')
  let base: { width: number; height: number }
  try {
    const page = await doc.getPage(1)
    base = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({ scale: (width || 280) * Math.min(2, window.devicePixelRatio || 1) / base.width })
    canvas.width = Math.round(viewport.width)
    canvas.height = Math.round(viewport.height)
    await page.render({ canvas, viewport }).promise
  } finally { releasePdf(url) }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85))
  const thumb = { src: blob ? URL.createObjectURL(blob) : canvas.toDataURL('image/jpeg', 0.85), pages: doc.numPages, size, ratio: base.height / base.width }
  thumbs.set(url, thumb)
  if (thumbs.size > KEEP_THUMBS) { const [oldUrl, old] = thumbs.entries().next().value as [string, PdfThumb]; thumbs.delete(oldUrl); if (old.src.startsWith('blob:')) URL.revokeObjectURL(old.src) }
  return thumb
}
