# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to
[Semantic Versioning](https://semver.org/).

## 1.3.1

### Fixed
- The popup no longer resets or overwrites an unsaved custom timer while status polling runs, and
  the blocked page-hook warning stays visible even after detections.
- Messages ignored because `purgeOld` was off are no longer permanently remembered by the content
  script, so enabling `purgeOld` later still acts on them in the open tab.
- Changing Discord accounts during an active deletion tick no longer re-queues the previous
  account's messages or uses the new token for them; clearing the queue also cancels a stale
  in-flight batch.
- Retried detections no longer inflate the popup detection count, and repeated unresolved-identity
  retries back off exponentially.
- CI now cancels superseded runs and has a job timeout.

## 1.3.0

### Fixed
- Background message handlers now wait for restored settings, queue and token before acting, so a
  message arriving right after startup or a Chrome service-worker wake cannot be queued with
  default settings or while the extension is disabled.
- Token and identity handling is race-safe: a stale `/users/@me` or delete response can no longer
  clear or replace a newer token, and switching Discord accounts clears the previous account queue.
- The periodic DOM scan now rotates through the whole page and only counts fresh inspections
  toward its limit, so elements after the first few thousand are no longer skipped forever.
  Candidate message rows are checked first, missed elements are rechecked, and messages waiting
  for an unresolved identity are retried on a short timer.
- "Delete queued now" now drains the whole queue even when a regular tick is already running.
- The popup polls status even while the queue is empty, so new queue items, token capture and
  detection changes appear live.
- The custom timer is validated in the popup (0.05 to 525600 minutes) with visible feedback, and
  the background enforces the same maximum.
- The hidden custom-timer controls are now actually hidden (`[hidden]` was being overridden by
  the flex row style).
- Page-hook token capture resolves relative URLs, token messages are deduplicated, and the
  injected script tag is removed on error as well as success.
- `purgeOld` is accurately labelled: it controls whether older messages discovered past the timer
  are deleted or ignored, and ignored messages are no longer permanently remembered.
- Queue persistence is serialized and coalesced, with a best-effort flush on suspend.
- The Chrome manifest now declares `minimum_chrome_version` 127.

### Added
- A **Detection** row in the popup status panel showing the last detection path and count, or a
  warning when the page hook is blocked.
- Regression tests for the startup race, stale-token race, account switching, purge-now during a
  tick, scan rotation, popup polling, custom timer validation, relative page-hook URLs and Chrome's
  minimum version.

### Changed
- Removed the message-type whitelist from fiber detection; the author check in the background is
  what restricts deletion to your own messages, so newer Discord message types keep working.
- README now qualifies the deletion timing promise, describes the actual default 5-minute timer,
  and documents account-switch/browser-restart queue behaviour.
- Spanish popup title now matches the product name.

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
