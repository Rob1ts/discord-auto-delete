/*
 * SPDX-License-Identifier: GPL-3.0-only
 * SPDX-FileCopyrightText: 2026 Rob1ts
 *
 * This file is part of Discord Auto-Delete.
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE for the full text.
 */

// Offline tests for the add-on: manifest checks plus the real background/content/i18n logic
// driven with stubbed browser.* APIs. Run with: node tests/run.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail) => { results.push([name, ok, detail]); };
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/* ---------- manifest ---------- */
const manifest = JSON.parse(read('manifest.json'));
const allowed = ['authenticationInfo', 'bookmarksInfo', 'browsingActivity', 'financialAndPaymentInfo', 'healthInfo', 'locationInfo', 'personalCommunications', 'personallyIdentifyingInfo', 'searchTerms', 'websiteActivity', 'websiteContent'];

check('manifest: nombre localizado', manifest.name === '__MSG_ext_name__', manifest.name);
check('manifest: descripción localizada', manifest.description === '__MSG_ext_desc__', manifest.description);
check('manifest: default_locale en', manifest.default_locale === 'en', manifest.default_locale);
check('manifest: _locales es y en presentes', fs.existsSync(path.join(ROOT, '_locales/es/messages.json')) && fs.existsSync(path.join(ROOT, '_locales/en/messages.json')), '_locales');
const dcp = manifest.browser_specific_settings?.gecko?.data_collection_permissions;
check('manifest: data_collection_permissions declarado', Boolean(dcp), dcp);
check('manifest: valores permitidos', Array.isArray(dcp?.required) && dcp.required.every((v) => allowed.includes(v)), dcp?.required);
check('manifest: id gecko presente', Boolean(manifest.browser_specific_settings?.gecko?.id), manifest.browser_specific_settings?.gecko?.id);
check('manifest: mínimo Firefox 140', parseFloat(manifest.browser_specific_settings?.gecko?.strict_min_version) >= 140, manifest.browser_specific_settings?.gecko?.strict_min_version);
check('manifest: mínimo Android 142', parseFloat(manifest.browser_specific_settings?.gecko_android?.strict_min_version) >= 142, manifest.browser_specific_settings?.gecko_android?.strict_min_version);
for (const [size, file] of Object.entries(manifest.icons ?? {})) {
  check(`manifest: icono ${size} existe`, fs.existsSync(path.join(ROOT, file)), file);
}
for (const [key, msg] of Object.entries(JSON.parse(read('_locales/en/messages.json')))) {
  check(`locale en: ${key}`, typeof msg.message === 'string' && msg.message.length > 0, msg.message);
}
for (const [key, msg] of Object.entries(JSON.parse(read('_locales/es/messages.json')))) {
  check(`locale es: ${key}`, typeof msg.message === 'string' && msg.message.length > 0, msg.message);
}

/* ---------- manifest de Chrome (MV3) ---------- */
const chromeManifest = JSON.parse(read('chrome/manifest.json'));
check('chrome: manifest V3', chromeManifest.manifest_version === 3, chromeManifest.manifest_version);
check('chrome: service worker', chromeManifest.background?.service_worker === 'background.js', chromeManifest.background);
check('chrome: permiso alarms', chromeManifest.permissions?.includes('alarms'), chromeManifest.permissions);
check('chrome: host_permissions de Discord', ['https://discord.com/*', 'https://discordapp.com/*'].every((h) => chromeManifest.host_permissions?.includes(h)), chromeManifest.host_permissions);
check('chrome: action con popup', Boolean(chromeManifest.action?.default_popup), chromeManifest.action);
check('chrome: default_locale en', chromeManifest.default_locale === 'en', chromeManifest.default_locale);
check('chrome: minimum_chrome_version 127', chromeManifest.minimum_chrome_version === '127', chromeManifest.minimum_chrome_version);
check('chrome: misma versión que Firefox', chromeManifest.version === manifest.version, `${chromeManifest.version}/${manifest.version}`);
check('chrome: hook accesible desde Discord', chromeManifest.web_accessible_resources?.some((w) => w.resources?.includes('page-hook.js') && w.matches?.includes('https://discord.com/*')), chromeManifest.web_accessible_resources);
for (const [size, file] of Object.entries(chromeManifest.icons ?? {})) {
  check(`chrome: icono ${size} existe`, fs.existsSync(path.join(ROOT, file)), file);
}

/* Firefox namespace: the listener returns the promise directly, storage uses promises */
const ffBackground = vm.runInNewContext(read('background.js'), {
  console, fetch: async (url) => ({ ok: true, status: 200, json: async () => (url.includes('@me') ? { id: '7', username: 'ff' } : {}) }),
  setInterval: () => 1, clearInterval: () => {},
  setTimeout, clearTimeout, Date, Math, Number, JSON, Promise, Array, Object, String,
  browser: {
    storage: { local: { get: async () => ({ lang: 'es' }), set: async () => {}, onChanged: { addListener() {} } } },
    webRequest: { onSendHeaders: { addListener() {} } },
    runtime: { onMessage: { addListener() {} }, sendMessage: async () => ({}) },
  },
}, { filename: 'background.js' });
await wait(100);
check('ff: arranca con el namespace browser', ffBackground !== null, 'ok');

/* ---------- fondo ---------- */
const storage = {};
const session = {};
const calls = [];
let onMessage = null;
let webRequestCb = null;
const tickFns = [];

