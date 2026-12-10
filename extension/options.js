/* global STAGES */
const $ = id => document.getElementById(id)
const DEFAULTS = { crmUrl: 'https://crm.mfitrading.co.uk', stage: 'initial_interest', aiFill: false, delayMinSec: 5, delayMaxSec: 10, batchSize: 10, batchPauseMinSec: 60, batchPauseMaxSec: 120 }

function normalise(url) {
  const u = new URL(url.trim())
  if (!/^https?:$/.test(u.protocol)) throw new Error('Use an http(s) address')
  return u.origin
}

/** The extension can only call the CRM once Chrome has granted it that site */
async function ensurePermission(origin) {
  const origins = [`${origin}/*`]
  if (await chrome.permissions.contains({ origins })) return true
  return chrome.permissions.request({ origins })
}

async function load() {
  const s = await chrome.storage.sync.get(DEFAULTS)
  $('crmUrl').value = s.crmUrl
  $('stage').innerHTML = Object.entries(STAGES).map(([v, l]) => `<option value="${v}">${l}</option>`).join('')
  $('stage').value = s.stage
  $('aiFill').checked = s.aiFill
  $('delayMinSec').value = s.delayMinSec
  $('delayMaxSec').value = s.delayMaxSec
  $('batchSize').value = s.batchSize
  $('batchPauseMinSec').value = s.batchPauseMinSec
  $('batchPauseMaxSec').value = s.batchPauseMaxSec
}

async function save() {
  $('saved').textContent = ''
  let crmUrl
  try {
    crmUrl = normalise($('crmUrl').value)
  } catch (err) {
    $('saved').textContent = `Invalid address: ${err.message}`
    return false
  }
  if (!(await ensurePermission(crmUrl))) {
    $('saved').textContent = 'Chrome did not allow access to that address.'
    return false
  }
  const min = Math.max(2, Number($('delayMinSec').value) || DEFAULTS.delayMinSec)
  const max = Math.max(min, Number($('delayMaxSec').value) || DEFAULTS.delayMaxSec)
  const num = (id, fallback) => { const n = Number($(id).value); return Number.isFinite(n) && $(id).value !== '' ? Math.max(0, Math.round(n)) : fallback }
  const batchSize = num('batchSize', DEFAULTS.batchSize)
  const pauseMin = num('batchPauseMinSec', DEFAULTS.batchPauseMinSec)
  const pauseMax = Math.max(pauseMin, num('batchPauseMaxSec', DEFAULTS.batchPauseMaxSec))
  await chrome.storage.sync.set({
    crmUrl, stage: $('stage').value, aiFill: $('aiFill').checked, delayMinSec: min, delayMaxSec: max,
    batchSize, batchPauseMinSec: pauseMin, batchPauseMaxSec: pauseMax,
  })
  $('batchPauseMaxSec').value = pauseMax
  $('crmUrl').value = crmUrl
  $('saved').textContent = 'Saved.'
  return true
}

$('save').onclick = save
$('test').onclick = async () => {
  $('test-result').textContent = 'Testing…'
  if (!(await save())) return ($('test-result').textContent = '')
  const res = await chrome.runtime.sendMessage({ type: 'status' })
  const s = res?.result
  $('test-result').textContent = !s ? 'No answer from the extension.'
    : s.signedIn ? `Connected, signed in as ${s.user}.`
      : s.status === 401 ? 'Reached the CRM, but you are not signed in to it in this browser.'
        : s.error
}
load()
