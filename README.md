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
- `shims/` — Local TypeScript/runtime shims mirroring `pear-devs/pear-desktop` for standalone typechecking and tests (not copied into Pear Desktop).
- `tests/` — Vitest unit and integration test suite using `fake-indexeddb`.
- `scripts/install-into-pear.mjs` — Copies the plugin into a local `pear-desktop` checkout and merges `en.json` i18n keys.
- `docs/SPEC.md` — Full technical specification.

## Installing into Pear Desktop

1. Clone [`pear-devs/pear-desktop`](https://github.com/pear-devs/pear-desktop) locally.
2. Run the install script (add `--dry-run` to preview changes):
   ```bash
   node scripts/install-into-pear.mjs /path/to/pear-desktop
   ```
3. Build or start Pear Desktop (`pnpm dev` or `pnpm build`) and enable **Browse Cache** from the Plugins menu.

## Development & Testing

```bash
pnpm install
pnpm typecheck
pnpm test
```
