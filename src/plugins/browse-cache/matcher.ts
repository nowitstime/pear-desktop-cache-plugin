import { ALLOWLIST_PREFIX_RULES, BROWSE_PATH_SEGMENT } from './constants';
import type {
  BrowseCacheConfig,
  CacheEntityType,
  ParsedBrowseRequest,
} from './types';

export interface ClassificationResult {
  entityType: CacheEntityType;
  ttlMs: number;
}

export function classifyBrowseId(
  browseId: string,
  cachePlaylists: boolean,
): ClassificationResult | null {
  for (const rule of ALLOWLIST_PREFIX_RULES) {
    if (
      browseId.startsWith(rule.prefix) &&
      browseId.length > rule.prefix.length
    ) {
      if (rule.requiresPlaylistToggle && !cachePlaylists) {
        return null;
      }
      return {
        entityType: rule.entityType,
        ttlMs: rule.ttlMs,
      };
    }
  }
  return null;
}

export function buildCacheKey(browseId: string, params: unknown): string {
  const normalizedParams =
    typeof params === 'string' && params.length > 0 ? params : 'default';
  return `${browseId}::${normalizedParams}`;
}

export function resolveRequestMethod(
  input: RequestInfo | URL,
  init?: RequestInit,
): string {
  if (init?.method) {
    return init.method.toUpperCase();
  }
  if (typeof Request !== 'undefined' && input instanceof Request) {
    return input.method.toUpperCase();
  }
  return 'GET';
}

export function resolveRequestUrl(
  input: RequestInfo | URL,
  baseOrigin = 'https://music.youtube.com',
): URL | null {
  try {
    let rawUrl: string;
    if (typeof input === 'string') {
      rawUrl = input;
    } else if (input instanceof URL) {
      rawUrl = input.href;
    } else if (typeof Request !== 'undefined' && input instanceof Request) {
      rawUrl = input.url;
    } else {
      return null;
    }
    return new URL(rawUrl, baseOrigin);
  } catch {
    return null;
  }
}

export function hasContinuationQueryParam(url: URL): boolean {
  return (
    url.searchParams.has('ctoken') || url.searchParams.has('continuation')
  );
}

/**
 * Synchronous pre-check before touching or cloning request bodies.
 */
export function isCandidateBrowseRequest(
  input: RequestInfo | URL,
  init?: RequestInit,
  baseOrigin?: string,
): boolean {
  if (resolveRequestMethod(input, init) !== 'POST') {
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

export async function extractRequestBodyText(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<string | null> {
  try {
    const body = init?.body;
    if (body !== undefined && body !== null) {
      if (typeof body === 'string') {
        return body;
      }
      if (body instanceof ArrayBuffer) {
        return new TextDecoder().decode(body);
      }
      if (ArrayBuffer.isView(body)) {
        return new TextDecoder().decode(
          new Uint8Array(body.buffer, body.byteOffset, body.byteLength),
        );
      }
      // FormData, Blob, URLSearchParams, ReadableStream are not JSON browse payloads.
      return null;
    }

    if (typeof Request !== 'undefined' && input instanceof Request) {
      if (input.body === null) {
        return null;
      }
      // Clone before reading so the original Request stream stays untouched for network fallback.
      return await input.clone().text();
    }

    return null;
  } catch {
    return null;
  }
}

export function parseBrowseBody(
  bodyText: string,
  cachePlaylists: boolean,
): ParsedBrowseRequest | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return null;
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }

  const record = parsed as Record<string, unknown>;

  // Pagination / continuation requests must never be cached.
  if (record.continuation !== undefined && record.continuation !== null && record.continuation !== '') {
    return null;
  }

  if (typeof record.browseId !== 'string' || record.browseId.length === 0) {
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
    ttlMs: classification.ttlMs,
  };
}

export async function matchBrowseRequest(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  config: Pick<BrowseCacheConfig, 'cachePlaylists'>,
  baseOrigin?: string,
): Promise<ParsedBrowseRequest | null> {
  if (!isCandidateBrowseRequest(input, init, baseOrigin)) {
    return null;
  }

  const bodyText = await extractRequestBodyText(input, init);
  if (!bodyText) {
    return null;
  }

  return parseBrowseBody(bodyText, config.cachePlaylists);
}
