/*
 * SPDX-License-Identifier: GPL-3.0-only
 * SPDX-FileCopyrightText: 2026 Rob1ts
 *
 * This file is part of Discord Auto-Delete.
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE for the full text.
 */

/* Discord Auto-Delete · optional hook injected into the page realm.
 * content.js injects it as <script src="moz-extension://...">. If Discord's CSP blocks it,
 * nothing happens: the React fiber scan in content.js is the primary detection path.
 * This file only reads, it never deletes: deletions run in the extension background.
 */

(() => {
  const nonce = document.currentScript?.dataset?.nonce;
  if (!nonce) return;

  const MARKER = '__adHook';
  const SEND_RE = /\/api\/v\d+\/channels\/[^/]+\/messages(?:\?|$)/i;
  const DISCORD_RE = /^https?:\/\/(?:[a-z0-9-]+\.)?discord(?:app)?\.com\//i;

  const resolveUrl = (raw) => {
    const s = String(raw ?? '');
    if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return s;
    if (s.startsWith('//')) return (window.location?.protocol ?? 'https:') + s;
    try {
      if (typeof URL === 'function') {
        return new URL(s, document?.baseURI ?? window.location?.href ?? 'https://discord.com/').href;
      }
    } catch {}
    const origin = window.location?.origin;
    if (origin && s.startsWith('/')) return origin + s;
    return s;
  };
  const isDiscordUrl = (url) => DISCORD_RE.test(resolveUrl(url));

  const post = (kind, payload) => {
    try {
      window.postMessage({ [MARKER]: nonce, kind, ...payload }, window.location.origin);
    } catch {}
  };

  let lastToken = null;
  const postToken = (raw) => {
    if (typeof raw !== 'string' || !raw) return;
    if (raw === lastToken) return;
    lastToken = raw;
    post('token', { token: raw });
  };

  const readAuth = (headers) => {
    if (!headers) return null;
    if (typeof headers.get === 'function') return headers.get('authorization');
    if (Array.isArray(headers)) {
      for (const [k, v] of headers) if (/^authorization$/i.test(k)) return v;
      return null;
    }
    for (const k of Object.keys(headers)) if (/^authorization$/i.test(k)) return headers[k];
    return null;
  };

  const isRequest = (v) => typeof Request !== 'undefined' && v instanceof Request;

  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (input, init) {
      const rawUrl = typeof input === 'string' ? input : (input?.url ?? '');
      const url = resolveUrl(rawUrl);
      const method = String(init?.method ?? (isRequest(input) ? input.method : 'GET')).toUpperCase();
      try {
        // only Discord's own requests carry the session token we care about
        if (isDiscordUrl(url)) {
          const auth = readAuth(init?.headers) ?? (isRequest(input) ? readAuth(input.headers) : null);
          postToken(auth);
        }
      } catch {}
      const promise = origFetch.apply(this, arguments);
      if (method === 'POST' && SEND_RE.test(url)) {
        promise
          .then((res) => res.clone().json())
          .then((d) => { if (d?.id && d.channel_id) post('message', { message: d }); })
          .catch(() => {});
      }
      return promise;
    };
  }

  const xhrOpen = XMLHttpRequest.prototype.open;
  const xhrSend = XMLHttpRequest.prototype.send;
  const xhrSet = XMLHttpRequest.prototype.setRequestHeader;

  XMLHttpRequest.prototype.open = function (method, url) {
    this.__adM = String(method).toUpperCase();
    this.__adU = resolveUrl(url);
    return xhrOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    try {
      if (isDiscordUrl(this.__adU) && /^authorization$/i.test(String(name))) postToken(String(value));
    } catch {}
    return xhrSet.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function () {
    if (this.__adM === 'POST' && SEND_RE.test(this.__adU ?? '')) {
      this.addEventListener('load', () => {
        try {
          const d = JSON.parse(this.responseText);
          if (d?.id && d.channel_id) post('message', { message: d });
        } catch {}
      });
    }
    return xhrSend.apply(this, arguments);
  };
})();
