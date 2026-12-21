/*
 * SPDX-License-Identifier: GPL-3.0-only
 * SPDX-FileCopyrightText: 2026 Rob1ts
 *
 * This file is part of Discord Auto-Delete.
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE for the full text.
 */

/* Discord Auto-Delete · popup (language: auto/es/en, browser-detected) */

const api = globalThis.browser ?? globalThis.chrome;

const MIN_CUSTOM_MIN = 0.05;
const MAX_CUSTOM_MIN = 525600; // 1 year

const els = {
  toggle: document.getElementById('toggle'),
  delay: document.getElementById('delay'),
  customWrap: document.getElementById('customWrap'),
  customMin: document.getElementById('customMin'),
  customError: document.getElementById('customError'),
  applyCustom: document.getElementById('applyCustom'),
  delayNow: document.getElementById('delayNow'),
  lang: document.getElementById('lang'),
  purgeOld: document.getElementById('purgeOld'),
  stEnabled: document.getElementById('stEnabled'),
  stToken: document.getElementById('stToken'),
  stUser: document.getElementById('stUser'),
  stQueue: document.getElementById('stQueue'),
  stLast: document.getElementById('stLast'),
  stDetect: document.getElementById('stDetect'),
  purgeNow: document.getElementById('purgeNow'),
};

const PRESETS = [30000, 60000, 120000, 300000, 600000, 900000, 1200000, 1800000, 3600000];

let lang = AD_I18N.FALLBACK;
let status = null;
let timer = null;
let refreshing = false;

const t = (key, params) => AD_I18N.t(key, lang, params);

async function send(type, patch) {
  try {
    return await api.runtime.sendMessage(patch ? { type, patch } : { type });
  } catch {
    return null; // background not reachable: keep the popup alive
  }
}

async function apply(type, patch) {
  const st = await send(type, patch);
  if (st) render(st);
  return st;
}

function fmt(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return `0 ${t('unit_s')}`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} ${t('unit_s')}`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} ${t('unit_min')} ${s % 60} ${t('unit_s')}` : `${m} ${t('unit_min')}`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} ${t('unit_h')} ${m % 60} ${t('unit_min')}` : `${h} ${t('unit_h')}`;
}

function setCustomError(show) {
  els.customError.hidden = !show;
}

function applyLang(next) {
  lang = AD_I18N.resolveLang(next ?? lang);
  document.documentElement.lang = lang;
  document.title = t('title');
  AD_I18N.apply(lang);
  els.lang.value = status?.lang ?? 'auto';
}

function render(st, { syncForm = true } = {}) {
  if (!st) return;
  status = st;

  const resolved = AD_I18N.resolveLang(st.lang ?? 'auto');
  if (resolved !== lang) applyLang(st.lang ?? 'auto');

  if (syncForm) {
    els.toggle.checked = st.enabled;
    els.purgeOld.checked = st.purgeOld;

    const preset = PRESETS.includes(st.delayMs) ? String(st.delayMs) : 'custom';
    els.delay.value = preset;
    els.customWrap.hidden = preset !== 'custom';
    if (preset === 'custom') {
      els.customMin.value = String(+(st.delayMs / 60000).toFixed(2));
    } else {
      setCustomError(false);
    }
  }

  els.delayNow.textContent = t('now', { value: fmt(st.delayMs) });
  els.stEnabled.textContent = st.enabled ? t('state_on') : t('state_off');
  els.stEnabled.className = 'v ' + (st.enabled ? 'ok' : 'bad');
  els.stToken.textContent = st.tokenCaptured ? t('session_ok') : t('session_bad');
  els.stToken.className = 'v ' + (st.tokenCaptured ? 'ok' : 'bad');
  els.stUser.textContent = st.username ?? st.me ?? t('last_none');

  if (!st.queue?.length) {
    els.stQueue.textContent = t('queue_empty');
  } else {
    const nearest = Math.min(...st.queue.map((q) => q.remainingMs));
    els.stQueue.textContent = t('queue_count', { n: st.queue.length, time: fmt(nearest) });
  }

  const last = st.lastResult;
  els.stLast.textContent = last ? (last.ok ? t('last_deleted', { id: last.id }) : t('last_error', { id: last.id, reason: last.reason })) : t('last_none');
  els.stLast.className = 'v ' + (last ? (last.ok ? 'ok' : 'bad') : '');

  const det = st.detection;
  if (st.hook === 'blocked') {
    els.stDetect.textContent = t('detect_hook_blocked');
    els.stDetect.className = 'v bad';
  } else if (det?.messages) {
    els.stDetect.textContent = t('detect_ok', { origin: det.lastOrigin ?? '?', n: det.messages });
    els.stDetect.className = 'v ok';
  } else {
    els.stDetect.textContent = t('detect_none');
    els.stDetect.className = 'v';
  }
}

async function refresh() {
  const st = await send('AD_GET_STATUS');
  // Polling must not overwrite controls the user is still editing (especially the
  // custom timer, which only applies when its button is pressed).
  render(st, { syncForm: false });
}

els.toggle.addEventListener('change', () => apply('AD_SET', { enabled: els.toggle.checked }));

els.delay.addEventListener('change', () => {
  if (els.delay.value === 'custom') {
    els.customWrap.hidden = false;
    setCustomError(false);
    return;
  }
  setCustomError(false);
  return apply('AD_SET', { delayMs: Number(els.delay.value) });
});

els.customMin.addEventListener('input', () => setCustomError(false));

els.applyCustom.addEventListener('click', () => {
  const raw = String(els.customMin.value ?? '').trim();
  const min = Number(raw);
  if (raw === '' || !Number.isFinite(min) || min < MIN_CUSTOM_MIN || min > MAX_CUSTOM_MIN) {
    setCustomError(true);
    return;
  }
  setCustomError(false);
  return apply('AD_SET', { delayMs: Math.round(min * 60000) });
});

els.purgeOld.addEventListener('change', () => apply('AD_SET', { purgeOld: els.purgeOld.checked }));

els.lang.addEventListener('change', async () => {
  const st = await apply('AD_SET', { lang: els.lang.value });
  applyLang(st?.lang ?? els.lang.value);
});

els.purgeNow.addEventListener('click', () => apply('AD_PURGE_NOW'));

(async () => {
  const st = await send('AD_GET_STATUS');
  if (st) {
    status = st;
    applyLang(st.lang ?? 'auto');
    render(st);
  } else {
    applyLang('auto');
  }
  // Always poll while the popup is open: the queue may be empty when it opens and
  // still receive new messages, a token or an identity a moment later.
  timer = setInterval(async () => {
    if (refreshing) return;
    refreshing = true;
    try {
      await refresh();
    } finally {
      refreshing = false;
    }
  }, 1000);
})();

window.addEventListener('pagehide', () => clearInterval(timer));
