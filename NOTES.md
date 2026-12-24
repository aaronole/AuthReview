# WSTools Notes

Bookmarklet tools for WellSky (Stonebridge). One repo, one shared look, one install page.

## Repo layout
```
index.html, app.js, home.css   Home page: lists the tools and gives each one a draggable bookmark
style.css                      Shared theme used by every page
favicon.png                    Logo (Stonebridge Home Care, name removed; two teal arcs)
NOTES.md                       This file
auth/                          SB Auth Review   (index.html, app.js, auth.css)
messenger/                     WS Messenger     (index.html, app.js, messenger.css)
```
- Live site: https://aaronole.github.io/WSTools/
- A tool's own page loads `../style.css` first, then its own CSS (`auth.css`, `messenger.css`).
- Put a style in `style.css` only if more than one tool uses it.

## Adding a tool
1. Make a folder with its own `index.html`, `app.js`, and optional extra CSS.
2. The page must contain the standard install button: `<a id="bookmarklet" class="bookmarklet" href="#">`.
   The tool's JS fills in its `href` (a `javascript:` URL built from its bookmarklet function).
3. Add one entry to `TOOLS` at the top of the root `app.js` (id, name, tagline, path, points).
The home page loads each tool page in a hidden iframe and copies the bookmarklet from that button,
so there is only one copy of each bookmarklet.
Bookmarklet code only changes when the bookmarklet function changes; app.js updates apply automatically.

## Branding
- Main color #1C5063.
- Shades: 950 #0B212A | 900 #0F2E39 | 800 #143C4B | 700 #184757 | 600 #1C5063
          500 #2A6A80 | 400 #4D879B | 300 #7FA9B8 | 200 #B5CED7 | 100 #DCE9EE | 50 #F0F6F8
- Logo shows in a white rounded tile (header, bookmark button, home cards). Same file for favicon and apple-touch-icon.

## Style (match SB Auth Review)
- Page background brand-50; white cards, 14px radius, soft shadow, 1px #D3E2E8 border
- Sticky header: gradient 800 -> 600 -> 500, white text, logo tile on the left
- Primary buttons brand-600 (hover 700), 10px radius; large Run buttons
- Segmented pill tabs with count badges; toggle chips for filters (multi-select + "All")
- Tables: brand-600 header row, striped rows, horizontal scroll on small screens
- Amber warning box; red text/pills for flagged values; green for ok
- System font stack; dark mode via prefers-color-scheme; responsive down to mobile
- Native <input type="date"> for calendar pickers

## Rules
- Never put PHI, cookies, session IDs, or tokens in the public repo. WellSky pages contain a long
  `eyJ...` sign-in token (GRAPHQL_JWT); never copy or paste it anywhere public.
- Staff names and WellSky staff profile IDs (Reply To list) are in the code on purpose. No patient or caregiver data.
- Full copiable code in chat (no downloads); complete replacement files; one test at a time.
- Aaron uses Safari on Mac.
- Console tests first: record what WellSky does, then build. Scripts print counts, not names/phones.
- Anything that sends or saves: preview, confirm, stop at the first problem, give a copyable log.

## WellSky (clearcareonline.com) - how the tools run
- Connect API / custom reports unavailable. Outside sites can't make requests to WellSky,
  so tools must be BOOKMARKLETS run on a logged-in WellSky page.
- Pattern: the bookmarklet opens the GitHub Pages tool in a full-screen iframe overlay (?embed=1)
  and does the WellSky requests itself (same site, credentials:'include', X-Requested-With: XMLHttpRequest).
  The tool asks over postMessage (check origin + source). The bookmarklet only allows an explicit list of paths.
- The CSRF token is read on the WellSky page (csrftoken cookie, or input[name=csrfmiddlewaretoken]) and never sent to the tool.
- Messenger bookmarklet v2 also keeps small data on the WellSky page: message cache in memory
  (window.__wsmMem) and "response not needed" marks in localStorage `wsm-dismissed-v1` (caregiver ID + message ID only).

