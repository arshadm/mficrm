/* global STAGES */
const $ = id => document.getElementById(id)
const show = (el, on = true) => (typeof el === 'string' ? $(el) : el).classList.toggle('hidden', !on)

async function send(type, data = {}) {
  const res = await chrome.runtime.sendMessage({ type, ...data })
  if (!res?.ok) {
    const err = new Error(res?.error || 'The extension did not answer')
    err.status = res?.status
    throw err
  }
  return res.result
}

const fmt = n => n == null ? '—' : n >= 1e6 ? `$${(n / 1e6).toFixed(2).replace(/\.?0+$/, '')}M` : n >= 1e4 ? `$${Math.round(n / 1e3)}K` : `$${Math.round(n).toLocaleString('en-US')}`
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

let settings = null
let tab = null

function crmLink(path) {
  return `${settings.crmUrl}${path}`
}
function openTab(url) {
  chrome.tabs.create({ url })
  window.close()
}

function fillStages(select, value) {
  select.innerHTML = Object.entries(STAGES).map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('')
  select.value = value
}

function error(msg) {
  $('error').textContent = msg
  show('error', !!msg)
}

// ---------------------------------------------------------------------------------------------------------------

async function init() {
  settings = await chrome.storage.sync.get({ crmUrl: 'https://crm.mfitrading.co.uk', stage: 'initial_interest', aiFill: false })
  settings.crmUrl = settings.crmUrl.replace(/\/+$/, '')
  $('open-crm').onclick = () => openTab(crmLink('/'))
  $('open-options').onclick = () => { chrome.runtime.openOptionsPage(); window.close() }
  fillStages($('l-stage'), settings.stage)
  fillStages($('b-stage'), settings.stage)
  $('l-ai').checked = $('b-ai').checked = !!settings.aiFill

  // popup.html?tab=<id> opens the popup for another tab (for checking it in a normal tab)
  const forced = Number(new URLSearchParams(location.search).get('tab'))
  tab = forced ? await chrome.tabs.get(forced) : (await chrome.tabs.query({ active: true, currentWindow: true }))[0]

  const status = await send('status')
  const conn = $('conn')
  if (status.signedIn) {
    conn.textContent = status.user ? `Signed in as ${status.user}` : 'Connected'
    conn.className = 'badge ok'
  } else {
    conn.textContent = status.status === 401 ? 'Signed out' : 'Offline'
    conn.className = 'badge err'
    const s = $('signin')
    s.innerHTML = status.status === 401
      ? `Sign in to <a id="signin-link">${esc(status.crmUrl)}</a> in this browser, then reopen this popup.`
      : `${esc(status.error || 'Can\'t reach the CRM.')} <a id="signin-link">Open the CRM</a>`
    show(s)
    $('signin-link').onclick = () => openTab(crmLink('/login'))
    return
  }

  // A bulk import in progress takes over the popup
  // An import in progress takes over the popup; a finished one is a dismissable summary above this page's listings
  const bulk = await send('bulkState')
  if (bulk.running) return watchProgress()
  if (bulk.finishedAt) showLastRun(bulk)

  let info = null
  try {
    info = tab?.id ? await send('pageInfo', { tabId: tab.id }) : null
  } catch {
    info = null
  }
  if (info?.kind === 'listing') return showListing()
  if (info?.kind === 'list') return showBulk(info.site)
  show('idle')
}

// ---------------------------------------------------------------------------------------------------------------
// One listing

