// Builds the extension into extension/dist/: the files Chrome loads, without docs, icon sources or this script.
// Load it with chrome://extensions → Developer mode → Load unpacked → extension/dist.
//   npm run extension:build          → extension/dist/
//   npm run extension:build -- --zip → also extension/acquiredesk-extension-<version>.zip (Chrome Web Store upload)
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const src = dirname(fileURLToPath(import.meta.url))
const dist = join(src, 'dist')

// Left out of the build: anything not used at runtime
const EXCLUDE = [/^dist$/, /^build\.mjs$/, /^README\.md$/, /\.svg$/, /\.zip$/, /^\./]

function copy(dir) {
  for (const name of readdirSync(dir)) {
    const from = join(dir, name)
    const rel = relative(src, from)
    if (EXCLUDE.some(re => re.test(rel) || re.test(name))) continue
    if (statSync(from).isDirectory()) copy(from)
    else {
      mkdirSync(dirname(join(dist, rel)), { recursive: true })
      cpSync(from, join(dist, rel))
    }
  }
}

rmSync(dist, { recursive: true, force: true })
copy(src)

// Every file the manifest and pages refer to must be in the build
const manifest = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8'))
const refs = new Set([
  ...Object.values(manifest.icons ?? {}),
  ...Object.values(manifest.action?.default_icon ?? {}),
  manifest.action?.default_popup,
  manifest.background?.service_worker,
  manifest.options_page,
  ...(manifest.content_scripts ?? []).flatMap(c => [...(c.js ?? []), ...(c.css ?? [])]),
].filter(Boolean))
for (const page of readdirSync(dist).filter(f => f.endsWith('.html'))) {
  const html = readFileSync(join(dist, page), 'utf8')
  for (const m of html.matchAll(/(?:src|href)="([^":#]+)"/g)) refs.add(m[1])
}
const missing = [...refs].filter(f => !existsSync(join(dist, f)))
if (missing.length) {
  console.error(`Missing from the build: ${missing.join(', ')}`)
  process.exit(1)
}

const files = []
const walk = d => readdirSync(d).forEach(n => statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : files.push(relative(dist, join(d, n))))
walk(dist)
console.log(`Built ${manifest.name} ${manifest.version} → ${relative(process.cwd(), dist) || dist} (${files.length} files)`)

if (process.argv.includes('--zip')) {
  const zip = join(src, `acquiredesk-extension-${manifest.version}.zip`)
  rmSync(zip, { force: true })
  execFileSync('zip', ['-qr', zip, '.'], { cwd: dist })
  console.log(`Zipped → ${relative(process.cwd(), zip)}`)
}
