<div align="center">

<img src="docs/banner.png?v=2" alt="Discord Auto-Delete" width="860" />

**Automatically deletes your Discord messages when a global timer expires.**

[![Firefox](https://img.shields.io/badge/Firefox-140%2B-5865F2?logo=firefox&logoColor=white)](#requirements)
[![Manifest](https://img.shields.io/badge/manifest%20V2-Gecko-2b2d31)](#requirements)
[![Locales](https://img.shields.io/badge/UI-English%20%7C%20Espa%C3%B1ol-57f287)](#language)
[![Data](https://img.shields.io/badge/processing-local%20only-949ba4)](#data--privacy)
[![License: GPL-3.0-only](https://img.shields.io/badge/license-GPL--3.0--only-blue)](LICENSE)

</div>

---

Every message you send is removed shortly after it passes the timer you set, subject to Discord's
rate limits and the limits below, and you can turn the whole thing off with one switch in the
popup.

<p align="center">
  <img src="docs/screenshot.png?v=2" width="330" alt="Popup with toggle, global timer, purge option, language selector and status panel" />
  <br />
  <sub>The popup with a 15-minute timer selected: enabled, no session token seen yet.</sub>
</p>

## Highlights

- ⏱ **One global timer** — 30 s, 1 min, 2 min, 5 min, 10 min, 15 min, 20 min, 30 min, 1 h, or a
  custom value in minutes. Changing it re-schedules everything already queued.
- 🗑 **Only your messages** — the add-on resolves your account first and drops anything authored by
  someone else. Message *content* is never stored or transmitted.
- 💬 **Works in servers and DMs** — detection reads the message object from the app's React fiber, so
  it does not depend on exact CSS class names.
- 🔄 **Covers other devices too** — messages you send from the phone app or the desktop app are
  picked up when they appear in your browser tab.
- 🇬🇧🇪🇸 **English and Spanish UI**, chosen automatically from your browser language, with a manual
  override in the popup.
- 🛡 **Nothing leaves your machine** — the only network calls are Discord's own endpoints, needed to
  delete your messages. No analytics, no telemetry, no update server.
- 📜 **GPL-3.0-only** — free to use, study, modify and redistribute; every file carries its SPDX
  header so the licensing survives copy-paste.

## How it works

| Piece | Role |
| --- | --- |
| `content.js` | Watches the Discord DOM and reads each message row's `message` object from the React fiber (`id`, `channel_id`, `author.id`, `timestamp`), then forwards it to the background. |
| `page-hook.js` | Optional script injected into the page realm that captures the exact response of `POST /api/vN/channels/{id}/messages` plus the session token. If Discord's CSP blocks it, the fiber path above already covers everything. |
| `background.js` | Owns the persisted settings, learns the token and API version passively from Discord's traffic (`webRequest`), identifies you via `GET /users/@me`, keeps the queue with the global timer, and calls `DELETE /api/vN/channels/{channel}/messages/{id}` at two deletions per tick so rate limits stay comfortable. |
| `popup.*` | The switch, the timer, the purge option, the language selector and a live status panel (queue size and countdown to the next deletion). |

Deletion is attempted through Discord's own API with your session token, so the result is
indistinguishable from clicking **Delete** yourself.

## Install

There are two builds of the same code: Firefox (Manifest V2, `manifest.json`) and Chrome/Edge
(Manifest V3, `chrome/manifest.json`).

### From the add-on store

Search for **Discord Auto-Delete** on [addons.mozilla.org](https://addons.mozilla.org/) and click
*Add to Firefox*. (The listing is pending approval; use the unpacked route below until it is live.)
The Chrome Web Store listing is not published yet: use the unpacked build.

### Unpacked (personal use)

**Firefox**

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and pick `manifest.json` from this folder.
3. Open or reload Discord in a tab. The icon appears in the extensions bar.

Temporary add-ons disappear when Firefox restarts. To keep it installed permanently, Firefox needs a
signed build: use **Firefox Developer Edition** with `xpinstall.signatures.required = false` in
`about:config`, or sign the package through AMO.

**Chrome / Edge / Brave**

1. Build or unpack the Chrome version (see below) so you have a folder with `chrome/manifest.json`
   as its `manifest.json`.
2. Open `chrome://extensions`, enable **Developer mode**.
3. Click **Load unpacked** and pick `dist/chrome` (or unzip `dist/discord-auto-delete-chrome-<version>.zip`).
4. Open or reload Discord in a tab. The icon appears in the toolbar.

To build both packages:

```powershell
pwsh -NoProfile -File scripts/package.ps1
# writes dist/discord-auto-delete-<version>.xpi          (Firefox)
# writes dist/discord-auto-delete-chrome-<version>.zip   (Chrome Web Store)
# and dist/chrome/ ready to load unpacked
```

## Configuration

| Control | Effect |
| --- | --- |
| **Toggle** | Enables or disables deletion. Turning it off clears the queue immediately. |
| **Global timer** | Age after which your messages are deleted (default: 5 minutes, maximum: 1 year). Changing it re-schedules queued messages. |
| **Also delete older messages already past the timer** | When on, any of your messages discovered past the timer (on page load, while scrolling, or sent from another device) is queued for deletion. When off, those messages are ignored instead of deleted. |
| **Language** | *Automatic (browser)*, *English* or *Español*. The choice is persisted and applies to every popup you open. |
| **Delete queued now** | Forces all pending deletions to run immediately, even if a regular tick is in progress. |

The status panel shows the enabled state, whether the session token has been captured, which account
it belongs to, how many messages are queued, how long until the next one goes, and which detection
path last reported a message (React fiber or the in-page hook, or a warning if the hook is blocked).

## Data & privacy

Declared in `browser_specific_settings.gecko.data_collection_permissions`:

```json
"data_collection_permissions": {
  "required": ["authenticationInfo", "personallyIdentifyingInfo"],
  "optional": []
}
```

- **authenticationInfo** — your Discord session token, read passively from the browser's own requests
  to Discord and kept only in memory: in the background page (Firefox) or in Chrome's in-memory
  `storage.session`, so it is never written to disk, never logged and never sent anywhere except Discord.
- **personallyIdentifyingInfo** — your user id and username, fetched from `/users/@me` to make sure
  only your messages are deleted. Memory only.

Persisted settings (`storage.local`) are just the enabled flag, the timer length, the purge option
and the UI language. The extension has no analytics, no remote code and only asks for
`storage`, `webRequest` (plus `alarms` on Chrome, to wake the service worker) and
`https://discord.com/*` / `https://discordapp.com/*`.

## Requirements

- Firefox **140** or newer (desktop), Firefox for Android **142** or newer — the manifest key
  `data_collection_permissions`, required by AMO validation, does not exist below those versions.
- Chrome **127** or newer (or any Chromium-based browser with Manifest V3 support) for the Chrome build.
- A logged-in Discord tab must be open: detection runs while that tab is alive. The queue lives in
  memory (in Chrome's in-memory `storage.session`, so it survives service-worker restarts), and the
  countdown keeps running in the background, so messages already queued are still deleted after the
  tab closes; only new messages stop being detected until you reload Discord. Closing the browser
  clears the queue. Switching Discord accounts clears any messages queued under the previous account.

## Limitations worth knowing

- Automating a user account outside the official client is not sanctioned by Discord's terms of
  service; the extension touches only your own messages, but use a secondary account if that matters
  to you.
- Deletion is permanent — Discord offers no undo. Keep the timer above the point where you would want
  to edit or reply to a message.
- The Discord tab must stay open for new messages to be detected; if it is closed, already-queued
  messages keep their countdown but new ones are only picked up when the page loads again.

## Development

```
manifest.json              Firefox manifest (MV2), permissions, localized name, data-collection declaration
chrome/manifest.json       Chrome manifest (MV3), service worker and host permissions
_locales/en|es/messages.json  store name and description
i18n.js                    es/en dictionaries, language resolution, DOM translation
background.js              settings, token capture, identification, queue, deletions (background page or service worker)
content.js                 message detection through the React fiber
page-hook.js               optional in-page fetch hook (id, channel, timestamp, token)
popup.html/css/js          popup interface
icons/                     toolbar and store icons (16–256 px) + vector source
tools/make-icons.ps1       regenerates the PNGs from the hand-drawn vector
tools/make-readme-assets.ps1  regenerates docs/banner.png and docs/screenshot.png
scripts/package.ps1        builds the Firefox .xpi and the Chrome .zip
tests/run.mjs              offline logic tests (queue, timer, purge, i18n, manifest, license)
docs/                      banner, popup screenshot and the raw popup capture used to build them
```

Run the test suite (no browser or Discord account required):

```bash
node tests/run.mjs
```

Regenerate the visuals (icons, banner, README screenshot) with no external dependencies:

```powershell
pwsh -NoProfile -File tools/make-icons.ps1
pwsh -NoProfile -File tools/make-readme-assets.ps1
```

The banner and screenshot are served through `raw.githubusercontent.com`, which caches for a long
time: bump the `?v=` number in this README after regenerating them, otherwise GitHub keeps showing
the previous image.

## License

**GPL-3.0-only** — see [LICENSE](LICENSE).

Every source, style, script and test file carries an SPDX header:

```
SPDX-License-Identifier: GPL-3.0-only
SPDX-FileCopyrightText: 2026 Rob1ts
```

That means you may copy, modify and redistribute this add-on, including commercially, as long as
you keep it under GPL-3.0-only, keep the headers and the copyright notice intact, and make the
source of any derivative available to your recipients. Contributions are automatically offered under
the same license — no separate agreement needed.
