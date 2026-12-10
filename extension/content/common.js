// Shared page-reading helpers for the site scripts (flippa.js, empireflippers.js). Content scripts can't be ES
// modules, so this file defines one global the site script fills in with register().
(() => {
  if (window.__acquiredesk) return

  const clean = s => (s || '').replace(/ /g, ' ').replace(/[ \t]+/g, ' ').trim()

  /** Visible text of an element as trimmed, non-empty lines */
  function lines(root = document.body) {
    return (root?.innerText || '').split('\n').map(clean).filter(Boolean)
  }

  /** "$1,234", "USD $4.9M", "(1,234)", "-$500 /mo" → number, or null */
  function parseMoney(text) {
    if (text == null) return null
    const t = String(text).replace(/[,\s]/g, '')
    const m = /(-)?\(?[^\d-]*(-)?(\d+(?:\.\d+)?)([kmb](?![a-z]))?/i.exec(t)
    if (!m) return null
    const scale = { k: 1e3, m: 1e6, b: 1e9 }[(m[4] || '').toLowerCase()] || 1
    const negative = !!(m[1] || m[2] || /^\(.*\)$/.test(t))
    return (negative ? -1 : 1) * Number(m[3]) * scale
  }

  // Link and button text that follows a label where a value would be
  const JUNK = /^(learn more|read more|show more|more info|help|view .*|sign .*|log ?in.*|unlock.*|upgrade.*|\?|—|-|n\/a)$/i

  /**
   * Label/value pairs from the page text: a known label on one line and its value on the next, or "Label: value".
   * `labels` are matched case-insensitively against the whole line.
   */
  function labelledValues(textLines, labels) {
    const facts = []
    const seen = new Set()
    for (let i = 0; i < textLines.length; i++) {
      const line = textLines[i]
      for (const label of labels) {
        // The label alone on its line (value on the next), or "Label: value"; a sentence starting with it is neither
        const re = new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s*\\([^)]*\\))?\\s*(?::\\s*(.*))?$`, 'i')
        const m = re.exec(line)
        if (!m) continue
        const value = clean(m[1]) || textLines[i + 1] || ''
        const key = label.toLowerCase()
        const isLabel = labels.some(l => l.toLowerCase() === value.toLowerCase())
        if (value && value.length < 300 && !seen.has(key) && !isLabel && !JUNK.test(value)) {
          seen.add(key)
          facts.push({ label, value })
        }
        break
      }
    }
    return facts
  }

  function factValue(facts, label) {
    return facts.find(f => f.label.toLowerCase() === label.toLowerCase())?.value ?? null
  }

  /** The nearest heading before an element, for naming a table */
  function headingFor(el) {
    const caption = el.querySelector('caption')?.innerText || el.getAttribute('aria-label')
    if (caption) return clean(caption)
    let node = el
    for (let depth = 0; node && depth < 6; depth++, node = node.parentElement) {
      let prev = node.previousElementSibling
      while (prev) {
        const h = prev.matches('h1,h2,h3,h4,h5,h6') ? prev : prev.querySelector('h1,h2,h3,h4,h5,h6')
        if (h && clean(h.innerText)) return clean(h.innerText).slice(0, 80)
        prev = prev.previousElementSibling
      }
    }
    return 'table'
  }

  /** Visible tables as rows of cell text */
  function tables(root = document) {
    return [...root.querySelectorAll('table')]
      .filter(t => t.offsetParent !== null || t.getClientRects().length)
      .map(t => ({
        title: headingFor(t),
        rows: [...t.rows].map(r => [...r.cells].map(c => clean(c.innerText).slice(0, 1000)).slice(0, 50))
          .filter(r => r.some(Boolean)).slice(0, 1000),
      }))
      .filter(t => t.rows.length > 1)
      .slice(0, 30)
  }

  /** JSON-LD objects on the page, flattened out of @graph */
  function jsonLd() {
    const out = []
    for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const data = JSON.parse(s.textContent)
        for (const item of [data].flat()) out.push(...(item['@graph'] || [item]))
      } catch { /* not JSON */ }
    }
    return out
  }

  /**
   * Data the page keeps in attributes for its charts (Stimulus `data-…-value`, `data-props`…): JSON with numbers in
   * it. Kept as text for the AI, since chart figures often aren't anywhere in the visible text.
   */
  function embeddedData(limit = 60_000) {
    const chunks = []
    let size = 0
    for (const el of document.querySelectorAll('*')) {
      for (const attr of el.attributes) {
        if (!/^data-.*(value|props|data|chart|series)s?$/i.test(attr.name)) continue
        const v = attr.value.trim()
        if (v.length < 40 || !/^[[{]/.test(v) || !/\d/.test(v)) continue
        try { JSON.parse(v) } catch { continue }
        const chunk = `${attr.name}: ${v.slice(0, 20_000)}`
        if (size + chunk.length > limit) return chunks.join('\n')
        chunks.push(chunk)
        size += chunk.length
      }
    }
    return chunks.join('\n')
  }

  /** The page's readable text, without the navigation */
  function pageText(root) {
    const el = root || document.querySelector('main') || document.body
    return lines(el).join('\n').slice(0, 300_000)
  }

  const sleep = ms => new Promise(r => setTimeout(r, ms))

  /** Clicks in-page tabs and toggles that reveal financial data (never links that leave the page) */
  async function reveal(patterns) {
    let clicked = 0
    for (const el of document.querySelectorAll('button, [role="tab"], a[href^="#"], summary')) {
      const text = clean(el.innerText)
      if (!text || text.length > 40 || !patterns.some(p => p.test(text))) continue
      if (el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-expanded') === 'true') continue
      el.click()
      clicked++
      await sleep(400)
    }
    if (clicked) await sleep(1200)
    return clicked
  }

  let site = null
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!site) return
    const run = async () => {
      if (msg.type === 'page-info') return { site: site.name, kind: site.kind(), url: location.href }
      if (msg.type === 'extract') return site.extract()
      if (msg.type === 'collect') return site.collect()
      return null
    }
    run().then(result => sendResponse({ ok: true, result }), err => sendResponse({ ok: false, error: String(err?.message || err) }))
    return true
  })

  window.__acquiredesk = {
    clean, lines, parseMoney, labelledValues, factValue, tables, jsonLd, embeddedData, pageText, reveal, sleep,
    /** The site script: { name, kind() → 'listing' | 'list' | null, extract(), collect() } */
    register(s) { site = s },
  }
})()