/* Chrome-style callback storage (no promises) so the callback bridge is exercised too */
function chromeStorageArea(area) {
  return {
    get: (keys, cb) => {
      const list = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const k of list) if (k in area) out[k] = area[k];
      cb(out);
    },
    set: (obj, cb) => { Object.assign(area, obj); cb(); },
    onChanged: { addListener() {} },
  };
}

/* 429 on the first DELETE so the retry path is exercised */
const fetchStub = async (url, init) => {
  const method = String(init?.method ?? 'GET').toUpperCase();
  calls.push({ url, method });
  if (url.includes('/users/@me')) return { ok: true, status: 200, json: async () => ({ id: '4242', username: 'testuser' }) };
  if (method === 'DELETE') {
    if (calls.filter((c) => c.method === 'DELETE').length === 1) {
      return { ok: false, status: 429, headers: { get: (name) => (name === 'retry-after' ? '1' : null) } };
    }
    return { ok: true, status: 200 };
  }
  return { ok: true, status: 200, json: async () => ({}) };
};

/* Background tests run against the Chrome namespace (callback storage, sendResponse bridge),
 * which is the stricter of the two; the Firefox namespace is checked separately below. */
function runBackground() {
  const sandbox = {
    console, fetch: fetchStub,
    setInterval: (fn) => { tickFns.push(fn); return tickFns.length; },
    clearInterval: () => {},
    setTimeout, clearTimeout, Date, Math, Number, JSON, Promise, Array, Object, String,
    chrome: {
      storage: { local: chromeStorageArea(storage), session: chromeStorageArea(session) },
      webRequest: { onSendHeaders: { addListener: (cb) => { webRequestCb = cb; } } },
      runtime: {
        onMessage: { addListener: (cb) => { onMessage = cb; } },
        sendMessage: async () => ({}),
        lastError: undefined,
      },
    },
  };
  vm.runInNewContext(read('background.js'), sandbox, { filename: 'background.js' });

  // Chrome answers through sendResponse: wrap it so the tests can await a result
  const listener = onMessage;
  onMessage = (msg) => new Promise((resolve) => {
    const used = listener(msg, {}, resolve);
    if (used !== true) resolve(undefined);
  });
  return sandbox;
}

runBackground();
await wait(200);

// identity not resolved yet: the message must not be queued nor remembered
check('bg: sin identidad no encola', (await onMessage({ type: 'AD_MSG_SEEN', payload: { id: '1000', channelId: '777', authorId: '4242', timestamp: Date.now() } })).retry === true, 'retry');

webRequestCb({ url: 'https://discord.com/api/v10/users/@me', requestHeaders: [{ name: 'Authorization', value: 'TOKENABCDEF' }] });
await wait(200);

let st = await onMessage({ type: 'AD_GET_STATUS' });
check('bg: token capturado', st.tokenCaptured === true, st.tokenCaptured);
check('bg: usuario identificado', st.me === '4242' && st.username === 'testuser', `${st.me}/${st.username}`);
check('bg: temporizador por defecto 5 min', st.delayMs === 300000, st.delayMs);
check('bg: idioma por defecto auto', st.lang === 'auto', st.lang);

const mine = { id: '1001', channelId: '777', authorId: '4242', timestamp: Date.now() };
check('bg: mensaje propio en cola', (await onMessage({ type: 'AD_MSG_SEEN', payload: mine })).added === true, 'enqueue');
st = await onMessage({ type: 'AD_GET_STATUS' });
check('bg: retraso aplicado (no instantáneo)', st.queue[0]?.remainingMs > 290000 && st.queue[0]?.remainingMs <= 300000, st.queue[0]?.remainingMs);
check('bg: mensaje ajeno rechazado', (await onMessage({ type: 'AD_MSG_SEEN', payload: { id: '1002', channelId: '777', authorId: '9999', timestamp: Date.now() } })).added === false, 'foreign author');
check('bg: autor desconocido no encola', (await onMessage({ type: 'AD_MSG_SEEN', payload: { id: '1004', channelId: '777', timestamp: Date.now() } })).retry === true, 'unknown author');
check('bg: deduplicación', (await onMessage({ type: 'AD_MSG_SEEN', payload: mine })).added === false, 'dedupe');

await onMessage({ type: 'AD_SET', patch: { delayMs: 60000 } });
st = await onMessage({ type: 'AD_GET_STATUS' });
check('bg: reprograma al cambiar el temporizador', st.queue[0]?.remainingMs <= 60000 && st.queue[0]?.remainingMs > 0, st.queue[0]?.remainingMs);
check('bg: idioma persiste', (await onMessage({ type: 'AD_SET', patch: { lang: 'en' } })).lang === 'en', storage.lang);
check('bg: parche inválido rechazado', (await onMessage({ type: 'AD_SET', patch: { delayMs: NaN } })).delayMs === 60000, storage.delayMs);

await onMessage({ type: 'AD_PURGE_NOW' });
check('bg: DELETE ejecutado en el canal correcto', calls.some((c) => c.method === 'DELETE' && /\/api\/v10\/channels\/777\/messages\/1001/.test(c.url)), calls.filter((c) => c.method === 'DELETE'));
// the first DELETE was answered with 429: the message stays queued with a scheduled retry
st = await onMessage({ type: 'AD_GET_STATUS' });
check('bg: 429 reprograma el reintento', st.queue.some((q) => q.id === '1001' && q.remainingMs <= 1000), st.queue);
await wait(1100);
for (const fn of tickFns) await fn();
check('bg: reintento tras 429', !(await onMessage({ type: 'AD_GET_STATUS' })).queue.some((q) => q.id === '1001'), 'deleted on retry');

