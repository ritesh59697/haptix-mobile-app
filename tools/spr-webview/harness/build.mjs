/**
 * Builds the desktop bridge test into a folder you serve on localhost:
 *   node tools/spr-webview/harness/build.mjs <out-dir>
 * Writes page.html (the real WebView page), host.js, index.html and config.json (endpoints
 * and the devnet funder from .env). Keep <out-dir> outside the repo: config.json holds the
 * dev funder key. Run `npm run build:spr-webview` first.
 */
import { build } from 'esbuild'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const outDir = resolve(process.argv[2] ?? '')
if (!process.argv[2] || outDir.startsWith(root)) throw new Error('pass an output folder outside the repo')
mkdirSync(outDir, { recursive: true })

process.loadEnvFile(join(root, '.env'))
const env = (n) => {
  const v = process.env[n]?.trim()
  if (!v) throw new Error(`${n} is not set`)
  return v
}

const { SPR_WEBVIEW_HTML } = await import(join(root, 'utils', 'spr-webview-html.generated.js'))
writeFileSync(join(outDir, 'page.html'), SPR_WEBVIEW_HTML)
await build({
  entryPoints: [join(root, 'tools', 'spr-webview', 'harness', 'host.ts')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2020',
  outfile: join(outDir, 'host.js'),
  define: { global: 'globalThis' },
  logOverride: { 'empty-import-meta': 'silent' },
  // The key store loads these lazily, only inside the app; the harness never calls them.
  external: ['react-native', 'expo-secure-store', 'expo-modules-core', 'expo-local-authentication'],
})
writeFileSync(
  join(outDir, 'index.html'),
  '<!doctype html><meta charset="utf-8"><title>pocket bridge harness</title><pre id="out">starting…</pre>' +
    '<iframe id="page" src="page.html" style="width:1px;height:1px;opacity:0;border:0"></iframe>' +
    '<script src="host.js"></script>',
)
writeFileSync(
  join(outDir, 'config.json'),
  JSON.stringify({
    rpcUrl: env('EXPO_PUBLIC_HAPTIX_DEVNET_RPC_URL'),
    indexerUrl: env('EXPO_PUBLIC_HAPTIX_SPR_DEVNET_INDEXER_URL'),
    proverUrl: env('EXPO_PUBLIC_HAPTIX_SPR_DEVNET_PROVER_URL'),
    funderSecret: JSON.parse(env('EXPO_PUBLIC_HAPTIX_FUNDER_KEY')),
  }),
)
console.log(`harness written to ${outDir}`)
