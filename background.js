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
 */

const DEFAULTS = {
  enabled: true,
  delayMs: 5 * 60 * 1000,   // global timer: 5 minutes
  purgeOld: true,           // delete already-expired messages right away when Discord loads
  lang: 'auto',             // 'auto' | 'es' | 'en'
};

const TICK_MS = 400;
const DELETE_PER_TICK = 2;

const state = {
  settings: { ...DEFAULTS },
  token: null,
  apiBase: 'https://discord.com/api/v10',
  me: null,
  username: null,
  pending: new Map(), // id -> { channelId, timestamp, deleteAt }
  seen: new Set(),
  lastResult: null,
};

const log = (...a) => console.log('[auto-delete/bg]', ...a);
const warn = (...a) => console.warn('[auto-delete/bg]', ...a);

/* ---------------- settings ---------------- */
async function loadSettings() {
  const stored = await browser.storage.local.get(Object.keys(DEFAULTS));
  state.settings = { ...DEFAULTS, ...stored };
  if (!Number.isFinite(state.settings.delayMs) || state.settings.delayMs < 1000) {
    state.settings.delayMs = DEFAULTS.delayMs;
  }
  if (!['auto', 'es', 'en'].includes(state.settings.lang)) {
    state.settings.lang = DEFAULTS.lang;
  }
}

async function saveSettings(patch) {
  state.settings = { ...state.settings, ...patch };
  await browser.storage.local.set(patch);
  if ('delayMs' in patch) rescheduleAll();
  if ('enabled' in patch && !state.settings.enabled) {
    state.pending.clear();
  }
}

/* ---------------- token and API base taken from Discord's own traffic ---------------- */
browser.webRequest.onSendHeaders.addListener(
  (details) => {
    const url = details.url ?? '';
    const m = url.match(/^(https?:\/\/[^/]+\/api\/v\d+)/i);
    if (m) state.apiBase = m[1];
    const auth = (details.requestHeaders ?? []).find((h) => /^authorization$/i.test(h.name));
    if (auth?.value) {
      const cleaned = String(auth.value).replace(/^(Bearer|token)\s+/i, '').trim();
      if (cleaned && cleaned !== state.token) {
        state.token = cleaned;
        log('token captured');
        identifySelf();
      }
    }
  },
  { urls: ['https://discord.com/api/*', 'https://discordapp.com/api/*'] },
  ['requestHeaders']
);

async function identifySelf(force = false) {
  if (!state.token || (state.me && !force)) return false;
  try {
    const res = await fetch(`${state.apiBase}/users/@me`, { headers: { Authorization: state.token } });
    if (!res.ok) { warn('users/@me returned', res.status); return false; }
    const me = await res.json();
    if (me?.id) {
      state.me = String(me.id);
      state.username = me.username ?? null;
      log('user identified:', state.me, state.username);
      return true;
    }
  } catch (e) {
    warn('users/@me failed', e?.message ?? e);
  }
  return false;
}

/* ---------------- queue ---------------- */
function computeDeleteAt(timestamp) {
  return timestamp + state.settings.delayMs;
}

function rescheduleAll() {
  for (const info of state.pending.values()) {
    info.deleteAt = computeDeleteAt(info.timestamp);
  }
}

function rememberSeen(id) {
  state.seen.add(id);
  if (state.seen.size > 20000) {
    for (const id of state.seen) if (!state.pending.has(id)) state.seen.delete(id);
  }
}

function enqueue({ id, channelId, timestamp, authorId }) {
  if (!state.settings.enabled) return false;
  if (!id || !channelId) return false;
  if (state.seen.has(String(id))) return false;

  // own messages only: if we know who you are and the author is someone else, drop it
  if (state.me && authorId && String(authorId) !== state.me) return false;

  const ts = Number.isFinite(timestamp) ? timestamp : Date.now();
  const deleteAt = computeDeleteAt(ts);
  if (!state.settings.purgeOld && deleteAt <= Date.now()) {
    rememberSeen(String(id)); // already expired at load time: leave it alone
    return false;
  }

  rememberSeen(String(id));
  state.pending.set(String(id), { channelId, timestamp: ts, deleteAt });
  return true;
}

async function deleteMessage(channelId, id) {
  if (!state.token) {
    state.lastResult = { id, ok: false, reason: 'no session token (open Discord and reload)' };
    warn('no token, cannot delete', id);
    return;
  }
  try {
    const res = await fetch(`${state.apiBase}/channels/${channelId}/messages/${id}`, {
      method: 'DELETE',
      headers: { Authorization: state.token },
    });
    if (res.ok || res.status === 404) {
      state.lastResult = { id, ok: true, at: Date.now() };
      log('deleted', id);
      return;
    }
    state.lastResult = { id, ok: false, reason: `HTTP ${res.status}`, at: Date.now() };
    warn('could not delete', id, 'HTTP', res.status);
  } catch (e) {
    state.lastResult = { id, ok: false, reason: e?.message ?? 'network error', at: Date.now() };
    warn('network error deleting', id, e?.message ?? e);
  }
}

let tickTimer = null;
function startWorker() {
  if (tickTimer) return;
  tickTimer = setInterval(async () => {
    if (!state.settings.enabled) return;
    if (!state.token && !state.me) await identifySelf();
    if (!state.token) return;

    const now = Date.now();
    let budget = DELETE_PER_TICK;
    for (const [id, info] of state.pending) {
      if (budget <= 0) break;
      if (info.deleteAt <= now) {
        state.pending.delete(id);
        await deleteMessage(info.channelId, id);
        budget--;
      }
    }
  }, TICK_MS);
}

/* ---------------- messages from the content script and the popup ---------------- */
browser.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || typeof msg.type !== 'string') return;

  switch (msg.type) {
    case 'AD_MSG_SEEN': {
      const added = enqueue(msg.payload ?? {});
      return Promise.resolve({ ok: true, added });
    }

    case 'AD_GET_STATUS':
      return Promise.resolve(statusSnapshot());

    case 'AD_SET':
      return saveSettings(msg.patch ?? {}).then(() => statusSnapshot());

    case 'AD_PURGE_NOW': {
      for (const info of state.pending.values()) info.deleteAt = 0;
      return Promise.resolve(statusSnapshot());
    }

    case 'AD_TOKEN_FROM_PAGE': {
      const cleaned = String(msg.token ?? '').replace(/^(Bearer|token)\s+/i, '').trim();
      if (cleaned && cleaned !== state.token) {
        state.token = cleaned;
        identifySelf();
      }
      return Promise.resolve({ ok: true });
    }

    default:
      return;
  }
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
  };
}

(async () => {
  await loadSettings();
  await identifySelf();
  startWorker();
  log('background ready', state.settings);
})();
