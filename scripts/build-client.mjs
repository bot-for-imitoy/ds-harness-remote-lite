#!/usr/bin/env node
/**
 * Build the browser half of the patched ds-harness-remote plugin.
 *
 * The Host half (`dist/index.js`) is unchanged: every change in this project
 * lives in the client bundle, so a page reload is enough. The bundle keeps the
 * loader id, the page-globals injection and the single-file IIFE shape used by
 * the published plugin.
 */
import { build } from 'esbuild'
import { mkdir, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const sourceRoot = process.env.DSH_REMOTE_SOURCE
  ? resolve(process.env.DSH_REMOTE_SOURCE)
  : join(root, 'source/packages/plugin/src')
const entry = join(sourceRoot, 'client.ts')
const outfile = join(root, 'dist/client.js')

try {
  await stat(entry)
} catch {
  console.error(`Client entry not found: ${entry}`)
  console.error('Set DSH_REMOTE_SOURCE to a checkout of packages/plugin/src if you use a different path.')
  process.exit(1)
}

await mkdir(dirname(outfile), { recursive: true })
await build({
  entryPoints: [entry],
  bundle: true,
  platform: 'browser',
  format: 'iife',
  inject: [join(sourceRoot, 'client/page-globals.ts')],
  minifySyntax: true,
  define: {
    DSH_REMOTE_CLIENT_MODULE_ID: JSON.stringify('ds-harness-remote'),
  },
  outfile,
  write: true,
  logLevel: 'info',
})
const built = await stat(outfile)
console.log(`Built ${outfile} (${(built.size / 1024).toFixed(1)} KiB)`)
console.log('Install with `npm run install:client`, then reload the DSH Web page.')
