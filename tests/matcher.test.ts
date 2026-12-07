import { describe, expect, it } from 'vitest';

import { TTL_BY_ENTITY } from '../src/plugins/browse-cache/constants';
import {
  buildCacheKey,
  classifyBrowseId,
  matchBrowseRequest,
  parseBrowseBody,
} from '../src/plugins/browse-cache/matcher';

const BROWSE_URL = 'https://music.youtube.com/youtubei/v1/browse?prettyPrint=false';

describe('classifyBrowseId', () => {
  it('classifies MPREb_ as album with 7-day TTL', () => {
    expect(classifyBrowseId('MPREb_abc123', false)).toEqual({
      entityType: 'album',
      ttlMs: TTL_BY_ENTITY.album,
    });
  });

  it('classifies UC as artist with 24-hour TTL', () => {
    expect(classifyBrowseId('UC_x5XG1OV2P6uZZ5FSM9Ttw', false)).toEqual({
      entityType: 'artist',
      ttlMs: TTL_BY_ENTITY.artist,
    });
  });

  it('gates VL playlist caching behind cachePlaylists flag', () => {
    expect(classifyBrowseId('VLPL123456', false)).toBeNull();
    expect(classifyBrowseId('VLPL123456', true)).toEqual({
      entityType: 'playlist',
      ttlMs: TTL_BY_ENTITY.playlist,
    });
  });

  it('rejects dynamic feeds and bare prefixes', () => {
    for (const id of [
      'FEmusic_home',
      'FEmusic_explore',
      'FEmusic_library_landing',
      'FEmusic_liked_playlists',
      'FEmusic_history',
      'MPREb_',
      'UC',
      'VL',
      '',
    ]) {
      expect(classifyBrowseId(id, true)).toBeNull();
    }
  });
});

describe('buildCacheKey', () => {
  it('uses "default" when params is absent, null, empty, or non-string', () => {
    expect(buildCacheKey('MPREb_123', undefined)).toBe('MPREb_123::default');
    expect(buildCacheKey('MPREb_123', null)).toBe('MPREb_123::default');
    expect(buildCacheKey('MPREb_123', '')).toBe('MPREb_123::default');
    expect(buildCacheKey('MPREb_123', 42)).toBe('MPREb_123::default');
  });

  it('includes non-empty params string in cache key', () => {
    expect(buildCacheKey('UC123', 'ggMCCAI%3D')).toBe('UC123::ggMCCAI%3D');
  });
});

describe('parseBrowseBody', () => {
  it('rejects continuation payloads', () => {
    const body = JSON.stringify({
      browseId: 'MPREb_album1',
      continuation: '4qmFsgI...',
    });
    expect(parseBrowseBody(body, true)).toBeNull();
  });

  it('rejects invalid JSON or non-object payloads', () => {
    expect(parseBrowseBody('not json', true)).toBeNull();
    expect(parseBrowseBody('[]', true)).toBeNull();
    expect(parseBrowseBody('null', true)).toBeNull();
    expect(parseBrowseBody('{}', true)).toBeNull();
  });
});

describe('matchBrowseRequest', () => {
  it('matches POST /youtubei/v1/browse with string body', async () => {
    const matched = await matchBrowseRequest(
      BROWSE_URL,
      {
        method: 'POST',
        body: JSON.stringify({ browseId: 'MPREb_album1', params: 'xyz' }),
      },
      { cachePlaylists: false },
    );

    expect(matched).toEqual({
      key: 'MPREb_album1::xyz',
      browseId: 'MPREb_album1',
      entityType: 'album',
      ttlMs: TTL_BY_ENTITY.album,
    });
  });

  it('matches relative URLs and URL objects', async () => {
    const matchedRel = await matchBrowseRequest(
      '/youtubei/v1/browse?key=abc',
      {
        method: 'post',
        body: JSON.stringify({ browseId: 'UCartist1' }),
      },
      { cachePlaylists: false },
    );
    expect(matchedRel?.key).toBe('UCartist1::default');

    const matchedUrl = await matchBrowseRequest(
      new URL(BROWSE_URL),
      {
        method: 'POST',
        body: new TextEncoder().encode(JSON.stringify({ browseId: 'UCartist2' })),
      },
      { cachePlaylists: false },
    );
    expect(matchedUrl?.key).toBe('UCartist2::default');
  });

  it('reads Request input via clone() without consuming the original body', async () => {
    const req = new Request(BROWSE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ browseId: 'MPREb_req1' }),
    });

    const matched = await matchBrowseRequest(req, undefined, {
      cachePlaylists: false,
    });

    expect(matched?.key).toBe('MPREb_req1::default');
    expect(req.bodyUsed).toBe(false);
    expect(JSON.parse(await req.text())).toEqual({ browseId: 'MPREb_req1' });
  });

  it('rejects GET requests, non-browse endpoints, and query-param continuations', async () => {
    const body = JSON.stringify({ browseId: 'MPREb_album1' });

    expect(
      await matchBrowseRequest(BROWSE_URL, { method: 'GET' }, { cachePlaylists: true }),
    ).toBeNull();

    expect(
      await matchBrowseRequest(
        'https://music.youtube.com/youtubei/v1/player',
        { method: 'POST', body },
        { cachePlaylists: true },
      ),
    ).toBeNull();

    expect(
      await matchBrowseRequest(
        `${BROWSE_URL}&ctoken=abc123`,
        { method: 'POST', body },
        { cachePlaylists: true },
      ),
    ).toBeNull();

    expect(
      await matchBrowseRequest(
        `${BROWSE_URL}&continuation=abc123`,
        { method: 'POST', body },
        { cachePlaylists: true },
      ),
    ).toBeNull();
  });

  it('returns null for non-JSON body types such as FormData', async () => {
    const formData = new FormData();
    formData.set('browseId', 'MPREb_album1');

    expect(
      await matchBrowseRequest(
        BROWSE_URL,
        { method: 'POST', body: formData },
        { cachePlaylists: true },
      ),
    ).toBeNull();
  });
});
