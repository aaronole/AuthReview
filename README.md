# WSTools

Browser bookmarklets for Stonebridge Home Care that add tools on top of WellSky Personal Care. Each tool runs from a bookmark while you're logged in to WellSky.

**Install page:** https://aaronole.github.io/WSTools/

## Tools

| Tool | What it does |
|---|---|
| **SB Auth Review** | Pre-billing authorization check. Finds carelogs with RN, missing, out-of-range, or partial-unit auth problems, and can apply fixes in WellSky after you review and confirm them. |
| **WS Messenger** | Caregiver texting through WellSky. One inbox that refreshes automatically, one-to-one replies, and group texts filtered by area, RN, or client. Every message lists the scheduling team in Reply To. |

## Install

1. Open the https://aaronole.github.io/WSTools/.
2. Show your bookmarks bar: in Safari choose **View > Show Favorites Bar**; in Chrome or Edge press **Ctrl/Cmd + Shift + B**.
3. Drag the button for each tool you want onto the bar. If dragging doesn't work, use that tool's **Copy code** button, bookmark any page, and paste the copied code over the bookmark's address.
4. Log in to WellSky, then click the bookmark from any WellSky page.

Tool updates apply automatically. You only need to re-drag a bookmark if a tool says its bookmark is out of date.

## How it works

WellSky has no usable API for these jobs, and outside websites can't make requests to it, so each tool is split in two:

- **The bookmarklet** runs on the logged-in WellSky page. It opens the tool in a full-screen overlay and makes the WellSky requests itself, using your own session. It only allows a short list of specific paths, and the WellSky security token stays on the WellSky page.
- **The tool page** (this site) is the interface. It talks to the bookmarklet with `postMessage`, checking the origin and source of every message.

Nothing is stored on a server. The only data kept on your computer is described in [NOTES.md](NOTES.md) (for example, Messenger's "response not needed" marks).

## Privacy and security

- This repo is public. **Never commit patient or caregiver data, cookies, session IDs, or tokens.**
- WellSky pages contain a long `eyJ...` sign-in token. Don't paste it anywhere public.
- The Messenger code includes scheduling team names and WellSky staff profile IDs on purpose (they're used for Reply To). No patient or caregiver data is included.

## Repo layout

```
index.html, app.js, home.css   Install page
style.css                      Shared theme for every page
favicon.png                    Logo (favicon, header, bookmark buttons)
NOTES.md                       Technical notes: WellSky endpoints, IDs, rules, open questions
auth/                          SB Auth Review
messenger/                     WS Messenger
```

Each tool folder has its own `index.html`, `app.js`, and CSS for anything only that tool uses. Shared styles go in the root `style.css`.

## Adding a tool

1. Create a folder with an `index.html`, `app.js`, and an optional CSS file. Load `../style.css` first.
2. Include the standard install button on the tool's page: `<a id="bookmarklet" class="bookmarklet" href="#">`. The tool's JS fills in its address with its bookmarklet code.
3. Add one entry to the `TOOLS` list at the top of the root `app.js`.

The install page reads each bookmarklet from that tool's own page, so every bookmarklet has only one copy.

## Running locally

There's no build step. Serve the folder with any static server (for example `python3 -m http.server`) and open it in a browser. A bookmarklet only works against the real WellSky site, so the tools themselves have to be tested from a bookmark on a WellSky page.

## More detail

See [NOTES.md](NOTES.md) for WellSky endpoints, tag and staff IDs, how messages and authorizations are read, and the list of things still unconfirmed.