check('bg: encola tras reintento', (await onMessage({ type: 'AD_MSG_SEEN', payload: { id: '1005', channelId: '777', authorId: '4242', timestamp: Date.now() } })).added === true, 'enqueue');
await onMessage({ type: 'AD_PURGE_NOW' });
check('bg: cola vacía tras borrar', (await onMessage({ type: 'AD_GET_STATUS' })).queue.length === 0, 'queue');

await onMessage({ type: 'AD_SET', patch: { enabled: false } });
check('bg: desactivado no encola', (await onMessage({ type: 'AD_MSG_SEEN', payload: { id: '1003', channelId: '777', authorId: '4242', timestamp: Date.now() } })).added === false, 'disabled');
check('bg: desactivado no borra', (await onMessage({ type: 'AD_GET_STATUS' })).queue.length === 0 && calls.filter((c) => c.method === 'DELETE').length === 3, calls.filter((c) => c.method === 'DELETE').length);

/* ---------- purgeOld ---------- */
Object.keys(storage).forEach((k) => delete storage[k]);
storage.purgeOld = false;
storage.enabled = true;
storage.delayMs = 60000;
calls.length = 0;
tickFns.length = 0;
runBackground();
await wait(150);
webRequestCb({ url: 'https://discord.com/api/v10/x', requestHeaders: [{ name: 'Authorization', value: 'TOKENABCDEF' }] });
await wait(150);
const expired = await onMessage({ type: 'AD_MSG_SEEN', payload: { id: '2001', channelId: '777', authorId: '4242', timestamp: Date.now() - 10 * 60000 } });
check('bg: purgeOld false ignora vencidos', expired.added === false && expired.ignored === true, expired);
check('bg: purgeOld false encola recientes', (await onMessage({ type: 'AD_MSG_SEEN', payload: { id: '2002', channelId: '777', authorId: '4242', timestamp: Date.now() } })).added === true, 'fresh');
await onMessage({ type: 'AD_SET', patch: { purgeOld: true } });
check('bg: purgeOld activado luego acepta el vencido', (await onMessage({ type: 'AD_MSG_SEEN', payload: { id: '2001', channelId: '777', authorId: '4242', timestamp: Date.now() - 10 * 60000 } })).added === true, 'ignored not remembered');

/* ---------- contenido: detección por fiber ---------- */
class FakeElement {
  constructor(tag) { this.tagName = tag; this.style = {}; this.children = []; this.dataset = {}; }
  querySelectorAll(sel) { return sel === '*' ? [this.row, this.text] : [this.row]; }
  appendChild(c) { this.children.push(c); }
}
const msg = { id: '5001', channel_id: '777', author: { id: '4242' }, type: 0, timestamp: new Date(Date.now() - 2000) };
const rootFiber = { memoizedProps: {}, return: null };
const rowFiber = { memoizedProps: { message: msg }, return: rootFiber };
const row = new FakeElement('div');
row.__reactFiber$abc = rowFiber;
const text = new FakeElement('span');
text.__reactFiber$abc = { memoizedProps: {}, return: rowFiber };

const sent = [];
const cs = {
  console, setInterval: () => 1, Date, Math, Number, JSON, Promise, Array, Object, String,
  crypto: { getRandomValues: (a) => { for (let i = 0; i < a.length; i++) a[i] = i; return a; } },
  Element: FakeElement,
  window: { addEventListener() {}, location: { origin: 'https://discord.com' } },
  document: (() => {
    const body = new FakeElement('body');
    body.row = row; body.text = text;
    return { body, createElement: () => new FakeElement('script'), documentElement: body, addEventListener() {} };
  })(),
  MutationObserver: class { constructor(cb) { this.cb = cb; } observe() {} disconnect() {} },
  browser: {
    storage: { local: { get: async () => ({ enabled: true }), onChanged: { addListener() {} } } },
    runtime: { getURL: (p) => `moz-extension://x/${p}`, sendMessage: async (m) => { sent.push(m); return { ok: true, added: true }; } },
  },
};
vm.runInNewContext(read('content.js'), cs, { filename: 'content.js' });
await wait(300);
const ids = sent.filter((m) => m.type === 'AD_MSG_SEEN').map((m) => m.payload.id);
check('cs: detecta el mensaje por fiber', ids.includes('5001'), ids);

