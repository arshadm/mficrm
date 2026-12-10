// Empire Flippers: listing pages are empireflippers.com/listing/<number>/. The figures and monthly P&L come from
// EF's public listings API (the background script fetches it); the page adds whatever is shown to a signed-in,
// unlocked buyer, as text for the CRM's AI.
(() => {
  const A = window.__acquiredesk
  const LISTING_RE = /^https?:\/\/(?:www\.)?empireflippers\.com\/listing\/(\d+)(?=[-/?#]|$)/i

  function kind() {
    if (LISTING_RE.test(location.href)) return 'listing'
    return listingLinks().length ? 'list' : null
  }

  function listingLinks() {
    const found = new Map()
    for (const a of document.querySelectorAll('a[href]')) {
      const m = LISTING_RE.exec(a.href)
      if (!m || found.has(m[1])) continue
      // Marketplace cards have no headline: describe them by niche, monetization, price and status
      const card = a.closest('.listing-item, article, li') || a
      const line = A.lines(card)
      const after = label => line[line.findIndex(l => l.toLowerCase() === label) + 1]
      const niche = card.querySelector('.top-info-niches')?.innerText
      const parts = [
        `#${m[1]}`,
        A.clean(niche).replace(/^niches?:?\s*/i, ''),
        line.includes('Monetization') && after('monetization'),
        line.includes('Price') && after('price'),
        A.clean(card.querySelector('.listing-status')?.innerText),
      ].filter(Boolean)
      const title = A.clean(card.querySelector('h2,h3,h4,h5')?.innerText) || [...new Set(parts)].join(' · ')
      found.set(m[1], { url: `https://empireflippers.com/listing/${m[1]}/`, id: m[1], title: title.slice(0, 200) })
    }
    const current = LISTING_RE.exec(location.href)?.[1]
    if (current) found.delete(current)
    return [...found.values()]
  }

  async function extract() {
    const m = LISTING_RE.exec(location.href)
    if (!m) throw new Error('Not an Empire Flippers listing page')
    await A.reveal([/^(read|show) more$/i, /^financials?$/i, /^(view|show) (as )?table$/i])
    // Only the page's own parts; the background merges in the API data
    return {
      listing_number: m[1],
      listing_url: `https://empireflippers.com/listing/${m[1]}/`,
      name: A.clean(document.querySelector('h1')?.innerText) || null,
      tables: A.tables(),
      page_text: A.pageText(),
    }
  }

  A.register({ name: 'empireflippers', kind, extract, collect: async () => listingLinks() })
})()
