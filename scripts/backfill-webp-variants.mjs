// Install as scripts/backfill-webp-variants.mjs. Run from the project root.
// Default: REST GET requests only. --commit requires --rollback <absolute-json-path>.
import { createRequire } from 'node:module'
import { resolve, isAbsolute } from 'node:path'
import { writeFileSync } from 'node:fs'

const require = createRequire(resolve(process.cwd(), 'package.json'))
require('@next/env').loadEnvConfig(process.cwd(), false, { info() {}, error() {} })
const commit = process.argv.includes('--commit')
const inspect = process.argv.includes('--inspect-originals')
const rollbackPath = process.argv[process.argv.indexOf('--rollback') + 1]
if (commit && (!process.argv.includes('--rollback') || !isAbsolute(rollbackPath || ''))) {
  throw new Error('--commit requires --rollback <absolute-json-path>. Originals are never deleted.')
}
const origin = process.env.NEXT_PUBLIC_SUPABASE_URL
const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
if (!origin || !key) throw new Error('Missing Supabase environment configuration')
if (commit && !process.env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('Commit requires service role credentials')
const auth = { apikey: key, Authorization: `Bearer ${key}` }
const prefix = `${origin}/storage/v1/object/public/book-images/`
const plans = new Map()
const diagnostics = []
const owned = url => typeof url === 'string' && url.startsWith(prefix)
const objectName = url => decodeURIComponent(new URL(url).pathname.slice(new URL(prefix).pathname.length))
const encoded = name => name.split('/').map(encodeURIComponent).join('/')
const publicUrl = name => prefix + encoded(name)
async function request(url, options = {}) {
  // GET retries only. Never retry a write whose result may be ambiguous.
  const attempts = !options.method || options.method === 'GET' ? 3 : 1
  for (let n = 0; n < attempts; n++) {
    try {
      const response = await fetch(url, { ...options, signal: AbortSignal.timeout(30000) })
      if (response.status >= 500 && n + 1 < attempts) { await response.body?.cancel(); continue }
      return response
    } catch (error) { if (n + 1 === attempts) throw error }
  }
}
async function exists(name) {
  const response = await request(publicUrl(name), { headers: { Range: 'bytes=0-0' } })
  if (response.ok) { await response.body?.cancel(); return true }
  if (response.status === 404) return false
  // Supabase may return 400 for a missing public storage object.
  const body = await response.text()
  if (response.status === 400 && /not found|not_found/i.test(body)) return false
  throw new Error(`Cannot determine variant existence: HTTP ${response.status} for ${name}`)
}
const books = []
for (let offset = 0; ; offset += 1000) {
  const response = await request(`${origin}/rest/v1/books?select=id,title,image_url,images,updated_at&order=id&offset=${offset}&limit=1000`, { headers: auth })
  if (!response.ok) throw new Error(`Book GET failed: HTTP ${response.status}`)
  const page = await response.json()
  books.push(...page)
  if (page.length < 1000) break
}
for (const book of books) {
  for (const url of new Set([book.image_url, ...(Array.isArray(book.images) ? book.images : [])].filter(Boolean))) {
    if (!owned(url)) { console.log(`SKIP ${book.id}: image outside book-images storage`); continue }
    if (!plans.has(url)) {
      const name = objectName(url)
      const base = name.replace(/(?:-thumb)?\.[^/.]+$/, '')
      const display = `${base}.webp`, thumb = `${base}-thumb.webp`
      plans.set(url, { source: url, display, thumb })
    }
  }
}
// Six bounded workers keep a large legacy gallery audit from taking hours.
const queue = [...plans.values()]
let next = 0
await Promise.all(Array.from({ length: 6 }, async () => {
  while (next < queue.length) {
    const plan = queue[next++]
    ;[plan.haveDisplay, plan.haveThumb] = await Promise.all([exists(plan.display), exists(plan.thumb)])
  }
}))
for (const book of books) {
  for (const url of new Set([book.image_url, ...(Array.isArray(book.images) ? book.images : [])].filter(Boolean))) {
    const plan = plans.get(url)
    if (!plan) continue
    if (!plan.haveDisplay || !plan.haveThumb || url !== publicUrl(plan.display)) {
      console.log(`${commit ? 'PLAN' : 'DRY'} book=${book.id} ${JSON.stringify(book.title)} source=${objectName(url)} display=${plan.haveDisplay ? 'exists' : 'MISSING'} thumb=${plan.haveThumb ? 'exists' : 'MISSING'} repoint=${url !== publicUrl(plan.display)}`)
    }
  }
}
const pending = [...plans.values()].filter(p => !p.haveDisplay || !p.haveThumb || p.source !== publicUrl(p.display))
console.log(`${commit ? 'COMMIT' : 'DRY RUN'}: ${books.length} books, ${plans.size} unique storage images, ${pending.length} images need variants or URL repair. No originals will be deleted.`)
if (!commit && !inspect) process.exit(0)
const sharp = require('sharp')
const encode = async source => {
  const response = await request(source)
  if (!response.ok) throw new Error(`Image GET failed: HTTP ${response.status}`)
  const input = Buffer.from(await response.arrayBuffer())
  const image = sharp(input, { failOn: 'none', limitInputPixels: 100000000 }).rotate()
  const metadata = await image.metadata()
  return {
    metadata: { bytes: input.length, format: metadata.format, width: metadata.width, height: metadata.height, orientation: metadata.orientation },
    display: await image.clone().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).webp({ quality: 80 }).toBuffer(),
    thumb: await image.clone().resize({ width: 400, height: 400, fit: 'inside', withoutEnlargement: true }).webp({ quality: 72 }).toBuffer(),
  }
}
if (!commit) {
  for (const plan of pending.slice(0, 13)) {
    const result = await encode(plan.source)
    diagnostics.push({ image: objectName(plan.source), ...result.metadata, displayBytes: result.display.length, thumbBytes: result.thumb.length })
  }
  console.log(JSON.stringify(diagnostics, null, 2))
  console.log('Inspection sample: first 13 pending images only. No storage or database writes.')
  process.exit(0)
}
// Persist all original rows and intended uploads BEFORE any remote write.
const changedBooks = books.filter(book => [book.image_url, ...(book.images || [])].some(url => pending.some(p => p.source === url)))
writeFileSync(rollbackPath, JSON.stringify({ createdAt: new Date().toISOString(), books: changedBooks, plannedVariants: pending, completedUploads: [], updatedBookIds: [] }, null, 2), { flag: 'wx' })
const journal = JSON.parse(require('node:fs').readFileSync(rollbackPath, 'utf8'))
// Keep the original rollback snapshot immutable even if a progress write is
// interrupted. Only the separate progress journal changes during a commit.
const saveJournal = () => writeFileSync(`${rollbackPath}.progress.json`, JSON.stringify(journal, null, 2))
for (const plan of pending) {
  if (plan.haveDisplay && plan.haveThumb) continue
  const result = await encode(plan.source)
  for (const variant of ['display', 'thumb']) {
    if (plan[variant === 'display' ? 'haveDisplay' : 'haveThumb']) continue
    const response = await request(`${origin}/storage/v1/object/book-images/${encoded(plan[variant])}`, {
      method: 'POST', headers: { ...auth, 'Content-Type': 'image/webp', 'Cache-Control': 'max-age=31536000', 'x-upsert': 'false' }, body: result[variant],
    })
    if (!response.ok) throw new Error(`Upload failed: HTTP ${response.status}. Review rollback journal; existing files were not overwritten.`)
    journal.completedUploads.push(plan[variant]); saveJournal()
  }
}
const replacement = url => plans.has(url) ? publicUrl(plans.get(url).display) : url
for (const book of changedBooks) {
  const image_url = replacement(book.image_url)
  const images = Array.isArray(book.images) ? book.images.map(replacement) : book.images
  if (image_url === book.image_url && JSON.stringify(images) === JSON.stringify(book.images)) continue
  // Compare original image fields, not just updated_at, so a concurrent admin
  // edit cannot be overwritten even when that editor does not update timestamps.
  const filter = new URLSearchParams({ id: `eq.${book.id}`, image_url: book.image_url == null ? 'is.null' : `eq.${book.image_url}`, images: book.images == null ? 'is.null' : `eq.${JSON.stringify(book.images)}` })
  const response = await request(`${origin}/rest/v1/books?${filter}`, {
    method: 'PATCH', headers: { ...auth, 'Content-Type': 'application/json', Prefer: 'return=representation' }, body: JSON.stringify({ image_url, images }),
  })
  if (!response.ok || (await response.json()).length !== 1) throw new Error(`Book ${book.id} changed concurrently or update failed. Stop and review rollback journal.`)
  journal.updatedBookIds.push(book.id); saveJournal()
}
console.log(`Completed. Rollback journal: ${rollbackPath}. Originals retained. Revalidate storefront after review.`)
