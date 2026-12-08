# Pear Desktop `browse-cache` Plugin

A drop-in plugin for [Pear Desktop](https://github.com/pear-devs/pear-desktop) that intercepts and locally caches static YouTube Music `youtubei/v1/browse` API responses (Albums, Artists, and optionally Playlists) using an L1 in-memory LRU `Map` backed by L2 `IndexedDB`.

## Features

- **Fast repeat navigation:** Serves cached album (`MPREb_`, 7d TTL), artist (`UC`, 24h TTL), and optional playlist (`VL`, 15m TTL) browse responses locally without a network round-trip.
- **Zero schema mutation:** Stores and replays raw response bodies verbatim with a fresh `Response` per hit (`x-pear-browse-cache: HIT`).
- **Strict exclusions:** Never caches Home, Explore, Library, Search, History, non-200 responses, or continuation/pagination requests.
- **Bounded LRU storage:** Caps L1 at 100 entries and L2 `IndexedDB` (`pear_browse_cache` / `browse_cache`) at 500 entries / 50 MiB, with automatic TTL pruning and fail-open fallback.
- **Live controls (`restartNeeded: false`):** Menu checkbox for **Cache Playlists (15m TTL)** (purges cached playlists when turned off) and **Clear Cache** action with in-app toast feedback.

## Project Structure

- `src/plugins/browse-cache/` — Drop-in Pear Desktop plugin (zero external runtime dependencies).
- `src/standalone.ts` — Standalone DevTools / `app.asar` entrypoint exposing `window.__pearBrowseCache`.
- `shims/` — Local TypeScript/runtime shims mirroring `pear-devs/pear-desktop` for standalone typechecking and tests (not copied into Pear Desktop).
- `tests/` — Vitest unit and integration test suite using `fake-indexeddb`.
- `scripts/build-standalone.mjs` — Builds `dist/browse-cache.iife.js` for zero-build testing.
- `scripts/patch-asar.mjs` — Injects (or restores) `dist/browse-cache.iife.js` in an installed Pear Desktop `app.asar`.
- `scripts/install-into-pear.mjs` — Copies the native plugin into a local `pear-desktop` checkout and merges `en.json` i18n keys.
- `docs/SPEC.md` — Full technical specification.

## Quick Testing (Zero Local Build Required)

### Option A: Copy & Paste into Pear Desktop DevTools (Easiest)

GitHub Actions automatically builds `browse-cache.iife.js` on every push to `main`:

1. Open [`browse-cache.iife.js` on the `dist` branch](https://github.com/nowitstime/pear-desktop-cache-plugin/blob/dist/browse-cache.iife.js) and click **Copy raw file** (or download it directly from the [`standalone-latest` release](https://github.com/nowitstime/pear-desktop-cache-plugin/releases/download/standalone-latest/browse-cache.iife.js)).
2. Open Pear Desktop and open DevTools (`Ctrl+Shift+I` on Windows/Linux, `Cmd+Option+I` on macOS).
3. Paste into the **Console** tab and press Enter.
4. Click into an album or artist, navigate away, and click back — you'll see `[browse-cache] HIT (~1 ms)` vs `MISS` logs in the console.
5. Control at runtime from the console:
   ```js
   window.__pearBrowseCache.status()               // { installed, cachePlaylists, memoryEntries, hits, misses }
   window.__pearBrowseCache.setCachePlaylists(true) // enable 15m playlist caching
   window.__pearBrowseCache.clear()                 // clear L1 + IndexedDB cache
   window.__pearBrowseCache.setDebug(false)         // mute HIT/MISS logs
   window.__pearBrowseCache.stop()                  // restore original window.fetch
   ```

*(Prefer building locally instead? Run `pnpm install && pnpm build:standalone` to generate `dist/browse-cache.iife.js`.)*

### Option B: Patch an Installed Pear Desktop `app.asar`

Persists across restarts without building Pear Desktop (note: Pear auto-updates will overwrite `app.asar`):

```bash
pnpm build:standalone
node scripts/patch-asar.mjs /path/to/PearDesktop/resources/app.asar

# To undo and restore the automatic .bak backup:
node scripts/patch-asar.mjs /path/to/PearDesktop/resources/app.asar --restore
```

## Native Build (Full Pear Desktop Plugin with Menu UI)

1. Clone [`pear-devs/pear-desktop`](https://github.com/pear-devs/pear-desktop) locally.
2. Run the install script (add `--dry-run` to preview changes):
   ```bash
   node scripts/install-into-pear.mjs /path/to/pear-desktop
   ```
3. Build or start Pear Desktop (`pnpm dev` or `pnpm dist`) and enable **Browse Cache** from the Plugins menu.

## Development & Testing

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build:standalone
```
