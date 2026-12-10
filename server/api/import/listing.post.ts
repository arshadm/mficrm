import { BusinessCategoryEnum } from '~/shared/schemas'
import { LISTING_SOURCES, ListingImportSchema, listingKey, mapCategory } from '~/shared/listingImport'
import { prisma, toDate } from '../../db/prisma'
import { aiRateLimit } from '../../utils/aiLimits'
import { DOCUMENT_EXTENSIONS, removeUpload, storeUpload, type StoredFile } from '../../utils/files'
import { sanitizeRichText } from '../../utils/html'
import {
  aiFillFromListing, existingDocument, findImported, formatImportMoney as fmt, importFiles, importNoteHtml,
  monthlyFromTables, trailingFromMonthly,
} from '../../utils/listingImport'

// A listing sent by the browser extension (mficrm-a79). Creates the company, or updates the one already holding
// this listing URL: new figures, the P&L and listing text as documents, and a note on the timeline saying what
// changed. Re-sending an unchanged listing changes nothing.
export default defineEventHandler(async (event) => {
  const session = await getUserSession(event)
  if (!session?.user) throw createError({ statusCode: 401, message: 'Unauthorized' })

  const parsed = ListingImportSchema.safeParse(await readBody(event))
  if (!parsed.success) {
    throw createError({ statusCode: 400, message: 'Validation error', data: parsed.error.issues.slice(0, 5) })
  }
  const d = parsed.data
  const key = listingKey(d.listing_url)
  if (!key) throw createError({ statusCode: 400, message: 'Not a Flippa or Empire Flippers listing URL' })

  // Figures: annual if the listing gives them, else from the monthly P&L, else the monthly average × 12
  const monthly = d.monthly.length ? d.monthly : monthlyFromTables(d.tables)
  const trailing = trailingFromMonthly(monthly)
  const fields = {
    asking_price: positive(d.asking_price),
    trailing_12m_revenue: positive(d.trailing_12m_revenue ?? trailing.revenue ?? times12(d.monthly_revenue)),
    trailing_12m_profit: finite(d.trailing_12m_profit ?? trailing.profit ?? times12(d.monthly_profit)),
    description: d.description?.trim() || null,
    date_listed: d.date_listed ?? null,
    category: mapCategory([...d.category_hints, d.name]) as string,
  }

  // Say where a figure came from when the listing didn't state it
  const derived: string[] = []
  if (d.trailing_12m_revenue == null && fields.trailing_12m_revenue != null) derived.push(trailing.revenue != null ? 'TTM revenue is the sum of the last 12 months of the P&L.' : 'TTM revenue is the monthly average × 12.')
  if (d.trailing_12m_profit == null && fields.trailing_12m_profit != null) derived.push(trailing.profit != null ? 'TTM profit is the sum of the last 12 months of the P&L.' : 'TTM profit is the monthly average × 12.')

  const files = importFiles(key, d, monthly)
  const warnings: string[] = []
  let aiNotes: string[] = []
  if (d.ai_fill && files.length) {
    try {
      await aiRateLimit(event)
      const ai = await aiFillFromListing(files)
      fields.asking_price ??= positive(ai.asking_price)
      fields.trailing_12m_revenue ??= positive(ai.trailing_12m_revenue)
      fields.trailing_12m_profit ??= finite(ai.trailing_12m_profit)
      fields.description ??= ai.description?.trim() || null
      if (!fields.date_listed && ai.date_listed && /^\d{4}-\d{2}-\d{2}$/.test(ai.date_listed)) fields.date_listed = ai.date_listed
      if (fields.category === 'other' && ai.category && BusinessCategoryEnum.safeParse(ai.category).success) fields.category = ai.category
      aiNotes = ai.notes
    } catch (err) {
      // The import is still worth keeping without the AI's help
      warnings.push(`AI fill failed: ${(err as { message?: string }).message || 'unknown error'}`)
    }
  }

  const existing = (await findImported([key])).get(key.canonical)
  const now = new Date()
  const changes: string[] = []
  let businessId: number

  // Files first (outside the transaction); removed again if the database write fails
  const stored: StoredFile[] = []
  const replaced: { id: number, filename: string }[] = []
  const savedNames: string[] = []
  let substantiveFileChange = false
  try {
    for (const f of files) {
      const old = existing ? await existingDocument(existing.id, f.name) : null
      if (old?.data && old.data.equals(f.data)) continue
      stored.push(await storeUpload({ filename: f.name, type: f.name.endsWith('.csv') ? 'text/csv' : 'text/plain', data: f.data }, { allowedExtensions: DOCUMENT_EXTENSIONS }))
      if (old) replaced.push({ id: old.id, filename: old.filename })
      // The listing text changes with every view count, so on its own it isn't worth a timeline entry
      if (!f.name.endsWith('-listing.txt')) {
        substantiveFileChange = true
        savedNames.push(old ? `${f.name} (updated)` : f.name)
      }
    }

    if (existing) {
      businessId = existing.id
      const current = await prisma.business.findUniqueOrThrow({ where: { id: existing.id } })
      const data: Record<string, unknown> = {}
      for (const [k, label] of [['asking_price', 'Asking price'], ['trailing_12m_revenue', 'TTM revenue'], ['trailing_12m_profit', 'TTM profit']] as const) {
        const next = fields[k]
        if (next != null && next !== current[k]) {
          data[k] = next
          changes.push(`${label}: ${fmt(current[k])} → ${fmt(next)}`)
        }
      }
      // Details the team may have edited are only filled in when empty
      if (!current.description && fields.description) data.description = fields.description
      if (!current.date_listed && fields.date_listed) data.date_listed = toDate(fields.date_listed)
      if (!current.platform) data.platform = LISTING_SOURCES[key.source].label
      if (current.listing_url !== key.canonical && !listingKey(current.listing_url)) data.listing_url = key.canonical

      if (!changes.length && !substantiveFileChange && !Object.keys(data).length) {
        // Only the listing text (if anything) changed: swap it quietly
        await swapFiles(existing.id, stored, replaced)
        return { id: existing.id, created: false, changed: false, changes, warnings, ai_notes: aiNotes }
      }

      await prisma.$transaction([
        prisma.business.update({ where: { id: existing.id }, data: { ...data, last_updated: now } }),
        ...fileWrites(existing.id, stored, replaced),
        prisma.interaction.create({
          data: {
            business_id: existing.id,
            user_id: session.user.id,
            type: 'document',
            title: `Updated from ${LISTING_SOURCES[key.source].label}`,
            body: sanitizeRichText(importNoteHtml({ key, created: false, changes, derived, facts: d.facts, files: savedNames, aiNotes, warnings })),
            occurred_at: now,
            created_at: now,
          },
        }),
      ])
    } else {
      const business = await prisma.business.create({
        data: {
          name: d.name,
          category: fields.category,
          stage: d.stage ?? 'initial_interest',
          description: fields.description,
          listing_url: key.canonical,
          asking_price: fields.asking_price,
          trailing_12m_revenue: fields.trailing_12m_revenue,
          trailing_12m_profit: fields.trailing_12m_profit,
          platform: LISTING_SOURCES[key.source].label,
          date_listed: toDate(fields.date_listed),
          date_added: now,
          last_updated: now,
          attachments: { create: stored.map(f => ({ ...f, uploaded_at: now })) },
          interactions: {
            create: {
              user_id: session.user.id,
              type: 'document',
              title: `Imported from ${LISTING_SOURCES[key.source].label}`,
              body: sanitizeRichText(importNoteHtml({ key, created: true, changes, derived, facts: d.facts, files: savedNames, aiNotes, warnings })),
              occurred_at: now,
              created_at: now,
            },
          },
        },
        select: { id: true },
      })
      businessId = business.id
    }
  } catch (err) {
    await Promise.all(stored.map(f => removeUpload(f.filename)))
    throw err
  }

  await Promise.all(replaced.map(f => removeUpload(f.filename)))
  return { id: businessId, created: !existing, changed: true, changes, warnings, ai_notes: aiNotes }
})

function fileWrites(business_id: number, stored: StoredFile[], replaced: { id: number }[]) {
  return [
    ...(replaced.length ? [prisma.attachment.deleteMany({ where: { id: { in: replaced.map(r => r.id) } } })] : []),
    ...(stored.length ? [prisma.attachment.createMany({ data: stored.map(f => ({ ...f, business_id })) })] : []),
  ]
}

async function swapFiles(business_id: number, stored: StoredFile[], replaced: { id: number, filename: string }[]) {
  if (!stored.length && !replaced.length) return
  await prisma.$transaction(fileWrites(business_id, stored, replaced))
  await Promise.all(replaced.map(f => removeUpload(f.filename)))
}

function finite(n: number | null | undefined) {
  return n != null && Number.isFinite(n) ? Math.round(n) : null
}
function positive(n: number | null | undefined) {
  const v = finite(n)
  return v != null && v > 0 ? v : null
}
function times12(n: number | null | undefined) {
  return n == null ? null : n * 12
}
