#!/usr/bin/env node
/** Bundle the transport-free cache/scheduler tests and run them in Node. */
import { build } from 'esbuild'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outfile = join(root, '.tmp/lite.test.mjs')
await mkdir(dirname(outfile), { recursive: true })
await build({
  entryPoints: [join(root, 'tests/lite.test.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile,
  write: true,
  logLevel: 'warning',
})
await import(pathToFileURL(outfile).href)
