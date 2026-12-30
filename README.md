# Volvelle Fetch URL

Volvelle Fetch URL is an [Obsidian](https://obsidian.md) plugin. It queues a URL for later reading. The [volvelle-gateway](https://github.com/bergie/volvelle-gateway) then retrieves the page and stores it as Markdown.

The plugin does not open network connections. It writes plain-text files only.

## How it works

One command writes three files:

1. `spool/out/fetch/<seq>.msg`: one fetch job in the [Volvelle spool message format](https://github.com/bergie/volvelle/blob/main/docs/utility.md). The gateway drains the route, retrieves the page, and stores it as Markdown.
2. `var/cache/url.tsv`: one `PENDING` row. The row key is the canonical URL hash of [reader.md §4](https://github.com/bergie/volvelle/blob/main/docs/reader.md). The table stays sorted, so Volvelle ROMs find rows with a binary search.
3. A notice: `Queued via spool`, with an Undo button while the notice shows. Undo deletes the job and restores the table row. `read.rom` cancels a queue the same way with `Esc`.

The plugin normalizes the URL before it computes the hash:

- lowercase scheme and host
- no fragment
- no tracking parameters (`utm_*`, `fbclid`, `gclid`, `mc_cid`, `mc_eid`)
- no trailing slash

A `bon://` link queues its `https://` twin.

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

## Commands

| Command | Action |
| --- | --- |
| Queue URL for later reading | Opens a prompt. The prompt starts with the first URL in the selection or the current line. |

Right-click in the editor shows `Queue URL via spool` when the selection or the cursor line holds a URL. In reading view, right-click has no queue action. Use the command palette there.

## Settings

| Setting | Meaning |
| --- | --- |
| Queue on link click | A left click on an external link queues the URL instead of opening the browser. A click with a modifier key still opens the browser. Default: off |

## Related plugins

- [obsidian-volvelle-annotations](https://github.com/bergie/obsidian-volvelle-annotations): Annotations in Volvelle recfile sidecars. The plugin never edits the note text.
- [obsidian-volvelle-progress](https://github.com/bergie/obsidian-volvelle-progress): Progress sidecars from the scroll position.