async function showListing() {
  show('listing')
  $('l-name').textContent = 'Reading the listing…'
  $('l-import').disabled = true
  let preview
  try {
    preview = await send('preview', { tabId: tab.id })
  } catch (err) {
    show('listing', false)
    return error(err.message)
  }
  const { payload, existing } = preview
  const isEf = payload.listing_url.includes('empireflippers.com')
  $('l-source').textContent = isEf ? 'Empire Flippers' : 'Flippa'
  $('l-name').textContent = payload.name
  $('l-price').textContent = fmt(payload.asking_price)
  $('l-rev').textContent = fmt(payload.trailing_12m_revenue ?? (payload.monthly_revenue != null ? payload.monthly_revenue * 12 : null))
  $('l-profit').textContent = fmt(payload.trailing_12m_profit ?? (payload.monthly_profit != null ? payload.monthly_profit * 12 : null))
  const extras = [
    payload.monthly?.length && `${payload.monthly.length} months of P&L`,
    payload.tables?.length && `${payload.tables.length} table${payload.tables.length > 1 ? 's' : ''}`,
    payload.facts?.length && `${payload.facts.length} details`,
  ].filter(Boolean)
  $('l-extra').textContent = extras.length ? `Found ${extras.join(', ')}.` : ''
  if (payload.trailing_12m_revenue == null && payload.monthly_revenue == null && !payload.monthly?.length) {
    $('l-extra').textContent += ' No revenue figure on the page: tick “Fill missing fields with AI” to read it from the description.'
  }

  if (existing) {
    const e = $('l-existing')
    e.innerHTML = `<span class="badge warn">Already in CRM</span> <a id="l-open">${esc(existing.name)}</a> · ${esc(STAGES[existing.stage] || existing.stage)}${existing.is_archived ? ' · archived' : ''}`
    show(e)
    $('l-open').onclick = () => openTab(crmLink(`/businesses/${existing.id}`))
    show('l-stage-row', false)
    $('l-import').textContent = 'Update from listing'
  }

  $('l-import').disabled = false
  $('l-import').onclick = async () => {
    $('l-import').disabled = true
    $('l-import').textContent = $('l-ai').checked ? 'Sending (AI may take a minute)…' : 'Sending…'
    error('')
    try {
      const r = await send('import', { payload, stage: $('l-stage').value, aiFill: $('l-ai').checked })
      const out = $('l-result')
      const lines = [
        ...r.changes.map(esc),
        ...r.warnings.map(w => `⚠ ${esc(w)}`),
        ...r.ai_notes.map(n => `AI: ${esc(n)}`),
      ]
      out.className = `msg ${r.warnings.length ? 'warn' : 'ok'}`
      out.innerHTML = `${r.created ? 'Added to the CRM.' : r.changed ? 'Updated in the CRM.' : 'Nothing has changed since the last import.'} <a id="l-goto">Open</a>${lines.length ? `<ul>${lines.map(l => `<li>${l}</li>`).join('')}</ul>` : ''}`
      $('l-goto').onclick = () => openTab(crmLink(`/businesses/${r.id}`))
      show('l-import', false)
    } catch (err) {
      error(err.message)
      $('l-import').disabled = false
      $('l-import').textContent = existing ? 'Update from listing' : 'Add to CRM'
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Search pages

async function showBulk(site) {
  show('bulk')
  $('b-summary').textContent = 'Finding listings…'
  let items
  try {
    items = await send('collect', { tabId: tab.id })
  } catch (err) {
    show('bulk', false)
    return error(err.message)
  }
  if (!items.length) {
    show('bulk', false)
    return show('idle')
  }
  const known = items.filter(i => i.existing).length
  $('b-summary').textContent = `${items.length} listing${items.length > 1 ? 's' : ''}, ${known} already in the CRM.`
  $('b-note').textContent = site === 'flippa'
    ? 'Each Flippa listing opens in a background tab while it is read, a few seconds apart, using your Flippa sign-in.'
    : 'Empire Flippers listings are read from their public listings API.'
  const { batchSize = 10, batchPauseMinSec = 60, batchPauseMaxSec = 120 } = await chrome.storage.sync.get(['batchSize', 'batchPauseMinSec', 'batchPauseMaxSec'])
  if (batchSize > 0) $('b-note').textContent += ` After every ${batchSize}, it pauses ${batchPauseMinSec === batchPauseMaxSec ? batchPauseMinSec : `${batchPauseMinSec}–${batchPauseMaxSec}`} s.`

  $('b-list').innerHTML = items.map((i, n) => `
    <label>
      <input type="checkbox" data-n="${n}" ${i.existing ? '' : 'checked'}>
      <span class="t" title="${esc(i.title)}">${esc(i.title)}</span>
      ${i.existing ? `<span class="badge warn" title="${esc(i.existing.name)}">In CRM</span>` : ''}
    </label>`).join('')
  const boxes = [...$('b-list').querySelectorAll('input')]
  const count = () => {
    const n = boxes.filter(b => b.checked).length
    $('b-count').textContent = `${n} selected`
    $('b-start').disabled = !n
    $('b-start').textContent = n ? `Import ${n} listing${n > 1 ? 's' : ''}` : 'Import selected'
  }
  boxes.forEach(b => b.addEventListener('change', count))
  $('b-all').onclick = () => { boxes.forEach((b, n) => { b.checked = !items[n].existing }); count() }
  $('b-none').onclick = () => { boxes.forEach((b) => { b.checked = false }); count() }
  count()

  $('b-start').onclick = async () => {
    const chosen = boxes.filter(b => b.checked).map(b => items[Number(b.dataset.n)])
    // Bulk runs use the stored settings, so save this run's choices there
    await chrome.storage.sync.set({ stage: $('b-stage').value, aiFill: $('b-ai').checked })
    try {
      await send('bulkStart', { items: chosen.map(({ url, id, title }) => ({ url, id, title })) })
    } catch (err) {
      return error(err.message)
    }
    show('bulk', false)
    watchProgress()
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Progress

function counts(s) {
  return `${s.created} added · ${s.updated} updated · ${s.unchanged} unchanged · ${s.failed} failed`
}

/** The last bulk import's result, until dismissed */
function showLastRun(s) {
  const box = $('last-run')
  box.className = `msg ${s.failed || s.stopped ? 'warn' : 'ok'}`
  box.innerHTML = `<div class="row"><span style="flex:1"><b>Last import ${s.stopped ? 'stopped' : 'finished'}:</b> ${esc(counts(s))}</span><a id="last-run-dismiss">Dismiss</a></div>`
    + (s.errors.length ? `<ul>${s.errors.map(e => `<li>${esc(e)}</li>`).join('')}</ul>` : '')
  show(box)
  $('last-run-dismiss').onclick = async () => {
    await send('bulkClear')
    show(box, false)
  }
}

async function watchProgress() {
  show('progress')
  $('p-stop').onclick = () => send('bulkStop')
  // Back to this page's listings; the result stays as a summary at the top until dismissed
  $('p-clear').onclick = () => window.location.reload()
  const render = (s) => {
    $('p-bar').max = Math.max(1, s.total)
    $('p-bar').value = s.done
    $('p-title').textContent = s.running ? `Importing ${Math.min(s.done + (s.pausedUntil ? 0 : 1), s.total)} of ${s.total}…` : s.stopped ? 'Import stopped' : 'Import finished'
    $('p-counts').textContent = counts(s)
    const paused = s.running && s.pausedUntil && s.pausedUntil > Date.now()
    $('p-current').textContent = paused
      ? `${s.pauseLabel || 'Pausing'}: next listing in ${Math.ceil((s.pausedUntil - Date.now()) / 1000)} s`
      : s.running && s.current ? s.current : ''
    $('p-errors').innerHTML = s.errors.length ? `<ul>${s.errors.map(e => `<li>${esc(e)}</li>`).join('')}</ul>` : ''
    show('p-errors', s.errors.length > 0)
    show('p-stop', s.running)
    show('p-clear', !s.running)
  }
  let last = await send('bulkState')
  render(last)
  chrome.storage.session.onChanged.addListener((changes) => {
    if (changes.bulk?.newValue) render(last = changes.bulk.newValue)
  })
  // Tick the pause countdown between state updates
  setInterval(() => { if (last.pausedUntil) render(last) }, 1000)
}

init().catch(err => error(err.message))
