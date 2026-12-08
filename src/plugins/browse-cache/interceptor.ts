import { CACHE_HIT_HEADER, DEFAULT_CONTENT_TYPE } from './constants';
import { matchBrowseRequest } from './matcher';
import type {
  BrowseCacheConfig,
  BrowseCacheStoreLike,
  CacheEntityType,
  FetchTarget,
} from './types';

export interface BrowseCacheEvent {
  type: 'hit' | 'miss';
  key: string;
  browseId: string;
  entityType: CacheEntityType;
  durationMs: number;
}

export interface FetchInterceptorOptions {
  store: BrowseCacheStoreLike;
  getConfig: () => Pick<BrowseCacheConfig, 'cachePlaylists'>;
  target?: FetchTarget;
  now?: () => number;
  onEvent?: (event: BrowseCacheEvent) => void;
}

const textEncoder = new TextEncoder();

function isAborted(input: RequestInfo | URL, init?: RequestInit): boolean {
  if (init?.signal?.aborted) {
    return true;
  }
  if (typeof Request !== 'undefined' && input instanceof Request && input.signal?.aborted) {
    return true;
  }
  return false;
}

function isJsonResponse(response: Response): boolean {
  const contentType = response.headers.get('content-type') ?? '';
  return contentType.toLowerCase().includes('application/json');
}

function highResNow(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export class BrowseFetchInterceptor {
  private readonly store: BrowseCacheStoreLike;
  private readonly getConfig: () => Pick<BrowseCacheConfig, 'cachePlaylists'>;
  private readonly target: FetchTarget;
  private readonly now: () => number;
  private readonly onEvent?: (event: BrowseCacheEvent) => void;

  private originalFetchRef: typeof globalThis.fetch | null = null;
  private wrappedFetchRef: typeof globalThis.fetch | null = null;
  private readonly pendingWrites = new Set<Promise<void>>();

  constructor(options: FetchInterceptorOptions) {
    this.store = options.store;
    this.getConfig = options.getConfig;
    this.target = options.target ?? globalThis;
    this.now = options.now ?? (() => Date.now());
    this.onEvent = options.onEvent;
  }

  isInstalled(): boolean {
    return this.wrappedFetchRef !== null;
  }

  install(): void {
    if (this.wrappedFetchRef) {
      return;
    }

    const originalRef = this.target.fetch;
    const boundOriginal = originalRef.bind(this.target);
    this.originalFetchRef = originalRef;

    const wrapped: typeof globalThis.fetch = async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      // Respect aborted requests natively rather than serving a cached response.
      if (isAborted(input, init)) {
        return boundOriginal(input, init);
      }

      const baseOrigin = this.target.location?.origin ?? 'https://music.youtube.com';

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

      // Check cache (fail-open on any storage error).
      try {
        const cached = await this.store.get(matched.key);
        if (cached) {
          this.onEvent?.({
            type: 'hit',
            key: matched.key,
            browseId: matched.browseId,
            entityType: matched.entityType,
            durationMs: highResNow() - startMs,
          });
          return new Response(cached.body, {
            status: 200,
            statusText: 'OK',
            headers: {
              'content-type': cached.contentType || DEFAULT_CONTENT_TYPE,
              [CACHE_HIT_HEADER]: 'HIT',
            },
          });
        }
      } catch {
        // Fall through to network.
      }

      // Cache miss: pass through to network.
      const response = await boundOriginal(input, init);

      this.onEvent?.({
        type: 'miss',
        key: matched.key,
        browseId: matched.browseId,
        entityType: matched.entityType,
        durationMs: highResNow() - startMs,
      });

      if (response.status === 200 && isJsonResponse(response)) {
        try {
          const cloned = response.clone();
          const contentType =
            response.headers.get('content-type') ?? DEFAULT_CONTENT_TYPE;
          const writeTask = cloned
            .text()
            .then((bodyText) => {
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
                byteSize: textEncoder.encode(bodyText).byteLength,
              });
            })
            .catch(() => {
              // Fail open: background cache write errors must never surface to caller.
            })
            .finally(() => {
              this.pendingWrites.delete(writeTask);
            });

          this.pendingWrites.add(writeTask);
        } catch {
          // Ignore clone failures and still return the live response.
        }
      }

      return response;
    };

    this.wrappedFetchRef = wrapped;
    this.target.fetch = wrapped;
  }

  uninstall(): void {
    if (!this.wrappedFetchRef || !this.originalFetchRef) {
      return;
    }

    // Only restore if another plugin hasn't wrapped on top of us, or restore cleanly.
    if (this.target.fetch === this.wrappedFetchRef) {
      this.target.fetch = this.originalFetchRef;
    }

    this.wrappedFetchRef = null;
    this.originalFetchRef = null;
  }

  /** Resolves once all fire-and-forget background cache writes have settled. */
  async waitForPendingWrites(): Promise<void> {
    await Promise.allSettled([...this.pendingWrites]);
  }
}
