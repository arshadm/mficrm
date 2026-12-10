import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import Papa from 'papaparse'
import { AiPrefillSchema, type AiPrefill } from '~/shared/ai'
import { LISTING_SOURCES, listingKey, type ListingImport, type ListingKey } from '~/shared/listingImport'
import { prisma } from '../db/prisma'
import { aiStructured, buildDocuments, firstTurn } from './ai'
import { escapeHtml } from './html'
import { uploadDir } from './files'

// Listing imports from the browser extension (mficrm-a79): matching a listing to a company already in the CRM,
// the files kept as the company's documents, and the timeline note.

/**
 * Companies whose listing URL points at one of the given listings, by canonical URL. Older records may hold the
 * Flippa URL with its slug, or with www., so this matches on the listing number rather than the exact string.
 */
export async function findImported(keys: ListingKey[]) {
  if (!keys.length) return new Map<string, { id: number, name: string, stage: string, is_archived: boolean, asking_price: number | null }>()
  const rows = await prisma.business.findMany({
    where: {
      OR: keys.map(k => ({
        listing_url: { contains: k.source === 'flippa' ? `flippa.com/${k.id}` : `empireflippers.com/listing/${k.id}`, mode: 'insensitive' as const },
      })),
    },
    select: { id: true, name: true, stage: true, is_archived: true, asking_price: true, listing_url: true },
    orderBy: { id: 'asc' },
  })
  const found = new Map<string, typeof rows[number]>()
  for (const row of rows) {
    const key = listingKey(row.listing_url)
    // `contains` also matches 1234 inside 12345: keep only exact listing numbers, oldest record first
    if (key && !found.has(key.canonical) && keys.some(k => k.canonical === key.canonical)) found.set(key.canonical, row)
  }
  return found
}