/* ---------- page-hook: solo captura el token de Discord ---------- */
function loadPageHook() {
  const posted = [];
  class FakeXHR {}
  FakeXHR.prototype.open = function () {};
  FakeXHR.prototype.send = function () {};
  FakeXHR.prototype.setRequestHeader = function () {};
  const listeners = {};
  const fetchCalls = [];
  const fakeFetch = (url) => { fetchCalls.push(String(url)); return Promise.resolve({ clone: () => ({ json: async () => ({}) }) }); };
  const sandbox = {
    console, String, Object, Array, JSON, Promise,
    Request: class Request { constructor(url, init = {}) { this.url = url; this.method = init.method ?? 'GET'; this.headers = init.headers; } },
    XMLHttpRequest: FakeXHR,
    document: { currentScript: { dataset: { nonce: 'n123' } } },
    window: { location: { origin: 'https://discord.com' }, postMessage: (d) => posted.push(d), fetch: fakeFetch },
    Headers: class Headers { constructor(h) { this.h = h; } get(n) { return this.h?.[n.toLowerCase()] ?? null; } },
  };
  vm.runInNewContext(read('page-hook.js'), sandbox, { filename: 'page-hook.js' });
  return { sandbox, posted, fetchCalls };
}
const hook = loadPageHook();
await hook.sandbox.window.fetch('https://discord.com/api/v10/channels/1/messages', { method: 'GET', headers: new hook.sandbox.Headers({ authorization: 'TOKEN1' }) });
await hook.sandbox.window.fetch('https://other.example.com/collect', { method: 'POST', headers: new hook.sandbox.Headers({ authorization: 'OTHER' }) });
const tokens = hook.posted.filter((p) => p.kind === 'token').map((p) => p.token);
check('hook: captura el token de Discord', tokens.includes('TOKEN1'), tokens);
check('hook: ignora tokens de otros hosts', !tokens.includes('OTHER'), tokens);
check('hook: marca los mensajes con el nonce', hook.posted.every((p) => p.__adHook === 'n123'), hook.posted);
const hookRel = loadPageHook();
await hookRel.sandbox.window.fetch('/api/v10/channels/1/messages', { method: 'GET', headers: new hookRel.sandbox.Headers({ authorization: 'TOKEN_REL' }) });
await hookRel.sandbox.window.fetch('https://discord.com/api/v10/users/@me', { method: 'GET', headers: new hookRel.sandbox.Headers({ authorization: 'TOKEN_REL' }) });
const relTokens = hookRel.posted.filter((p) => p.kind === 'token').map((p) => p.token);
check('hook: resuelve URL relativa', relTokens.includes('TOKEN_REL'), relTokens);
check('hook: no repite el mismo token', relTokens.filter((t) => t === 'TOKEN_REL').length === 1, relTokens);

/* ---------- i18n ---------- */
function loadI18n(uiLang) {
  const sandbox = { console, Date, Math, Number, JSON, Promise, Array, Object, String, browser: { i18n: { getUILanguage: () => uiLang } } };
  vm.runInNewContext(`${read('i18n.js')}\nglobalThis.__AD = AD_I18N;`, sandbox, { filename: 'i18n.js' });
  return sandbox.__AD;
}
const en = loadI18n('en-US');
const es = loadI18n('es');
check('i18n: auto con navegador inglés → en', en.resolveLang('auto') === 'en', en.resolveLang('auto'));
check('i18n: auto con navegador español → es', es.resolveLang('auto') === 'es', es.resolveLang('auto'));
check('i18n: idioma desconocido → inglés', loadI18n('fr-FR').resolveLang('auto') === 'en', 'fr-FR');
check('i18n: forzar es/en gana', en.resolveLang('es') === 'es' && es.resolveLang('en') === 'en', 'override');
check('i18n: sustitución en inglés', en.t('queue_count', 'en', { n: 3, time: '5 min' }) === '3 messages · next in 5 min', en.t('queue_count', 'en', { n: 3, time: '5 min' }));
check('i18n: sustitución en español', es.t('queue_count', 'es', { n: 3, time: '5 min' }) === '3 mensajes · próximo en 5 min', es.t('queue_count', 'es', { n: 3, time: '5 min' }));
check('i18n: clave ausente → fallback', en.t('missing_key', 'es') === 'missing_key', 'fallback');
check('i18n: mismas claves en inglés y español', JSON.stringify(Object.keys(en.DICT.en).sort()) === JSON.stringify(Object.keys(es.DICT.es).sort()), 'keys');

const h1 = { dataset: { i18n: 'heading' }, textContent: '' };
const ph = { dataset: { i18nPlaceholder: 'minutes_placeholder' }, placeholder: '' };
const doc = { querySelectorAll: (sel) => (sel === '[data-i18n]' ? [h1] : sel === '[data-i18n-placeholder]' ? [ph] : []) };
en.apply('en', doc);
check('i18n: DOM en inglés', h1.textContent === 'Auto-delete messages' && ph.placeholder === 'Minutes', `${h1.textContent}/${ph.placeholder}`);
es.apply('es', doc);
check('i18n: DOM en español', h1.textContent === 'Auto-eliminar mensajes' && ph.placeholder === 'Minutos', `${h1.textContent}/${ph.placeholder}`);

const aria = { dataset: { i18nAria: 'toggle_label' }, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } };
en.apply('en', { querySelectorAll: (sel) => (sel === '[data-i18n-aria]' ? [aria] : []) });
check('i18n: aria-label traducido', aria.attrs['aria-label'] === 'Enable auto-delete', aria.attrs);

