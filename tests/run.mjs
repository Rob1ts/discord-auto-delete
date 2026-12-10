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
check('bg: purgeOld false ignora vencidos', (await onMessage({ type: 'AD_MSG_SEEN', payload: { id: '2001', channelId: '777', authorId: '4242', timestamp: Date.now() - 10 * 60000 } })).added === false, 'expired');
check('bg: purgeOld false encola recientes', (await onMessage({ type: 'AD_MSG_SEEN', payload: { id: '2002', channelId: '777', authorId: '4242', timestamp: Date.now() } })).added === true, 'fresh');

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
    setInterval: () => 1, clearInterval: () => {},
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
