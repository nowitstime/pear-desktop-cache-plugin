import type { BrowseCacheConfig, CacheEntityType } from './types';

export const BROWSE_PATH_SEGMENT = '/youtubei/v1/browse';
export const IPC_CLEAR_CACHE = 'browse-cache:clear';
export const CACHE_HIT_HEADER = 'x-pear-browse-cache';
export const DEFAULT_CONTENT_TYPE = 'application/json; charset=UTF-8';

export const CACHE_DB_NAME = 'pear_browse_cache';
export const CACHE_DB_VERSION = 1;
export const CACHE_STORE_NAME = 'browse_cache';

export const INDEX_LAST_ACCESSED_AT = 'by_lastAccessedAt';
export const INDEX_EXPIRES_AT = 'by_expiresAt';
export const INDEX_ENTITY_TYPE = 'by_entityType';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export const TTL_BY_ENTITY: Record<CacheEntityType, number> = {
  album: 7 * DAY_MS,
  artist: 24 * HOUR_MS,
  playlist: 15 * MINUTE_MS,
};

export interface PrefixRule {
  prefix: string;
  entityType: CacheEntityType;
  ttlMs: number;
  requiresPlaylistToggle: boolean;
}

export const ALLOWLIST_PREFIX_RULES: readonly PrefixRule[] = [
  {
    prefix: 'MPREb_',
    entityType: 'album',
    ttlMs: TTL_BY_ENTITY.album,
    requiresPlaylistToggle: false,
  },
  {
    prefix: 'UC',
    entityType: 'artist',
    ttlMs: TTL_BY_ENTITY.artist,
    requiresPlaylistToggle: false,
  },
  {
    prefix: 'VL',
    entityType: 'playlist',
    ttlMs: TTL_BY_ENTITY.playlist,
    requiresPlaylistToggle: true,
  },
];

export const DEFAULT_MAX_MEMORY_ENTRIES = 100;
export const DEFAULT_MAX_ENTRIES = 500;
export const DEFAULT_MAX_BYTES = 50 * 1024 * 1024; // 50 MiB
export const DEFAULT_MAX_ENTRY_BYTES = 5 * 1024 * 1024; // 5 MiB
export const DEFAULT_LAST_ACCESSED_WRITE_THROTTLE_MS = 60 * 1000; // 1 minute

export const DEFAULT_CONFIG: BrowseCacheConfig = {
  enabled: false,
  cachePlaylists: false,
};
