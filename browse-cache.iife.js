// Pear Desktop browse-cache (standalone bundle) — paste into DevTools Console or inject via scripts/patch-asar.mjs
"use strict";
(() => {
  // src/plugins/browse-cache/constants.ts
  var BROWSE_PATH_SEGMENT = "/youtubei/v1/browse";
  var CACHE_HIT_HEADER = "x-pear-browse-cache";
  var DEFAULT_CONTENT_TYPE = "application/json; charset=UTF-8";
  var CACHE_DB_NAME = "pear_browse_cache";
  var CACHE_DB_VERSION = 1;
  var CACHE_STORE_NAME = "browse_cache";
  var INDEX_LAST_ACCESSED_AT = "by_lastAccessedAt";
  var INDEX_EXPIRES_AT = "by_expiresAt";
  var INDEX_ENTITY_TYPE = "by_entityType";
  var MINUTE_MS = 60 * 1e3;
  var HOUR_MS = 60 * MINUTE_MS;
  var DAY_MS = 24 * HOUR_MS;
  var TTL_BY_ENTITY = {
    album: 7 * DAY_MS,
    artist: 24 * HOUR_MS,
    playlist: 15 * MINUTE_MS
  };
  var ALLOWLIST_PREFIX_RULES = [
    {
      prefix: "MPREb_",
      entityType: "album",
      ttlMs: TTL_BY_ENTITY.album,
      requiresPlaylistToggle: false
    },
    {
      prefix: "UC",
      entityType: "artist",
      ttlMs: TTL_BY_ENTITY.artist,
      requiresPlaylistToggle: false
    },
    {
      prefix: "VL",
      entityType: "playlist",
      ttlMs: TTL_BY_ENTITY.playlist,
      requiresPlaylistToggle: true
    }
  ];
  var DEFAULT_MAX_MEMORY_ENTRIES = 100;
  var DEFAULT_MAX_ENTRIES = 500;
  var DEFAULT_MAX_BYTES = 50 * 1024 * 1024;
  var DEFAULT_MAX_ENTRY_BYTES = 5 * 1024 * 1024;
  var DEFAULT_LAST_ACCESSED_WRITE_THROTTLE_MS = 60 * 1e3;
  var DEFAULT_CONFIG = {
    enabled: false,
    cachePlaylists: false
  };

  // src/plugins/browse-cache/matcher.ts
  function classifyBrowseId(browseId, cachePlaylists) {
    for (const rule of ALLOWLIST_PREFIX_RULES) {
      if (browseId.startsWith(rule.prefix) && browseId.length > rule.prefix.length) {
        if (rule.requiresPlaylistToggle && !cachePlaylists) {
          return null;
        }
        return {
          entityType: rule.entityType,
          ttlMs: rule.ttlMs
        };
      }
    }
    return null;
  }
  function buildCacheKey(browseId, params) {
    const normalizedParams = typeof params === "string" && params.length > 0 ? params : "default";
    return `${browseId}::${normalizedParams}`;
  }
  function resolveRequestMethod(input, init) {
    if (init?.method) {
      return init.method.toUpperCase();
    }
    if (typeof Request !== "undefined" && input instanceof Request) {
      return input.method.toUpperCase();
    }
    return "GET";
  }
  function resolveRequestUrl(input, baseOrigin = "https://music.youtube.com") {
    try {
      let rawUrl;
      if (typeof input === "string") {
        rawUrl = input;
      } else if (input instanceof URL) {
        rawUrl = input.href;
      } else if (typeof Request !== "undefined" && input instanceof Request) {
        rawUrl = input.url;
      } else {
        return null;
      }
      return new URL(rawUrl, baseOrigin);
    } catch {
      return null;
    }
  }
  function hasContinuationQueryParam(url) {
    return url.searchParams.has("ctoken") || url.searchParams.has("continuation");
  }
  function isCandidateBrowseRequest(input, init, baseOrigin) {
    if (resolveRequestMethod(input, init) !== "POST") {
      return false;
    }
    const url = resolveRequestUrl(input, baseOrigin);
    if (!url || !url.pathname.includes(BROWSE_PATH_SEGMENT)) {
      return false;
    }
    if (hasContinuationQueryParam(url)) {
      return false;
    }
    return true;
  }
  async function extractRequestBodyText(input, init) {
    try {
      const body = init?.body;
      if (body !== void 0 && body !== null) {
        if (typeof body === "string") {
          return body;
        }
        if (body instanceof ArrayBuffer) {
          return new TextDecoder().decode(body);
        }
        if (ArrayBuffer.isView(body)) {
          return new TextDecoder().decode(
            new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
          );
        }
        return null;
      }
      if (typeof Request !== "undefined" && input instanceof Request) {
        if (input.body === null) {
          return null;
        }
        return await input.clone().text();
      }
      return null;
    } catch {
      return null;
    }
  }
  function parseBrowseBody(bodyText, cachePlaylists) {
    let parsed;
    try {
      parsed = JSON.parse(bodyText);
    } catch {
      return null;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const record = parsed;
    if (record.continuation !== void 0 && record.continuation !== null && record.continuation !== "") {
      return null;
    }
    if (typeof record.browseId !== "string" || record.browseId.length === 0) {
      return null;
    }
    const classification = classifyBrowseId(record.browseId, cachePlaylists);
    if (!classification) {
      return null;
    }
    return {
      key: buildCacheKey(record.browseId, record.params),
      browseId: record.browseId,
      entityType: classification.entityType,
      ttlMs: classification.ttlMs
    };
  }
  async function matchBrowseRequest(input, init, config, baseOrigin) {
    if (!isCandidateBrowseRequest(input, init, baseOrigin)) {
      return null;
    }
    const bodyText = await extractRequestBodyText(input, init);
    if (!bodyText) {
      return null;
    }
    return parseBrowseBody(bodyText, config.cachePlaylists);
  }

  // src/plugins/browse-cache/interceptor.ts
  var textEncoder = new TextEncoder();
  function isAborted(input, init) {
    if (init?.signal?.aborted) {
      return true;
    }
    if (typeof Request !== "undefined" && input instanceof Request && input.signal?.aborted) {
      return true;
    }
    return false;
  }
  function isJsonResponse(response) {
    const contentType = response.headers.get("content-type") ?? "";
    return contentType.toLowerCase().includes("application/json");
  }
  function highResNow() {
    return typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
  }
  var BrowseFetchInterceptor = class {
    store;
    getConfig;
    target;
    now;
    onEvent;
    originalFetchRef = null;
    wrappedFetchRef = null;
    pendingWrites = /* @__PURE__ */ new Set();
    constructor(options) {
      this.store = options.store;
      this.getConfig = options.getConfig;
      this.target = options.target ?? globalThis;
      this.now = options.now ?? (() => Date.now());
      this.onEvent = options.onEvent;
    }
    isInstalled() {
      return this.wrappedFetchRef !== null;
    }
    install() {
      if (this.wrappedFetchRef) {
        return;
      }
      const originalRef = this.target.fetch;
      const boundOriginal = originalRef.bind(this.target);
      this.originalFetchRef = originalRef;
      const wrapped = async (input, init) => {
        if (isAborted(input, init)) {
          return boundOriginal(input, init);
        }
        const baseOrigin = this.target.location?.origin ?? "https://music.youtube.com";
        let matched = null;
        try {
          matched = await matchBrowseRequest(input, init, this.getConfig(), baseOrigin);
        } catch {
          return boundOriginal(input, init);
        }
        if (!matched) {
          return boundOriginal(input, init);
        }
        const startMs = this.onEvent ? highResNow() : 0;
        try {
          const cached = await this.store.get(matched.key);
          if (cached) {
            this.onEvent?.({
              type: "hit",
              key: matched.key,
              browseId: matched.browseId,
              entityType: matched.entityType,
              durationMs: highResNow() - startMs
            });
            return new Response(cached.body, {
              status: 200,
              statusText: "OK",
              headers: {
                "content-type": cached.contentType || DEFAULT_CONTENT_TYPE,
                [CACHE_HIT_HEADER]: "HIT"
              }
            });
          }
        } catch {
        }
        const response = await boundOriginal(input, init);
        this.onEvent?.({
          type: "miss",
          key: matched.key,
          browseId: matched.browseId,
          entityType: matched.entityType,
          durationMs: highResNow() - startMs
        });
        if (response.status === 200 && isJsonResponse(response)) {
          try {
            const cloned = response.clone();
            const contentType = response.headers.get("content-type") ?? DEFAULT_CONTENT_TYPE;
            const writeTask = cloned.text().then((bodyText) => {
              if (!bodyText) return;
              const timestamp = this.now();
              return this.store.set({
                key: matched.key,
                browseId: matched.browseId,
                entityType: matched.entityType,
                body: bodyText,
                contentType,
                createdAt: timestamp,
                expiresAt: timestamp + matched.ttlMs,
                lastAccessedAt: timestamp,
                byteSize: textEncoder.encode(bodyText).byteLength
              });
            }).catch(() => {
            }).finally(() => {
              this.pendingWrites.delete(writeTask);
            });
            this.pendingWrites.add(writeTask);
          } catch {
          }
        }
        return response;
      };
      this.wrappedFetchRef = wrapped;
      this.target.fetch = wrapped;
    }
    uninstall() {
      if (!this.wrappedFetchRef || !this.originalFetchRef) {
        return;
      }
      if (this.target.fetch === this.wrappedFetchRef) {
        this.target.fetch = this.originalFetchRef;
      }
      this.wrappedFetchRef = null;
      this.originalFetchRef = null;
    }
    /** Resolves once all fire-and-forget background cache writes have settled. */
    async waitForPendingWrites() {
      await Promise.allSettled([...this.pendingWrites]);
    }
  };

  // src/plugins/browse-cache/storage.ts
  function requestToPromise(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
    });
  }
  function transactionToPromise(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
    });
  }
  function isQuotaExceededError(error) {
    if (!error || typeof error !== "object") return false;
    const name = error.name;
    const code = error.code;
    return name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED" || code === 22;
  }
  var BrowseCacheStore = class {
    dbName;
    maxMemoryEntries;
    maxEntries;
    maxBytes;
    maxEntryBytes;
    lastAccessedWriteThrottleMs;
    now;
    idbFactory;
    memory = /* @__PURE__ */ new Map();
    db = null;
    dbPromise = null;
    maintenancePromise = null;
    closed = false;
    constructor(options = {}) {
      this.dbName = options.dbName ?? CACHE_DB_NAME;
      this.maxMemoryEntries = options.maxMemoryEntries ?? DEFAULT_MAX_MEMORY_ENTRIES;
      this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
      this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
      this.maxEntryBytes = options.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES;
      this.lastAccessedWriteThrottleMs = options.lastAccessedWriteThrottleMs ?? DEFAULT_LAST_ACCESSED_WRITE_THROTTLE_MS;
      this.now = options.now ?? (() => Date.now());
      this.idbFactory = options.indexedDB !== void 0 ? options.indexedDB : typeof globalThis.indexedDB !== "undefined" ? globalThis.indexedDB : null;
    }
    async openDb() {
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
      this.dbPromise = new Promise((resolve) => {
        try {
          const openRequest = factory.open(this.dbName, CACHE_DB_VERSION);
          openRequest.onupgradeneeded = () => {
            const database = openRequest.result;
            const store = database.objectStoreNames.contains(CACHE_STORE_NAME) ? openRequest.transaction.objectStore(CACHE_STORE_NAME) : database.createObjectStore(CACHE_STORE_NAME, { keyPath: "key" });
            if (!store.indexNames.contains(INDEX_LAST_ACCESSED_AT)) {
              store.createIndex(INDEX_LAST_ACCESSED_AT, "lastAccessedAt", {
                unique: false
              });
            }
            if (!store.indexNames.contains(INDEX_EXPIRES_AT)) {
              store.createIndex(INDEX_EXPIRES_AT, "expiresAt", {
                unique: false
              });
            }
            if (!store.indexNames.contains(INDEX_ENTITY_TYPE)) {
              store.createIndex(INDEX_ENTITY_TYPE, "entityType", {
                unique: false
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
    setMemoryEntry(entry) {
      if (this.maxMemoryEntries <= 0) {
        return;
      }
      if (this.memory.has(entry.key)) {
        this.memory.delete(entry.key);
      }
      this.memory.set(entry.key, entry);
      while (this.memory.size > this.maxMemoryEntries) {
        const oldestKey = this.memory.keys().next().value;
        if (oldestKey === void 0) break;
        this.memory.delete(oldestKey);
      }
    }
    async get(key) {
      const currentTime = this.now();
      const memEntry = this.memory.get(key);
      if (memEntry) {
        if (currentTime >= memEntry.expiresAt) {
          this.memory.delete(key);
          void this.deleteFromDb(key);
          return null;
        }
        const prevAccessed = memEntry.lastAccessedAt;
        const updated = {
          ...memEntry,
          lastAccessedAt: currentTime
        };
        this.setMemoryEntry(updated);
        if (currentTime - prevAccessed >= this.lastAccessedWriteThrottleMs) {
          void this.touchInDb(updated);
        }
        return updated;
      }
      const db = await this.openDb();
      if (!db) {
        return null;
      }
      try {
        const tx = db.transaction(CACHE_STORE_NAME, "readonly");
        const store = tx.objectStore(CACHE_STORE_NAME);
        const entry = await requestToPromise(store.get(key));
        if (!entry) {
          return null;
        }
        if (currentTime >= entry.expiresAt) {
          void this.deleteFromDb(key);
          return null;
        }
        const prevAccessed = entry.lastAccessedAt;
        const updated = {
          ...entry,
          lastAccessedAt: currentTime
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
    async set(entry) {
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
            return;
          }
        } else {
          return;
        }
      }
      await this.scheduleMaintenance(db);
    }
    async putEntry(db, entry) {
      const tx = db.transaction(CACHE_STORE_NAME, "readwrite");
      tx.objectStore(CACHE_STORE_NAME).put(entry);
      await transactionToPromise(tx);
    }
    async touchInDb(entry) {
      const db = await this.openDb();
      if (!db) return;
      try {
        await this.putEntry(db, entry);
      } catch {
      }
    }
    async deleteFromDb(key) {
      const db = await this.openDb();
      if (!db) return;
      try {
        const tx = db.transaction(CACHE_STORE_NAME, "readwrite");
        tx.objectStore(CACHE_STORE_NAME).delete(key);
        await transactionToPromise(tx);
      } catch {
      }
    }
    async delete(key) {
      this.memory.delete(key);
      await this.deleteFromDb(key);
    }
    async deleteByEntityType(entityType) {
      for (const [key, entry] of this.memory.entries()) {
        if (entry.entityType === entityType) {
          this.memory.delete(key);
        }
      }
      const db = await this.openDb();
      if (!db) return;
      try {
        const tx = db.transaction(CACHE_STORE_NAME, "readwrite");
        const txDone = transactionToPromise(tx);
        const index = tx.objectStore(CACHE_STORE_NAME).index(INDEX_ENTITY_TYPE);
        const range = typeof IDBKeyRange !== "undefined" ? IDBKeyRange.only(entityType) : void 0;
        const cursorReq = index.openCursor(range);
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor) {
            return;
          }
          const entry = cursor.value;
          if (entry.entityType === entityType) {
            cursor.delete();
          }
          cursor.continue();
        };
        await txDone;
      } catch {
      }
    }
    async clear() {
      this.memory.clear();
      const db = await this.openDb();
      if (!db) return;
      try {
        const tx = db.transaction(CACHE_STORE_NAME, "readwrite");
        const txDone = transactionToPromise(tx);
        tx.objectStore(CACHE_STORE_NAME).clear();
        await txDone;
      } catch {
      }
    }
    close() {
      this.closed = true;
      this.memory.clear();
      if (this.db) {
        this.db.close();
        this.db = null;
      }
      this.dbPromise = null;
    }
    scheduleMaintenance(db) {
      if (this.maintenancePromise) {
        return this.maintenancePromise;
      }
      this.maintenancePromise = this.pruneAndEvict(db).catch(() => {
      }).finally(() => {
        this.maintenancePromise = null;
      });
      return this.maintenancePromise;
    }
    async pruneAndEvict(db) {
      if (this.closed) return;
      const currentTime = this.now();
      const tx = db.transaction(CACHE_STORE_NAME, "readwrite");
      const txDone = transactionToPromise(tx);
      const store = tx.objectStore(CACHE_STORE_NAME);
      const scanAndEvictLru = () => {
        const lruItems = [];
        let totalBytes = 0;
        const lruReq = store.index(INDEX_LAST_ACCESSED_AT).openCursor();
        lruReq.onsuccess = () => {
          const cursor = lruReq.result;
          if (cursor) {
            const entry = cursor.value;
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
      const expiredRange = typeof IDBKeyRange !== "undefined" ? IDBKeyRange.upperBound(currentTime) : void 0;
      const expiredReq = store.index(INDEX_EXPIRES_AT).openCursor(expiredRange);
      expiredReq.onsuccess = () => {
        const cursor = expiredReq.result;
        if (cursor) {
          const entry = cursor.value;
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
    async evictOldestFraction(db, fraction, protectedKey) {
      const tx = db.transaction(CACHE_STORE_NAME, "readwrite");
      const txDone = transactionToPromise(tx);
      const store = tx.objectStore(CACHE_STORE_NAME);
      const lruReq = store.index(INDEX_LAST_ACCESSED_AT).openCursor();
      const keys = [];
      lruReq.onsuccess = () => {
        const cursor = lruReq.result;
        if (cursor) {
          const entry = cursor.value;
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
    getMemorySize() {
      return this.memory.size;
    }
  };

  // src/standalone.ts
  function showYouTubeMusicToast(message) {
    if (typeof document === "undefined") return;
    const app = document.querySelector("ytmusic-app");
    app?.handleAddToToastAction?.({
      addToToastAction: {
        item: {
          notificationTextRenderer: {
            successResponseText: { simpleText: message }
          }
        }
      }
    });
  }
  function installStandaloneBrowseCache(options = {}) {
    const target = options.target ?? globalThis;
    target.__pearBrowseCache?.stop();
    const config = {
      ...DEFAULT_CONFIG,
      enabled: true,
      cachePlaylists: options.cachePlaylists ?? false
    };
    let debug = options.debug ?? true;
    let hits = 0;
    let misses = 0;
    const store = new BrowseCacheStore({
      dbName: options.dbName,
      indexedDB: options.indexedDB
    });
    const onEvent = (event) => {
      if (event.type === "hit") {
        hits += 1;
      } else {
        misses += 1;
      }
      if (debug) {
        const label = event.type === "hit" ? "HIT" : "MISS";
        console.log(
          `[browse-cache] ${label} (${event.durationMs.toFixed(1)} ms) [${event.entityType}] ${event.key}`
        );
      }
    };
    const interceptor = new BrowseFetchInterceptor({
      store,
      getConfig: () => config,
      target,
      onEvent
    });
    interceptor.install();
    const controller = {
      status: () => ({
        installed: interceptor.isInstalled(),
        cachePlaylists: config.cachePlaylists,
        debug,
        memoryEntries: store.getMemorySize(),
        hits,
        misses
      }),
      setCachePlaylists: async (enabled) => {
        const wasEnabled = config.cachePlaylists;
        config.cachePlaylists = Boolean(enabled);
        if (wasEnabled && !config.cachePlaylists) {
          await store.deleteByEntityType("playlist");
        }
        if (!options.silent) {
          console.log(
            `[browse-cache] cachePlaylists = ${config.cachePlaylists}`
          );
        }
      },
      setDebug: (enabled) => {
        debug = Boolean(enabled);
      },
      clear: async () => {
        await store.clear();
        showYouTubeMusicToast("Browse cache cleared");
        if (!options.silent) {
          console.log("[browse-cache] Cache cleared");
        }
      },
      stop: () => {
        interceptor.uninstall();
        store.close();
        if (target.__pearBrowseCache === controller) {
          delete target.__pearBrowseCache;
        }
        if (!options.silent) {
          console.log("[browse-cache] Stopped and restored original window.fetch");
        }
      },
      waitForPendingWrites: () => interceptor.waitForPendingWrites()
    };
    target.__pearBrowseCache = controller;
    if (!options.silent) {
      console.log(
        "[browse-cache] Active! Inspect/control via window.__pearBrowseCache (.status(), .setCachePlaylists(true), .clear(), .setDebug(false), .stop())"
      );
    }
    return controller;
  }
  if (typeof window !== "undefined" && typeof window.fetch === "function") {
    installStandaloneBrowseCache({
      target: window
    });
  }
})();
