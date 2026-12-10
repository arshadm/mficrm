import { ListingLookupSchema, listingKey } from '~/shared/listingImport'
import { findImported } from '../../utils/listingImport'

// Which of these listing URLs are already companies in the CRM (mficrm-a79). The browser extension asks before
// importing, and marks the listings it finds on search pages. Keyed by the URL as sent.
export default defineEventHandler(async (event) => {
  const session = await getUserSession(event)
  if (!session?.user) throw createError({ statusCode: 401, message: 'Unauthorized' })

  const parsed = ListingLookupSchema.safeParse(await readBody(event))
  if (!parsed.success) throw createError({ statusCode: 400, message: 'Validation error' })

  const keyed = parsed.data.urls.map(url => ({ url, key: listingKey(url) }))
  const found = await findImported(keyed.flatMap(k => k.key ? [k.key] : []))
  const result: Record<string, { id: number, name: string, stage: string, is_archived: boolean, asking_price: number | null } | null> = {}
  for (const { url, key } of keyed) {
    const row = key && found.get(key.canonical)
    result[url] = row ? { id: row.id, name: row.name, stage: row.stage, is_archived: row.is_archived, asking_price: row.asking_price } : null
  }
  return { user: session.user.username ?? null, listings: result }
})
