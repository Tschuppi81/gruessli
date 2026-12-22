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
import { I18N } from './i18n.js'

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

// Static ES-module assets, served from memory — they never change at runtime.
// The browser imports both of these from the inline app module.
const LAYOUT_JS = readFileSync(join(__dirname, 'layout.js'))
const I18N_JS = readFileSync(join(__dirname, 'i18n.js'))

// The single index.html is a template: __APP_VERSION__ is filled once, then it
// is server-rendered into one fully-localized page per language (renderPage).
const INDEX_TEMPLATE = readFileSync(join(__dirname, 'index.html'), 'utf8')
  .replaceAll('__APP_VERSION__', VERSION)

// Standalone /friends page: a small German-only link-exchange page for
// webmasters (not surfaced to visitors). Its outbound links are reciprocal —
// the linked sites link back to us — so they are plain followed links, not
// nofollow.
const FRIENDS_HTML = readFileSync(join(__dirname, 'friends.html'), 'utf8')
  .replaceAll('__ORIGIN__', ORIGIN)

// Escape text / attribute values spliced into the HTML from the string table.
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escAttr = (s) => esc(s).replace(/"/g, '&quot;')

// Replace an attribute if the tag already has it, otherwise add it before '>'.
// The replacements use function form so a literal '$' in `value` (a price like
// "$5", say) is inserted verbatim rather than read as a String.replace special.
function setAttr(tag, name, value) {
  const re = new RegExp(`\\s${name}="[^"]*"`)
  const attr = ` ${name}="${value}"`
  return re.test(tag) ? tag.replace(re, () => attr) : tag.replace(/>$/, () => attr + '>')
}

// Localized JSON-LD (WebApplication + FAQPage), built from the same strings the
// page renders so the structured data can never contradict the visible content.
function jsonLd(lang) {
  const tr = (key) => { const v = I18N[lang][key]; return v == null ? I18N.de[key] : v }
  const graph = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebApplication',
        name: 'Grüessli',
        url: `${ORIGIN}/${lang}`,
        applicationCategory: 'DesignApplication',
        operatingSystem: 'Web browser',
        inLanguage: lang,
        description: tr('metaDescription'),
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'CHF' },
      },
      {
        '@type': 'FAQPage',
        mainEntity: [1, 2, 3, 4].map((i) => ({
          '@type': 'Question',
          name: tr('faqQ' + i),
          acceptedAnswer: { '@type': 'Answer', text: tr('faqA' + i) },
        })),
      },
    ],
  }
  return JSON.stringify(graph, null, 2)
}

// Render the template into one fully-localized, crawlable page. Every data-i18n*
// element is filled from the table (so the served HTML — not just the rendered
// DOM — is in the right language), and the head carries the per-language title,
// description, self-canonical and reciprocal hreflang cluster (x-default → de).
function renderPage(lang) {
  const tr = (key) => { const v = I18N[lang][key]; return v == null ? I18N.de[key] : v }
  let html = INDEX_TEMPLATE

  // All replacements below use function form so a literal '$' anywhere in the
  // localized strings (title, description, JSON-LD) is emitted verbatim rather
  // than interpreted as a String.replace special ($&, $1, …).
  html = html.replace('<html lang="de">', () => `<html lang="${lang}">`)
  html = html.replace(/<title>[\s\S]*?<\/title>/, () => `<title>${esc(tr('pageTitle'))}</title>`)
  html = html.replace(/<meta name="description" content="[\s\S]*?">/,
    () => `<meta name="description" content="${escAttr(tr('metaDescription'))}">`)

  const headLinks = [
    `<link rel="canonical" href="${ORIGIN}/${lang}">`,
    `<link rel="alternate" hreflang="de" href="${ORIGIN}/de">`,
    `<link rel="alternate" hreflang="en" href="${ORIGIN}/en">`,
    `<link rel="alternate" hreflang="x-default" href="${ORIGIN}/de">`,
  ].join('\n')
  html = html.replace(/<link rel="canonical"[^>]*>/, () => headLinks)

  html = html.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/,
    () => `<script type="application/ld+json">\n${jsonLd(lang)}\n</script>`)

  // Body text: data-i18n sits on leaf elements (inner text has no child tags).
  html = html.replace(/<(\w+)([^>]*\sdata-i18n="(\w+)"[^>]*)>([^<]*)<\/\1>/g,
    (m, tag, attrs, key) => `<${tag}${attrs}>${esc(tr(key))}</${tag}>`)

  // Localized attributes.
  html = html.replace(/<\w+[^>]*\sdata-i18n-ph="(\w+)"[^>]*>/g,
    (tag, key) => setAttr(tag, 'placeholder', escAttr(tr(key))))
  html = html.replace(/<\w+[^>]*\sdata-i18n-aria="(\w+)"[^>]*>/g,
    (tag, key) => setAttr(tag, 'aria-label', escAttr(tr(key))))

  return html
}

