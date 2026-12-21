/*
 * SPDX-License-Identifier: GPL-3.0-only
 * SPDX-FileCopyrightText: 2026 Rob1ts
 *
 * This file is part of Discord Auto-Delete.
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE for the full text.
 */

/* Discord Auto-Delete · extension background worker
 * Handles: persisted settings, Discord token capture, user identification,
 * the message queue with the global timer, and the actual deletions via the API.
 * Runs both as a persistent background page (Firefox, MV2) and as a service worker
 * (Chrome, MV3), so the queue is mirrored to in-memory session storage and Chrome gets
 * alarms to wake the worker up.
 */

const api = globalThis.browser ?? globalThis.chrome;
const IS_FIREFOX = typeof globalThis.browser !== 'undefined';
const IS_SERVICE_WORKER = typeof globalThis.ServiceWorkerGlobalScope !== 'undefined';

const DEFAULTS = {
  enabled: true,
  delayMs: 5 * 60 * 1000,   // global timer: 5 minutes
  purgeOld: true,           // delete older messages that are already past the timer
  lang: 'auto',             // 'auto' | 'es' | 'en'
};

const TICK_MS = 400;
const DELETE_PER_TICK = 2;
const DELETE_PER_WAKE = 20;
const MAX_ATTEMPTS = 5;
const RETRY_BASE_MS = 5000;
const RETRY_MAX_MS = 15 * 60 * 1000;
const SEEN_LIMIT = 20000;
const MAX_DELAY_MS = 365 * 24 * 60 * 60 * 1000; // 1 year, matches the popup limit
const WAKE_ALARM = 'ad-tick';

const state = {
  settings: { ...DEFAULTS },
  token: null,
  apiBase: 'https://discord.com/api/v10',
  me: null,
  username: null,
  accountId: null,
  pending: new Map(), // id -> { channelId, timestamp, deleteAt, attempts }
  seen: new Set(),
  lastResult: null,
  detection: { messages: 0, lastAt: null, lastOrigin: null },
  hook: null, // null | 'loaded' | 'blocked'
};

const log = (...a) => console.log('[auto-delete/bg]', ...a);
const warn = (...a) => console.warn('[auto-delete/bg]', ...a);

/* ---------------- storage helpers (Firefox promises, Chrome callbacks) ---------------- */
function storageGet(area, keys) {
  const target = api.storage?.[area];
  if (!target) return Promise.resolve({});
  if (IS_FIREFOX) {
    try {
      return Promise.resolve(target.get(keys)).catch(() => ({}));
    } catch {
      return Promise.resolve({});
    }
  }
  return new Promise((resolve) => {
    try {
      target.get(keys, (value) => {
        void api.runtime.lastError;
        resolve(value ?? {});
      });
    } catch {
      resolve({});
    }
  });
}

function storageSet(area, value) {
  const target = api.storage?.[area];
  if (!target) return Promise.resolve();
  if (IS_FIREFOX) {
    try {
      return Promise.resolve(target.set(value)).catch(() => {});
    } catch {
      return Promise.resolve();
    }
  }
  return new Promise((resolve) => {
    try {
      target.set(value, () => {
        void api.runtime.lastError;
        resolve();
      });
    } catch {
      resolve();
    }
  });
}

/* ---------------- queue persistence across background restarts ---------------- */
/* storage.session lives in memory only: the token and the queue survive a Chrome
 * service-worker restart but never touch the disk. */
let persistTimer = null;
let persistChain = Promise.resolve();
let queueEpoch = 0; // bumped when the queue is cleared or the Discord account changes

function schedulePersist() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void persistQueue();
  }, 100);
}

function sessionSnapshot() {
  return {
    pending: [...state.pending],
    seen: [...state.seen],
    token: state.token,
    accountId: state.accountId,
  };
}

function persistQueue() {
  const snapshot = sessionSnapshot();
  // Serialize writes so an older snapshot can never finish after a newer one.
  persistChain = persistChain.catch(() => {}).then(() => storageSet('session', snapshot));
  return persistChain;
}

