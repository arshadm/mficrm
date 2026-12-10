# AcquireDesk listing importer (Chrome extension)

Sends business-for-sale listings from **Flippa** and **Empire Flippers** to the CRM, one at a time or a whole search
page at once.

## Install

1. Build it: `npm run extension:build` (from the repo root). This writes `extension/dist/`: just the files Chrome
   loads, checked against the manifest. Add `-- --zip` for a zip too (`extension/acquiredesk-extension-<version>.zip`).
2. Open `chrome://extensions`, turn on **Developer mode**, then **Load unpacked** → choose `extension/dist`.
3. Pin the AcquireDesk icon. Open its **Settings** if your CRM isn't `https://crm.mfitrading.co.uk` (for local
   development use `http://localhost:3000`), then **Test connection**.
4. Sign in to the CRM in the same Chrome profile. The extension uses that session; there's no API key.

After pulling changes, run `npm run extension:build` again and press the reload icon on the extension's card in
`chrome://extensions`. (Loading `extension/` itself also works, which is handy while editing: no build step.)

The icon's sources are `icons/icon.svg` (48 and 128 px, with the "+" badge) and `icons/icon-small.svg` (16 and 32 px).
Re-render the PNGs after editing them, e.g. `magick -background none -density 600 icons/icon.svg -resize 128x128 icons/icon-128.png`.

## Use

- **A listing page** (`flippa.com/<number>-…`, `empireflippers.com/listing/<number>/`): click the icon to see what
  was found, choose a stage, then **Add to CRM**. If the listing is already in the CRM it says so, and the button
  becomes **Update from listing**, which records any price or revenue/profit change on the company's timeline.
- **A search, watchlist or marketplace page**: the popup lists every listing on the page and marks the ones already in
  the CRM. Pick the ones you want, then **Import**. Flippa listings open one at a time in a background tab (5–10 s
  apart by default) so the page is read with your premium sign-in. Empire Flippers listings come from EF's public
  listings API. On both sites there's a longer break after every batch (10 listings, then 1–2 minutes, by default;
  the popup counts it down). The delays, batch size and break are in Settings. You can close the popup while it runs. It stops after 3 failures in a row
  (for example a Flippa sign-in or bot check).
- **Fill missing fields with AI**: the CRM asks Claude to read the listing text for anything the page didn't state
  clearly, such as revenue that's only in the description. It counts towards the CRM's 60 AI requests an hour.

## What gets saved

| CRM field | Flippa | Empire Flippers |
|---|---|---|
| Name | listing headline | public title |
| Category | mapped from the listing type (Ecommerce, SaaS, FBA…) | mapped from monetization |
| Asking price | asking price / Buy It Now | listing price |
| TTM revenue / profit | annual figures if shown, else the sum of the last 12 months of a P&L table, else monthly average × 12 | average annual figures |
| Date listed | — | first listed |
| Description | "About the Business" | summary |

Also saved as the company's **documents**, so the CRM's AI summary and chat can read them:
- `<site>-<number>-pnl.csv`: the monthly P&L (EF always; Flippa when a monthly table is on the page),
- `<site>-<number>-<table>.csv`: other tables on the page,
- `<site>-<number>-listing.txt`: the listing's visible text, including premium-only sections, plus any chart data
  embedded in the page.

Each import adds an "Imported from …" / "Updated from …" entry to the timeline with the listing details. Re-importing
an unchanged listing changes nothing. Companies are matched by listing number, so an older record holding the full
Flippa URL with its slug is found too.

## How it works

- `content/common.js` + `content/flippa.js` / `content/empireflippers.js` read the page when the popup asks. They
  click in-page tabs such as "Financials" or "Show table" to reveal premium data, but never follow links.
- `background.js` (service worker) calls the CRM with `credentials: 'include'`, fetches EF's API, and runs bulk
  imports. Its state is in `chrome.storage.session`.
- CRM endpoints: `POST /api/import/listing` and `POST /api/import/lookup` (`server/api/import/`). Mapping and
  matching are in `app/shared/listingImport.ts` and `server/utils/listingImport.ts`.

Flippa's page layout changes from time to time. If figures stop being picked up, the label list at the top of
`content/flippa.js` is the place to look. The listing text is always captured, so AI fill still works meanwhile.
