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

const { server } = await import('../server.js')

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

test('sitemap.xml is XML and lists the canonical home URL', async () => {
  const res = await fetch(base + '/sitemap.xml')
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type'), /xml/)
  const body = await res.text()
  assert.match(body, /<loc>https:\/\/gruessli\.ch\/<\/loc>/)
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

test('the home URL still serves the app', async () => {
  const res = await fetch(base + '/')
  assert.equal(res.status, 200)
  assert.match(await res.text(), /Gr(ü|&uuml;)essli/)
})