// Pre-rendered pages, built once at startup.
const PAGES = { de: renderPage('de'), en: renderPage('en') }

// Pick the best supported language from an Accept-Language header (honouring
// q-values); defaults to German when neither language is requested.
function pickLang(header) {
  const prefs = String(header || '')
    .split(',')
    .map((part) => {
      const [tag, ...params] = part.trim().split(';')
      let q = 1
      for (const p of params) {
        const m = p.trim().match(/^q=([0-9.]+)$/)
        if (m) q = parseFloat(m[1])
      }
      return { tag: tag.toLowerCase(), q }
    })
    .filter((p) => p.tag && p.q > 0) // q=0 means "explicitly not acceptable"
    .sort((a, b) => b.q - a.q)
  for (const p of prefs) {
    if (p.tag === 'en' || p.tag.startsWith('en-')) return 'en'
    if (p.tag === 'de' || p.tag.startsWith('de-')) return 'de'
  }
  return 'de'
}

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

// Sitemap: one entry per language page, each declaring the full set of
// hreflang alternates (including x-default) so Google reads them as one cluster.
const SITEMAP_XML = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${['de', 'en'].map((lang) => `  <url>
    <loc>${ORIGIN}/${lang}</loc>
    <xhtml:link rel="alternate" hreflang="de" href="${ORIGIN}/de"/>
    <xhtml:link rel="alternate" hreflang="en" href="${ORIGIN}/en"/>
    <xhtml:link rel="alternate" hreflang="x-default" href="${ORIGIN}/de"/>
    <changefreq>monthly</changefreq>
    <priority>1.0</priority>
  </url>`).join('\n')}
  <url>
    <loc>${ORIGIN}/friends</loc>
    <changefreq>monthly</changefreq>
    <priority>0.3</priority>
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

  if (url === '/i18n.js') {
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
    return res.end(I18N_JS)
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

  // Language pages: the real, crawlable, self-canonical URLs. Each is fully
  // rendered in its language with reciprocal hreflang, so /de and /en rank
  // independently. Every other path is a real 404 (below) so crawlers don't
  // index an unbounded space of soft-200 duplicates.
  if (url === '/de' || url === '/en') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    return res.end(PAGES[url.slice(1)])
  }

  // Reciprocal-links page. Nothing in the app links to it (it is not surfaced to
  // visitors), but it IS listed in the sitemap so crawlers reach it and follow
  // its outbound links to the partner sites — passing link value to them without
  // the app itself carrying those links. It deliberately links only outward, not
  // back into the app.
  if (url === '/friends') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    return res.end(FRIENDS_HTML)
  }

  // The bare home and legacy /index.html negotiate the visitor's language and
  // redirect to it. 302 (not 301): the best target depends on the request, so it
  // must not be cached as permanent; Vary flags that the choice turns on the
  // Accept-Language header.
  if (url === '/' || url === '/index.html') {
    res.writeHead(302, { location: '/' + pickLang(req.headers['accept-language']), vary: 'Accept-Language' })
    return res.end()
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

export { server, rateLimited, clientIp, hits, RATE_MAX, RATE_WINDOW_MS, COUNT_FILE, renderPage, pickLang, PAGES }
