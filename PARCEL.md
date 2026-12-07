# Parcel (private single-player build)

This branch turns OpenFront into Parcel, a single-player game that runs
entirely in the browser with no game server:

- The proprietary OpenFront assets (`/proprietary`) are removed. `parcel-assets/`
  holds Parcel replacements (logo, icons, generated sounds, DejaVu Sans Bold)
  under the same file names.
- Multiplayer, public lobbies, the store, accounts, ads and analytics are
  hidden or removed. A Content-Security-Policy and an offline guard in
  `index.html` stop the page from loading or requesting anything that is not
  its own file.
- Only the maps in `PARCEL_MAP_IDS` (`packages/engine-api/src/game/GameTypes.ts`) ship.

Build the static site into `parcel-dist/`:

```bash
PARCEL_STATIC=1 npx vite build && npx tsx scripts/parcel/build-static.mts
```

Licences: code AGPL-3.0 (`LICENSE`); `/resources` art and maps CC BY-SA 4.0 by
OpenFront and Contributors (`LICENSE-ASSETS`); `parcel-assets/LICENSE`.