function flushScheduledPersist() {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  return persistQueue();
}

async function restoreQueue() {
  const saved = await storageGet('session', ['pending', 'seen', 'token', 'accountId']);
  if (Array.isArray(saved.pending)) {
    for (const entry of saved.pending) {
      if (!Array.isArray(entry) || entry.length < 2) continue;
      const [rawId, info] = entry;
      if (rawId === undefined || rawId === null || !info || typeof info.channelId !== 'string') continue;
      const timestamp = Number(info.timestamp);
      const deleteAt = Number(info.deleteAt);
      if (!Number.isFinite(timestamp) || !Number.isFinite(deleteAt)) continue;
      const attempts = Number(info.attempts);
      state.pending.set(String(rawId), {
        channelId: info.channelId,
        timestamp,
        deleteAt,
        attempts: Number.isFinite(attempts) ? attempts : 0,
      });
    }
  }
  if (Array.isArray(saved.seen)) {
    for (const id of saved.seen) if (id !== undefined && id !== null) state.seen.add(String(id));
  }
  if (typeof saved.token === 'string' && saved.token) state.token = saved.token;
  if (typeof saved.accountId === 'string' && saved.accountId) state.accountId = saved.accountId;
}

/* ---------------- settings ---------------- */
const validDelay = (ms) => Number.isFinite(ms) && ms >= 1000 && ms <= MAX_DELAY_MS;
const validLang = (lang) => ['auto', 'es', 'en'].includes(lang);

async function loadSettings() {
  const stored = await storageGet('local', Object.keys(DEFAULTS));
  state.settings = { ...DEFAULTS, ...stored };
  if (!validDelay(state.settings.delayMs)) {
    state.settings.delayMs = DEFAULTS.delayMs;
  }
  state.settings.delayMs = Math.round(state.settings.delayMs);
  if (!validLang(state.settings.lang)) {
    state.settings.lang = DEFAULTS.lang;
  }
  state.settings.enabled = state.settings.enabled !== false;
  state.settings.purgeOld = state.settings.purgeOld !== false;
}

/* Anything coming from the popup (or any other sender) is untrusted: keep only known keys
 * with sane values, otherwise a NaN timer would freeze the queue forever. */
function sanitizePatch(patch) {
  const clean = {};
  if (!patch || typeof patch !== 'object') return clean;
  if ('enabled' in patch) clean.enabled = patch.enabled !== false;
  if ('purgeOld' in patch) clean.purgeOld = patch.purgeOld !== false;
  if ('delayMs' in patch) {
    const ms = Number(patch.delayMs);
    if (validDelay(ms)) clean.delayMs = Math.round(ms);
  }
  if ('lang' in patch && validLang(patch.lang)) clean.lang = patch.lang;
  return clean;
}

function clearQueue() {
  queueEpoch += 1;
  state.pending.clear();
  state.seen.clear();
  schedulePersist();
}

async function saveSettings(patch) {
  const clean = sanitizePatch(patch);
  if (!Object.keys(clean).length) return state.settings;
  state.settings = { ...state.settings, ...clean };
  await storageSet('local', clean);
  if ('delayMs' in clean) rescheduleAll();
  if ('enabled' in clean && !state.settings.enabled) clearQueue();
  return state.settings;
}

/* ---------------- token and API base taken from Discord's own traffic ---------------- */
function setToken(raw) {
  const cleaned = String(raw ?? '').replace(/^(Bearer|token)\s+/i, '').trim();
  if (!cleaned || cleaned === state.token) return false;
  state.token = cleaned;
  // A new token can belong to another account: never keep the previous identity.
  state.me = null;
  state.username = null;
  log('token captured');
  schedulePersist();
  identifySelf();
  return true;
}

