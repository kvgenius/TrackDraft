# TrackDraft

![TrackDraft logo](assets/logo.png)

TrackDraft is an Electron desktop app: a lyric-writing notepad where songs
are made of individually editable, versionable parts (verse, chorus,
bridge, etc.), with an optional AI assist (Claude API or local Ollama) for
rhyme-scheme suggestions and rewrites. Data is stored locally in a
SQLite file (Node's built-in `node:sqlite`, WAL mode). Databases written by
older versions (which used `sql.js`) are backed up and carried over
automatically on the first launch after updating.

## Song history

Beyond each part's own versions, every song keeps a whole-song history: the
app snapshots the title, arrangement and every section's text as you write
(typing is coalesced to about one small snapshot a minute; structural changes
like adding, removing or rearranging parts are captured immediately), and
`Ctrl+S` / **Checkpoint** pins a milestone. The **History** tab shows what
changed at each point, lets you copy from or restore any snapshot (the current
state is saved first, so a restore is never destructive), and can export a
readable "writing record" of how the song came to be.

Storage stays cheap: a snapshot is a small manifest and each section's text is
stored once per distinct content, so an unchanged section costs about 60 bytes
per snapshot. Entries are hash-chained, so editing or deleting an earlier one
afterwards is detectable (it is tamper-evident on the writer's own machine, not
a notarised proof).

## Development

```bash
npm install
npm run dev        # renderer (Vite) + electron main, concurrently
npm run build       # build:renderer + build:electron
npm run typecheck   # tsc over renderer and main
npm test            # node:test over src/**/*.test.ts (compiled to dist-test/); needs Node >= 22.13
npm run package      # electron-builder, produces installers in release/
```

## Standards

This repo follows [kvgenius/KVG_Standards](https://github.com/kvgenius/KVG_Standards)
for theming, release/CI, self-update, licensing, database location, release
notes, `VERSION_BUMP.md`, logo/branding, and `TODO.md` conventions. See that
repo's `README.md` and `REPO_SCOPE.md` for the current standards and this
repo's scope against them.

## License

AGPL-3.0 — see [LICENSE](LICENSE).