## Billing / auth (SB Auth Review)
- Billing page: /accounting/billing/ -> clients listed as new PatientGroup('id') (WellSky loads 12 per request).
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

## Messaging (WS Messenger) - verified in console tests
### People and IDs
- Two IDs per caregiver: the URL id (/caregivers/{id}/) and the profile id. Sending and message history use the PROFILE id.
- Caregiver list: GET /caregivers/json with the DataTables params the page sends
  (iColumns 15, mDataProp_N = column names, iDisplayLength=-1, plus status_filter, tags_filter,
  employment_screening_filter, column_filters).
  Columns: caregiver, rating, email, mobile, location, home, city, work, job, clients,
  eligible-to-rehire, deactivation-reason, care-manager, profile-id, careacademy-status.
  Without iDisplayLength the call returns a 500.
- The default list is ACTIVE caregivers only (blank status_filter = active; "inactive" is a separate list).
- Location = branch: Stonebridge South = Utah County; Stonebridge North = everything north of it.
- `mobile` cell: a link `a.send-email` when WellSky can text it, plain text otherwise.
  (Plain text probably means "can't text" - NOT confirmed. The messenger flags these and leaves them unchecked.)
### Tags
- `tags_filter=id1,id2` combines as OR (any tag), not AND. Load each tag on its own and combine in code.
- IDs come from the Tags menu: `input.CaregiversDataTable_radio[data-item-id]` (the checkbox `value` is just "on").
| Tag | ID |
|---|---|
| Utah County (SBS) | 386825 |
| Salt Lake County | 386826 |
| Weber/Davis Counties | 386827 |
| Cache/Box Elder Counties | 386828 |
| RN | 386803 |
- Other tags exist (CNA, HHA, PCA, VA, Medicaid, Private Pay, SLC1-5, UC1-3, K1, L1, O1, Full Time, Email Schedule, DWS NORTH, Lake Ridge, ...).
  Run the tag-ID finder test to list their IDs if one is needed.
- No caregiver had more than one area tag; one active caregiver had none (shown as "No area tag").
### Sending - POST /activity/send-email/ (multipart FormData, answers `ok`)
- csrfmiddlewaretoken, preferred_method=2, then one `recipient_profiles` per person, one
  `msg_modes` per person as `{profileId}|off|on` (email off, SMS on), `to` (empty),
  one `reply_to` per scheduling-team member, `subject`, `message`, `shift_id` (empty).
- A group message is ONE request with repeated fields. Texts read as "Subject: message".
- Reply To must always be the whole scheduling team so replies are emailed to everyone (Agency Administrator profile IDs):

| Person | ID |
|---|---|
| Aaron Oleson | 35421257 |
| Rebecca Oleson | 35235568 |
| Cynthia Broadhead | 35776502 |
| Paul Rodriguez | 36441945 |
| Archie Manzo | 39070594 |
| Lee Alo | 38313786 |
| Alexzandra Cruz | 38152006 |

- Some staff also have a separate Caregiver profile with a different ID. Do not use that one for Reply To.
### Message history - POST /activity/activity-data/{profileId}/ (form-encoded)
- DataTables fields (sEcho, iColumns=2, iDisplayStart, iDisplayLength, mDataProp_0=date, mDataProp_1=description,
  sort by date desc ...), plus `tags` (8 = Message In, 11 = Message Out, 8,11 = both),
  `startDate` / `endDate` (MM/DD/YYYY), `profiles` (empty), csrfmiddlewaretoken.
- Response: {iTotalRecords, iTotalDisplayRecords, aaData:[{date, description}]} where both are HTML.
  - date: `a.view-email[href=/activity/view-email/{messageId}/][title=subject]` - the id is unique per message.
  - description: text (full text, including the hidden "[more]" part), `.tag` (Message In/Out),
    `.tag-state` (Delivered / Opened ...), `.smaller` lines: "Related to: ... and N others" and "Created by NAME on Mon DD, YYYY hh:mm AM".
  - A group message appears under every recipient with the same message id.
