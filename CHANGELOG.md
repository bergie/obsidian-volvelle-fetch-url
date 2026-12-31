# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.3.0] - 2027-01-01

### Added

- One Volvelle action per link, chosen from the `var/cache/url.tsv` state: `Open local copy` for a saved URL (prio 1–4, opens the target file natively), a disabled `Fetch pending` marker for a queued row, and `Request fetch` for a miss or tombstone (§5.8 re-enqueue). The action appears in the external-URL context menu (`url-menu`, Obsidian ≥1.5.1 — mobile long-press and desktop right-click on a rendered link), in the editor context menu, and as the `Open local copy of URL` command with a prompt.
- Honest open states: a pending row notices `Fetch pending`, a tombstone or miss notices `Not fetched yet: <url>`, a stale row notices `Saved file missing: <target>` instead of letting `openLinkText` create an empty file, and a gateway-mode target (outside the vault) notices its path.
- Resolve-then-open-or-queue link clicks (with the existing Open or queue on link click setting): a click opens the fetched copy when saved, reports a pending fetch, and queues the URL otherwise (§5.8 tombstone re-enqueue unchanged).
- Synchronous row cache for menu building: refreshed on load, on `active-leaf-change`, after queue/undo writes, and on vault `modify`/`rename`/`delete` events for the table path (vault mode, where gateway syncs land). Menu builders are synchronous; every click-time action still re-reads the table, so a stale cache degrades to the honest notices, never a wrong write.

### Fixed

- Backend selection now treats only absolute working roots (including `~` and Windows drive forms) as gateway mode, matching the setting's description; a vault-relative root stays vault mode on desktop.

### Changed

- Backends expose `mode` and `vaultPath()`: vault targets resolve to openable vault paths, gateway targets report `null` so callers degrade honestly.

## [0.2.0] - 2026-12-30

### Added

- Editor context menu item `Queue URL via spool` when the selection or the cursor line holds a URL.
- Optional Queue on link click setting: a left click on an external link then queues the URL instead of opening the browser. A click with a modifier key keeps the browser.
- Volvelle Fetch URL plugin: queue an arbitrary URL from the editor as one `reader/fetch` spool job (reader.md §9.1) plus one PENDING `var/cache/url.tsv` row (§4), with the reversible notice of §5.8 (Undo while the toast is visible removes the job and restores the row).
- Honest degradation: `[ QUEUED: NO SPOOLER ]` when `spool/ctl` is absent, `Already queued for fetch` on a pending row, `Already saved` on cached rows, re-enqueue over tombstones, and a polite refusal when the route holds 32 pending files.
- Vendored pure modules with provenance headers: URL normalization and FNV-1a 64 (`lib/urlnorm.js`) and the spool message writer (`lib/spoolmsg.js`) from volvelle-gateway, plus the spec-derived `url.tsv` codec (`lib/urltsv.js`).
- `spec/NormalizeUrl.rec`: the gateway URL vector set, vendored so the tests catch drift across repositories.
- Smoketests that run with no network: vector-driven normalization tests, spool message format tests, `url.tsv` sorted-table tests, and a plugin bundle test against a mock vault.
