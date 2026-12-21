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
const RETRY_INTERVAL_MS = 1000;
const RETRY_LIMIT = 120;
const RETRY_MAX_BACKOFF_MS = 30000;
const CHECK_TTL_MS = 30000;
const SEEN_LIMIT = 20000;

const seen = new Set();
const retries = new Map(); // id -> { msg, attempts, nextAt }
const inFlight = new Set();
let checked = new WeakMap(); // element -> last fiber inspection timestamp
let scanIndex = 0;
let enabled = true;

const log = (...a) => console.log('[auto-delete/cs]', ...a);

/* ---------------- settings ---------------- */
function setEnabled(value) {
  enabled = value !== false;
  if (!enabled) {
    retries.clear();
    return;
  }
  startScanning();
}

async function refreshSettings() {
  try {
    const stored = await api.storage.local.get(['enabled']);
    setEnabled(stored?.enabled !== false);
  } catch (e) {
    log('could not read settings', e?.message ?? e);
  }
}

api.storage.local.onChanged?.addListener((changes) => {
  if ('enabled' in changes) setEnabled(changes.enabled.newValue !== false);
  if ('purgeOld' in changes) {
    // Previously ignored expired messages are not in `seen`; force a fresh pass so
    // enabling purgeOld can act on them without reloading Discord.
    checked = new WeakMap();
    if (enabled) scanAll();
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
        // The author check in the background keeps only your own messages, so no
        // hard-coded message-type whitelist is needed here.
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
const TARGET_SELECTOR = TARGETS.join(',');

/* ---------------- sending to the background ---------------- */
function sendRuntime(message) {
  try {
    const result = api.runtime.sendMessage(message);
    if (result && typeof result.catch === 'function') result.catch(() => {});
    return result;
  } catch {
    return null;
  }
}

function rememberSeen(id) {
  seen.add(id);
  while (seen.size > SEEN_LIMIT) {
    const oldest = seen.values().next().value;
    if (oldest === undefined) break;
    seen.delete(oldest);
  }
}

/* An id is only kept once the background accepted it (or rejected it as foreign/duplicate):
 * if the identity was not resolved yet, the message is retried until it is. */
function transmit(msg, retrying) {
  if (!msg?.id || !msg.channelId) return;
  if (inFlight.has(msg.id)) return;
  if (retrying) {
    if (seen.has(msg.id)) { retries.delete(msg.id); return; }
  } else if (seen.has(msg.id) || retries.has(msg.id)) {
    return;
  }
  inFlight.add(msg.id);

  const scheduleRetry = () => {
    seen.delete(msg.id);
    if (!enabled) { retries.delete(msg.id); return; }
    const attempts = (retries.get(msg.id)?.attempts ?? 0) + 1;
    if (attempts <= RETRY_LIMIT) {
      // The first retry is eligible on the next 1 s tick; later failures back off so a
      // page full of unresolved messages cannot flood the background forever.
      const backoff = attempts <= 1 ? 0 : Math.min(RETRY_INTERVAL_MS * 2 ** (attempts - 2), RETRY_MAX_BACKOFF_MS);
      retries.set(msg.id, { msg, attempts, nextAt: Date.now() + backoff });
    } else {
      retries.delete(msg.id);
      rememberSeen(msg.id);
    }
  };

  let request;
  try {
    request = api.runtime.sendMessage({ type: 'AD_MSG_SEEN', payload: msg, retry: Boolean(retrying) });
  } catch {
    request = Promise.reject(new Error('runtime unavailable'));
  }

  Promise.resolve(request)
    .then((res) => {
      inFlight.delete(msg.id);
      if (!enabled) { retries.delete(msg.id); return; }
      if (res?.retry) {
        scheduleRetry();
        return;
      }
      if (res?.ignored) {
        // The background intentionally ignored this message (disabled or purgeOld off).
        // Forget it locally so re-enabling settings can still re-detect it.
        seen.delete(msg.id);
        retries.delete(msg.id);
        return;
      }
      if (res && res.ok !== false) {
        rememberSeen(msg.id);
        retries.delete(msg.id);
        return;
      }
      scheduleRetry();
    })
    .catch(() => {
      inFlight.delete(msg.id);
      if (!enabled) { retries.delete(msg.id); return; }
      scheduleRetry();
    });
}

function sendToBackground(msg) {
  transmit(msg, false);
}

function retryPending() {
  if (!enabled || !retries.size) return;
  const now = Date.now();
  for (const [id, entry] of [...retries]) {
    if (inFlight.has(id)) continue;
    if (entry.nextAt && now < entry.nextAt) continue;
    transmit(entry.msg, true);
  }
}

/* ---------------- scanning the Discord DOM ---------------- */
function inspectRecent(el, maxDepth, now) {
  const last = checked.get(el);
  if (last !== undefined && now - last < CHECK_TTL_MS) return false;
  checked.set(el, now);
  const msg = messageFromFiber(el, maxDepth);
  if (msg) {
    sendToBackground(msg);
    return true;
  }
  return false;
}

function scan(root) {
  if (!enabled || !(root instanceof Element)) return;
  try {
    const nodes = [root, ...root.querySelectorAll(TARGET_SELECTOR)];
    for (const el of nodes) {
      const msg = messageFromFiber(el);
      if (msg) sendToBackground(msg);
    }
  } catch (e) {
    log('scan failed', e?.message ?? e);
  }
}

function scanAll() {
  if (!enabled || !document.body) return;
  const now = Date.now();
  try {
    // Check likely message rows first, regardless of where they sit in a huge DOM tree.
    for (const el of document.body.querySelectorAll(TARGET_SELECTOR)) {
      inspectRecent(el, 12, now);
    }

    // Rotating fallback sweep over every element. Only fresh inspections count toward the
    // budget, and the cursor advances so a large page is covered over several runs instead
    // of re-checking the same first few nodes forever.
    const all = document.body.querySelectorAll('*');
    const total = all.length;
    if (!total) return;
    let inspected = 0;
    let steps = 0;
    let index = scanIndex % total;
    while (steps < total && inspected < SCAN_LIMIT) {
      const el = all[index];
      index = (index + 1) % total;
      steps++;
      const last = checked.get(el);
      if (last !== undefined && now - last < CHECK_TTL_MS) continue;
      checked.set(el, now);
      inspected++;
      const msg = messageFromFiber(el, 6);
      if (msg) sendToBackground(msg);
    }
    scanIndex = index;
  } catch (e) {
    log('scan failed', e?.message ?? e);
  }
}

/* ---------------- optional hook inside the page realm ---------------- */
/* If Discord does not block the injection, page-hook.js captures the messages sent from this
 * tab (with their exact id, channel and timestamp) plus the session token. If the page CSP
 * blocks it, nothing happens: the fiber scan above is the primary detection path.
 */
const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
const SNOWFLAKE = /^\d{17,20}$/;
let hookReported = false;

function reportHook(ok) {
  if (hookReported) return;
  hookReported = true;
  sendRuntime({ type: 'AD_HOOK_STATUS', ok });
}

function injectPageHook() {
  window.addEventListener('message', (ev) => {
    // only accept what this very window posted
    if (ev.source !== window || ev.origin !== window.location.origin) return;
    const data = ev.data;
    if (!data || typeof data !== 'object' || data[MARKER] !== nonce) return;
    if (data.kind === 'token' && typeof data.token === 'string' && data.token) {
      sendRuntime({ type: 'AD_TOKEN_FROM_PAGE', token: data.token });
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

  try {
    const s = document.createElement('script');
    s.src = api.runtime.getURL('page-hook.js');
    s.dataset.nonce = nonce;
    s.async = false;
    const cleanup = () => { try { s.remove(); } catch {} };
    // The nonce must not stay readable in the DOM: remove the tag on success or error.
    s.addEventListener('load', () => { cleanup(); reportHook(true); }, { once: true });
    s.addEventListener('error', () => { cleanup(); reportHook(false); }, { once: true });
    (document.head || document.documentElement).appendChild(s);
  } catch (e) {
    log('page hook not injected', e?.message ?? e);
    reportHook(false);
  }
}

/* ---------------- startup ---------------- */
let scanningStarted = false;
function startScanning() {
  if (scanningStarted || !document.body) return;
  scanningStarted = true;
  new MutationObserver((records) => {
    if (!enabled) return;
    for (const r of records) for (const node of r.addedNodes) scan(node);
  }).observe(document.body, { childList: true, subtree: true });
  setInterval(scanAll, SCAN_INTERVAL_MS);
  setInterval(retryPending, RETRY_INTERVAL_MS);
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