/* ---------- popup ---------- */
async function loadPopup({ reply = { enabled: true, delayMs: 300000, purgeOld: true, lang: 'en', queue: [], lastResult: null }, reject = false } = {}) {
  const els = {};
  const listeners = {};
  const makeEl = (id) => {
    els[id] ??= {
      id, value: '', checked: false, hidden: false, textContent: '', className: '',
      addEventListener(ev, fn) { listeners[`${id}:${ev}`] = fn; },
    };
    return els[id];
  };
  const sent = [];
  const sandbox = {
    console, Number, Math, String,
    document: { getElementById: makeEl, documentElement: {}, title: '' },
    window: { addEventListener(ev, fn) { listeners[`window:${ev}`] = fn; } },
    setInterval: (fn) => { listeners.interval = fn; return 1; }, clearInterval: () => {},
    AD_I18N: { FALLBACK: 'en', t: (k) => k, resolveLang: (l) => (l === 'auto' ? 'en' : l), apply: () => {} },
    browser: {
      runtime: {
        sendMessage: async (m) => {
          sent.push(m);
          if (reject) throw new Error('background unavailable');
          if (m.type === 'AD_GET_STATUS') return reply;
          return { ...reply, ...(m.patch ?? {}) };
        },
      },
    },
  };
  vm.runInNewContext(read('popup.js'), sandbox, { filename: 'popup.js' });
  await wait(50);
  return { els, listeners, sent };
}
const pop = await loadPopup();
check('popup: estado pintado al abrir', pop.els.stQueue.textContent === 'queue_empty', pop.els.stQueue.textContent);
await pop.listeners['toggle:change']();
check('popup: el interruptor envía AD_SET', pop.sent.some((m) => m.type === 'AD_SET' && 'enabled' in (m.patch ?? {})), pop.sent.map((m) => m.type));
const popDown = await loadPopup({ reject: true });
check('popup: el background caído no rompe el popup', typeof popDown.listeners['toggle:change'] === 'function', 'survived');
await popDown.listeners['toggle:change']();

const liveReply = { enabled: true, delayMs: 300000, purgeOld: true, lang: 'en', queue: [], lastResult: null, tokenCaptured: false, detection: { messages: 0 } };
const popLive = await loadPopup({ reply: liveReply });
liveReply.tokenCaptured = true;
liveReply.username = 'me';
liveReply.queue = [{ remainingMs: 4000 }];
liveReply.detection = { messages: 3, lastOrigin: 'fiber', lastAt: Date.now() };
await popLive.listeners.interval();
check('popup: encuesta aunque la cola empezara vacía', popLive.els.stToken.textContent === 'session_ok' && popLive.els.stQueue.textContent === 'queue_count' && popLive.els.stDetect.textContent === 'detect_ok', [popLive.els.stToken.textContent, popLive.els.stQueue.textContent, popLive.els.stDetect.textContent]);

const popCustom = await loadPopup();
popCustom.els.customMin.value = '0';
await popCustom.listeners['applyCustom:click']();
check('popup: temporizador personalizado inválido avisa y no envía', popCustom.els.customError.hidden === false && !popCustom.sent.some((m) => m.type === 'AD_SET'), popCustom.sent.map((m) => m.type));
popCustom.els.customMin.value = '2';
await popCustom.listeners['applyCustom:click']();
check('popup: temporizador personalizado válido se envía', popCustom.els.customError.hidden === true && popCustom.sent.some((m) => m.type === 'AD_SET' && m.patch?.delayMs === 120000), popCustom.sent.filter((m) => m.type === 'AD_SET'));

const popPollForm = await loadPopup();
popPollForm.els.delay.value = 'custom';
popPollForm.listeners['delay:change']();
popPollForm.els.customMin.value = '2.5';
await popPollForm.listeners.interval();
check('popup: el polling no pisa el temporizador personalizado en edición', popPollForm.els.delay.value === 'custom' && popPollForm.els.customWrap.hidden === false && popPollForm.els.customMin.value === '2.5', { delay: popPollForm.els.delay.value, hidden: popPollForm.els.customWrap.hidden, value: popPollForm.els.customMin.value });

const popPollSaved = await loadPopup({ reply: { enabled: true, delayMs: 90000, purgeOld: true, lang: 'en', queue: [], lastResult: null } });
popPollSaved.els.customMin.value = '3';
await popPollSaved.listeners.interval();
check('popup: el polling no sobreescribe un valor personalizado guardado', popPollSaved.els.customMin.value === '3', popPollSaved.els.customMin.value);

const blockedReply = { enabled: true, delayMs: 300000, purgeOld: true, lang: 'en', queue: [], lastResult: null, tokenCaptured: true, detection: { messages: 5, lastOrigin: 'fiber', lastAt: Date.now() }, hook: 'blocked' };
const popBlocked = await loadPopup({ reply: blockedReply });
check('popup: aviso de hook bloqueado gana a las detecciones', popBlocked.els.stDetect.textContent === 'detect_hook_blocked' && popBlocked.els.stDetect.className.includes('bad'), { text: popBlocked.els.stDetect.textContent, className: popBlocked.els.stDetect.className });

