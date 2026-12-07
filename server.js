// Minimal zero-dependency server for Grüessli.
//
// Serves the static index.html and a tiny counter API that tracks how many
// postcards have been created (one increment per successful "Save as PNG").
// The count lives in a JSON file on a mounted volume so it survives restarts.

import { createServer } from 'node:http'
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PORT || 80)
const DATA_DIR = process.env.DATA_DIR || '/data'
const COUNT_FILE = join(DATA_DIR, 'count.json')

// Canonical origin, used in robots.txt and sitemap.xml. The site is served on
// the bare apex (www → apex is a 301 at the edge), matching <link rel=canonical>.
const ORIGIN = process.env.ORIGIN || 'https://gruessli.ch'

// Per-IP rate limit for the increment endpoint: at most RATE_MAX increments
// per RATE_WINDOW_MS, using a fixed window. This caps how far any single
// client can distort the counter; it is not real authentication (the endpoint
// is public by design), just a brake on bots and runaway loops.
const RATE_MAX = Number(process.env.RATE_MAX || 10)
const RATE_WINDOW_MS = Number(process.env.RATE_WINDOW_MS || 60_000)
const hits = new Map() // ip -> { count, resetAt }

// Log helpers: every line is prefixed with an ISO 8601 / UTC timestamp
// (toISOString() is always UTC, with the trailing `Z`) so logs sort and
// correlate regardless of the host's local timezone.
const log = (...args) => console.log(new Date().toISOString(), ...args)
const logError = (...args) => console.error(new Date().toISOString(), ...args)

// Trust the proxy-supplied visitor IP (Caddy/cloudflared set Cf-Connecting-Ip;
// X-Forwarded-For is the fallback), then the raw socket for local runs.
function clientIp(req) {
  const cf = req.headers['cf-connecting-ip']
  if (cf) return String(cf)
  const xff = req.headers['x-forwarded-for']
  if (xff) return String(xff).split(',')[0].trim()
  return req.socket.remoteAddress || 'unknown'
}

// Returns null if allowed, or the seconds to wait if the limit is exceeded.
// `now` is injectable so the fixed-window behaviour can be tested deterministically.
function rateLimited(ip, now = Date.now()) {
  const e = hits.get(ip)
  if (!e || now >= e.resetAt) {
    hits.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS })
    return null
  }
  if (e.count >= RATE_MAX) return Math.ceil((e.resetAt - now) / 1000)
  e.count += 1
  return null
}

// Drop expired entries periodically so the map can't grow without bound.
setInterval(() => {
  const now = Date.now()
  for (const [ip, e] of hits) if (now >= e.resetAt) hits.delete(ip)
}, RATE_WINDOW_MS).unref()

// App version, read from package.json so it stays single-source.
const VERSION = JSON.parse(readFileSync(join(__dirname, 'package.json'), 'utf8')).version

// Serve the static assets from memory — they never change at runtime.
// The index's __APP_VERSION__ placeholder is filled in once at startup.
const INDEX_HTML = readFileSync(join(__dirname, 'index.html'), 'utf8')
  .replaceAll('__APP_VERSION__', VERSION)
const LAYOUT_JS = readFileSync(join(__dirname, 'layout.js'))

// robots.txt: allow the whole site and point crawlers at the sitemap. Served as
// text/plain so Google can parse it (previously every path returned the app
// HTML, which is not a valid robots).
//
// We deliberately do NOT Disallow /api/ here. A Disallow only stops crawling, it
// does not remove an already-indexed URL from the index — and because the URL is
// then uncrawlable, Google can never see that it should be dropped. /api/count
// had been indexed, so instead we let it be crawled and serve it an
// `X-Robots-Tag: noindex` header (below), which tells Google to drop it.
const ROBOTS_TXT = `User-agent: *
Allow: /

Sitemap: ${ORIGIN}/sitemap.xml
`

// Minimal sitemap: a single-page site, so just the canonical home URL.
const SITEMAP_XML = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>${ORIGIN}/</loc>
    <changefreq>monthly</changefreq>
    <priority>1.0</priority>
  </url>
</urlset>
`

// In-memory counter, loaded once at startup and persisted on every increment.
let count = 0
let writing = Promise.resolve() // serializes file writes

async function loadCount() {
  try {
    const raw = await readFile(COUNT_FILE, 'utf8')
    const n = JSON.parse(raw).count
    if (Number.isFinite(n) && n >= 0) count = Math.floor(n)
  } catch {
    // No file yet (first run) or unreadable — start from 0.
  }
}

// Atomic write: write a temp file then rename over the target, so a crash
// mid-write can never leave a truncated count.json behind.
function persist() {
  writing = writing.then(async () => {
    await mkdir(DATA_DIR, { recursive: true })
    const tmp = COUNT_FILE + '.tmp'
    await writeFile(tmp, JSON.stringify({ count }))
    await rename(tmp, COUNT_FILE)
  }).catch((err) => logError('persist failed:', err))
  return writing
}

function sendJson(res, status, body) {
  const data = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(data)
}

const server = createServer(async (req, res) => {
  const url = (req.url || '/').split('?')[0]

  if (url === '/api/count') {
    // The counter API is not a page. Keep it out of search results: it is
    // crawlable (so Google can read this header) but must never be indexed.
    res.setHeader('x-robots-tag', 'noindex')
    if (req.method === 'GET') return sendJson(res, 200, { count })
    if (req.method === 'POST') {
      const retry = rateLimited(clientIp(req))
      if (retry !== null) {
        res.setHeader('retry-after', String(retry))
        return sendJson(res, 429, { error: 'rate_limited', count })
      }
      count += 1
      await persist()
      return sendJson(res, 200, { count })
    }
    res.writeHead(405, { allow: 'GET, POST' })
    return res.end()
  }

  if (url === '/layout.js') {
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
    return res.end(LAYOUT_JS)
  }

  if (url === '/robots.txt') {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
    return res.end(ROBOTS_TXT)
  }

  if (url === '/sitemap.xml') {
    res.writeHead(200, { 'content-type': 'application/xml; charset=utf-8' })
    return res.end(SITEMAP_XML)
  }

  if (url === '/healthz') {
    res.writeHead(200, { 'content-type': 'text/plain' })
    return res.end('ok')
  }

  // The app is a single page. Serve it on the canonical home URL only; every
  // other path is a real 404 so crawlers don't index an infinite space of
  // soft-200 duplicates (each unknown URL used to return the full app).
  if (url === '/' || url === '/index.html') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    return res.end(INDEX_HTML)
  }

  res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' })
  res.end('<!doctype html><meta charset="utf-8"><title>404 · Grüessli</title>' +
    '<p>Diese Seite gibt es nicht. <a href="/">Zurück zu Grüessli</a></p>')
})

// Only bind a port when run directly (`node server.js`); importing the module
// in tests just pulls in the helpers below without starting a listener.
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  await loadCount()
  server.listen(PORT, () => log(`Grüessli listening on :${PORT}`))
}

export { server, rateLimited, clientIp, hits, RATE_MAX, RATE_WINDOW_MS, COUNT_FILE }