api.webRequest.onSendHeaders.addListener(
  (details) => {
    const url = details.url ?? '';
    const m = url.match(/^(https?:\/\/[^/]+\/api\/v\d+)/i);
    if (m) state.apiBase = m[1];
    const auth = (details.requestHeaders ?? []).find((h) => /^authorization$/i.test(h.name));
    if (auth?.value) setToken(auth.value);
  },
  { urls: ['https://discord.com/api/*', 'https://discordapp.com/api/*'] },
  ['requestHeaders']
);

let identifyTask = null;

function identifySelf(force = false) {
  const token = state.token;
  if (!token || (state.me && !force)) return Promise.resolve(false);
  if (identifyTask && identifyTask.token === token) return identifyTask.promise;

  const task = { token, promise: null };
  task.promise = (async () => {
    try {
      const res = await fetch(`${state.apiBase}/users/@me`, { headers: { Authorization: token } });
      // A newer token may have been captured while this request was in flight.
      if (state.token !== token) return false;
      if (res.status === 401) {
        state.token = null;
        state.me = null;
        state.username = null;
        schedulePersist();
        warn('users/@me rejected the token');
        return false;
      }
      if (!res.ok) { warn('users/@me returned', res.status); return false; }
      const me = await res.json();
      if (state.token !== token) return false;
      if (me?.id) {
        const nextId = String(me.id);
        if (state.accountId && state.accountId !== nextId) {
          // Messages queued under the previous account are not ours anymore.
          if (state.pending.size || state.seen.size) warn('account changed; clearing pending queue');
          queueEpoch += 1;
          state.pending.clear();
          state.seen.clear();
          state.lastResult = null;
        }
        state.accountId = nextId;
        state.me = nextId;
        state.username = me.username ?? null;
        schedulePersist();
        log('user identified:', state.me, state.username);
        return true;
      }
    } catch (e) {
      warn('users/@me failed', e?.message ?? e);
    }
    return false;
  })();
  identifyTask = task;
  task.promise.finally(() => { if (identifyTask === task) identifyTask = null; });
  return task.promise;
}

/* ---------------- queue ---------------- */
function computeDeleteAt(timestamp) {
  return timestamp + state.settings.delayMs;
}

function rescheduleAll() {
  for (const info of state.pending.values()) {
    info.deleteAt = computeDeleteAt(info.timestamp);
  }
  schedulePersist();
}

function pruneSeen() {
  if (state.seen.size <= SEEN_LIMIT) return;
  // insertion order = detection order: drop the oldest ids that are not still queued
  for (const id of state.seen) {
    if (state.seen.size <= SEEN_LIMIT / 2) break;
    if (!state.pending.has(id)) state.seen.delete(id);
  }
}

function rememberSeen(id) {
  state.seen.add(id);
  pruneSeen();
}

function enqueue({ id, channelId, timestamp, authorId }) {
  if (!state.settings.enabled) return { added: false, ignored: true };
  if (!id || !channelId) return { added: false };

  const key = String(id);
  if (state.seen.has(key)) return { added: false };

  // Own messages only: without a resolved identity we cannot tell whose message it is.
  if (!state.me || !authorId) return { added: false, retry: true };
  if (String(authorId) !== state.me) return { added: false };

  const ts = Number.isFinite(timestamp) ? timestamp : Date.now();
  const deleteAt = computeDeleteAt(ts);
  if (!state.settings.purgeOld && deleteAt <= Date.now()) {
    // Ignored for now; not remembered so enabling purgeOld later can still act on it.
    return { added: false, ignored: true };
  }

  rememberSeen(key);
  state.pending.set(key, { channelId, timestamp: ts, deleteAt, attempts: 0 });
  schedulePersist();
  return { added: true };
}

