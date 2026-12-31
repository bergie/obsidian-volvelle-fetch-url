# Volvelle Fetch URL

Volvelle Fetch URL is an [Obsidian](https://obsidian.md) plugin. It queues a URL for later reading. It opens the local copy when the cache holds one. The [volvelle-gateway](https://github.com/bergie/volvelle-gateway) retrieves the page and stores it as Markdown. The local copy is the Markdown file that the gateway delivered to the working root.

The plugin does not open network connections. It writes plain-text files only.

## How it works

One queue action writes three files:

1. `spool/out/fetch/<seq>.msg`: one fetch job in the [Volvelle spool message format](https://github.com/bergie/volvelle/blob/main/docs/utility.md). The gateway drains the route, retrieves the page, and stores it as Markdown.
2. `var/cache/url.tsv`: one `PENDING` row. The row key is the canonical URL hash of [reader.md §4](https://github.com/bergie/volvelle/blob/main/docs/reader.md). The table stays sorted, so Volvelle ROMs find rows with a binary search.
3. A notice: `Queued via spool`, with an Undo button while the notice shows. Undo deletes the job and restores the table row. `read.rom` cancels a queue the same way with `Esc`.

The plugin normalizes the URL before it computes the hash:

- lowercase scheme and host
- no fragment
- no tracking parameters (`utm_*`, `fbclid`, `gclid`, `mc_cid`, `mc_eid`)
- no trailing slash

A `bon://` link queues its `https://` twin.

## Open the local copy

The plugin reads `var/cache/url.tsv` before each action. The table state of the URL picks one action:

| Table state | Action |
| --- | --- |
| The cache holds the URL (priority 1 to 4) | `Open local copy` opens the target file in Obsidian |
| A `PENDING` row exists (priority 8) | `Fetch pending` shows the queue state. The item is disabled |
| No row, or a tombstone row (priority 9) | `Request fetch` queues the fetch |

The action appears in three places:

- The external-URL context menu: a long press on mobile, or a right-click on a link in reading view on desktop.
- The editor context menu: the selection or the cursor line supplies the URL.
- The command `Open local copy of URL`: it opens a prompt.

The plugin keeps the table state in memory. It refreshes the state when the table file changes in the vault, when the active leaf changes, and after each queue or undo action. The action at click time re-reads the table. A stale menu state gives an honest notice, never a wrong write.

| State at click time | Notice |
| --- | --- |
| The target file is missing | `Saved file missing: <target>` |
| The URL has no row, or a tombstone row | `Not fetched yet: <url>` |
| The URL is pending | `Fetch pending` |
| Gateway mode: the target is outside the vault | `Saved outside the vault: <target>` |

## States and notices

| State | Notice |
| --- | --- |
| The gateway drains the route | `Queued via spool` |
| No `spool/ctl` in the working root | `[ QUEUED: NO SPOOLER ]` |
| A `PENDING` row exists for the URL | `Already queued for fetch` |
| The cache holds the URL (priority 1 to 4) | `Already saved: <target>` |
| A tombstone row exists (priority 9) | The plugin queues the URL again |
| The route holds 32 pending jobs | `Spool route full (32 pending)` |
| The input is not a URL | `Invalid URL: <input>` |

## Working root

One setting names the working root:

| Mode | Where | Working root |
| --- | --- | --- |
| Vault mode (default) | Desktop and mobile | Inside the vault. Default: the vault root |
| Gateway mode | Desktop with Node.js | An absolute path to the [volvelle-gateway](https://github.com/bergie/volvelle-gateway) working root. The gateway drains that directory directly. |

The file contracts are byte-identical in both modes. Without a gateway, jobs wait in the spool until custody resolves, or until vault sync carries them to a gateway.

Gateway mode has no vault path. Obsidian opens vault files only, so the open action reports the target path in a notice. In gateway mode, the menu state updates on queue actions and on leaf changes.

## Commands

| Command | Action |
| --- | --- |
| Queue URL for later reading | Opens a prompt. The prompt starts with the first URL in the selection or the current line. |
| Open local copy of URL | Opens a prompt with the same prefill. The submit opens the target file when the cache holds the URL. Other states give a notice. |

## Settings

| Setting | Meaning |
| --- | --- |
| Open or queue on link click | A left click on an external link opens the local copy when the cache holds one, and queues the URL otherwise. A click with a modifier key still opens the browser. Default: off |

## Related plugins

- [obsidian-volvelle-annotations](https://github.com/bergie/obsidian-volvelle-annotations): Annotations in Volvelle recfile sidecars. The plugin never edits the note text.
- [obsidian-volvelle-progress](https://github.com/bergie/obsidian-volvelle-progress): Progress sidecars from the scroll position.
