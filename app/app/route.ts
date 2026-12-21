import { NextRequest, NextResponse } from 'next/server'
import { ANDROID_URL, IOS_URL } from '@/lib/auto-reply/app-promo'

// whatsapp.myticketom.com/app — the short link behind the auto reply's "Get the app" button. iPhone/iPad go to the
// App Store, Android to Google Play; anything else (a computer) gets a small page with both.
export function GET(request: NextRequest) {
  const agent = request.headers.get('user-agent') || ''
  if (/iPhone|iPad|iPod/i.test(agent) || (/Macintosh/i.test(agent) && /Mobile/i.test(agent))) return NextResponse.redirect(IOS_URL, 302)
  if (/Android/i.test(agent)) return NextResponse.redirect(ANDROID_URL, 302)
  const page = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>myticket.om app</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#fff7f3;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;color:#16243a}
main{text-align:center;padding:32px 20px;max-width:360px}h1{font-size:22px;margin:0 0 6px}p{margin:0 0 22px;color:#52657e}
a{display:flex;align-items:center;justify-content:center;gap:10px;margin:10px 0;padding:14px 18px;border-radius:14px;background:#16243a;color:#fff;text-decoration:none;font-weight:700}
a.android{background:#ff5a1f}</style></head>
<body><main><h1>✨ تطبيق myticket.om</h1><p>احجز بلمسة وحدة، وتذاكرك دايماً معك<br><span dir="ltr">Book in one tap, your tickets always with you</span></p>
<a href="${IOS_URL}">App Store · iPhone</a><a class="android" href="${ANDROID_URL}">Google Play · Android</a></main></body></html>`
  return new NextResponse(page, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=3600' } })
}
