# WSTools Notes

Bookmarklet tools for WellSky (Stonebridge). One repo, one shared look, one install page.

## Repo layout
```
index.html, app.js, home.css Home page: lists the tools and gives each one a draggable bookmark
style.css Shared theme used by every page
favicon.png Logo (Stonebridge Home Care, name removed; two teal arcs)
NOTES.md This file
auth/ SB Auth Review (index.html, app.js, auth.css)
messenger/ WS Messenger (index.html, app.js, messenger.css)
mockup/ MockUp (index.html, core.js, bookmarklet.js, files.js, app.js, ready.js, main.js,
 send.js, approve.js, mockup.css, mockup-update.css, mockup-actions.css) - see the MockUp section
```
- Live site: https://aaronole.github.io/WSTools/
- A tool's own page loads `../style.css` first, then its own CSS (`auth.css`, `messenger.css`, ...).
- Put a style in `style.css` only if more than one tool uses it.

## Adding a tool
1. Make a folder with its own `index.html`, `app.js`, and optional extra CSS.
2. The page must contain the standard install button: `<a id="bookmarklet" class="bookmarklet" href="#">`.
   The tool's JS fills in its `href` (a `javascript:` URL built from its bookmarklet function).
3. Add one entry to `TOOLS` at the top of the root `app.js` (id, name, tagline, path, points).
The home page loads each tool page in a hidden iframe and copies the bookmarklet from that button,
so there is only one copy of each bookmarklet.
Bookmarklet code only changes when the bookmarklet function changes; app.js updates apply automatically.
Home page cards show the bookmark button centered on its own line, with Copy code / Open page centered below it.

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
- MockUp key files (.xlsx) contain caregiver names/IDs and client first names + last initials + cities. They stay on the
  scheduler's computer; never commit one to the repo.
- Full copiable code in chat (no downloads); complete replacement files; one test at a time.
- Aaron uses Safari on Mac.
- Console tests first: record what WellSky does, then build. Scripts print counts, not names/phones.
- Anything that sends or saves: preview, confirm, stop at the first problem, give a copyable log.
- Never override WellSky's own warnings (conflict, overtime, authorization). Tools may not send override_* = True.
- Big files pasted into GitHub can get cut off or mistyped, so a tool made of several small files should check
  itself on start-up and say which file is wrong (MockUp does this).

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
| BL Aide | 424475 |
- Other tags exist (CNA, HHA, PCA, VA, Medicaid, Private Pay, SLC1-5, UC1-3, K1, L1, O1, Full Time, Email Schedule, DWS NORTH, Lake Ridge, ...).
  Run the tag-ID finder test to list their IDs if one is needed.
- No caregiver had more than one area tag; one active caregiver had none (shown as "No area tag").
- BL Aide = a caregiver hired for one specific client. Messenger loads this tag like the RN tag (one extra request on open).
### Sending - POST /activity/send-email/ (multipart FormData, answers `ok`)
- csrfmiddlewaretoken, preferred_method=2, then one `recipient_profiles` per person, one
  `msg_modes` per person as `{profileId}|off|on` (email off, SMS on), `to` (empty),
  one `reply_to` per scheduling-team member, `subject`, `message`, `shift_id` (empty).
- A group message is ONE request with repeated fields. Texts read as "Subject: message".
- With a file attached, the same request also carries `attachments=profilefile-{number}` (see MockUp > Send to caregiver).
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
- Auto-refresh is always on (no toggle). It waits about a minute after each check finishes, pauses while the tab is hidden,
  and catches up when the tab is visible again.
- "Response not needed" mark is per browser (not shared) and clears automatically when the caregiver texts again.
- "Opened" / "Delivered" / "Read" statuses are green; only failed/bounced-type statuses are red.
- Long messages split: SMS_LIMIT 415 and SPLIT_MARGIN 15 in messenger/app.js, so a message splits at 400 characters including
  "Subject: " (WellSky sometimes cuts a text a few characters early, hence the margin). Splits happen at spaces where possible,
  parts send one at a time 1.5 s apart (PART_GAP_MS) with the same subject, and sending stops at the first part WellSky does not
  confirm. MIN_ROOM (30) is the smallest message room per text, in case a long subject leaves too little. (An older version used 160 / 145.)
- "Arya Caregiver" (compliance bot) is left out of the New Message list via HIDDEN_FROM_COMPOSE; she still appears in Inbox search.
- RNs and BL Aides are both left out of mass messages by default. The "Include RNs" and "Include BL Aides" chips sit side by side
  (both off to start); turn a chip on to add that group back. A caregiver tagged both RN and BL needs both chips. BL aides get a
  "BL Aide" pill in the recipient table's Notes column, and the All/area counts follow both filters. Both groups still appear in
  Inbox search, can be messaged one-on-one, and their texts still show up.
