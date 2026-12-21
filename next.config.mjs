/** @type {import('next').NextConfig} */
const nextConfig = {
  // /app — the auto reply's "Get the app" button: phones go straight to their store from Vercel's edge, before any
  // page or function runs (so the customer doesn't wait on this site). Anything else falls through to app/app/route.ts.
  async redirects() {
    return [
      { source: '/app', has: [{ type: 'header', key: 'user-agent', value: '.*(iPhone|iPad|iPod).*' }], destination: 'https://apps.apple.com/app/id6828928386', permanent: false },
      { source: '/app', has: [{ type: 'header', key: 'user-agent', value: '.*Android.*' }], destination: 'https://play.google.com/store/apps/details?id=om.myticket.app', permanent: false },
    ]
  },
  async headers() {
    return [{ source: '/(.*)', headers: [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'Strict-Transport-Security', value: 'max-age=63072000' },
      { key: 'Permissions-Policy', value: 'camera=(), microphone=(self), geolocation=()' },
    ] }]
  },
  typescript: {
    ignoreBuildErrors: true,
  },
  images: {
    unoptimized: true,
  },
}

export default nextConfig
