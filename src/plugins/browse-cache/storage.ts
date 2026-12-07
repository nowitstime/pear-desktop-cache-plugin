import {
  CACHE_DB_NAME,
  CACHE_DB_VERSION,
  CACHE_STORE_NAME,
  DEFAULT_LAST_ACCESSED_WRITE_THROTTLE_MS,
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_ENTRIES,
  DEFAULT_MAX_ENTRY_BYTES,
  DEFAULT_MAX_MEMORY_ENTRIES,
  INDEX_ENTITY_TYPE,
  INDEX_EXPIRES_AT,
  INDEX_LAST_ACCESSED_AT,
} from './constants';
import type {
  BrowseCacheStoreLike,
  CacheEntityType,
  CacheEntry,
  CacheStoreOptions,
} from './types';

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

function transactionToPromise(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

function isQuotaExceededError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const name = (error as { name?: unknown }).name;
  const code = (error as { code?: unknown }).code;
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    code === 22
  );
}

/**
 * Two-tier cache store:
 * - L1: bounded in-memory LRU Map for sub-millisecond hot hits during the active session.
 * - L2: IndexedDB object store (`browse_cache`) with TTL expiration and LRU eviction
 *       bounded by both entry count and total byte size.
 *
 * All storage operations are designed to fail open so IndexedDB unavailability or quota
 * errors never break YouTube Music navigation.
 */
export class BrowseCacheStore implements BrowseCacheStoreLike {
  private readonly dbName: string;
  private readonly maxMemoryEntries: number;
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly maxEntryBytes: number;
  private readonly lastAccessedWriteThrottleMs: number;
  private readonly now: () => number;
  private readonly idbFactory: IDBFactory | null;

  private readonly memory = new Map<string, CacheEntry>();
  private db: IDBDatabase | null = null;
  private dbPromise: Promise<IDBDatabase | null> | null = null;
  private maintenancePromise: Promise<void> | null = null;
  private closed = false;

  constructor(options: CacheStoreOptions = {}) {
    this.dbName = options.dbName ?? CACHE_DB_NAME;
    this.maxMemoryEntries = options.maxMemoryEntries ?? DEFAULT_MAX_MEMORY_ENTRIES;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    this.maxEntryBytes = options.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES;
    this.lastAccessedWriteThrottleMs =
      options.lastAccessedWriteThrottleMs ?? DEFAULT_LAST_ACCESSED_WRITE_THROTTLE_MS;
    this.now = options.now ?? (() => Date.now());
    this.idbFactory =
      options.indexedDB !== undefined
        ? options.indexedDB
        : typeof globalThis.indexedDB !== 'undefined'
          ? globalThis.indexedDB
          : null;
  }

