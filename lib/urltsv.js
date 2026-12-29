/**
 * `var/cache/url.tsv` row codec (reader.md §4).
 *
 * One row per canonical URL:
 *
 *     <16-hex-hash>⇥<prio>⇥<target_or_status>⏎
 *
 * sorted lexicographically by hash, so `read.rom` binary-searches the
 * table with O(log N) Varvara File/seek reads and zero heap allocation.
 * Priority 8 is an outbound spool pending row (`PENDING:<url_hash>`),
 * priority 9 a tombstone (`TOMBSTONE:<reason>`). The table has one writer
 * per row lifecycle (gateway ingest, GC compaction, queue paths); writers
 * keep the sort stable and never leave partial rows behind.
 *
 * Malformed rows are dropped with a count instead of throwing (GC has the
 * same compaction semantics, reader.md §2), so a hand-edited table never
 * wedges the plugin.
 */

/**
 * @typedef {Object} UrlRow
 * @property {string} hash - 16 lowercase hex characters.
 * @property {number} prio - 1-9 per reader.md §4.
 * @property {string} target - VFS path, `PENDING:<url_hash>`, or
 *   `TOMBSTONE:<reason>`.
 */

/**
 * @typedef {Object} UrlTable
 * @property {UrlRow[]} rows
 * @property {number} malformed - Dropped row count.
 */

/**
 * Parse a url.tsv table. Never throws.
 *
 * @param {string} text
 * @returns {UrlTable}
 */
export function parseUrlTsv(text) {
	/** @type {UrlRow[]} */
	const rows = [];
	let malformed = 0;
	for (const line of text.split("\n")) {
		const trimmed = line.replace(/\r$/, "");
		if (trimmed === "") continue;
		const cells = trimmed.split("\t");
		if (
			cells.length !== 3 ||
			!/^[0-9a-f]{16}$/.test(cells[0]) ||
			!/^[1-9]$/.test(cells[1]) ||
			cells[2] === ""
		) {
			malformed += 1;
			continue;
		}
		rows.push({ hash: cells[0], prio: Number(cells[1]), target: cells[2] });
	}
	return { rows, malformed };
}

/**
 * Render rows back to the sorted table format: lexicographic by hash,
 * deduplicated with last-wins, one trailing newline. An empty table
 * renders as an empty string.
 *
 * @param {UrlRow[]} rows
 * @returns {string}
 */
export function renderUrlTsv(rows) {
	/** @type {Map<string, UrlRow>} */
	const byHash = new Map();
	for (const row of rows) {
		byHash.set(row.hash, row);
	}
	const sorted = [...byHash.values()].sort((a, b) =>
		a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0,
	);
	if (sorted.length === 0) return "";
	return `${sorted.map((r) => `${r.hash}\t${r.prio}\t${r.target}`).join("\n")}\n`;
}

/**
 * @param {UrlRow[]} rows
 * @param {string} hash
 * @returns {UrlRow | null}
 */
export function lookupRow(rows, hash) {
	return rows.find((row) => row.hash === hash) ?? null;
}

/**
 * Insert or replace the row for a hash. Pure: returns a new array.
 *
 * @param {UrlRow[]} rows
 * @param {string} hash
 * @param {number} prio
 * @param {string} target
 * @returns {UrlRow[]}
 */
export function upsertRow(rows, hash, prio, target) {
	const kept = rows.filter((row) => row.hash !== hash);
	return [...kept, { hash, prio, target }];
}

/**
 * Remove the row for a hash, if present. Pure: returns a new array.
 *
 * @param {UrlRow[]} rows
 * @param {string} hash
 * @returns {UrlRow[]}
 */
export function removeRow(rows, hash) {
	return rows.filter((row) => row.hash !== hash);
}
