# Contributing to UltraQueue

Thanks for helping build UQ. This guide covers setup, conventions and how to
get a change merged.

## Dev setup

```bash
git clone https://github.com/iambenjaminwild/uq.git
cd usdx-companion
npm install
cp config.example.json config.json   # point songsDir/playlistsDir at a library
npm run dev                          # vite dev server + backend watch
```

Or run the whole thing in Docker (builds the frontend inside the image):

```bash
docker compose up -d --build
```

You don't need a real USDX library to work on the UI — point `songsDir` at
any folder of `.txt`/`.ult` song folders, or create fixture songs.

## Layout

| Path | What lives there |
|---|---|
| `server/` | Express + Socket.IO backend, TypeScript run via `tsx` |
| `web/` | React + Vite PWA frontend |
| `tools/usdx-patch/` | Pascal patch + units for UltraStar Deluxe |
| `tools/usdx-theme/` | "UQ Flat" USDX theme |
| `docs/` | MkDocs Material knowledge base (this site) |

## Conventions

- **TypeScript strict** on both sides; keep types honest rather than reaching
  for `any`.
- Match the surrounding style — the codebase favours compact components and
  small helpers over abstraction layers.
- Settings that guests/hosts toggle live in the in-app settings store
  (`PUT /api/settings`), persisted next to the songs folder — not in
  `config.json`, which is for deployment-level paths and credentials.
- Anything PIN-gated or destructive must check the host PIN
  (`x-host-pin` header / `POST /api/host/verify`).
- The songs and playlists folders must stay writable-compatible with USDX —
  don't change the `.upl`/`.ult` formats without a migration path.

## Docs

User-facing behaviour changes should update the knowledge base in `docs/`
(navigation lives in `mkdocs.yml`). Verify with:

```bash
python3 -m mkdocs build --strict
```

## Pull requests

1. Branch from `main`, keep commits focused.
2. Say what changed and why; link the feature or bug it addresses.
3. For USDX-facing changes, note whether stock USDX, the patched build, or
   both are affected (see [Standard vs patched](docs/usdx-bridge/overview.md)).
4. Screenshots/short clips for UI changes are very welcome.

## Releases

Every release must ship with real release notes — never a bare tag.

- The release workflow builds notes from the **annotated tag's** message
  body, so always tag annotated with notes:

  ```bash
  node scripts/bump-version.mjs <x.y.z>   # on a bump PR, merged first
  git tag -a v<x.y.z> -m "UQ v<x.y.z> — <short title>" -m "- change
- change"
  git push origin v<x.y.z>
  ```

- A lightweight tag produces an empty release body (only the compare
  link). If that happens, fix it with
  `gh release edit <tag> --title "UQ <ver> — <title>" --notes "…"`.

## Code of conduct

Participation is governed by the [Code of Conduct](CODE_OF_CONDUCT.md) —
be kind, assume good faith, and keep karaoke drama off GitHub.