  private async openDb(): Promise<IDBDatabase | null> {
    if (this.closed || !this.idbFactory) {
      return null;
    }

    if (this.db) {
      return this.db;
    }

    if (this.dbPromise) {
      return this.dbPromise;
    }

    const factory = this.idbFactory;
    this.dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const openRequest = factory.open(this.dbName, CACHE_DB_VERSION);

        openRequest.onupgradeneeded = () => {
          const database = openRequest.result;
          const store = database.objectStoreNames.contains(CACHE_STORE_NAME)
            ? openRequest.transaction!.objectStore(CACHE_STORE_NAME)
            : database.createObjectStore(CACHE_STORE_NAME, { keyPath: 'key' });

          if (!store.indexNames.contains(INDEX_LAST_ACCESSED_AT)) {
            store.createIndex(INDEX_LAST_ACCESSED_AT, 'lastAccessedAt', {
              unique: false,
            });
          }
          if (!store.indexNames.contains(INDEX_EXPIRES_AT)) {
            store.createIndex(INDEX_EXPIRES_AT, 'expiresAt', {
              unique: false,
            });
          }
          if (!store.indexNames.contains(INDEX_ENTITY_TYPE)) {
            store.createIndex(INDEX_ENTITY_TYPE, 'entityType', {
              unique: false,
            });
          }
        };

        openRequest.onsuccess = () => {
          const database = openRequest.result;
          if (this.closed) {
            database.close();
            this.dbPromise = null;
            resolve(null);
            return;
          }
          database.onversionchange = () => {
            database.close();
            if (this.db === database) {
              this.db = null;
              this.dbPromise = null;
            }
          };
          this.db = database;
          resolve(database);
        };

        openRequest.onerror = () => {
          this.dbPromise = null;
          resolve(null);
        };

        openRequest.onblocked = () => {
          this.dbPromise = null;
          resolve(null);
        };
      } catch {
        this.dbPromise = null;
        resolve(null);
      }
    });

    return this.dbPromise;
  }

  private setMemoryEntry(entry: CacheEntry): void {
    if (this.maxMemoryEntries <= 0) {
      return;
    }
    // Re-insert so Map iteration order tracks recency (oldest first).
    if (this.memory.has(entry.key)) {
      this.memory.delete(entry.key);
    }
    this.memory.set(entry.key, entry);

    while (this.memory.size > this.maxMemoryEntries) {
      const oldestKey = this.memory.keys().next().value;
      if (oldestKey === undefined) break;
      this.memory.delete(oldestKey);
    }
  }

  async get(key: string): Promise<CacheEntry | null> {
    const currentTime = this.now();

    // L1 lookup
    const memEntry = this.memory.get(key);
    if (memEntry) {
      if (currentTime >= memEntry.expiresAt) {
        this.memory.delete(key);
        void this.deleteFromDb(key);
        return null;
      }

      const prevAccessed = memEntry.lastAccessedAt;
      const updated: CacheEntry = {
        ...memEntry,
        lastAccessedAt: currentTime,
      };
      this.setMemoryEntry(updated);

      if (currentTime - prevAccessed >= this.lastAccessedWriteThrottleMs) {
        void this.touchInDb(updated);
      }
      return updated;
    }

    // L2 lookup
    const db = await this.openDb();
    if (!db) {
      return null;
    }

    try {
      const tx = db.transaction(CACHE_STORE_NAME, 'readonly');
      const store = tx.objectStore(CACHE_STORE_NAME);
      const entry = (await requestToPromise(store.get(key))) as
        | CacheEntry
        | undefined;

      if (!entry) {
        return null;
      }

      if (currentTime >= entry.expiresAt) {
        void this.deleteFromDb(key);
        return null;
      }

      const prevAccessed = entry.lastAccessedAt;
      const updated: CacheEntry = {
        ...entry,
        lastAccessedAt: currentTime,
      };
      this.setMemoryEntry(updated);

      if (currentTime - prevAccessed >= this.lastAccessedWriteThrottleMs) {
        void this.touchInDb(updated);
      }

      return updated;
    } catch {
      return null;
    }
  }

  async set(entry: CacheEntry): Promise<void> {
    if (this.closed) {
      return;
    }
    if (entry.byteSize > this.maxEntryBytes || entry.byteSize > this.maxBytes) {
      return;
    }

    this.setMemoryEntry(entry);

    const db = await this.openDb();
    if (!db) {
      return;
    }

    try {
      await this.putEntry(db, entry);
    } catch (error) {
      if (isQuotaExceededError(error)) {
        try {
          await this.evictOldestFraction(db, 0.5, entry.key);
          await this.putEntry(db, entry);
        } catch {
          // Fail open: keep L1 entry, never throw into fetch caller.
          return;
        }
      } else {
        return;
      }
    }

    await this.scheduleMaintenance(db);
  }

  private async putEntry(db: IDBDatabase, entry: CacheEntry): Promise<void> {
    const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
    tx.objectStore(CACHE_STORE_NAME).put(entry);
    await transactionToPromise(tx);
  }

  private async touchInDb(entry: CacheEntry): Promise<void> {
    const db = await this.openDb();
    if (!db) return;
    try {
      await this.putEntry(db, entry);
    } catch {
      // Fail open on background LRU touch errors.
    }
  }

  private async deleteFromDb(key: string): Promise<void> {
    const db = await this.openDb();
    if (!db) return;
    try {
      const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
      tx.objectStore(CACHE_STORE_NAME).delete(key);
      await transactionToPromise(tx);
    } catch {
      // Fail open.
    }
  }

  async delete(key: string): Promise<void> {
    this.memory.delete(key);
    await this.deleteFromDb(key);
  }

  async deleteByEntityType(entityType: CacheEntityType): Promise<void> {
    for (const [key, entry] of this.memory.entries()) {
      if (entry.entityType === entityType) {
        this.memory.delete(key);
      }
    }

    const db = await this.openDb();
    if (!db) return;

    try {
      const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
      const txDone = transactionToPromise(tx);
      const index = tx.objectStore(CACHE_STORE_NAME).index(INDEX_ENTITY_TYPE);
      const range =
        typeof IDBKeyRange !== 'undefined' ? IDBKeyRange.only(entityType) : undefined;
      const cursorReq = index.openCursor(range);

      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor) {
          return;
        }
        const entry = cursor.value as CacheEntry;
        if (entry.entityType === entityType) {
          cursor.delete();
        }
        cursor.continue();
      };

      await txDone;
    } catch {
      // Fail open.
    }
  }

  async clear(): Promise<void> {
    this.memory.clear();

    const db = await this.openDb();
    if (!db) return;

    try {
      const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
      const txDone = transactionToPromise(tx);
      tx.objectStore(CACHE_STORE_NAME).clear();
      await txDone;
    } catch {
      // Fail open.
    }
  }

  close(): void {
    this.closed = true;
    this.memory.clear();
    if (this.db) {
      this.db.close();
      this.db = null;
    }
    this.dbPromise = null;
  }

  private scheduleMaintenance(db: IDBDatabase): Promise<void> {
    if (this.maintenancePromise) {
      return this.maintenancePromise;
    }

    this.maintenancePromise = this.pruneAndEvict(db)
      .catch(() => {
        // Fail open on background eviction failures.
      })
      .finally(() => {
        this.maintenancePromise = null;
      });

    return this.maintenancePromise;
  }

  private async pruneAndEvict(db: IDBDatabase): Promise<void> {
    if (this.closed) return;

    const currentTime = this.now();
    const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
    const txDone = transactionToPromise(tx);
    const store = tx.objectStore(CACHE_STORE_NAME);

    // Chain all IDB requests synchronously inside onsuccess callbacks so the
    // transaction never auto-commits between microtasks.
    const scanAndEvictLru = () => {
      const lruItems: Array<{ key: string; byteSize: number }> = [];
      let totalBytes = 0;

      const lruReq = store.index(INDEX_LAST_ACCESSED_AT).openCursor();
      lruReq.onsuccess = () => {
        const cursor = lruReq.result;
        if (cursor) {
          const entry = cursor.value as CacheEntry;
          lruItems.push({ key: entry.key, byteSize: entry.byteSize });
          totalBytes += entry.byteSize;
          cursor.continue();
          return;
        }

        let remainingEntries = lruItems.length;
        for (const item of lruItems) {
          if (remainingEntries <= this.maxEntries && totalBytes <= this.maxBytes) {
            break;
          }
          store.delete(item.key);
          this.memory.delete(item.key);
          remainingEntries -= 1;
          totalBytes -= item.byteSize;
        }
      };
    };

    const expiredRange =
      typeof IDBKeyRange !== 'undefined'
        ? IDBKeyRange.upperBound(currentTime)
        : undefined;
    const expiredReq = store.index(INDEX_EXPIRES_AT).openCursor(expiredRange);

    expiredReq.onsuccess = () => {
      const cursor = expiredReq.result;
      if (cursor) {
        const entry = cursor.value as CacheEntry;
        if (entry.expiresAt <= currentTime) {
          this.memory.delete(entry.key);
          cursor.delete();
        }
        cursor.continue();
        return;
      }
      scanAndEvictLru();
    };

    await txDone;
  }

  private async evictOldestFraction(
    db: IDBDatabase,
    fraction: number,
    protectedKey?: string,
  ): Promise<void> {
    const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
    const txDone = transactionToPromise(tx);
    const store = tx.objectStore(CACHE_STORE_NAME);
    const lruReq = store.index(INDEX_LAST_ACCESSED_AT).openCursor();

    const keys: string[] = [];
    lruReq.onsuccess = () => {
      const cursor = lruReq.result;
      if (cursor) {
        const entry = cursor.value as CacheEntry;
        if (entry.key !== protectedKey) {
          keys.push(entry.key);
        }
        cursor.continue();
        return;
      }

      const deleteCount = Math.max(1, Math.ceil(keys.length * fraction));
      for (let i = 0; i < Math.min(deleteCount, keys.length); i += 1) {
        store.delete(keys[i]);
        this.memory.delete(keys[i]);
      }
    };

    await txDone;
  }

  /** Exposed primarily for diagnostics and unit testing. */
  getMemorySize(): number {
    return this.memory.size;
  }
}
