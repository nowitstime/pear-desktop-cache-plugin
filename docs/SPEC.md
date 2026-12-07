# Spec: Pear Desktop `browse-cache` Plugin

## 1. Objective
Reduce navigation latency in YouTube Music (Pear Desktop) by intercepting and locally caching static `youtubei/v1/browse` API responses. Clicking into recently visited albums, artists, or playlists should render from local cache (~1–5 ms) instead of waiting on a full network round-trip (300–800 ms).

## 2. Non-Goals
- **No audio caching:** Audio playback and streaming remain untouched.
- **No Google Auth / OAuth handling:** Relies entirely on Pear Desktop's existing isolated session.
- **No JSON schema mutation:** Do not parse or stitch cached album tracks with live recommendations. Serve the full cached response text verbatim to avoid breakage when Google updates its internal schema.
- **No dynamic feed caching:** Never cache Home, Explore, Search, Library, History, or infinite-scroll continuation requests.

---

## 3. Architecture & Integration
Pear Desktop plugins live in `src/plugins/<plugin-name>/index.ts` and are registered via `createPlugin()`.

- **Target Process:** `renderer` (runs in the YouTube Music webview Main World via `webFrame.executeJavaScriptInIsolatedWorld(0, ...)`).
- **Hook:** Wrap `window.fetch` inside `renderer.start(context)` and restore the original `window.fetch` inside `renderer.stop(context)`.
- **Storage:** Two-tier cache combining a bounded L1 in-memory `Map` (100 hot entries) with an L2 `IndexedDB` database (`pear_browse_cache`, single object store `browse_cache`).
- **Live Toggle:** `restartNeeded: false` — enabling, disabling, or toggling playlist caching applies immediately via `onConfigChange`.

---

## 4. Interception & Caching Rules

### 4.1 Request Matching
Intercept `window.fetch(input, init)` **only** when all of the following are true:
1. Resolved HTTP method is `POST`.
2. Resolved URL path includes `/youtubei/v1/browse`.
3. URL query string does **not** contain `ctoken` or `continuation`.
4. Request body is valid JSON object containing a non-empty `browseId` string (when `input` is a `Request`, read via `input.clone().text()` so the original body stream is never consumed).
5. Request body does **not** contain a non-empty `continuation` token.

### 4.2 Cache Eligibility (Allowlist)
Classify requests by `browseId` prefix (requiring characters beyond the prefix itself):

| Entity Type | `browseId` Prefix | Default TTL | Cacheable by Default? |
| :--- | :--- | :--- | :--- |
| **Albums** | `MPREb_` | 7 days | Yes |
| **Artists** | `UC` | 24 hours | Yes |
| **Playlists** | `VL` | 15 minutes | Optional (`config.cachePlaylists`, off by default) |
| **Dynamic Feeds** | `FEmusic_home`, `FEmusic_explore`, `FEmusic_library_*`, etc. | N/A | **Never** |

### 4.3 Cache Key
Construct the key as:
```text
${browseId}::${params ?? "default"}
```
Empty strings or non-string `params` normalize to `"default"`.

---

## 5. Freshness, Eviction & Storage Limits

- **Strategy:** Cache-first until `expiresAt` (`createdAt + ttlMs`). Expired entries are deleted asynchronously and treated as a cache miss.
- **L1 Memory Cap:** Max `100` entries using `Map` insertion order as LRU.
- **L2 IndexedDB Caps:** Max `500` entries and `50 MiB` total UTF-8 byte size. Individual responses larger than `5 MiB` are skipped.
- **Eviction Order:** On write maintenance, expired entries are pruned first via the `by_expiresAt` index, followed by least-recently-used entries via the `by_lastAccessedAt` index until within both entry and byte caps.
- **Quota Recovery:** On `QuotaExceededError`, the oldest 50% of L2 entries are evicted and the write is retried once.
- **Response Reconstruction:** Cache hits return a fresh `new Response(entry.body, { status: 200, statusText: 'OK', headers: { 'content-type': entry.contentType, 'x-pear-browse-cache': 'HIT' } })` on every call. Only `200 OK` JSON responses are cached, using `response.clone().text()` asynchronously so cache misses incur no added latency.

---

## 6. Menu & Configuration

- **Config:**
  - `enabled: boolean` (default `false`)
  - `cachePlaylists: boolean` (default `false`)
- **Plugin Menu:**
  - **Cache Playlists (15m TTL)** (`checkbox`): toggles `cachePlaylists`. When toggled from `true` to `false`, cached `playlist` entries are proactively purged from L1 and L2.
  - **Clear Cache** (`normal`): sends IPC event `browse-cache:clear` to the renderer, which empties L1 and L2 and displays a YouTube Music toast (`Browse cache cleared`).

---

## 7. Error Handling (Fail-Open)
All request parsing, `IndexedDB` open/read/write/eviction, and background cache operations are strictly fail-open. Any error falls back to the original `window.fetch` without throwing or interfering with YouTube Music playback or navigation. Aborted `AbortSignal` requests always pass straight through to the native `fetch`.

---

## 8. Verification
- Unit & integration tests (`vitest` + `fake-indexeddb`) covering request matching, prefix allowlist, L1/L2 persistence, TTL expiration, LRU eviction by entry count and byte size, fail-open behavior, `AbortSignal`, menu controls, IPC clearing, and `window.fetch` restoration.
- Strict TypeScript check (`tsc --noEmit`) against Pear Desktop's plugin types.
