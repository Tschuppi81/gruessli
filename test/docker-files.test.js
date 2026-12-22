// Guards against the v1.3.1 outage: a file server.js needs at runtime — a static
// import or a file read from __dirname — must also be COPYed into the Docker
// image. If it isn't, the container crashes at startup (ERR_MODULE_NOT_FOUND or
// ENOENT) even though `node server.js` and every other test pass, because those
// run against the working tree where the file is present. Only the built image
// omits it. This test closes that gap without needing Docker.

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (f) => readFileSync(join(root, f), 'utf8')

// Files the Dockerfile copies into the image (every COPY line except the
// trailing destination argument and any --flags).
function dockerCopiedFiles() {
  const files = new Set()
  for (const m of read('Dockerfile').matchAll(/^\s*COPY\s+(.+)$/gm)) {
    const parts = m[1].trim().split(/\s+/)
    parts.pop() // drop the destination (e.g. ./)
    for (const p of parts) if (!p.startsWith('--')) files.add(p)
  }
  return files
}

// Local files server.js needs at runtime: static relative imports (from './x')
// and files read relative to __dirname (join(__dirname, 'x')).
function runtimeFiles() {
  const src = read('server.js')
  const files = new Set()
  for (const m of src.matchAll(/from\s+['"]\.\/([^'"]+)['"]/g)) files.add(m[1])
  for (const m of src.matchAll(/join\(__dirname,\s*['"]([^'"]+)['"]\)/g)) files.add(m[1])
  return files
}

test('every runtime file server.js uses is COPYed into the Docker image', () => {
  const copied = dockerCopiedFiles()
  const needed = runtimeFiles()
  // Sanity: the parser must actually find the known runtime deps, otherwise a
  // regex that silently matches nothing would make this test pass vacuously.
  assert.ok(needed.has('i18n.js'), 'expected to detect the i18n.js import')
  assert.ok(needed.has('index.html'), 'expected to detect the index.html read')
  for (const f of needed) {
    assert.ok(copied.has(f),
      `Dockerfile does not COPY "${f}", but server.js needs it at runtime — the ` +
      `container would crash at startup. Add it to the COPY line in Dockerfile.`)
  }
})