/** Monthly P&L found in a page table: a month column plus revenue and profit columns. */
export function monthlyFromTables(tables: ListingImport['tables']): ListingImport['monthly'] {
  for (const t of tables) {
    const header = (t.rows[0] ?? []).map(c => c.toLowerCase())
    const rev = header.findIndex(c => /revenue|sales|income/.test(c))
    const prof = header.findIndex(c => /profit|net/.test(c))
    const exp = header.findIndex(c => /expense|cost/.test(c))
    if (rev < 0 || prof < 0) continue
    const months = t.rows.slice(1).map((r) => {
      const month = parseMonth(r[0] ?? '')
      return month && { month, revenue: parseMoney(r[rev]), expenses: exp >= 0 ? parseMoney(r[exp]) : null, profit: parseMoney(r[prof]) }
    }).filter(Boolean) as ListingImport['monthly']
    if (months.length >= 3) return months.sort((a, b) => a.month.localeCompare(b.month))
  }
  return []
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
function parseMonth(text: string): string | null {
  const t = text.trim().toLowerCase()
  let m = /^(\d{4})-(\d{1,2})/.exec(t)
  if (m) return `${m[1]}-${m[2]!.padStart(2, '0')}`
  m = /^([a-z]{3})[a-z]*\.?[\s,-]+'?(\d{2,4})$/.exec(t)
  if (m && MONTHS.includes(m[1]!)) {
    const year = m[2]!.length === 2 ? `20${m[2]}` : m[2]
    return `${year}-${String(MONTHS.indexOf(m[1]!) + 1).padStart(2, '0')}`
  }
  m = /^(\d{1,2})\/(\d{4})$/.exec(t)
  if (m) return `${m[2]}-${m[1]!.padStart(2, '0')}`
  return null
}

/** "$1,234", "(1,234)", "-$1.2K", "USD 1.5M" → number */
export function parseMoney(text: string | undefined | null): number | null {
  if (!text) return null
  const t = text.replace(/[,\s]/g, '')
  const m = /(-)?\(?[^\d-]*(-)?(\d+(?:\.\d+)?)([kmb])?\)?/i.exec(t)
  if (!m) return null
  const scale = { k: 1e3, m: 1e6, b: 1e9 }[m[4]?.toLowerCase() as 'k' | 'm' | 'b'] ?? 1
  const negative = !!(m[1] || m[2] || /^\(.*\)$/.test(t))
  return (negative ? -1 : 1) * Number(m[3]) * scale
}

/** Trailing 12-month totals from monthly figures, when there are at least 12 months */
export function trailingFromMonthly(monthly: ListingImport['monthly']) {
  const last = monthly.slice(-12)
  if (last.length < 12) return { revenue: null, profit: null }
  const sum = (k: 'revenue' | 'profit') => last.every(m => m[k] != null) ? Math.round(last.reduce((s, m) => s + m[k]!, 0)) : null
  return { revenue: sum('revenue'), profit: sum('profit') }
}

export interface ImportFile { name: string, data: Buffer }

/** The documents an import keeps: the P&L and other tables as CSV, and the listing text. */
export function importFiles(key: ListingKey, d: ListingImport, monthly: ListingImport['monthly']): ImportFile[] {
  const prefix = `${key.source}-${key.id}`
  const files: ImportFile[] = []
  if (monthly.length) {
    const csv = Papa.unparse({
      fields: ['month', 'revenue', 'expenses', 'net_profit'],
      data: monthly.map(m => [m.month, m.revenue ?? '', m.expenses ?? '', m.profit ?? '']),
    })
    files.push({ name: `${prefix}-pnl.csv`, data: Buffer.from(csv, 'utf8') })
  }
  d.tables.forEach((t, i) => {
    if (!t.rows.length) return
    const slug = t.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || `table-${i + 1}`
    files.push({ name: `${prefix}-${slug}.csv`, data: Buffer.from(Papa.unparse(t.rows), 'utf8') })
  })
  if (d.page_text?.trim()) {
    const header = `${LISTING_SOURCES[key.source].label} listing ${key.canonical}\nCaptured by the AcquireDesk browser extension.\n\n`
    files.push({ name: `${prefix}-listing.txt`, data: Buffer.from(header + d.page_text.trim(), 'utf8') })
  }
  return files
}

/** The company's existing document with this name, if its content is the same */
export async function existingDocument(business_id: number, name: string) {
  const row = await prisma.attachment.findFirst({
    where: { business_id, original_name: name, interaction_id: null, form_submission_id: null },
    orderBy: { id: 'desc' },
    select: { id: true, filename: true },
  })
  if (!row) return null
  const data = await readFile(join(uploadDir(), row.filename)).catch(() => null)
  return { ...row, data }
}

/** Asks Claude for the fields the page didn't give, from the listing text and tables. */
export async function aiFillFromListing(files: ImportFile[]): Promise<AiPrefill> {
  const docs = buildDocuments(files)
  if (!docs.blocks.length) throw createError({ statusCode: 422, message: 'Nothing on the page to read' })
  return aiStructured([firstTurn(docs, `These files were captured from a business-for-sale listing page. Fill in the details for a new company record.

- asking_price, trailing_12m_revenue and trailing_12m_profit are plain numbers in the listing's currency, with no symbols. Use the most recent 12 months; if the listing gives monthly averages, multiply by 12 and say so in notes.
- Profit means net profit (after expenses), as sellers usually report it on these marketplaces.
- category: the closest of the allowed values; "other" if none fits.
- date_listed: only if a listing date is stated.
- Use null for anything the listing doesn't state.
- notes: short points the user should check, such as figures that disagree within the listing.`)], AiPrefillSchema, 4000)
}

const fmt = (n: number | null | undefined) => n == null ? '—' : `$${Math.round(n).toLocaleString('en-GB')}`

/** The timeline note for an import (HTML, sanitised by the caller) */
export function importNoteHtml(opts: {
  key: ListingKey
  created: boolean
  changes: string[]
  derived: string[]
  facts: ListingImport['facts']
  files: string[]
  aiNotes: string[]
  warnings: string[]
}): string {
  const { key } = opts
  const label = LISTING_SOURCES[key.source].label
  const li = (items: string[]) => `<ul>${items.map(i => `<li>${i}</li>`).join('')}</ul>`
  const parts = [`<p>${opts.created ? 'Imported' : 'Updated'} from <a href="${escapeHtml(key.canonical)}">${label} listing #${escapeHtml(key.id)}</a> by the browser extension.</p>`]
  if (opts.changes.length) parts.push('<h3>Changes</h3>', li(opts.changes.map(escapeHtml)))
  if (opts.derived.length) parts.push(`<p><em>${opts.derived.map(escapeHtml).join(' ')}</em></p>`)
  if (opts.facts.length) parts.push('<h3>Listing details</h3>', li(opts.facts.slice(0, 60).map(f => `<strong>${escapeHtml(f.label)}:</strong> ${escapeHtml(f.value)}`)))
  if (opts.files.length) parts.push('<h3>Documents saved</h3>', li(opts.files.map(escapeHtml)))
  if (opts.aiNotes.length) parts.push('<h3>To check (AI)</h3>', li(opts.aiNotes.map(escapeHtml)))
  if (opts.warnings.length) parts.push('<h3>Warnings</h3>', li(opts.warnings.map(escapeHtml)))
  return parts.join('')
}

export { fmt as formatImportMoney }
