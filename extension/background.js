// AcquireDesk listing importer: service worker. Talks to the CRM with the browser's own session cookie (sign in to
// the CRM in this browser; no API key), fetches Empire Flippers' public API, and runs bulk imports.

const DEFAULTS = {
  crmUrl: 'https://crm.mfitrading.co.uk',
  stage: 'initial_interest',
  aiFill: false,
  updateExisting: true,
  // Pause between listings in a bulk Flippa import, so it reads like someone browsing
  delayMinSec: 5,
  delayMaxSec: 10,
  // …and a longer break after every batch, on both sites
  batchSize: 10,
  batchPauseMinSec: 60,
  batchPauseMaxSec: 120,
}

async function settings() {
  const s = await chrome.storage.sync.get(DEFAULTS)
  return { ...s, crmUrl: s.crmUrl.replace(/\/+$/, '') }
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

// ---------------------------------------------------------------------------------------------------------------
// CRM

class CrmError extends Error {
  constructor(message, status) {
    super(message)
    this.status = status
  }
}

async function crm(path, body) {
  const { crmUrl } = await settings()
  let res
  try {
    res = await fetch(`${crmUrl}${path}`, {
      method: body ? 'POST' : 'GET',
      credentials: 'include',
      headers: body ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch {
    throw new CrmError(`Can't reach the CRM at ${crmUrl}. Check the address in the extension's settings.`, 0)
  }
  if (res.status === 401) throw new CrmError('Not signed in to the CRM. Open it in this browser and sign in.', 401)
  const data = await res.json().catch(() => null)
  if (!res.ok) throw new CrmError(data?.message || data?.statusMessage || `CRM error ${res.status}`, res.status)
  return data
}

// ---------------------------------------------------------------------------------------------------------------
// Empire Flippers API (public, no key)

async function efListing(number) {
  const res = await fetch(`https://api.empireflippers.com/api/v1/listings/list?listing_number=${encodeURIComponent(number)}&limit=1`)
  if (!res.ok) throw new Error(`Empire Flippers API error ${res.status}`)
  const data = await res.json()
  const listing = data?.data?.listings?.find(l => String(l.listing_number) === String(number))
  if (!listing) throw new Error(`Listing #${number} isn't in the Empire Flippers API (it may be sold or private)`)
  return listing
}

const decode = s => String(s ?? '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
const money = n => n == null || n === '' ? null : Number(n)

/** An EF API listing (plus anything read from its page) as an import for the CRM */
function efToImport(l, page) {
  const list = (label, items) => items?.length ? `${label}:\n${items.map(i => `- ${decode(i)}`).join('\n')}` : ''
  const facts = [
    ['Listing number', `#${l.listing_number}`],
    ['Status', l.listing_status],
    ['Monetization', l.monetizations?.map(m => m.monetization).join(', ')],
    ['Niche', l.niches?.map(n => n.niche).join(', ')],
    ['Monthly multiple', l.listing_multiple != null ? `${l.listing_multiple}x ${l.listing_multiple_type || ''}`.trim() : null],
    ['Annual multiple', l.annual_listing_multiple != null ? `${l.annual_listing_multiple}x` : null],
    ['Average monthly revenue', l.average_monthly_gross_revenue != null ? `$${Number(l.average_monthly_gross_revenue).toLocaleString('en-US')}` : null],
    ['Average monthly net profit', l.average_monthly_net_profit != null ? `$${Number(l.average_monthly_net_profit).toLocaleString('en-US')}` : null],
    ['Profit margin', l.profit_margin != null ? `${l.profit_margin}%` : null],
    ['Revenue trend', l.gross_revenue_trend_percent != null ? `${l.gross_revenue_trend_percent}% over ${l.gross_revenue_trend_percent_months} months` : null],
    ['Profit trend', l.net_profit_trend_percent != null ? `${l.net_profit_trend_percent}% over ${l.net_profit_trend_percent_months} months` : null],
    ['First made money', l.first_made_money_at],
    ['Hours per week', l.hours_worked_per_week],
    ['Country', (l.countries?.length ? l.countries : [l.country]).filter(Boolean).join(', ')],
    ['Customer type', l.customer_type],
    ['COGS', l.cogs_percent != null ? `${l.cogs_percent}%` : null],
    ['TACoS', l.tacos_percent != null ? `${l.tacos_percent}%` : null],
    ['MRR', l.mrr != null ? `$${Number(l.mrr).toLocaleString('en-US')}` : null],
    ['Churn', l.churn_percent != null ? `${l.churn_percent}%` : null],
    ['Amazon SKUs', l.amazon_sku_count],
    ['Trademark', l.has_trademark != null ? (l.has_trademark ? 'Yes' : 'No') : null],
    ['Platforms', l.sites?.map(s => s.platform).filter(Boolean).join(', ')],
    ['Data providers', l.data_providers?.join(', ')],
    ['Reason for sale', decode(l.reason_for_sale)],
    ['Seller support', decode(l.seller_support)],
    ['Days on marketplace', l.days_on_marketplace],
  ].filter(([, v]) => v != null && v !== '').map(([label, value]) => ({ label, value: String(value).slice(0, 2000) }))

  const apiText = [
    `${decode(l.public_title)} (Empire Flippers #${l.listing_number})`,
    decode(l.summary),
    facts.map(f => `${f.label}: ${f.value}`).join('\n'),
    list('Opportunities', l.opportunities),
    list('Risks', l.risks),
    list('Work required', l.work_required),
    list('Assets included', l.assets_included),
    l.expert_analysis ? `Expert analysis:\n${decode(l.expert_analysis)}` : '',
  ].filter(Boolean).join('\n\n')

  return {
    listing_url: `https://empireflippers.com/listing/${l.listing_number}/`,
    name: decode(l.public_title).slice(0, 255) || `Empire Flippers #${l.listing_number}`,
    category_hints: [...(l.monetizations || []).map(m => m.monetization), ...(l.sites || []).map(s => s.platform)].filter(Boolean),
    asking_price: l.unpriced ? null : money(l.listing_price),
    trailing_12m_revenue: money(l.average_annual_gross_revenue),
    trailing_12m_profit: money(l.average_annual_net_profit),
    monthly_revenue: money(l.average_monthly_gross_revenue),
    monthly_profit: money(l.average_monthly_net_profit),
    date_listed: l.first_listed_at ? l.first_listed_at.slice(0, 10) : null,
    description: decode(l.summary) || null,
    facts,
    monthly: (l.metrics || []).map(m => ({
      month: m.month.slice(0, 7),
      revenue: money(m.gross_revenue),
      expenses: money(m.expenses),
      profit: money(m.net_profit),
    })).sort((a, b) => a.month.localeCompare(b.month)),
    tables: page?.tables || [],
    page_text: [apiText, page?.page_text ? `--- Listing page ---\n${page.page_text}` : ''].filter(Boolean).join('\n\n').slice(0, 400_000),
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Reading pages

/** Sends a message to the site script in a tab, injecting it first if the tab was open before the extension */
async function toTab(tabId, msg, tries = 10) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await chrome.tabs.sendMessage(tabId, msg)
      if (res?.ok) return res.result
      if (res && !res.ok) throw new Error(res.error)
    } catch (err) {
      if (err?.message && !/Receiving end does not exist|Could not establish connection|message port closed/i.test(err.message)) throw err
      if (i === 1) await inject(tabId).catch(() => {})
    }
    await sleep(500)
  }
  throw new Error('This page isn\'t responding. Reload it and try again.')
}

async function inject(tabId) {
  const tab = await chrome.tabs.get(tabId)
  const site = /empireflippers\.com/.test(tab.url) ? 'empireflippers' : /flippa\.com/.test(tab.url) ? 'flippa' : null
  if (!site) return
  await chrome.scripting.executeScript({ target: { tabId }, files: ['content/common.js', `content/${site}.js`] })
}

function siteOf(url) {
  if (/^https:\/\/(www\.)?flippa\.com\//i.test(url || '')) return 'flippa'
  if (/^https:\/\/(www\.)?empireflippers\.com\//i.test(url || '')) return 'empireflippers'
  return null
}

/** The import for the listing open in a tab */
async function extractFromTab(tabId) {
  const tab = await chrome.tabs.get(tabId)
  const site = siteOf(tab.url)
  if (!site) throw new Error('Not a Flippa or Empire Flippers page')
  const page = await toTab(tabId, { type: 'extract' })
  if (site === 'empireflippers') return efToImport(await efListing(page.listing_number), page)
  return page
}

// ---------------------------------------------------------------------------------------------------------------
// Bulk import: one listing at a time; Flippa listings open in a background tab, Empire Flippers come from the API

const IDLE = { running: false, total: 0, done: 0, created: 0, updated: 0, unchanged: 0, skipped: 0, failed: 0, current: null, errors: [], finishedAt: null }

async function bulkState() {
  return (await chrome.storage.session.get({ bulk: IDLE })).bulk
}
async function setBulk(patch) {
  const next = { ...(await bulkState()), ...patch }
  await chrome.storage.session.set({ bulk: next })
  return next
}

let stopRequested = false
let bulkRunning = false

async function runBulk(items) {
  const opts = await settings()
  stopRequested = false
  await setBulk({ ...IDLE, running: true, total: items.length, queue: items })
  let consecutiveFailures = 0

  for (let i = 0; i < items.length; i++) {
    if (stopRequested) break
    const item = items[i]
    await setBulk({ current: item.title || item.url })
    let tabId = null
    try {
      let payload
      if (siteOf(item.url) === 'empireflippers') {
        payload = efToImport(await efListing(item.id))
      } else {
        const tab = await chrome.tabs.create({ url: item.url, active: false })
        tabId = tab.id
        await waitForLoad(tabId)
        await sleep(1500)
        payload = await toTab(tabId, { type: 'extract' }, 20)
      }
      const result = await crm('/api/import/listing', { ...payload, stage: opts.stage, ai_fill: opts.aiFill })
      const s = await bulkState()
      await setBulk(result.created ? { created: s.created + 1 } : result.changed ? { updated: s.updated + 1 } : { unchanged: s.unchanged + 1 })
      consecutiveFailures = 0
    } catch (err) {
      const s = await bulkState()
      await setBulk({ failed: s.failed + 1, errors: [...s.errors, `${item.title || item.url}: ${err.message}`].slice(-20) })
      // Signed out, or Flippa is showing a challenge page: no point carrying on
      if (err.status === 401 || ++consecutiveFailures >= 3) {
        await setBulk({ errors: [...(await bulkState()).errors, 'Stopped after repeated failures.'] })
        break
      }
    } finally {
      if (tabId) chrome.tabs.remove(tabId).catch(() => {})
      const s = await bulkState()
      await setBulk({ done: s.done + 1 })
    }
    if (i === items.length - 1 || stopRequested) break
    const endOfBatch = opts.batchSize > 0 && (i + 1) % opts.batchSize === 0
    if (endOfBatch) {
      await pause(between(opts.batchPauseMinSec, opts.batchPauseMaxSec), 'Pausing between batches')
    } else if (siteOf(item.url) === 'flippa') {
      await pause(between(opts.delayMinSec, opts.delayMaxSec))
    } else {
      await sleep(800)
    }
  }
  await setBulk({ running: false, current: null, queue: null, finishedAt: Date.now(), stopped: stopRequested })
}

/** Seconds, random between min and max */
function between(min, max) {
  return min + Math.random() * Math.max(0, max - min)
}

/**
 * Waits, ending early on Stop. Long waits show a countdown in the popup; the state writes also keep Chrome from
 * stopping the worker, which it does after 30 s without extension activity.
 */
async function pause(seconds, label = null) {
  const until = Date.now() + seconds * 1000
  if (label) await setBulk({ pausedUntil: until, pauseLabel: label })
  while (!stopRequested && Date.now() < until) {
    await sleep(Math.min(5000, until - Date.now()))
    if (label) await setBulk({ pausedUntil: until })
  }
  if (label) await setBulk({ pausedUntil: null, pauseLabel: null })
}

function waitForLoad(tabId, timeoutMs = 45_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener)
      reject(new Error('The listing took too long to load'))
    }, timeoutMs)
    function listener(id, info) {
      if (id === tabId && info.status === 'complete') {
        clearTimeout(timer)
        chrome.tabs.onUpdated.removeListener(listener)
        resolve()
      }
    }
    chrome.tabs.onUpdated.addListener(listener)
    chrome.tabs.get(tabId).then((t) => {
      if (t.status === 'complete') listener(tabId, { status: 'complete' })
    }).catch(() => {})
  })
}

// A worker restarted mid-run (Chrome stops idle workers) leaves the state saying "running": mark it stopped
chrome.runtime.onStartup.addListener(() => chrome.storage.session.set({ bulk: IDLE }))
bulkState().then((s) => {
  if (s.running && !bulkRunning) setBulk({ running: false, current: null, errors: [...s.errors, 'Interrupted. Start it again to continue; listings already imported are skipped.'] })
})

// ---------------------------------------------------------------------------------------------------------------
// Messages from the popup

const handlers = {
  async status() {
    const { crmUrl } = await settings()
    try {
      const session = await crm('/api/_auth/session')
      return { crmUrl, signedIn: !!session?.user, user: session?.user?.username || null }
    } catch (err) {
      return { crmUrl, signedIn: false, error: err.message, status: err.status }
    }
  },
  async pageInfo({ tabId }) {
    const tab = await chrome.tabs.get(tabId)
    if (!siteOf(tab.url)) return { site: null }
    return toTab(tabId, { type: 'page-info' }, 4)
  },
  async preview({ tabId }) {
    const payload = await extractFromTab(tabId)
    const lookup = await crm('/api/import/lookup', { urls: [payload.listing_url] })
    return { payload, existing: lookup.listings[payload.listing_url] }
  },
  async import({ payload, stage, aiFill }) {
    return crm('/api/import/listing', { ...payload, stage, ai_fill: !!aiFill })
  },
  async collect({ tabId }) {
    const items = await toTab(tabId, { type: 'collect' })
    const lookup = items.length ? await crm('/api/import/lookup', { urls: items.map(i => i.url) }) : { listings: {} }
    return items.map(i => ({ ...i, existing: lookup.listings[i.url] || null }))
  },
  async bulkStart({ items }) {
    if (bulkRunning) throw new Error('An import is already running')
    bulkRunning = true
    runBulk(items).finally(() => { bulkRunning = false })
    return true
  },
  async bulkStop() {
    stopRequested = true
    return true
  },
  bulkState,
  async bulkClear() {
    if (!bulkRunning) await chrome.storage.session.set({ bulk: IDLE })
    return true
  },
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // Only the extension's own pages (popup, options) may drive it
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(''))) return
  const handler = handlers[msg?.type]
  if (!handler) return
  Promise.resolve(handler(msg)).then(
    result => sendResponse({ ok: true, result }),
    err => sendResponse({ ok: false, error: err.message, status: err.status }),
  )
  return true
})
