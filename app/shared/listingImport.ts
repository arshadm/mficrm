import { z } from 'zod'
import { BusinessStageEnum, type BusinessCategoryEnum } from '~/shared/schemas'

// Listings sent by the browser extension (extension/, epic mficrm-a79) from Flippa and Empire Flippers. The
// extension only reads the page: mapping to CRM fields (category, trailing figures) happens on the server.

export const LISTING_SOURCES = {
  flippa: { label: 'Flippa', pattern: /^https?:\/\/(?:www\.)?flippa\.com\/(\d{5,})(?=[-/?#]|$)/i, canonical: (id: string) => `https://flippa.com/${id}` },
  empireflippers: { label: 'Empire Flippers', pattern: /^https?:\/\/(?:www\.)?empireflippers\.com\/listing\/(\d+)(?=[-/?#]|$)/i, canonical: (id: string) => `https://empireflippers.com/listing/${id}/` },
} as const
export type ListingSource = keyof typeof LISTING_SOURCES

export interface ListingKey { source: ListingSource, id: string, canonical: string }

/** The marketplace and listing number in a listing URL, or null when it isn't one we know. */
export function listingKey(url: string | null | undefined): ListingKey | null {
  if (!url) return null
  for (const [source, def] of Object.entries(LISTING_SOURCES) as [ListingSource, typeof LISTING_SOURCES[ListingSource]][]) {
    const m = def.pattern.exec(url.trim())
    if (m) return { source, id: m[1]!, canonical: def.canonical(m[1]!) }
  }
  return null
}

const money = z.number().finite().nullable().optional()

export const ListingImportSchema = z.object({
  listing_url: z.string().url().max(2000),
  name: z.string().trim().min(1).max(255),
  /** Words the page uses for the business type, e.g. "Ecommerce Store", "Amazon FBA", "SaaS" */
  category_hints: z.array(z.string().max(200)).max(30).default([]),
  asking_price: money,
  trailing_12m_revenue: money,
  trailing_12m_profit: money,
  /** Average monthly figures, used when the listing gives no annual ones */
  monthly_revenue: money,
  monthly_profit: money,
  date_listed: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  description: z.string().max(50_000).nullable().optional(),
  /** Label/value pairs shown on the listing (site age, multiples, location…) */
  facts: z.array(z.object({ label: z.string().max(200), value: z.string().max(2000) })).max(200).default([]),
  /** Monthly P&L, oldest first; month as YYYY-MM */
  monthly: z.array(z.object({
    month: z.string().regex(/^\d{4}-\d{2}$/),
    revenue: z.number().finite().nullable(),
    expenses: z.number().finite().nullable(),
    profit: z.number().finite().nullable(),
  })).max(240).default([]),
  /** Other tables on the page, as rows of cell text (the first row is usually the header) */
  tables: z.array(z.object({
    title: z.string().max(200),
    rows: z.array(z.array(z.string().max(1000)).max(50)).max(1000),
  })).max(30).default([]),
  /** The listing's visible text, kept as a document so AI summary and chat can read it */
  page_text: z.string().max(400_000).nullable().optional(),
  stage: BusinessStageEnum.optional(),
  /** Ask Claude to fill fields the page didn't give (uses the page text) */
  ai_fill: z.boolean().default(false),
})
export type ListingImport = z.infer<typeof ListingImportSchema>

export const ListingLookupSchema = z.object({ urls: z.array(z.string().max(2000)).max(500) })

type Category = z.infer<typeof BusinessCategoryEnum>

// First match wins, so the specific kinds come before the broad ones (an FBA brand usually says "eCommerce" too)
const CATEGORY_RULES: [RegExp, Category][] = [
  [/\bfba\b|amazon (store|seller|brand|fbm)|\bfbm\b/i, 'fba'],
  [/\bsaas\b|software|subscription software/i, 'saas'],
  [/\bios\b|iphone|app store/i, 'ios'],
  [/android|google play/i, 'android'],
  [/newsletter/i, 'newsletter'],
  [/marketplace/i, 'marketplace'],
  [/agency|services?\b|lead gen/i, 'agency'],
  [/e-?commerce|shopify|dropship|online store|\bstore\b|\bbrand\b|\bdtc\b/i, 'ecommerce'],
  [/content|blog|website|display advertising|adsense|affiliate|amazon associates|youtube|info product/i, 'content'],
]

/** The CRM category for the words a listing uses, or "other". */
export function mapCategory(hints: string[]): Category {
  const text = hints.join(' | ')
  return CATEGORY_RULES.find(([re]) => re.test(text))?.[1] ?? 'other'
}
