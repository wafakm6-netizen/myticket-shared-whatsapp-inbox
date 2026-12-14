'use client'

import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Minus, Plus, Share, X } from 'lucide-react'
import { openPdf, releasePdf } from '@/lib/pdf'

// Full-screen document viewer for the iOS app, where links that open a new tab do nothing.
// PDFs are drawn with pdf.js, a page at a time as you scroll (pinch, double-tap or +/- to zoom); other files are shown
// in a frame.
export function DocumentViewer({ url, name, pdf, onClose }: { url: string; name: string; pdf?: boolean; onClose: () => void }) {
  const isPdf = pdf ?? /\.pdf$/i.test(name)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>(isPdf ? 'loading' : 'ready')
  const [pageCount, setPageCount] = useState(0)
  const [zoom, setZoom] = useState(1)
  const [file, setFile] = useState<File | null>(null)
  const pagesRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const zoomRef = useRef(1)
  zoomRef.current = zoom

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    document.documentElement.classList.add('document-viewer-open')
    return () => { window.removeEventListener('keydown', onKey); document.documentElement.classList.remove('document-viewer-open') }
  }, [onClose])

  // PDF pages: reuses the PDF the chat's card already opened (lib/pdf.ts) instead of downloading it again. Page 1 is
  // drawn first; the others only when scrolled near, at screen sharpness, and redrawn sharper after zooming in.
  const drawRef = useRef<((canvas: HTMLCanvasElement) => Promise<void>) | null>(null)
  useEffect(() => {
    let cancelled = false
    let observer: IntersectionObserver | null = null
    let opened = false
    const load = async () => {
      try {
        if (!isPdf) {
          const response = await fetch(url)
          if (!response.ok) throw new Error('unavailable')
          const data = await response.arrayBuffer()
          if (!cancelled) setFile(new File([data], name, { type: response.headers.get('content-type') || 'application/octet-stream' }))
          return
        }
        const opening = openPdf(url)
        opened = true
        const { doc } = await opening
        if (cancelled) return
        setPageCount(doc.numPages)
        void doc.getData().then((data) => { if (!cancelled) setFile(new File([data as BlobPart], name, { type: 'application/pdf' })) }).catch(() => {})
        const holder = pagesRef.current
        if (!holder) return
        holder.innerHTML = ''
        const dpr = Math.min(3, window.devicePixelRatio || 1)
        const firstBase = (await doc.getPage(1)).getViewport({ scale: 1 })
        // Draws a page as wide as it is shown (zoom included), into a spare canvas first so nothing flickers.
        const draw = async (canvas: HTMLCanvasElement) => {
          const number = Number(canvas.dataset.page)
          // The pages box already grows with the zoom (its width is set to zoom × 100%).
          const wanted = Math.min(3200, Math.round((holder.clientWidth || 360) * dpr))
          if (Number(canvas.dataset.drawn || 0) >= wanted * 0.9 || canvas.dataset.busy) return
          canvas.dataset.busy = '1'
          try {
            const page = await doc.getPage(number)
            const base = page.getViewport({ scale: 1 })
            const viewport = page.getViewport({ scale: wanted / base.width })
            const spare = document.createElement('canvas')
            spare.width = Math.round(viewport.width); spare.height = Math.round(viewport.height)
            await page.render({ canvas: spare, viewport }).promise
            if (cancelled) return
            canvas.width = spare.width; canvas.height = spare.height
            canvas.style.aspectRatio = `${base.width} / ${base.height}`
            canvas.getContext('2d')?.drawImage(spare, 0, 0)
            canvas.dataset.drawn = String(wanted)
          } finally { delete canvas.dataset.busy }
        }
        drawRef.current = draw
        observer = new IntersectionObserver((entries) => { for (const entry of entries) if (entry.isIntersecting) void draw(entry.target as HTMLCanvasElement) }, { root: scrollRef.current, rootMargin: '100% 0px' })
        for (let number = 1; number <= doc.numPages; number++) {
          const canvas = document.createElement('canvas')
          canvas.className = 'document-viewer-page'
          canvas.dataset.page = String(number)
          // Same shape as page 1 until drawn, so the scroll length is right from the start.
          canvas.style.aspectRatio = `${firstBase.width} / ${firstBase.height}`
          holder.appendChild(canvas)
          if (number > 1) observer.observe(canvas)
        }
        await draw(holder.firstElementChild as HTMLCanvasElement)
        if (!cancelled) setState('ready')
      } catch {
        if (!cancelled) setState('error')
      }
    }
    void load()
    return () => { cancelled = true; observer?.disconnect(); drawRef.current = null; if (opened) releasePdf(url) }
  }, [url, name, isPdf])

  // After zooming in, redraw the pages on screen sharper (waits until the zoom settles).
  useEffect(() => {
    if (!isPdf || zoom <= 1) return
    const timer = window.setTimeout(() => {
      const scroller = scrollRef.current, draw = drawRef.current
      if (!scroller || !draw) return
      const view = scroller.getBoundingClientRect()
      for (const canvas of scroller.querySelectorAll<HTMLCanvasElement>('canvas.document-viewer-page')) {
        const rect = canvas.getBoundingClientRect()
        if (rect.bottom > view.top - view.height && rect.top < view.bottom + view.height) void draw(canvas)
      }
    }, 250)
    return () => window.clearTimeout(timer)
  }, [zoom, isPdf])

  // Pinch to zoom (the app itself is not zoomable) and double-tap to toggle 1x / 2x, keeping the touched point in place.
  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller || !isPdf) return
    let pinch: { dist: number; zoom: number; midX: number; midY: number; left: number; top: number } | null = null
    let lastTap = 0
    const dist = (touches: TouchList) => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY)
    const applyZoom = (next: number, clientX: number, clientY: number, from: { zoom: number; left: number; top: number }) => {
      const value = Math.min(4, Math.max(1, next))
      const rect = scroller.getBoundingClientRect()
      const x = clientX - rect.left, y = clientY - rect.top
      const ratio = value / from.zoom
      setZoom(value)
      requestAnimationFrame(() => { scroller.scrollLeft = (from.left + x) * ratio - x; scroller.scrollTop = (from.top + y) * ratio - y })
    }
    const onStart = (event: TouchEvent) => {
      if (event.touches.length === 2) {
        pinch = { dist: dist(event.touches), zoom: zoomRef.current, midX: (event.touches[0].clientX + event.touches[1].clientX) / 2, midY: (event.touches[0].clientY + event.touches[1].clientY) / 2, left: scroller.scrollLeft, top: scroller.scrollTop }
      } else if (event.touches.length === 1) {
        const now = Date.now()
        if (now - lastTap < 280) {
          event.preventDefault()
          const touch = event.touches[0]
          applyZoom(zoomRef.current > 1 ? 1 : 2, touch.clientX, touch.clientY, { zoom: zoomRef.current, left: scroller.scrollLeft, top: scroller.scrollTop })
          lastTap = 0
        } else lastTap = now
      }
    }
    const onMove = (event: TouchEvent) => {
      if (!pinch || event.touches.length !== 2) return
      event.preventDefault()
      applyZoom(pinch.zoom * dist(event.touches) / pinch.dist, pinch.midX, pinch.midY, pinch)
    }
    const onEnd = (event: TouchEvent) => { if (event.touches.length < 2) pinch = null }
    scroller.addEventListener('touchstart', onStart, { passive: false })
    scroller.addEventListener('touchmove', onMove, { passive: false })
    scroller.addEventListener('touchend', onEnd)
    scroller.addEventListener('touchcancel', onEnd)
    return () => {
      scroller.removeEventListener('touchstart', onStart)
      scroller.removeEventListener('touchmove', onMove)
      scroller.removeEventListener('touchend', onEnd)
      scroller.removeEventListener('touchcancel', onEnd)
    }
  }, [isPdf])

  const canShare = Boolean(file && typeof navigator !== 'undefined' && navigator.canShare?.({ files: [file] }))
  const share = async () => { if (file) { try { await navigator.share({ files: [file], title: name }) } catch {} } }
  const step = (delta: number) => {
    const scroller = scrollRef.current
    if (!scroller) return setZoom((value) => Math.min(4, Math.max(1, value + delta)))
    const rect = scroller.getBoundingClientRect()
    const next = Math.min(4, Math.max(1, zoom + delta)), ratio = next / zoom
    const x = rect.width / 2, y = rect.height / 2, left = scroller.scrollLeft, top = scroller.scrollTop
    setZoom(next)
    requestAnimationFrame(() => { scroller.scrollLeft = (left + x) * ratio - x; scroller.scrollTop = (top + y) * ratio - y })
  }

  return createPortal(
    <div className="document-viewer" role="dialog" aria-modal="true" aria-label={name}>
      <header className="document-viewer-bar">
        <button type="button" className="document-viewer-btn" onClick={onClose} aria-label="Close"><X size={22} /></button>
        <div className="document-viewer-title"><strong dir="auto">{name}</strong>{pageCount > 0 && <span>{pageCount} {pageCount === 1 ? 'page' : 'pages'}</span>}</div>
        {canShare && <button type="button" className="document-viewer-btn" onClick={() => void share()} aria-label="Share or save"><Share size={20} /></button>}
      </header>
      <div className="document-viewer-scroll" ref={scrollRef}>
        {isPdf
          ? <div className="document-viewer-pages" ref={pagesRef} style={{ width: `${zoom * 100}%` }} />
          : <iframe className="document-viewer-frame" src={url} title={name} />}
        {state === 'loading' && <p className="document-viewer-status">Opening…</p>}
        {state === 'error' && <p className="document-viewer-status">This document could not be opened.</p>}
      </div>
      {isPdf && state === 'ready' && <div className="document-viewer-zoom">
        <button type="button" onClick={() => step(-0.5)} disabled={zoom <= 1} aria-label="Zoom out"><Minus size={18} /></button>
        <span>{Math.round(zoom * 100)}%</span>
        <button type="button" onClick={() => step(0.5)} disabled={zoom >= 4} aria-label="Zoom in"><Plus size={18} /></button>
      </div>}
    </div>,
    document.body,
  )
}
