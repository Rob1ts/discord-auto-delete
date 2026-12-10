# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to
[Semantic Versioning](https://semver.org/).

## 1.2.0

### Added
- **Chrome / Edge build** (Manifest V3): `chrome/manifest.json` with a service worker,
  `host_permissions` and `web_accessible_resources`. The same source files run on both browsers
  through `globalThis.browser ?? globalThis.chrome`, with promise/callback storage helpers and the
  `sendResponse` bridge on Chrome.
- The queue, the dedupe set and the session token are mirrored to the in-memory `storage.session`,
  so a Chrome service-worker restart no longer loses them (still never written to disk).
- A 30-second `alarms` wake-up keeps the service worker working in Chrome.
- `scripts/package.ps1` also builds `dist/discord-auto-delete-chrome-<version>.zip` and the unpacked
  `dist/chrome/` folder.

### Fixed
- Only your own messages are queued: an unresolved identity or a missing author id now defers the
  message instead of accepting it.
- Deletions are retried with exponential backoff and honour Discord's `retry-after` on `429`; a
  stale token is dropped on `401` so it can be captured again.
- Detection reads the React fiber through `wrappedJSObject`, so it works in Firefox content scripts,
  and message timestamps are read without relying on `instanceof Date`.
- The in-page bridge only accepts messages from the same window and origin, validates snowflake
  ids and removes the nonce from the DOM once the hook is loaded.
- `page-hook.js` only forwards the authorization header of Discord requests.
- The identity is re-resolved when the token changes, disabling the extension clears the dedupe
  set, and invalid settings patches (`NaN` timer, unknown language) are rejected.
- The periodic DOM scan skips elements it already visited; the popup survives an unreachable
  background and closes on `pagehide`.
- Accessibility: the switch has an `aria-label` and a visible focus ring.
- The extension name is now "Discord Auto-Delete" in both locales.

### Changed
- "Delete queued now" drains the whole queue instead of two messages per tick.
- Tests now cover the page hook, the popup, the retry path, the unresolved-author case, the Chrome
  manifest and the packaging script (104 checks).

## 1.1.0

### Added
- English and Spanish UI: `_locales/en|es/messages.json` for the store listing and `i18n.js` for the
  popup dictionaries, language resolution and DOM translation.
- **Language** selector in the popup: *Automatic (browser)*, *English*, *Español*; persisted in
  `storage.local`.
- Icon set drawn from scratch (`icons/icon-16…256.png` plus `icons/icon.svg`) and the generator
  script `tools/make-icons.ps1`. Icon wired into `manifest.json` (`icons` +
  `browser_action.default_icon`) and shown in the popup header.
- Banner and popup screenshot under `docs/`, plus `tools/make-readme-assets.ps1` and the raw popup
  capture (`docs/screenshot-source.png`) used to regenerate them.
- `data_collection_permissions` declaration under `browser_specific_settings.gecko`, required by AMO
  validation.
- `scripts/package.ps1` to build the `.xpi` package and `tests/run.mjs` for offline logic tests.

### Changed
- Console messages in the background, content script and page hook switched to English.
- Status payload keys renamed to English: `tokenCaptured`, `queue[].remainingMs`, `lastResult`.
- `strict_min_version` raised to `140.0` and `gecko_android` declared at `142.0`, because
  `data_collection_permissions` does not exist below those Firefox versions.
- Relicensed from MIT to **GPL-3.0-only**: `LICENSE` replaced by the full GPL v3 text, SPDX headers
  (`GPL-3.0-only`, `FileCopyrightText 2026 Rob1ts`) added to every source, style, script and test
  file, and the README badge plus the banner pill updated accordingly.

## 1.0.0

### Added
- Initial extension: detects your Discord messages through the React fiber, keeps a queue with a
  global timer in the background and deletes expired messages via Discord's own API.
- Popup with on/off switch, timer presets and a custom value, purge-on-load option, live status
  panel and a "delete queued now" action.
- Optional in-page fetch hook (`page-hook.js`) that captures sent messages with their exact id,
  channel and timestamp, plus the session token; the fiber scan is the fallback when the page CSP
  blocks the injection.
