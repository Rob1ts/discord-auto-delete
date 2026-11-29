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
 */

const MARKER = '__adHook';
const SCAN_LIMIT = 3000;
const SCAN_INTERVAL_MS = 4000;

const seen = new Set();
let enabled = true;

const log = (...a) => console.log('[auto-delete/cs]', ...a);

/* ---------------- settings ---------------- */
async function refreshSettings() {
  const stored = await browser.storage.local.get(['enabled', 'delayMs', 'purgeOld']);
  enabled = stored.enabled !== false;
  if (enabled) startScanning();
}

browser.storage.local.onChanged?.addListener((changes) => {
  if ('enabled' in changes) {
    enabled = changes.enabled.newValue !== false;
    if (enabled) startScanning();
  }
});

/* ---------------- reading the message from the React fiber ---------------- */
function messageFromFiber(el, maxDepth = 12) {
  for (const key of Object.keys(el)) {
    if (!key.startsWith('__reactFiber$') && !key.startsWith('__reactInternalInstance$')) continue;
    let fiber = el[key];
    for (let depth = 0; fiber && depth < maxDepth; depth++, fiber = fiber.return) {
      const m = fiber.memoizedProps?.message;
      if (m && typeof m.id === 'string' && m.author?.id) {
        const type = m.type ?? 0;
        if (typeof type === 'number' && type > 21) continue; // skip system messages
        const born = m.timestamp instanceof Date ? m.timestamp.getTime() : Number(Date.parse(m.timestamp ?? ''));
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

function sendToBackground(msg) {
  if (!msg?.id || !msg.channelId) return;
  if (seen.has(msg.id)) return;
  seen.add(msg.id);
  if (seen.size > 20000) seen.clear(); // the background keeps its own dedupe set

  browser.runtime
    .sendMessage({ type: 'AD_MSG_SEEN', payload: msg })
    .catch(() => { /* the page may close before the background replies */ });
}

function scan(root) {
  if (!enabled || !(root instanceof Element)) return;
  try {
    for (const el of [root, ...root.querySelectorAll(TARGETS.join(','))]) {
      const msg = messageFromFiber(el);
      if (msg) sendToBackground(msg);
    }
  } catch {}
}

function scanAll() {
  if (!enabled || !document.body) return;
  let n = 0;
  for (const el of document.body.querySelectorAll('*')) {
    if (n++ >= SCAN_LIMIT) break;
    const msg = messageFromFiber(el, 6);
    if (msg) sendToBackground(msg);
  }
}

/* ---------------- optional hook inside the page realm ---------------- */
/* If Discord does not block the injection, page-hook.js captures the messages sent from this
 * tab (with their exact id, channel and timestamp) plus the session token. If the page CSP
 * blocks it, nothing happens: the fiber scan above is the primary detection path.
 */
function injectPageHook() {
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  try {
    const s = document.createElement('script');
    s.src = browser.runtime.getURL('page-hook.js');
    s.dataset.nonce = nonce;
    (document.head || document.documentElement).appendChild(s);
  } catch {}

  window.addEventListener('message', (ev) => {
    const data = ev.data;
    if (!data || data[MARKER] !== nonce) return;
    if (data.kind === 'token' && data.token) {
      browser.runtime.sendMessage({ type: 'AD_TOKEN_FROM_PAGE', token: data.token }).catch(() => {});
      return;
    }
    if (data.kind === 'message' && data.message) {
      const m = data.message;
      const born = Number(Date.parse(m.timestamp ?? ''));
      sendToBackground({
        id: String(m.id),
        channelId: m.channel_id ?? m.channelId ?? null,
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