async function deleteMessage(channelId, id, token = state.token) {
  if (!token) {
    state.lastResult = { id, ok: false, reason: 'no session token (open Discord and reload)' };
    warn('no token, cannot delete', id);
    return { ok: false, retryAfterMs: 0 };
  }
  try {
    const res = await fetch(`${state.apiBase}/channels/${channelId}/messages/${id}`, {
      method: 'DELETE',
      headers: { Authorization: token },
    });
    if (res.ok || res.status === 404) {
      state.lastResult = { id, ok: true, at: Date.now() };
      log('deleted', id);
      return { ok: true, retryAfterMs: 0 };
    }

    let retryAfterMs = 0;
    if (res.status === 429) {
      const header = Number(res.headers?.get?.('retry-after'));
      if (Number.isFinite(header) && header > 0) {
        retryAfterMs = header * 1000;
      } else {
        try {
          const body = await res.json();
          const ra = Number(body?.retry_after);
          if (Number.isFinite(ra) && ra > 0) retryAfterMs = ra * 1000;
        } catch { /* no usable body: fall back to the exponential backoff */ }
      }
    }
    if (res.status === 401 && state.token === token) {
      // stale token: drop it so the next Discord request can capture a fresh one
      state.token = null;
      state.me = null;
      state.username = null;
      schedulePersist();
    }

    state.lastResult = { id, ok: false, reason: `HTTP ${res.status}`, at: Date.now() };
    warn('could not delete', id, 'HTTP', res.status);
    return { ok: false, retryAfterMs };
  } catch (e) {
    state.lastResult = { id, ok: false, reason: e?.message ?? 'network error', at: Date.now() };
    warn('network error deleting', id, e?.message ?? e);
    return { ok: false, retryAfterMs: 0 };
  }
}

function retryDelay(attempts, retryAfterMs) {
  if (retryAfterMs > 0) return retryAfterMs;
  return Math.min(RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1), RETRY_MAX_MS);
}

let ticking = false;
let drainAll = false;
let drainWaiters = [];

async function processQueue(budget = DELETE_PER_TICK) {
  if (ticking) return;
  if (!state.settings.enabled) return;
  ticking = true;
  try {
    await ready;
    if (!state.settings.enabled) return;
    if (!state.token) return;
    if (!state.me) await identifySelf();

    let remaining = budget;
    while (true) {
      const passBudget = drainAll ? Number.POSITIVE_INFINITY : remaining;
      if (passBudget <= 0) break;
      const now = Date.now();
      const due = [];
      for (const [id, info] of state.pending) {
        if (due.length >= passBudget) break;
        if (info.deleteAt <= now) due.push([id, info]);
      }
      if (!due.length) break;

      const epoch = queueEpoch;
      const token = state.token;
      // take them out first so a failure can be re-inserted without being retried twice in this pass
      for (const [id] of due) state.pending.delete(id);

      for (let i = 0; i < due.length; i++) {
        if (queueEpoch !== epoch) break; // queue cleared or account switched: drop the rest
        if (state.token !== token) {
          // Token refreshed mid-batch: put untouched entries back for the next tick.
          for (let j = i; j < due.length; j++) {
            const [id, info] = due[j];
            if (!state.pending.has(id)) state.pending.set(id, info);
          }
          break;
        }
        const [id, info] = due[i];
        const res = await deleteMessage(info.channelId, id, token);
        if (res.ok || state.pending.has(id)) continue;
        if (queueEpoch !== epoch) continue; // account switched/queue cleared while deleting

        const attempts = (info.attempts ?? 0) + 1;
        if (attempts > MAX_ATTEMPTS) {
          warn('giving up on', id, 'after', attempts - 1, 'attempts');
          continue;
        }
        const delay = retryDelay(attempts, res.retryAfterMs);
        state.pending.set(id, { ...info, attempts, deleteAt: Date.now() + delay });
        log('will retry', id, 'in', delay, 'ms (attempt', attempts + ')');
      }
      remaining -= due.length;
      schedulePersist();
      if (!drainAll) break;
    }
  } finally {
    ticking = false;
    drainAll = false;
    const waiters = drainWaiters;
    drainWaiters = [];
    for (const resolve of waiters) resolve();
  }
}

