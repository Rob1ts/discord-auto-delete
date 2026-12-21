/*
 * SPDX-License-Identifier: GPL-3.0-only
 * SPDX-FileCopyrightText: 2026 Rob1ts
 *
 * This file is part of Discord Auto-Delete.
 * This program is free software: you can redistribute it and/or modify it under the terms of the
 * GNU General Public License as published by the Free Software Foundation, either version 3 of the
 * License, or (at your option) any later version. See LICENSE for the full text.
 */

/* i18n de la extensión: diccionarios es/en con selección automática por idioma del navegador
 * y opción de forzar idioma desde el popup (auto | es | en).
 */

const AD_I18N = (() => {
  const api = globalThis.browser ?? globalThis.chrome;
  const FALLBACK = 'en';

  const DICT = {
    en: {
      title: 'Discord Auto-Delete',
      heading: 'Auto-delete messages',
      toggle_label: 'Enable auto-delete',
      timer_label: 'Global timer',
      preset_30s: '30 seconds',
      preset_1m: '1 minute',
      preset_2m: '2 minutes',
      preset_5m: '5 minutes',
      preset_10m: '10 minutes',
      preset_15m: '15 minutes',
      preset_20m: '20 minutes',
      preset_30m: '30 minutes',
      preset_1h: '1 hour',
      preset_custom: 'Custom…',
      minutes_placeholder: 'Minutes',
      custom_invalid: 'Enter a value between 0.05 and 525600 minutes (max 1 year).',
      apply: 'Apply',
      now: 'Current: {{value}}',
      unit_s: 's',
      unit_min: 'min',
      unit_h: 'h',
      purge_old_label: 'Also delete older messages already past the timer',
      purge_old_hint: 'When off, messages already past the timer are ignored instead of deleted.',
      language_label: 'Language',
      language_auto: 'Automatic (browser)',
      status_title: 'Status',
      st_state: 'State',
      st_session: 'Session',
      st_user: 'User',
      st_queue: 'In queue',
      st_last: 'Last',
      st_detect: 'Detection',
      state_on: 'on',
      state_off: 'off',
      session_ok: 'captured',
      session_bad: 'not captured',
      queue_empty: 'no messages',
      queue_count: '{{n}} messages · next in {{time}}',
      last_deleted: 'deleted {{id}}',
      last_error: 'error {{id}}: {{reason}}',
      last_none: '—',
      detect_none: 'none yet',
      detect_hook_blocked: 'hook blocked · fiber only',
      detect_ok: '{{origin}} · {{n}}',
      btn_purge: 'Delete queued now',
      footer: 'Uses your session token to delete; automating with a user token may be treated as third-party use under Discord’s terms.',
    },
    es: {
      title: 'Discord Auto-Delete',
      heading: 'Auto-eliminar mensajes',
      toggle_label: 'Activar auto-eliminado',
      timer_label: 'Temporizador global',
      preset_30s: '30 segundos',
      preset_1m: '1 minuto',
      preset_2m: '2 minutos',
      preset_5m: '5 minutos',
      preset_10m: '10 minutos',
      preset_15m: '15 minutos',
      preset_20m: '20 minutos',
      preset_30m: '30 minutos',
      preset_1h: '1 hora',
      preset_custom: 'Personalizado…',
      minutes_placeholder: 'Minutos',
      custom_invalid: 'Introduce un valor entre 0.05 y 525600 minutos (máx. 1 año).',
      apply: 'Aplicar',
      now: 'Ahora: {{value}}',
      unit_s: 's',
      unit_min: 'min',
      unit_h: 'h',
      purge_old_label: 'Borrar también mensajes antiguos que ya superaron el temporizador',
      purge_old_hint: 'Si lo desactivas, los mensajes que ya superaron el temporizador se ignoran en lugar de borrarse.',
      language_label: 'Idioma',
      language_auto: 'Automático (navegador)',
      status_title: 'Estado',
      st_state: 'Estado',
      st_session: 'Sesión',
      st_user: 'Usuario',
      st_queue: 'En cola',
      st_last: 'Último',
      st_detect: 'Detección',
      state_on: 'activo',
      state_off: 'desactivado',
      session_ok: 'capturado',
      session_bad: 'no capturado',
      queue_empty: 'ningún mensaje',
      queue_count: '{{n}} mensajes · próximo en {{time}}',
      last_deleted: 'borrado {{id}}',
      last_error: 'error {{id}}: {{reason}}',
      last_none: '—',
      detect_none: 'aún nada',
      detect_hook_blocked: 'hook bloqueado · solo fiber',
      detect_ok: '{{origin}} · {{n}}',
      btn_purge: 'Borrar ahora lo en cola',
      footer: 'Usa el token de tu sesión para borrar; automatizar con token de usuario puede considerarse uso de terceros según los términos de Discord.',
    },
  };

  function resolveLang(preference) {
    if (preference === 'es' || preference === 'en') return preference;
    let ui = FALLBACK;
    try {
      if (typeof api !== 'undefined' && api?.i18n?.getUILanguage) ui = api.i18n.getUILanguage() || FALLBACK;
      else if (typeof navigator !== 'undefined') ui = navigator.language || FALLBACK;
    } catch {}
    const base = String(ui).toLowerCase().split('-')[0];
    return DICT[base] ? base : FALLBACK;
  }

  function t(key, lang, params) {
    const template = DICT[lang]?.[key] ?? DICT[FALLBACK][key] ?? key;
    if (!params) return template;
    return String(template).replace(/\{\{(\w+)\}\}/g, (_, name) => (params[name] ?? `{{${name}}}`));
  }

  /* Traduce el DOM: data-i18n, data-i18n-placeholder, data-i18n-title y data-i18n-aria */
  function apply(lang, root) {
    const scope = root ?? document;
    scope.querySelectorAll('[data-i18n]').forEach((el) => {
      el.textContent = t(el.dataset.i18n, lang);
    });
    scope.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
      el.placeholder = t(el.dataset.i18nPlaceholder, lang);
    });
    scope.querySelectorAll('[data-i18n-title]').forEach((el) => {
      el.title = t(el.dataset.i18nTitle, lang);
    });
    scope.querySelectorAll('[data-i18n-aria]').forEach((el) => {
      el.setAttribute('aria-label', t(el.dataset.i18nAria, lang));
    });
  }

  return { DICT, FALLBACK, resolveLang, t, apply };
})();