- Reactions: texts like `Liked "..."`, `Loved`, `Disliked`, `Laughed at`, `Emphasized`, `Questioned`, `Reacted 😂 to "..."`,
  `😂 to "..."` and `Removed a like from "..."` are matched to our earlier outgoing text by comparing the quoted text, and shown as an
  emoji at the bottom-left corner of that text instead of as a message. If the same text was sent more than once, the newest one before the
  reaction gets it; a cut-off quote still matches; a new reaction replaces the old one on the same text; a removal takes it off.
  Only texts with a quote after the verb count ("Liked it, thanks!" stays a normal message). Reactions never count as the last message
  or as "Needs reply", and the inbox preview shows the last real text. If the quoted text is older than the date range, a small note
  ("Reacted to ...") is shown instead of an emoji. The iPhone wording is confirmed from a real example; Android SMS wording is a best guess.
- Bookmarklet v3 changes the tab title/icon while open (restored on close) and sends a read-only keep-alive request
  (/search/profiles, q=zzzz) every 4 minutes so WellSky doesn't time out a background tab. Whether WellSky counts it as activity is unconfirmed;
  Safari may ignore the icon change, and browsers can freeze background tabs.

## MockUp (OpenShift tool) - built and verified end to end, Dec 24 2026
Builds a "mock" schedule for one or more caregivers: pick caregivers, add open shifts to their week, let MockUp fit
the times around what they already have, adjust, then save a PDF, text it to the caregiver, save a key to resume later,
and (when the caregiver says yes) write the new shifts into WellSky's real schedule.
Aaron tested the whole chain on the real WellSky: build a mock, text it to himself, save the key, close MockUp, reopen it,
load the key, and Approve mock. It all worked.

### The four steps
1. Select - pick the WEEK and the caregivers. Week dropdown: This week (weeks=0), Next week (weeks=1, default),
   Two weeks out (weeks=2); option labels show the date range. Changing the week clears the mocks (asks first).
   "Load key (.xlsx)" brings back saved mocks. "Reload from WellSky" re-reads everything.
2. Build - top panel: open shifts by day, one area chip at a time (Utah County / Salt Lake County / Weber/Davis/Logan).
   Bottom panel: the active caregiver's week (switch with the arrows or the name pills).
   - Add a shift by clicking it (goes on the active caregiver) or dragging it onto a day.
   - Dragging: the shift itself follows the pointer and its spot empties; a dotted outline of the same size shows where
     it will land (the tiles below slide down). Esc cancels. The caregiver panel auto-scrolls near its edges.
     Mouse/trackpad only; on touch screens tap to add. Added shifts can be dragged to reorder (or to another day) and removed with x.
   - "Add Shifts to Multiple Schedules" keeps a shift in the open list after it is added (amber tile with a count).
   - Hours pill = scheduled + added at the open shifts' original times; turns red at 38 hrs or more.
3. Review - the fitted times for each added shift. Click any time to change it (4:00 AM - 11:45 PM, 15-minute steps).
   "High Priority" checkbox on added shifts. An edited scheduled shift shows its original time struck through.
   A red dot + "Time TBD" means no time could be fitted yet.
4. Ready - one card per caregiver with the preview and the buttons: Save as PDF, Send to caregiver, Approve mock.
   Top buttons: Save key (.xlsx) and (with more than one caregiver) Save all (.pdf). Next becomes START OVER.
   (This step was called "Send" until Dec 24; it now covers sending, saving and entering the mock.)

### How times are fitted (Build -> Review)
- Scheduled shifts never move. Manually edited times become fixed too.
- Each added shift keeps its original time if it fits. If it would overlap, it slides as little as possible.
  Between two fixed shifts it goes to whichever side is nearer its original time. If it cannot fit at all, it is Time TBD.
- Gap kept between shifts: 15 minutes when the added shift's client is Utah County only; 30 for everyone else
  (other areas, several areas, or no area tag). Between two added shifts the larger of the two gaps is used.
- Order within a day is the order on the Build panel (where the shift was dropped); Review shows them sorted by time.
- Hours count a 1-hour minimum per shift. PDF total reads "Total: 14 hrs (Original 11 + Additional 3)"
  (Original = scheduled shifts at their WellSky times; Additional = added shifts at their final times).
- Visit badges: open shifts for the same client on the same day are numbered by start time ("Visit 2 of 2").