async function purgeNow() {
  if (!state.settings.enabled) return statusSnapshot();
  for (const info of state.pending.values()) info.deleteAt = 0;
  drainAll = true;
  schedulePersist();
  if (ticking) {
    await new Promise((resolve) => { drainWaiters.push(resolve); });
  } else {
    await processQueue(Number.POSITIVE_INFINITY);
  }
  return statusSnapshot();
}

let tickTimer = null;
function startWorker() {
  if (tickTimer) return;
  tickTimer = setInterval(processQueue, TICK_MS);
}

/* Chrome kills the service worker when it is idle: an alarm wakes it up every 30 s
 * (the minimum period) and the restored queue keeps working across restarts. */
if (IS_SERVICE_WORKER && api.alarms) {
  api.alarms.onAlarm.addListener((alarm) => {
    if (alarm?.name === WAKE_ALARM) processQueue(DELETE_PER_WAKE);
  });
  try {
    api.alarms.create(WAKE_ALARM, { periodInMinutes: 0.5 });
  } catch (e) {
    warn('could not create the wake-up alarm', e?.message ?? e);
  }
}

/* ---------------- messages from the content script and the popup ---------------- */
/* Firefox supports returning a promise; Chrome needs sendResponse plus a `true` return. */
const HANDLED_TYPES = new Set([
  'AD_MSG_SEEN',
  'AD_GET_STATUS',
  'AD_SET',
  'AD_PURGE_NOW',
  'AD_TOKEN_FROM_PAGE',
  'AD_HOOK_STATUS',
]);

async function handleMessage(msg) {
  // Also await ready for the popup/content messages so settings, queue and token
  // restored from storage are in effect before anything reads or mutates state.
  await ready;
  switch (msg.type) {
    case 'AD_MSG_SEEN': {
      const payload = msg.payload ?? {};
      if (!msg.retry) {
        state.detection.messages += 1;
        state.detection.lastAt = Date.now();
        state.detection.lastOrigin = typeof payload.origin === 'string' ? payload.origin : 'unknown';
      }
      return { ok: true, ...enqueue(payload) };
    }

    case 'AD_GET_STATUS':
      return statusSnapshot();

    case 'AD_SET':
      await saveSettings(msg.patch ?? {});
      return statusSnapshot();

    case 'AD_PURGE_NOW':
      return purgeNow();

    case 'AD_TOKEN_FROM_PAGE':
      setToken(msg.token);
      return { ok: true };

    case 'AD_HOOK_STATUS':
      state.hook = msg.ok ? 'loaded' : 'blocked';
      return { ok: true };

    default:
      return undefined;
  }
}

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string' || !HANDLED_TYPES.has(msg.type)) return;
  const promise = handleMessage(msg);
  if (IS_FIREFOX) return promise;
  promise.then(
    (value) => sendResponse(value),
    () => sendResponse(undefined)
  );
  return true;
});

function statusSnapshot() {
  return {
    enabled: state.settings.enabled,
    delayMs: state.settings.delayMs,
    purgeOld: state.settings.purgeOld,
    lang: state.settings.lang,
    tokenCaptured: Boolean(state.token),
    me: state.me,
    username: state.username,
    apiBase: state.apiBase,
    queue: [...state.pending.entries()].map(([id, i]) => ({
      id,
      channelId: i.channelId,
      remainingMs: Math.max(0, i.deleteAt - Date.now()),
    })),
    lastResult: state.lastResult,
    detection: { ...state.detection },
    hook: state.hook,
  };
}

const ready = (async () => {
  await loadSettings();
  await restoreQueue();
})().catch((e) => warn('startup failed', e?.message ?? e));

if (api.runtime?.onSuspend?.addListener) {
  api.runtime.onSuspend.addListener(() => { void flushScheduledPersist(); });
}

(async () => {
  await ready;
  await identifySelf();
  startWorker();
  log('background ready', state.settings);
})();
