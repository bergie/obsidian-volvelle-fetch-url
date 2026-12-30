# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.0] - 2026-12-30

### Added

- Editor context menu item `Queue URL via spool` when the selection or the cursor line holds a URL.
- Optional Queue on link click setting: a left click on an external link then queues the URL instead of opening the browser. A click with a modifier key keeps the browser.
- Volvelle Fetch URL plugin: queue an arbitrary URL from the editor as one `reader/fetch` spool job (reader.md §9.1) plus one PENDING `var/cache/url.tsv` row (§4), with the reversible notice of §5.8 (Undo while the toast is visible removes the job and restores the row).
- Honest degradation: `[ QUEUED: NO SPOOLER ]` when `spool/ctl` is absent, `Already queued for fetch` on a pending row, `Already saved` on cached rows, re-enqueue over tombstones, and a polite refusal when the route holds 32 pending files.
- Vendored pure modules with provenance headers: URL normalization and FNV-1a 64 (`lib/urlnorm.js`) and the spool message writer (`lib/spoolmsg.js`) from volvelle-gateway, plus the spec-derived `url.tsv` codec (`lib/urltsv.js`).
- `spec/NormalizeUrl.rec`: the gateway URL vector set, vendored so the tests catch drift across repositories.
- Smoketests that run with no network: vector-driven normalization tests, spool message format tests, `url.tsv` sorted-table tests, and a plugin bundle test against a mock vault.