### What MockUp reads from WellSky
- The week: GET /dashboard/live/weekly/?weeks=N&reloading=true (N = 0, 1, 2; about 3 MB of HTML). One table:
  tr.sched_row[data-client-id] per client, 7 td.day-data per row (data-start="MM/DD/YYYY 12:00" gives the date).
  Shifts are div._event with a status class (SCHEDULED, OPEN_SHIFT, CANCELLED_BY_*, ...), data-event-id, and
  data-start/data-end ("YYYY-MM-DD HH:MM:SS-0700"). The clock in these is the agency's local time; MockUp ignores the offset.
- Assigned shifts carry a /caregivers/ID/ link (the URL id, same as the caregiver list). Open shifts read "Open Shift".
  Cancelled tiles can also read "Open Shift", so use the status class, not the text; MockUp never shows cancelled shifts.
- The event id stays the same when an open shift is assigned. MockUp relies on that (keys and the final check match by event id).
- Caregiver list: same /caregivers/json call as Messenger. "Arya Caregiver" is hidden (HIDDEN_FROM_LIST).
- Client details: the tags filter on the weekly page filters caregivers/staff, NOT clients, so each client's area and city come from
  the client page (/clients/ID/): a "Tags:" paragraph and a "City, ST ZIP" line in .left-column. The bookmarklet extracts only
  tags + city and sends those to the tool (not the page).
- Area tags map to: Utah County -> Utah County; Salt Lake County -> Salt Lake County; Weber/Davis Counties and
  Cache/Box Elder Counties -> Weber/Davis/Logan. A client with none (or whose page fails to load) appears in the
  "missing an area tag" warning and their open shifts are hidden.
