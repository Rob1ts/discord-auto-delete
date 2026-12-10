# Contributing

Thanks for taking a look. A few notes that keep this add-on safe to review.

## Ground rules

- **Never broaden the permissions.** The add-on only needs `storage`, `webRequest` and the Discord
  hosts. Anything wider needs a strong justification.
- **Never persist the session token.** It lives in the background's memory and is only used for
  Discord requests. Do not log it, do not store it, do not send it anywhere else.
- **Never act on someone else's messages.** Any change to detection or scheduling must keep the
  author check and the "own tab sends only" rule for messages whose author is not resolved.
- **Keep the data declaration accurate.** If a change collects new information, update
  `data_collection_permissions` in `manifest.json` and the *Data & privacy* section of the README.
- **Keep the license.** Everything in this repository is GPL-3.0-only. Contributions are accepted
  under the same terms, so keep the `SPDX-License-Identifier: GPL-3.0-only` header on new files and
  do not import code under a license that is incompatible with GPL-3.0.

## Setup

1. Clone the repository and open `about:debugging#/runtime/this-firefox`.
2. **Load Temporary Add-on…** → pick `manifest.json`.
3. Reload Discord. Console logs are prefixed with `[auto-delete/bg]` and `[auto-delete/cs]`.

For Chrome, run `scripts/package.ps1` and load `dist/chrome` unpacked in `chrome://extensions`.

## Tests

```bash
node tests/run.mjs
```

The suite is offline: it stubs the `browser.*` APIs and drives the real `background.js`, `content.js`
and `i18n.js`, covering the queue and timer, rescheduling, purge behaviour, the author filter, the
fiber detection path and the language resolution.

## Pull requests

- Describe what changed and why in a few lines.
- Update `CHANGELOG.md` for user-visible changes.
- Run the tests and reload the add-on once in Firefox before opening the PR.
- Keep UI strings in `i18n.js` for both locales; use `data-i18n` attributes in the popup markup.