- Paging works (iDisplayStart/iDisplayLength). In a 7-day test nobody exceeded 100 rows.
- There is NO company-wide feed: /activity/, /activity/messages/, /activity/activity-data/ all 404, and an admin profile's own
  activity list is empty. The inbox must ask once per caregiver (108 caregivers, 6 at a time = about 40 s for 7 days).
- Incoming texts are replied-to by email to the Reply To list on the original message. Message In rows are only visible on the caregiver's activity.
### Automatic WellSky alerts (hidden from conversations)
- Subjects such as "Cancelled Shift Thu 12/24 3:30PM MST" and "Clocked out 33 minutes early for shift scheduled at ...".
  Matched by subject patterns in `ALERT_SUBJECTS` (messenger/app.js). Real replies ("Re: ...") still show.
- Subject wording for missed clock-in/out alerts has NOT been confirmed - add it if one slips through.
### Messenger behavior
- Default range: 6 days ago through today. First load reads the whole range, then Refresh only re-reads from the last check date
  and merges new messages by message id. Changing the dates or Full refresh re-reads everything.
- Auto-refresh waits about a minute after each check finishes; it pauses in a background tab.
- "Response not needed" mark is per browser (not shared) and clears automatically when the caregiver texts again.
- "Opened" / "Delivered" / "Read" statuses are green; only failed/bounced-type statuses are red.
- - Auto-refresh is always on (no toggle). It pauses while the tab is hidden and catches up when the tab is visible.
- Long messages split: WellSky cuts texts off around 160 characters (sometimes a few early), so a message splits at 145 including
  "Subject: " (SMS_LIMIT 160 - SPLIT_MARGIN 15 in messenger/app.js; the 160 is an assumption). Splits happen at spaces where possible, parts send one at a time
  1.5 s apart with the same subject, and sending stops at the first part WellSky does not confirm.
- "Arya Caregiver" (compliance bot) is left out of the New Message list via HIDDEN_FROM_COMPOSE; she still appears in Inbox search.
- Bookmarklet v3 changes the tab title/icon while open (restored on close) and sends a read-only keep-alive request
  (/search/profiles, q=zzzz) every 4 minutes so WellSky doesn't time out a background tab. Whether WellSky counts it as activity is unconfirmed;
  Safari may ignore the icon change, and browsers can freeze background tabs.

## MockUp (verified in console tests, Dec 2026)
 - Reads only. Next week = GET /dashboard/live/weekly/?weeks=1&reloading=true (no weeks= shows the current week). One table: tr.sched_row[data-client-id] per client, 7 td.day-data per row (data-start="MM/DD/YYYY 12:00" gives the date), shifts are div._event with a status class (SCHEDULED, OPEN_SHIFT, CANCELLED_BY_*, ...), data-event-id, data-start/data-end ("YYYY-MM-DD HH:MM:SS-0700").
 - Assigned shifts carry a /caregivers/ID/ link (the URL id, same as the caregiver list). Open shifts read "Open Shift". Cancelled tiles can also read "Open Shift", so use the status class, not the text.
 - The tags filter on the weekly page filters caregivers/staff, NOT clients, so client areas come from each client page (/clients/ID/): a "Tags:" paragraph and a "City, ST ZIP" line in .left-column. The bookmarklet extracts only tags + city and sends those to the tool.
 - Client area tags map to: Utah County -> Utah County, Salt Lake County -> Salt Lake County, Weber/Davis Counties and Cache/Box Elder Counties -> Weber/Davis/Logan. Clients with none (or a page that fails) show in the "missing an area tag" warning and their open shifts are hidden.
 - Gap rule when fitting: 15 min if the added shift's client area is only Utah County, otherwise 30. Hours count at least 1 per shift; the hours pill turns red at 38.
 - PDFs are built in the browser with a small built-in writer (no libraries): one landscape Letter page per caregiver.

## Open questions
- Does a plain-text mobile number really mean WellSky can't text it?
- Exact subjects of missed clock-in / clock-out alerts.
- Can marks for "response not needed" be shared across the team? (needs somewhere shared to store them)