- Loading order: clients that have at least one open shift are looked up first ("looked up 58 of 100 clients that have open
  shifts" - about 100 of ~250 clients). Clients on a picked caregiver's existing shifts are looked up in the background later.

### Bookmarklet versions and messages
- Version 1/2: read-only. Version 2 added This week and Two weeks out (the path allowlist grew from weeks=1 to weeks=[012]).
- Version 3: adds the three writes below, plus the extra read paths the writes need. The app checks `state.bmVersion`:
  an old bookmark still works for Next week, but the other weeks and the Send/Approve buttons stay disabled with
  instructions to delete the bookmark and drag the new one from the WSTools home page.
- The iframe app asks over postMessage: mk-hello / mk-ready (handshake; hello is accepted only from https://*.clearcareonline.com),
  mk-request (read a path), mk-client (client tags + city), mk-write (one of the three writes), mk-close; answers come back as mk-response.
- Reads allowed: caregivers/json; the weekly page (weeks 0-2); the message window; edit-shift (with 12-digit start/end);
  client-rate-info; caregiver-rate-info; agency-rate-info. Anything else is refused.
- Writes allowed (checked field by field in the bookmarklet, so even a bug in the app can't do anything else):
  - upload: one PDF (starts %PDF-, 100 bytes to 3 MB, safe file name) to /profile/upload-file/{id}/
  - message: one text (preferred_method 2, exactly one recipient, msg_modes {pid}|off|on, optional one profilefile-N attachment,
    only the known fields) to /activity/send-email/
  - shift: one edit to /scheduling/edit-shift/{client}/{shift}/ where client + shift in the body match the path and every
    override_* field is "False"
- MockUp stores nothing in the browser (no localStorage). The key file is the only way to keep mocks.

### PDF
- Built in the browser with a small built-in writer (no libraries): one landscape US Letter page per caregiver.
- Header: caregiver name, "Week of ...", STONEBRIDGE HOME CARE, total hours. Seven day columns. Colors: scheduled = grey,
  added = teal, High Priority = dark red. Edited scheduled shifts show the old time struck through.
- Text size shrinks (down to 4.5 pt) until the busiest day fits the page. Fonts are the built-in Helvetica set (Latin characters only).

### Key (.xlsx) - Save key / Load key
- Save key (Ready tab) writes one .xlsx with one sheet per caregiver (sheet name "First L", 31-character limit).
  File name: "Dec 27 2026 - Jan 2 2027 - MockUp Key - Aaron O, Jenna B.xlsx" (week range first, then caregivers as First L;
  long lists are shortened with "+N more").
- Each sheet: title, Week start, Week end, Caregiver, Caregiver ID (URL id), Hours; then a header row (frozen) with columns
  Day, Date, Type (Scheduled/Added), Client, City, Start, End, Visit, High Priority, Manual Time, Original Date, Original Start,
  Original End, Shift ID (e{eventId} scheduled, o{eventId} added), Client ID, Order (position in the day).
- It is a checkpoint, not a scheduler's sheet. Edits made in Excel are picked up (for example High Priority = Yes).
- The reader handles files re-saved by Excel-style programs (compressed, shared strings). Tested with LibreOffice re-saves; Excel itself not tested.
- Load key (Select tab) needs WellSky to finish loading first. It then:
  - switches to the key's week if different (only this week / next week / two weeks out are possible; otherwise an error),
  - checks every saved ADDED shift against WellSky now. If it is no longer open, a red "No longer available" tile appears on that day
    with the reason ("now on NAME's WellSky schedule" or "no longer an open shift"), and NEXT IS BLOCKED on Build until each red tile
    is removed with "Remove from mock",
  - skips (with a message) caregivers who are no longer active, and scheduled shifts that are no longer on that caregiver's schedule,
  - restores order, manual times and High Priority.
- After loading, everything works like a normal mock (add, remove, edit, send, approve).

### Send to caregiver (Ready tab)
1. Builds that caregiver's PDF and finds their PROFILE id from the caregiver list.
2. Opens the message window: GET /activity/send-email/?open=true&loadRecipientsSeparately=false&ids={profileId}&method=both.
   Its answer has three forms: the message form (send-mail-form), the upload form (attachment-upload-form, input `files`) and the file
   list (file-select-form): checkboxes named profilefile-{number} and document-{number} for what is already in the caregiver's Files.
3. Uploads the PDF: POST /profile/upload-file/{id}/ (multipart: csrfmiddlewaretoken + `userfile`; WellSky's own page does this
   through a hidden frame; MockUp sends it directly with the X-CSRFToken header). The answer is a small HTML page containing "success".
   MockUp uses the upload address it finds on the message window, or the profile id if it finds none.
4. Re-reads the message window and takes the ONE new profilefile-{number}. If none or more than one appears, it stops and says so.
   The same PDF (same content) is reused rather than uploaded twice.
5. Shows the prepared text: To, the attached file (with an "open it to check" link), Replies (the scheduling team), editable
   Subject and Message, and a character counter. NOTHING is texted until "Send text now" is pressed.
6. Sends the normal Messenger request plus `attachments=profilefile-{number}`; success is the answer `ok`. If the send is not
   confirmed, MockUp shows no retry button and says to check the caregiver's activity in WellSky first (it may have gone out).
- Default text (a proposal, not a confirmation): subject "Mock Schedule Dec 27 - Jan 2"; message "Hey NAME! Here's a potential
  schedule for next week, can you take a look and let us know if you'd be able to help these patients?" ("this week", or
  "the week of Jan 3 - Jan 9" for two weeks out). Your own edits are never overwritten.
- Limit is 400 characters for "Subject: message" (same as Messenger's split point). Reply To is the whole scheduling team (same IDs as Messenger).
- Uploaded file name: "NAME schedule Dec 27 - Jan 2.pdf" (accents removed). Cancel leaves the PDF in the caregiver's Files in WellSky.
- A caregiver whose mobile number is not a text link gets a warning (same unconfirmed "plain text = can't text" idea as Messenger).

### Approve mock (Ready tab) - writes to the real schedule
What it changes: (a) ASSIGNS each added shift to the caregiver at the mock's time, (b) CHANGES the time of a scheduled
shift that was edited on Review. High Priority marks exist only in MockUp/PDF; WellSky has nowhere to store them.
How WellSky saves a shift (recorded Dec 24): the shift's edit form, GET /scheduling/edit-shift/{client}/{shift}/?start=YYYYMMDDHHMM&end=YYYYMMDDHHMM
(shift's local clock; "client" is the client row's id), submits as one POST (urlencoded, X-CSRFToken) and answers `ok`.
One request does assignment and times together.
Fields that matter on that POST:
- override_conflicts / override_auths / override_ot / override_adhoc_carelog_conflict = False (MockUp never sets True).
- date_start/date_end MM/DD/YYYY and time_start/time_end "08:45 AM". caregiver = the URL id (empty = open). frequency 10 = does not repeat.
- client_rate = the top-level rate_id of GET /scheduling/client-rate-info/{client}/?_from=MM/DD/YYYY&_to=MM/DD/YYYY&shift={id}
  (looks like "athz-1234567" when the client has an authorization).
- caregiver_rate = rates[0].rate_id of GET /scheduling/caregiver-rate-info/{caregiverId}/ (assigning also adds "athz-..../" when the client rate is an auth);
  it equals agency-rate-info rates[0]. Assigning sets caregiver_rate_type=1, shift_caregiver_default_rate_set=0 and
  caregiver_rate_custom_amount = that lookup's `amount`. A time-only edit of an already-assigned shift keeps
  shift_caregiver_default_rate_set=1 and an empty custom amount.
- Unassigning (not built) sends caregiver empty, caregiver_rate_type=4, default flag 0.
- The form also sends unchanged fields (timezone, interval, rate types, scheduled_items-* counters, rounding rules, original_date...).
  MockUp starts from the form WellSky returns, as a browser would, and changes only the fields above.
Flow:
1. Check (read-only): for every change MockUp opens the shift's edit form and the rate lookups and lists what will happen,
   or why it cannot. Nothing is written during the check.
2. One confirmation ("Update WellSky now" + a browser confirm). There is no pause between shifts any more.
3. Saves ONE shift at a time. Before each save it re-checks that shift; after each save it re-reads the edit form
   (or the schedule page if the form can't be read) and compares caregiver, date, time and pay-rate type.
4. Stops at the first problem: WellSky refuses (its message is shown), a save is not verified, or a pre-check fails.
   Later shifts are not touched. "Stop after this shift" is an emergency brake while it runs.
5. Final check: re-reads the schedule page and compares the caregiver's WHOLE week to the mock (client + start + end for every shift).
   Flags MISSING, DIFFERENT, EXTRA (a shift in WellSky that is not in the mock) and STILL OPEN. The summary turns red if anything differs.
6. A copyable log is kept (OK / NOT SAVED / CHECK MANUALLY / STOPPED BEFORE SAVING / FULL SCHEDULE CHECK lines).
- Saves within a day are ordered so a shortened shift is saved before the shift that needs its time (in case WellSky refuses
  overlaps while saving; whether it does was not tested on the real site).
- Blocked (never automatic): repeating shifts (frequency not 10), all-day shifts, a scheduled shift with a custom pay rate,
  a caregiver with a special default pay rate, an open shift that is no longer open or now has different times in WellSky,
  a shift dragged to a different day, a shift with no time (Time TBD), a caregiver missing from the shift's caregiver list.
- After Approve, MockUp does not reload the schedule by itself. Use Reload from WellSky on Select (that clears the mocks; save a key first if needed).

### Development notes
- Script load order (index.html): core.js, bookmarklet.js, files.js, app.js, ready.js, main.js, send.js, approve.js. No modules; they share globals.
  - core.js: settings, state, helpers, WellSky data, time fitting. bookmarklet.js: the bookmarklet function (must stay self-contained).
  - files.js: PDF writer, .xlsx writer and reader. app.js: header/steps, Select, Build (drag), Review. ready.js: Ready step, key save/load.
  - main.js: start-up and the self-check. send.js: shared action buttons + Send. approve.js: Approve.
- CSS loads in this order: ../style.css, mockup.css, mockup-update.css, mockup-actions.css (later files only add or override).
- Every JS file ends with MK_LOADED.push('file.js'). main.js runs a quick self-check (time parsing, fitting, PDF header, xlsx round trip...)
  and index.html warns if a file is missing. A red "MockUp found a problem with its own files" notice names the function or file; it was added
  after a typo in one copied regular expression made every shift lose its time.
- Do not name globals after window properties (clear, next, back...). They were renamed clearNode, goNext, goBack.
- send.js wraps renderReady() to add the Send/Approve buttons to each card; the panels redraw in place so typed text survives a refresh.
- Tested in headless Chromium against a fake WellSky built from the recordings (edit form, rate lookups, upload, message window, send,
  refusals, unverified saves, outside changes during a run). Real-site checks were done by Aaron.
- Recorders: console scripts that only watch (fetch, XHR, form submits, hidden-frame forms) and print shapes, field names and where each
  value came from, never names/ids/tokens. The bookmarklet's write list above came from those recordings.

## Open questions
- Does a plain-text mobile number really mean WellSky can't text it?
- Exact subjects of missed clock-in / clock-out alerts.
- Can marks for "response not needed" be shared across the team? (needs somewhere shared to store them)
- Messenger: exact wording of reaction texts sent from Android phones (patterns are best guesses).
- MockUp: which id the upload address really needs (profile id vs URL id). Uploads work today; MockUp uses the address on the message window, else the profile id.
- MockUp: does WellSky refuse overlapping shifts when saving (the ordering above is a precaution)?
- MockUp: how "This week" behaves for days already past or completed shifts (treated like any other shift; not specifically tested).
- MockUp: unassigning a shift and repeating shifts are not supported yet.
- MockUp: key files re-saved by Excel itself (LibreOffice re-saves were tested).
