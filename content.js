/*
 * SPDX-License-Identifier: GPL-3.0-only
 * SPDX-FileCopyrightText: 2026 Rob1ts
 *
 * This file is part of Discord Auto-Delete.
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE for the full text.
 */

/* Discord Auto-Delete · content script
 * Detects the messages you write (by reading the message object from the React fiber in the DOM
 * and, when possible, from a hook inside the page itself) and sends them to the extension
 * background, which owns the global timer and performs the deletions.
 * Shared by the Firefox and Chrome builds: the API namespace is resolved at runtime.
 */

const api = globalThis.browser ?? globalThis.chrome;

const MARKER = '__adHook';
const SCAN_LIMIT = 3000;
const SCAN_INTERVAL_MS = 4000;
const SEEN_LIMIT = 20000;

const seen = new Set();
const visited = new WeakSet();
let enabled = true;

const log = (...a) => console.log('[auto-delete/cs]', ...a);

/* ---------------- settings ---------------- */
async function refreshSettings() {
  const stored = await api.storage.local.get(['enabled']);
  enabled = stored.enabled !== false;
  if (enabled) startScanning();
}

api.storage.local.onChanged?.addListener((changes) => {
  if ('enabled' in changes) {
    enabled = changes.enabled.newValue !== false;
    if (enabled) startScanning();
  }
});

/* ---------------- reading the message from the React fiber ---------------- */
/* Content scripts see DOM nodes through Firefox's Xray wrapper, where expandos added by the page
 * (__reactFiber$…) are not visible: unwrap to the page object when available. Chrome has no
 * Xrays, so wrappedJSObject is simply absent there. */
function pageObject(el) {
  return el?.wrappedJSObject ?? el;
}

function messageFromFiber(el, maxDepth = 12) {
  const page = pageObject(el);
  if (!page) return null;
  for (const key of Object.keys(page)) {
    if (!key.startsWith('__reactFiber$') && !key.startsWith('__reactInternalInstance$')) continue;
    let fiber = page[key];
    for (let depth = 0; fiber && depth < maxDepth; depth++, fiber = fiber.return) {
      const m = fiber.memoizedProps?.message;
      if (m && typeof m.id === 'string' && m.author?.id) {
        const type = m.type ?? 0;
        if (typeof type === 'number' && type > 21) continue; // skip system messages
        // the timestamp comes from the page realm: instanceof Date is unreliable, duck-type it
        const ts = m.timestamp;
        const born = typeof ts?.getTime === 'function' ? ts.getTime() : Number(Date.parse(ts ?? ''));
        return {
          id: String(m.id),
          channelId: m.channel_id ?? m.channelId ?? null,
          authorId: String(m.author.id),
          timestamp: Number.isFinite(born) ? born : Date.now(),
          origin: 'fiber',
        };
      }
    }
  }
  return null;
}

const TARGETS = [
  '[class*="messageContainer"]',
  '[class*="backgroundMessage"]',
  '[class*="groupStart"]',
  '[class*="message-"]',
  '[role="article"]',
];

/* An id is only kept once the background accepted it: if the identity was not resolved yet,
 * the message is retried on the next scan instead of being lost. */
function sendToBackground(msg) {
  if (!msg?.id || !msg.channelId) return;
  if (seen.has(msg.id)) return;
  seen.add(msg.id); // avoids sending the same row twice while the reply is in flight

  api.runtime
    .sendMessage({ type: 'AD_MSG_SEEN', payload: msg })
    .then((res) => {
      if (res?.retry) seen.delete(msg.id);
      else if (seen.size > SEEN_LIMIT) seen.clear(); // the background keeps its own dedupe set
    })
    .catch(() => { seen.delete(msg.id); /* the page may close before the background replies */ });
}

function scan(root) {
  if (!enabled || !(root instanceof Element)) return;
  try {
    for (const el of [root, ...root.querySelectorAll(TARGETS.join(','))]) {
      const msg = messageFromFiber(el);
      if (msg) sendToBackground(msg);
    }
  } catch (e) {
    log('scan failed', e?.message ?? e);
  }
}

function scanAll() {
  if (!enabled || !document.body) return;
  let n = 0;
  for (const el of document.body.querySelectorAll('*')) {
    if (n++ >= SCAN_LIMIT) break;
    if (visited.has(el)) continue;
    visited.add(el);
    const msg = messageFromFiber(el, 6);
    if (msg) sendToBackground(msg);
  }
}

/* ---------------- optional hook inside the page realm ---------------- */
/* If Discord does not block the injection, page-hook.js captures the messages sent from this
 * tab (with their exact id, channel and timestamp) plus the session token. If the page CSP
 * blocks it, nothing happens: the fiber scan above is the primary detection path.
 */
const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
const SNOWFLAKE = /^\d{17,20}$/;

function injectPageHook() {
  try {
    const s = document.createElement('script');
    s.src = api.runtime.getURL('page-hook.js');
    s.dataset.nonce = nonce;
    (document.head || document.documentElement).appendChild(s);
    // the nonce must not stay readable in the DOM: any page script could forge messages with it
    s.addEventListener('load', () => s.remove());
  } catch (e) {
    log('page hook not injected', e?.message ?? e);
  }

  window.addEventListener('message', (ev) => {
    // only accept what this very window posted
    if (ev.source !== window || ev.origin !== window.location.origin) return;
    const data = ev.data;
    if (!data || data[MARKER] !== nonce) return;
    if (data.kind === 'token' && data.token) {
      api.runtime.sendMessage({ type: 'AD_TOKEN_FROM_PAGE', token: data.token }).catch(() => {});
      return;
    }
    if (data.kind === 'message' && data.message) {
      const m = data.message;
      if (!SNOWFLAKE.test(String(m.id ?? ''))) return;
      const channelId = String(m.channel_id ?? m.channelId ?? '');
      if (!SNOWFLAKE.test(channelId)) return;
      const born = Number(Date.parse(m.timestamp ?? ''));
      sendToBackground({
        id: String(m.id),
        channelId,
        authorId: m.author?.id ? String(m.author.id) : null,
        timestamp: Number.isFinite(born) ? born : Date.now(),
        origin: 'page-hook',
      });
    }
  });
}

/* ---------------- startup ---------------- */
let scanningStarted = false;
function startScanning() {
  if (scanningStarted || !document.body) return;
  scanningStarted = true;
  new MutationObserver((records) => {
    for (const r of records) for (const node of r.addedNodes) scan(node);
  }).observe(document.body, { childList: true, subtree: true });
  setInterval(scanAll, SCAN_INTERVAL_MS);
  scanAll();
  log('watching the Discord DOM');
}

function whenReady(cb) {
  if (document.body) return cb();
  const obs = new MutationObserver(() => {
    if (document.body) {
      obs.disconnect();
      cb();
    }
  });
  obs.observe(document, { childList: true, subtree: true });
}

injectPageHook();
whenReady(() => refreshSettings());