/* ---------- background races and hardening ---------- */
function makeBackgroundSandbox({ fetch, local = {}, session = {}, delayLocalGet = 0 } = {}) {
  const areas = { local: { ...local }, session: { ...session } };
  const intervals = [];
  let messageListener = null;
  const makeArea = (name) => ({
    get(keys, cb) {
      const run = () => {
        const list = Array.isArray(keys) ? keys : [keys];
        const out = {};
        for (const k of list) if (k in areas[name]) out[k] = areas[name][k];
        cb(out);
      };
      if (name === 'local' && delayLocalGet) setTimeout(run, delayLocalGet);
      else run();
    },
    set(obj, cb) { Object.assign(areas[name], obj); if (cb) cb(); },
    onChanged: { addListener() {} },
  });
  const sandbox = {
    console, fetch,
    setInterval: (fn) => { intervals.push(fn); return intervals.length; },
    clearInterval: () => {},
    setTimeout, clearTimeout, Date, Math, Number, JSON, Promise, Array, Object, String,
    chrome: {
      storage: { local: makeArea('local'), session: makeArea('session') },
      webRequest: { onSendHeaders: { addListener() {} } },
      runtime: {
        onMessage: { addListener: (cb) => { messageListener = cb; } },
        sendMessage: async () => ({}),
        lastError: undefined,
      },
    },
  };
  vm.runInNewContext(read('background.js'), sandbox, { filename: 'background.js' });
  const ask = (msg) => new Promise((resolve) => {
    const used = messageListener(msg, {}, resolve);
    if (used !== true) resolve(undefined);
  });
  return { areas, intervals, ask };
}

{
  const bg = makeBackgroundSandbox({
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    local: { enabled: false, delayMs: 60000, lang: 'es' },
    delayLocalGet: 30,
  });
  const st = await bg.ask({ type: 'AD_GET_STATUS' });
  check('bg: los mensajes esperan a ready (settings restaurados)', st?.enabled === false && st?.delayMs === 60000 && st?.lang === 'es', { enabled: st?.enabled, delayMs: st?.delayMs, lang: st?.lang });
}

