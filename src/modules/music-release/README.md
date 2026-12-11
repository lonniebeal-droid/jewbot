# Music Release Engine

Local checklist for Lonnie’s JU Music weekly album pipeline. `index.ts` exports a `JewbotModule` plus `musicListReleases`, `musicNextFree`, and `musicMark`. `manifest.ts` registers it.

The queue is `<project>/.jewbot/music-release.json`. That directory is gitignored. Copy `docs/examples/music-release.example.json` there to start a week. Schema and the human gates are in `docs/migrations/music-release.md`.

`health()` pings local Ollama `/api/tags`. Free steps stay on this machine: a track list and artist, then release notes. Empty notes can be drafted with local Ollama (`draft.ts` calls `assertLocalSpendOnly` and `chatOnce`). `music_generate_metadata` reads Suno export filenames from the open project, drafts DistroKid track titles and release notes on that same local Ollama path, and writes them to `.jewbot/music-release.json`. DistroKid login, Spotify login, and any payment stay `blocked` human gates. This module does not upload a release and does not spend.

Every `music_generate_metadata` run writes `.jewbot/receipts/<id>.md` with the timestamp, module, receipt id, status, and `spend: $0`.

Env: `OLLAMA_HOST`, `JEWBOT_MODEL`. A non-local host is refused for drafts even when `JEWBOT_ALLOW_PAID=1`.
