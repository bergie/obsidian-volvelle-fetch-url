# AGENTS.md — obsidian-volvelle-fetch-url

Guidelines for coding agents working in this repository.

## Git

- Commits are allowed in this repo. Keep them **atomic**: one logical change per commit.
- Use **clear one-liner messages** (imperative mood, no body required).
- Keep the build green: every commit passes `make check` and `make test`.

## Project

- This repository holds the **Volvelle Fetch URL** Obsidian plugin (`volvelle-fetch-url`). It queues an arbitrary URL from the editor into the Volvelle deferred-fetch pipeline: `reader.md` §4 normalization, one `spool/out/fetch/<seq>.msg` job (§9.1), one PENDING `url.tsv` row (§4), and a reversible notice (§5.8).
- Normative sources, in the `volvelle` repository:
  - `docs/reader.md` §4 (URL normalization and `url.tsv`), §5.8 (reversible queueing, `[ QUEUED: NO SPOOLER ]`), §9.1 (spool job schema).
  - `docs/utility.md` §7.6 (working root, spool message format, 2048-byte and 32-pending limits, `.seq` counter).
  - `docs/platform_obsidian.md` (storage topology, degradation ladder, plugin inventory).
- Source is vanilla ES2022 JavaScript with inline JSDoc type annotations; type-checked with `tsc --checkJs`, bundled with esbuild. No TypeScript transpile step.
- The esbuild bundle MUST mark `obsidian`, `electron`, and `node:*` external: `node:*` must resolve against Electron's Node at runtime while staying absent on mobile (vault mode).
- Layout: `manifest.json` sits at the repository root (the community directory reads it from HEAD of the default branch). `plugins/fetch-url/` holds the plugin source and built `main.js`. `lib/` at the repo root holds the pure modules the plugin uses.
- Vendoring rule (`docs/platform_obsidian.md` plugin inventory): each repository vendors the shared code it needs; a provenance header names the source commit; shared test vectors guard drift across repositories. `lib/urlnorm.js` and `lib/spoolmsg.js` are vendored from volvelle-gateway (commit pinned in the header); `spec/NormalizeUrl.rec` is the vendored vector set.
- Build/test/lint entry points are `make` targets (`make plugins/fetch-url/main.js`, `make check`, `make test`, `make lint`) — see `Makefile`.
- Tests run with no network.
