// Flippa: listing pages are flippa.com/<number>-<slug>. Signed in (premium), they also show the financials and
// traffic; whatever is on the page is captured, and the listing text goes to the CRM so its AI can read the rest.
(() => {
  const A = window.__acquiredesk
  const LISTING_RE = /^https?:\/\/(?:www\.)?flippa\.com\/(\d{5,})(?=[-/?#]|$)/i

  // Labels Flippa shows next to a value. More specific labels first: "Monthly Profit" before "Profit Margin".
  const LABELS = [
    'Asking Price', 'Current Bid', 'Buy It Now', 'Starting Bid', 'Reserve',
    'Monthly Profit', 'Monthly Revenue', 'Monthly Net Profit', 'Annual Profit', 'Annual Revenue', 'Annual Net Profit',
    'Net Profit (TTM)', 'Revenue (TTM)', 'TTM Revenue', 'TTM Profit', 'Gross Revenue', 'Total Revenue', 'Total Expenses',
    'Profit Margin', 'Profit Multiple', 'Revenue Multiple', 'Multiple',
    'Site Age', 'Business Age', 'Date Established', 'Established', 'Listed', 'Date Listed', 'Ends', 'Auction Ends',
    'Business Location', 'Location', 'Industry', 'Niche', 'Business Model', 'Monetization', 'Monetisation', 'Platform',
    'Site Type', 'Type', 'Team Size', 'Employees', 'Hours Per Week', 'Hours per week required',
    'Monthly Page Views', 'Page Views', 'Monthly Visitors', 'Unique Visitors', 'Monthly Users', 'Traffic',
    'Subscribers', 'Customers', 'Active Subscriptions', 'Inventory', 'Inventory Value', 'Excludes',
    'Reason for Selling', 'Seller Financing', 'Seller Support', 'Assets Included', 'Includes',
  ]

  function kind() {
    if (LISTING_RE.test(location.href)) return 'listing'
    return listingLinks().length ? 'list' : null
  }

  /** Listing links on a search, watchlist or dashboard page */
  function listingLinks() {
    const found = new Map()
    for (const a of document.querySelectorAll('a[href]')) {
      const m = LISTING_RE.exec(a.href)
      if (!m || found.has(m[1])) continue
      const card = a.closest('li[id^="listing-"], [data-listing-id], article, li') || a
      // The card heading is the type ("Ecommerce | Home and Garden"); the seller's headline is the longest line
      const headline = A.lines(card).filter(l => l.length >= 30 && l.length <= 300).sort((x, y) => y.length - x.length)[0]
      const title = headline || A.clean(a.innerText) || A.clean(card.querySelector('h2,h3,h4,h5')?.innerText) || `Listing ${m[1]}`
      found.set(m[1], { url: `https://flippa.com/${m[1]}`, id: m[1], title: title.slice(0, 200) })
    }
    const current = LISTING_RE.exec(location.href)?.[1]
    if (current) found.delete(current)
    return [...found.values()]
  }

  /** The text under the "About the Business" (or similar) heading */
  function description() {
    const headings = [...document.querySelectorAll('h1,h2,h3,h4,h5,div,span,p')]
      .filter(el => /^(about the business|business overview|description|summary)$/i.test(A.clean(el.innerText)))
    for (const h of headings) {
      let box = h.parentElement
      for (let i = 0; box && i < 3; i++, box = box.parentElement) {
        const text = A.clean(box.innerText.replace(h.innerText, ''))
        if (text.length > 150) return box.innerText.replace(h.innerText, '').trim().slice(0, 20_000)
      }
    }
    return null
  }

  async function extract() {
    const m = LISTING_RE.exec(location.href)
    if (!m) throw new Error('Not a Flippa listing page')
    // Premium financials sit behind tabs and "show table" toggles
    await A.reveal([/^financials?$/i, /^p&l$/i, /^(view|show) (as )?table$/i, /^table( view)?$/i, /^show more$/i, /^read more$/i])

    const ld = A.jsonLd()
    const product = ld.find(x => x['@type'] === 'Product') || {}
    const text = A.lines(document.querySelector('main') || document.body)
    const facts = A.labelledValues(text, LABELS)
    const fact = l => A.factValue(facts, l)

    const offerPrice = product.offers?.price != null ? Number(product.offers.price) : null
    const asking = offerPrice || A.parseMoney(fact('Asking Price') || fact('Buy It Now') || fact('Current Bid'))
    const monthlyProfit = A.parseMoney(fact('Monthly Net Profit') || fact('Monthly Profit'))
    const monthlyRevenue = A.parseMoney(fact('Monthly Revenue'))
    const annualProfit = A.parseMoney(fact('Annual Net Profit') || fact('Annual Profit') || fact('Net Profit (TTM)') || fact('TTM Profit'))
    const annualRevenue = A.parseMoney(fact('Annual Revenue') || fact('Revenue (TTM)') || fact('TTM Revenue'))

    // "Ecommerce Store | Health and Beauty" appears as the og:title prefix and above the title
    const ogTitle = document.querySelector('meta[property="og:title"]')?.content || ''
    const typeLine = ogTitle.split(' - ')[0]
    const hints = [product.category, ...typeLine.split('|'), fact('Business Model'), fact('Monetization'), fact('Industry'), fact('Type'), fact('Site Type')]
      .map(A.clean).filter(Boolean)

    const name = A.clean(product.name || document.querySelector('h1')?.innerText || document.title.replace(/\|.*$/, ''))
    const currency = product.offers?.priceCurrency
    if (currency && currency !== 'USD') facts.unshift({ label: 'Currency', value: currency })

    const embedded = A.embeddedData()
    return {
      listing_url: `https://flippa.com/${m[1]}`,
      name: name.slice(0, 255) || `Flippa listing ${m[1]}`,
      category_hints: [...new Set(hints)],
      asking_price: asking,
      trailing_12m_revenue: annualRevenue,
      trailing_12m_profit: annualProfit,
      monthly_revenue: monthlyRevenue,
      monthly_profit: monthlyProfit,
      date_listed: null,
      description: description() || product.description || null,
      facts,
      monthly: [],
      tables: A.tables(),
      page_text: A.pageText() + (embedded ? `\n\n--- Data embedded in the page (charts) ---\n${embedded}` : ''),
    }
  }

  A.register({ name: 'flippa', kind, extract, collect: async () => listingLinks() })
})()
