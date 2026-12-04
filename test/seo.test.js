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

test('unknown paths return a real 404, not the app', async () => {
  const res = await fetch(base + '/no-such-page')
  assert.equal(res.status, 404)
})

test('the home URL still serves the app', async () => {
  const res = await fetch(base + '/')
  assert.equal(res.status, 200)
  assert.match(await res.text(), /Gr(ü|&uuml;)essli/)
})
