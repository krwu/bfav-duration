import { API_BASE } from './fingerprint.js';

export const WEB_LOCATION = '333.1387';
export const BILI_LOCALE_JSON = {
  c_locale: { language: 'zh', script: 'Hans' },
  always_translate: false,
};
export const BILI_DEVICE_REQ_JSON = {
  platform: 'web',
  device: 'pc',
  spmid: '333.1387',
  mobi_app: 'web_cn',
};

/**
 * Build the query string for an api.bilibili.com request.
 *
 * @param {Record<string, string|number|null|undefined>} [params]
 * @param {boolean} [withMeta] include web_location + the two x-bili-*-json params
 * @returns {string}
 */
export function biliQuery(params = {}, withMeta = true) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) query.set(key, String(value));
  }
  if (withMeta) {
    query.set('web_location', WEB_LOCATION);
    query.set('x-bili-locale-json', JSON.stringify(BILI_LOCALE_JSON));
    query.set('x-bili-device-req-json', JSON.stringify(BILI_DEVICE_REQ_JSON));
  }
  return query.toString();
}

/**
 * @param {string} pathname
 * @param {Record<string, string|number|null|undefined>} [params]
 * @param {boolean} [withMeta]
 * @returns {string}
 */
export function biliUrl(pathname, params = {}, withMeta = true) {
  return `${API_BASE}${pathname}?${biliQuery(params, withMeta)}`;
}
