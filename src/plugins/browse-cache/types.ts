import type { PluginConfig } from '@/types/plugins';

export type CacheEntityType = 'album' | 'artist' | 'playlist';

export interface BrowseCacheConfig extends PluginConfig {
  enabled: boolean;
  /**
   * Whether to cache playlist (`VL`) browse responses for 15 minutes.
   * @default false
   */
  cachePlaylists: boolean;
}

export interface ParsedBrowseRequest {
  key: string;
  browseId: string;
  entityType: CacheEntityType;
  ttlMs: number;
}

export interface CacheEntry {
  key: string;
  browseId: string;
  entityType: CacheEntityType;
  /** Raw JSON response body stored verbatim without parsing or mutation. */
  body: string;
  contentType: string;
  createdAt: number;
  expiresAt: number;
  lastAccessedAt: number;
  byteSize: number;
}

export interface BrowseCacheStoreLike {
  get(key: string): Promise<CacheEntry | null>;
  set(entry: CacheEntry): Promise<void>;
  delete(key: string): Promise<void>;
  deleteByEntityType(entityType: CacheEntityType): Promise<void>;
  clear(): Promise<void>;
  close(): void;
}

export interface CacheStoreOptions {
  dbName?: string;
  maxMemoryEntries?: number;
  maxEntries?: number;
  maxBytes?: number;
  maxEntryBytes?: number;
  lastAccessedWriteThrottleMs?: number;
  now?: () => number;
  indexedDB?: IDBFactory | null;
}

export interface FetchTarget {
  fetch: typeof globalThis.fetch;
  location?: Pick<Location, 'origin'>;
}
