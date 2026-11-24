import { describe, it, expect } from 'vitest';
import {
  WEB_LOCATION,
  BILI_LOCALE_JSON,
  BILI_DEVICE_REQ_JSON,
  biliQuery,
  biliUrl,
} from '../../shared/bili-query.js';

describe('biliQuery metadata', () => {
  it('reproduces the exact locale / device JSON from the API doc', () => {
    expect(BILI_LOCALE_JSON).toEqual({
      c_locale: { language: 'zh', script: 'Hans' },
      always_translate: false,
    });
    expect(BILI_DEVICE_REQ_JSON).toEqual({
      platform: 'web',
      device: 'pc',
      spmid: '333.1387',
      mobi_app: 'web_cn',
    });
    expect(WEB_LOCATION).toBe('333.1387');
  });

  it('URL-encodes the two x-bili-*-json params so they decode back to the original JSON', () => {
    const query = biliQuery({ up_mid: 100000001 });
    const parsed = new URLSearchParams(query);
    expect(parsed.get('up_mid')).toBe('100000001');
    expect(parsed.get('web_location')).toBe('333.1387');
    expect(JSON.parse(parsed.get('x-bili-locale-json') as string)).toEqual(BILI_LOCALE_JSON);
    expect(JSON.parse(parsed.get('x-bili-device-req-json') as string)).toEqual(BILI_DEVICE_REQ_JSON);
    expect(query).toContain('%7B%22');
  });

  it('keeps the folder-list core params', () => {
    const parsed = new URLSearchParams(biliQuery({ up_mid: 100000001 }));
    expect(parsed.get('up_mid')).toBe('100000001');
  });

  it('keeps the media-list core params including ps=36', () => {
    const parsed = new URLSearchParams(
      biliQuery({
        media_id: 900000001,
        pn: 1,
        ps: 36,
        keyword: '',
        order: 'mtime',
        type: 0,
        tid: 0,
        platform: 'web',
      }),
    );
    expect(parsed.get('media_id')).toBe('900000001');
    expect(parsed.get('pn')).toBe('1');
    expect(parsed.get('ps')).toBe('36');
    expect(parsed.get('order')).toBe('mtime');
    expect(parsed.get('type')).toBe('0');
    expect(parsed.get('tid')).toBe('0');
    expect(parsed.get('platform')).toBe('web');
    expect(parsed.get('keyword')).toBe('');
  });

  it('omits null/undefined params', () => {
    const parsed = new URLSearchParams(biliQuery({ up_mid: 1, skip: null, nope: undefined }));
    expect(parsed.has('skip')).toBe(false);
    expect(parsed.has('nope')).toBe(false);
  });

  it('can omit the bili metadata (pagelist)', () => {
    const parsed = new URLSearchParams(biliQuery({ bvid: 'BV1TG411W7yx' }, false));
    expect(parsed.get('bvid')).toBe('BV1TG411W7yx');
    expect(parsed.has('web_location')).toBe(false);
    expect(parsed.has('x-bili-locale-json')).toBe(false);
    expect(parsed.has('x-bili-device-req-json')).toBe(false);
  });
});

describe('biliUrl', () => {
  it('builds the folder-list URL', () => {
    const url = biliUrl('/x/v3/fav/folder/created/list-all', { up_mid: 100000001 });
    expect(url.startsWith('https://api.bilibili.com/x/v3/fav/folder/created/list-all?')).toBe(true);
    expect(new URL(url).searchParams.get('up_mid')).toBe('100000001');
  });

  it('builds the media-list URL', () => {
    const url = biliUrl('/x/v3/fav/resource/list', { media_id: 900000001, pn: 2, ps: 36 });
    const parsed = new URL(url).searchParams;
    expect(parsed.get('media_id')).toBe('900000001');
    expect(parsed.get('pn')).toBe('2');
    expect(parsed.get('ps')).toBe('36');
  });

  it('builds a pagelist URL without bili metadata', () => {
    const url = biliUrl('/x/player/pagelist', { bvid: 'BV1TG411W7yx' }, false);
    expect(url).toBe('https://api.bilibili.com/x/player/pagelist?bvid=BV1TG411W7yx');
  });
});
