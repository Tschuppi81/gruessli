// SEO-critical routing: crawlers need a real robots.txt and sitemap.xml (not the
// app HTML), and unknown paths must be a real 404 rather than a soft-200 copy of
// the app, which would let Google index an unbounded space of duplicate URLs.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'gruessli-seo-'))
process.env.ORIGIN = 'https://gruessli.ch'

import test from 'node:test'
import assert from 'node:assert/strict'

const { server, pickLang, renderPage } = await import('../server.js')
const { I18N } = await import('../i18n.js')

const base = await new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`))
})

test.after(() => {
  server.close()
  rmSync(process.env.DATA_DIR, { recursive: true, force: true })
})

test('robots.txt is plain text and references the sitemap', async () => {
  const res = await fetch(base + '/robots.txt')
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type'), /text\/plain/)
  const body = await res.text()
  assert.match(body, /User-agent: \*/)
  assert.match(body, /Sitemap: https:\/\/gruessli\.ch\/sitemap\.xml/)
})

test('sitemap.xml is XML and lists both language URLs with hreflang alternates', async () => {
  const res = await fetch(base + '/sitemap.xml')
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type'), /xml/)
  const body = await res.text()
  assert.match(body, /<loc>https:\/\/gruessli\.ch\/de<\/loc>/)
  assert.match(body, /<loc>https:\/\/gruessli\.ch\/en<\/loc>/)
  assert.match(body, /hreflang="x-default" href="https:\/\/gruessli\.ch\/de"/)
})

test('robots.txt does not block the counter API (it is crawlable + noindex)', async () => {
  const res = await fetch(base + '/robots.txt')
  const body = await res.text()
  assert.doesNotMatch(body, /Disallow: \/api/)
})

test('the counter API is served noindex so Google drops it from the index', async () => {
  // GET, the POST responses, and the 405 all carry the header: set once, before
  // the method is handled. A noindex that Google can crawl is what actually
  // removes the URL from the index — a robots.txt Disallow cannot.
  const get = await fetch(base + '/api/count')
  assert.equal(get.headers.get('x-robots-tag'), 'noindex')

  const post = await fetch(base + '/api/count', { method: 'POST' })
  assert.equal(post.headers.get('x-robots-tag'), 'noindex')

  const other = await fetch(base + '/api/count', { method: 'PUT' })
  assert.equal(other.status, 405)
  assert.equal(other.headers.get('x-robots-tag'), 'noindex')
})

test('unknown paths return a real 404, not the app', async () => {
  const res = await fetch(base + '/no-such-page')
  assert.equal(res.status, 404)
})

test('/friends serves the friends page with followed reciprocal links', async () => {
  const res = await fetch(base + '/friends')
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type'), /text\/html/)
  const body = await res.text()
  assert.match(body, /<link rel="canonical" href="https:\/\/gruessli\.ch\/friends">/)
  // Both partner links are present and followed (reciprocal — no rel=nofollow).
  assert.match(body, /href="https:\/\/tastenfuchs\.ch"/)
  assert.match(body, /href="https:\/\/ix-innovation\.ch"/)
  assert.doesNotMatch(body, /nofollow/)
})

test('the friends page: in the sitemap for crawlers, but not linked from the app', async () => {
  // Listed in the sitemap so crawlers find it and follow its outbound links to
  // the partners, yet nothing in the app surfaces it to visitors.
  const sitemap = await (await fetch(base + '/sitemap.xml')).text()
  assert.match(sitemap, /<loc>https:\/\/gruessli\.ch\/friends<\/loc>/)
  const de = await (await fetch(base + '/de')).text()
  const en = await (await fetch(base + '/en')).text()
  assert.doesNotMatch(de, /href="\/friends"/)
  assert.doesNotMatch(en, /href="\/friends"/)
  // The friends page links only outward, never back into the app.
  const friends = await (await fetch(base + '/friends')).text()
  assert.doesNotMatch(friends, /href="\/"/)
})

test('the bare home negotiates language and redirects (302, Vary)', async () => {
  // Redirects are not followed, so we see the 302 itself.
  const en = await fetch(base + '/', { redirect: 'manual', headers: { 'accept-language': 'en-US,en;q=0.9' } })
  assert.equal(en.status, 302)
  assert.equal(en.headers.get('location'), '/en')
  assert.match(en.headers.get('vary') || '', /Accept-Language/i)

  const de = await fetch(base + '/', { redirect: 'manual', headers: { 'accept-language': 'de-CH,de;q=0.9' } })
  assert.equal(de.headers.get('location'), '/de')

  // No preference → German default.
  const def = await fetch(base + '/', { redirect: 'manual', headers: { 'accept-language': 'fr-FR,fr;q=0.9' } })
  assert.equal(def.headers.get('location'), '/de')
})

test('/de and /en serve the app with the right <html lang> and self-canonical', async () => {
  const de = await fetch(base + '/de')
  assert.equal(de.status, 200)
  const deBody = await de.text()
  assert.match(deBody, /<html lang="de">/)
  assert.match(deBody, /<link rel="canonical" href="https:\/\/gruessli\.ch\/de">/)

  const en = await fetch(base + '/en')
  assert.equal(en.status, 200)
  const enBody = await en.text()
  assert.match(enBody, /<html lang="en">/)
  assert.match(enBody, /<link rel="canonical" href="https:\/\/gruessli\.ch\/en">/)
})

test('each language page declares the reciprocal hreflang cluster', async () => {
  for (const path of ['/de', '/en']) {
    const body = await (await fetch(base + path)).text()
    assert.match(body, /<link rel="alternate" hreflang="de" href="https:\/\/gruessli\.ch\/de">/)
    assert.match(body, /<link rel="alternate" hreflang="en" href="https:\/\/gruessli\.ch\/en">/)
    assert.match(body, /<link rel="alternate" hreflang="x-default" href="https:\/\/gruessli\.ch\/de">/)
  }
})

test('the body is rendered in the page language, not just the head', async () => {
  // Full server-side rendering: the raw HTML (no JS run) must already be in the
  // right language, so a non-JS crawler indexes English for /en.
  const de = await (await fetch(base + '/de')).text()
  assert.match(de, /Häufige Fragen/)
  assert.doesNotMatch(de, /Frequently asked questions/)

  const en = await (await fetch(base + '/en')).text()
  assert.match(en, /Frequently asked questions/)
  assert.doesNotMatch(en, /Häufige Fragen/)
  // The localized SEO title and description are present too.
  assert.match(en, /<title>Create postcards online for free · Grüessli<\/title>/)
})

test('language negotiation honours q-values and q=0 (not acceptable)', async () => {
  assert.equal(pickLang('en-US,en;q=0.9,de;q=0.8'), 'en')
  assert.equal(pickLang('de-CH,de;q=0.9,en;q=0.7'), 'de')
  assert.equal(pickLang('fr-FR,fr;q=0.9'), 'de') // neither offered → default
  assert.equal(pickLang(''), 'de')
  // Lower base q but higher explicit q wins.
  assert.equal(pickLang('de;q=0.3, en;q=0.9'), 'en')
  // q=0 means "do not use this language": German is rejected, fall back to en.
  assert.equal(pickLang('de;q=0, en;q=0.5'), 'en')
  // German explicitly rejected and nothing else offered → default (de) only
  // because there is no acceptable alternative we serve.
  assert.equal(pickLang('en;q=0'), 'de')
})

test('a literal $ in a translated string is rendered verbatim (no $-substitution)', async () => {
  // String.replace treats $&, $1, … specially; the SSR must not mangle strings
  // that legitimately contain a dollar sign (a price, say).
  const original = I18N.en.captionPh
  I18N.en.captionPh = 'Save $5 $& now'
  try {
    const html = renderPage('en')
    assert.match(html, /placeholder="Save \$5 \$&amp; now"/)
  } finally {
    I18N.en.captionPh = original
  }
})