{
  const pendingOld = [];
  const bg = makeBackgroundSandbox({
    local: { enabled: true, delayMs: 60000 },
    fetch: async (url, init) => {
      if (String(url).includes('/users/@me')) {
        const auth = init?.headers?.Authorization;
        if (auth === 'OLD_TOKEN') return new Promise((resolve) => { pendingOld.push(resolve); });
        if (auth === 'NEW_TOKEN') return { ok: true, status: 200, json: async () => ({ id: '2', username: 'new' }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    },
  });
  await wait(20);
  await bg.ask({ type: 'AD_TOKEN_FROM_PAGE', token: 'OLD_TOKEN' });
  await wait(10);
  await bg.ask({ type: 'AD_TOKEN_FROM_PAGE', token: 'NEW_TOKEN' });
  await wait(20);
  for (const resolve of pendingOld) resolve({ ok: false, status: 401, json: async () => ({}) });
  await wait(20);
  const st = await bg.ask({ type: 'AD_GET_STATUS' });
  check('bg: un 401 tardío no borra el token nuevo', st?.tokenCaptured === true && st?.me === '2', { tokenCaptured: st?.tokenCaptured, me: st?.me });
}

{
  const bg = makeBackgroundSandbox({
    local: { enabled: true, delayMs: 600000 },
    fetch: async (url, init) => {
      const auth = init?.headers?.Authorization;
      if (String(url).includes('/users/@me')) {
        return { ok: true, status: 200, json: async () => ({ id: auth === 'A' ? '1' : '2', username: auth === 'A' ? 'one' : 'two' }) };
      }
      return { ok: true, status: 200 };
    },
  });
  await wait(20);
  await bg.ask({ type: 'AD_TOKEN_FROM_PAGE', token: 'A' });
  await wait(20);
  const added = await bg.ask({ type: 'AD_MSG_SEEN', payload: { id: '9001', channelId: '55', authorId: '1', timestamp: Date.now(), origin: 'fiber' } });
  let st = await bg.ask({ type: 'AD_GET_STATUS' });
  check('bg: cola con la cuenta A', added?.added === true && st?.queue?.length === 1, st?.queue?.length);
  await bg.ask({ type: 'AD_TOKEN_FROM_PAGE', token: 'B' });
  await wait(30);
  st = await bg.ask({ type: 'AD_GET_STATUS' });
  check('bg: cambiar de cuenta limpia la cola anterior', st?.me === '2' && st?.username === 'two' && st?.queue?.length === 0, { me: st?.me, username: st?.username, queue: st?.queue?.length });
}

{
  let holdFirst = true;
  let releaseFirst = null;
  const deleteCalls = [];
  const bg = makeBackgroundSandbox({
    local: { enabled: true, delayMs: 1000 },
    fetch: async (url, init) => {
      const method = String(init?.method ?? 'GET').toUpperCase();
      if (String(url).includes('/users/@me')) return { ok: true, status: 200, json: async () => ({ id: '4242', username: 'tester' }) };
      if (method === 'DELETE') {
        deleteCalls.push(String(url));
        if (holdFirst) {
          holdFirst = false;
          return new Promise((resolve) => { releaseFirst = resolve; });
        }
        return { ok: true, status: 200 };
      }
      return { ok: true, status: 200 };
    },
  });
  await wait(20);
  await bg.ask({ type: 'AD_TOKEN_FROM_PAGE', token: 'TOKEN' });
  await wait(20);
  for (let i = 0; i < 5; i++) {
    await bg.ask({ type: 'AD_MSG_SEEN', payload: { id: String(9100 + i), channelId: '55', authorId: '4242', timestamp: Date.now() - 5000, origin: 'fiber' } });
  }
  const tick = bg.intervals.find((fn) => fn.name === 'processQueue');
  check('bg: tick de background disponible', typeof tick === 'function', typeof tick);
  const tickPromise = tick();
  await wait(20);
  check('bg: primer DELETE en curso', typeof releaseFirst === 'function' && deleteCalls.length === 1, { release: typeof releaseFirst, calls: deleteCalls.length });
  const purgePromise = bg.ask({ type: 'AD_PURGE_NOW' });
  await wait(20);
  releaseFirst({ ok: true, status: 200 });
  const st = await purgePromise;
  await tickPromise;
  check('bg: purge-now durante un tick vacía toda la cola', st?.queue?.length === 0 && deleteCalls.length === 5, { queue: st?.queue?.length, deletes: deleteCalls.length });
}

{
  let releaseFirst = null;
  const deleteCalls = [];
  const bg = makeBackgroundSandbox({
    local: { enabled: true, delayMs: 1000 },
    fetch: async (url, init) => {
      const method = String(init?.method ?? 'GET').toUpperCase();
      const auth = init?.headers?.Authorization;
      if (String(url).includes('/users/@me')) {
        return { ok: true, status: 200, json: async () => ({ id: auth === 'TOKEN_A' ? '1' : '2', username: auth === 'TOKEN_A' ? 'one' : 'two' }) };
      }
      if (method === 'DELETE') {
        deleteCalls.push({ url: String(url), auth });
        if (deleteCalls.length === 1) return new Promise((resolve) => { releaseFirst = resolve; });
        return { ok: true, status: 200 };
      }
      return { ok: true, status: 200 };
    },
  });
  await wait(20);
  await bg.ask({ type: 'AD_TOKEN_FROM_PAGE', token: 'TOKEN_A' });
  await wait(20);
  for (let i = 0; i < 5; i++) {
    await bg.ask({ type: 'AD_MSG_SEEN', payload: { id: String(9200 + i), channelId: '55', authorId: '1', timestamp: Date.now() - 5000, origin: 'fiber' } });
  }
  const tick = bg.intervals.find((fn) => fn.name === 'processQueue');
  const tickPromise = tick();
  await wait(20);
  await bg.ask({ type: 'AD_TOKEN_FROM_PAGE', token: 'TOKEN_B' });
  await wait(40);
  releaseFirst({ ok: false, status: 403 });
  await tickPromise;
  const st = await bg.ask({ type: 'AD_GET_STATUS' });
  check('bg: cambiar de cuenta durante un tick no reactiva mensajes viejos', st?.me === '2' && st?.queue?.length === 0 && deleteCalls.length === 1 && deleteCalls[0]?.auth === 'TOKEN_A', { me: st?.me, queue: st?.queue?.length, calls: deleteCalls });
}

{
  const bg = makeBackgroundSandbox({
    local: { enabled: true, delayMs: 60000 },
    fetch: async (url) => (String(url).includes('/users/@me')
      ? { ok: true, status: 200, json: async () => ({ id: '1', username: 'one' }) }
      : { ok: true, status: 200 }),
  });
  await wait(20);
  await bg.ask({ type: 'AD_MSG_SEEN', payload: { id: '9300', channelId: '55', authorId: '1', timestamp: Date.now(), origin: 'fiber' } });
  await bg.ask({ type: 'AD_MSG_SEEN', payload: { id: '9300', channelId: '55', authorId: '1', timestamp: Date.now(), origin: 'fiber' }, retry: true });
  const st = await bg.ask({ type: 'AD_GET_STATUS' });
  check('bg: los reintentos no inflan el contador de detección', st?.detection?.messages === 1, st?.detection);
}

/* ---------- content scanning and retries ---------- */
function makeContentSandbox({ all, matches = [], send }) {
  const intervals = [];
  const sent = [];
  let storageChanged = null;
  const body = {
    querySelectorAll(sel) { return sel === '*' ? all : matches; },
    appendChild() {},
  };
  const sandbox = {
    console,
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval: () => {},
    Date, Math, Number, JSON, Promise, Array, Object, String,
    crypto: { getRandomValues: (a) => { for (let i = 0; i < a.length; i++) a[i] = i; return a; } },
    Element: FakeElement,
    window: { addEventListener() {}, location: { origin: 'https://discord.com' } },
    document: {
      body,
      documentElement: body,
      createElement: () => ({ dataset: {}, addEventListener() {}, remove() {} }),
    },
    MutationObserver: class { constructor(cb) { this.cb = cb; } observe() {} disconnect() {} },
    browser: {
      storage: { local: { get: async () => ({ enabled: true }), onChanged: { addListener: (cb) => { storageChanged = cb; } } } },
      runtime: {
        getURL: (p) => `moz-extension://x/${p}`,
        sendMessage: async (m) => {
          sent.push(m);
          return send ? send(m) : { ok: true, added: true };
        },
      },
    },
  };
  vm.runInNewContext(read('content.js'), sandbox, { filename: 'content.js' });
  return { intervals, sent, triggerStorage: (changes) => storageChanged?.(changes) };
}

{
  const row = new FakeElement('div');
  row.__reactFiber$scan = {
    memoizedProps: { message: { id: '7001', channel_id: '777', author: { id: '4242' }, type: 0, timestamp: new Date(Date.now() - 1000) } },
    return: null,
  };
  const all = [];
  for (let i = 0; i < 3000; i++) all.push(new FakeElement('div'));
  all.push(row);
  const env = makeContentSandbox({ all, matches: [] });
  await wait(80);
  let ids = env.sent.filter((m) => m.type === 'AD_MSG_SEEN').map((m) => m.payload.id);
  check('cs: la primera pasada no llega al final del DOM', !ids.includes('7001'), ids);
  const scanInterval = env.intervals.find((i) => i.ms === 4000);
  scanInterval.fn();
  await wait(20);
  ids = env.sent.filter((m) => m.type === 'AD_MSG_SEEN').map((m) => m.payload.id);
  check('cs: la pasada rotatoria alcanza elementos tras los primeros 3000', ids.includes('7001'), ids);
}

{
  const row = new FakeElement('div');
  row.__reactFiber$retry = {
    memoizedProps: { message: { id: '7002', channel_id: '777', author: { id: '4242' }, type: 23, timestamp: new Date(Date.now() - 1000) } },
    return: null,
  };
  let attempts = 0;
  const env = makeContentSandbox({
    all: [row],
    matches: [],
    send: () => {
      attempts++;
      return attempts === 1 ? { ok: true, added: false, retry: true } : { ok: true, added: true };
    },
  });
  await wait(80);
  const retryInterval = env.intervals.find((i) => i.ms === 1000);
  retryInterval.fn();
  await wait(20);
  const seenMessages = env.sent.filter((m) => m.type === 'AD_MSG_SEEN' && m.payload.id === '7002');
  check('cs: reintenta un mensaje cuando falta identidad', seenMessages.length === 2 && attempts === 2 && seenMessages[0]?.retry === false && seenMessages[1]?.retry === true, { sent: seenMessages.length, attempts, flags: seenMessages.map((m) => m.retry) });
}

{
  const row = new FakeElement('div');
  row.__reactFiber$ignored = {
    memoizedProps: { message: { id: '7003', channel_id: '777', author: { id: '4242' }, type: 0, timestamp: new Date(Date.now() - 10 * 60000) } },
    return: null,
  };
  let calls = 0;
  const env = makeContentSandbox({
    all: [row],
    matches: [],
    send: () => {
      calls++;
      return calls === 1 ? { ok: true, added: false, ignored: true } : { ok: true, added: true };
    },
  });
  await wait(80);
  const firstCount = env.sent.filter((m) => m.type === 'AD_MSG_SEEN' && m.payload.id === '7003').length;
  env.triggerStorage({ purgeOld: { oldValue: false, newValue: true } });
  await wait(20);
  const total = env.sent.filter((m) => m.type === 'AD_MSG_SEEN' && m.payload.id === '7003').length;
  check('cs: un mensaje ignorado se reintenta al activar purgeOld', firstCount === 1 && total === 2 && calls === 2, { firstCount, total, calls });
}

/* ---------- license ---------- */
const licenseText = read('LICENSE');
check('license: texto GPL v3 presente', /GNU GENERAL PUBLIC LICENSE/.test(licenseText) && /Version 3/.test(licenseText), licenseText.split('\n')[0].trim());
check('license: sin restos de MIT', !/MIT License/.test(licenseText), 'no MIT text left');
const spdxFiles = ['background.js', 'content.js', 'page-hook.js', 'popup.js', 'popup.css', 'popup.html', 'i18n.js', 'icons/icon.svg', 'scripts/package.ps1', 'tools/make-icons.ps1', 'tools/make-readme-assets.ps1', 'tests/run.mjs'];
for (const f of spdxFiles) {
  check(`license: SPDX GPL-3.0-only en ${f}`, read(f).includes('SPDX-License-Identifier: GPL-3.0-only'), 'header');
}
for (const f of ['README.md', 'LICENSE', 'docs/banner.png', 'docs/screenshot.png', 'docs/screenshot-source.png']) {
  check(`license: ${f} existe en el repo`, fs.existsSync(path.join(ROOT, f)), f);
}

/* ---------- empaquetado ---------- */
if (process.platform === 'win32') {
  const out = execFileSync('pwsh', ['-NoProfile', '-File', path.join(ROOT, 'scripts/package.ps1')], { cwd: ROOT, encoding: 'utf8' });
  const xpiName = `discord-auto-delete-${manifest.version}.xpi`;
  const xpiPath = path.join(ROOT, 'dist', xpiName);
  check('package: crea el .xpi', fs.existsSync(xpiPath) && out.includes(xpiName), xpiName);
  if (fs.existsSync(xpiPath)) {
    // el .xpi es un zip: los nombres de entrada son legibles en el contenido comprimido
    const raw = fs.readFileSync(xpiPath).toString('latin1');
    for (const entry of ['manifest.json', 'background.js', 'content.js', 'page-hook.js', 'popup.html', 'popup.js', 'i18n.js', '_locales/en/messages.json', 'icons/icon-48.png', 'LICENSE']) {
      check(`package: incluye ${entry}`, raw.includes(entry), entry);
    }
    check('package: no incluye tests ni tools', !raw.includes('tests/run.mjs') && !raw.includes('tools/make-icons.ps1'), 'clean');
  }
} else {
  console.log('· package.ps1 skipped (PowerShell only)');
}

/* ---------- informe ---------- */
let failures = 0;
for (const [name, ok, detail] of results) {
  console.log(`${ok ? '✔' : '✗'} ${name} → ${JSON.stringify(detail)}`);
  if (!ok) failures++;
}
console.log(failures ? `FAILURES: ${failures}` : `ALL OK (${results.length} checks)`);
process.exit(failures ? 1 : 0);
