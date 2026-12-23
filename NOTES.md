# Stonebridge Tool Notes

## Branding
- Logo: favicon.png (Stonebridge Home Care logo, name removed; two teal arcs). Keep in repo root.
  Use for favicon, apple-touch-icon, header (in a white rounded tile), and the bookmarklet button.
- Main color: #1C5063
- Shades: 950 #0B212A | 900 #0F2E39 | 800 #143C4B | 700 #184757 | 600 #1C5063
          500 #2A6A80 | 400 #4D879B | 300 #7FA9B8 | 200 #B5CED7 | 100 #DCE9EE | 50 #F0F6F8

## Style (match SB Auth Review)
- Page background brand-50; white cards, 14px radius, soft shadow, 1px #D3E2E8 border
- Sticky header: gradient 800 -> 600 -> 500, white text, logo tile on the left
- Primary buttons brand-600 (hover 700), 10px radius; large Run buttons
- Segmented pill tabs with count badges; toggle chips for filters (multi-select + "All")
- Tables: brand-600 header row, striped rows, horizontal scroll on small screens
- Amber warning box; red text/pills for flagged values
- System font stack; dark mode via prefers-color-scheme; responsive down to mobile
- Native <input type="date"> for calendar pickers

## WellSky (clearcareonline.com)
- Connect API / custom reports unavailable. Outside sites can't make requests to WellSky,
  so tools must be BOOKMARKLETS run on a logged-in WellSky page.
- Pattern: bookmarklet fetches from the WellSky page (same site, credentials:'include',
  header X-Requested-With: XMLHttpRequest), opens the GitHub Pages app in a full-screen
  iframe overlay (?embed=1), and passes data with postMessage (check origin + source).
- Billing page: /accounting/billing/ -> clients listed as new PatientGroup('id')
  (WellSky loads 12 per request).
- Billing data: /accounting/billing/patient/?from_date=MM/DD/YYYY&to_date=MM/DD/YYYY
  &billing_type=&ids[]=..&filter_by_clients=false
  -> JSON {groups:[{id,count,table_html}], success, errors, pending_carelogs_ids, pending_items_ids}
  -> retry while pending lists are non-empty.
- table_html: table.group (client link /clients/{id}/), tr.carelog with td.name (caregiver
  /profile/{id}/), td.date ("12/14 8:33a-9:03a", no year), td.regular/.ot/.dot, td.auth
  (data-ptip-url; no attribute = missing auth), td.rate. Carelog edit: /carelogs/edit-carelog/{id}/
- Auth details only from the tooltip URL:
  /accounting/billing/authorization-info-from-carelog/{authId}/{carelogId}/
  -> "Auth #.. from MM/DD/YY - MM/DD/YY / Paid by .. / At a rate of .."
- RN auths: rate names containing EVAL or T1001.
- Partial units: VA + T1019 = 0.25-hr increments; S9122 = whole hours.
- Default date range: previous Sunday-Saturday week.

## Rules
- Never put PHI, cookies, session IDs, or tokens in the public repo.
- Full copiable code in chat (no downloads); complete replacement files; one test at a time.
- Aaron uses Safari on Mac.
