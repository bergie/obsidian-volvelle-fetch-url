/**
 * Plaintext spool message writer (docs/utility.md §7.6).
 * Vendored from volvelle-gateway lib/msgfile.js (serializeMsgFile, flat
 * subset) at commit 92b1f3d. Limits per §7.6: 2048 bytes max per message
 * and 32 pending files max per route directory. Job filenames are
 * eight-digit sequence numbers (`00000042.msg`) with the counter
 * persisted in the route's `.seq` dotfile.
 */

export const MSG_MAX_BYTES = 2048;

export const MSG_MAX_PENDING = 32;

export const END_MARKER = "--end--";

/**
 * Serialize headers and body to the plaintext format.
 *
 * Headers and body values must be strings, numbers, or booleans; body
 * values may also be string arrays (tab-delimited single row) or arrays of
 * string arrays (multiple rows). Anything else is unrepresentable in the
 * flat subset.
 *
 * @param {Record<string, unknown>} record decoded MsgPack map
 * @param {{ headerKeys?: string[], retain?: boolean }} options
 *   headerKeys: keys routed into the header section (default: id, schema,
 *   account, in-reply-to, ref); retain: emit `retain: 1`
 * @returns {{ ok: true, value: string } | { ok: false, reason: string }}
 */
export function serializeMsgFile(record, options = {}) {
	const headerKeys = new Set(
		options.headerKeys ?? ["id", "schema", "account", "in-reply-to", "ref"],
	);
	if (options.retain) headerKeys.add("retain");
	/** @type {string[]} */
	const headerLines = [];
	/** @type {string[]} */
	const bodyLines = [];
	for (const [key, rawBase] of Object.entries(record)) {
		let raw = rawBase;
		const isHeader = headerKeys.has(key);
		if (isHeader && key === "retain" && options.retain) {
			headerLines.push("retain: 1");
			continue;
		}
		if (raw === null || raw === undefined) continue;
		if (isHeader) {
			if (
				typeof raw !== "string" &&
				typeof raw !== "number" &&
				typeof raw !== "boolean"
			) {
				return { ok: false, reason: `header ${key} must be a scalar` };
			}
			if (typeof raw === "boolean") raw = raw ? 1 : 0;
			const line = `${key}: ${raw}`;
			if (line.includes("\n") || line.includes("\t")) {
				return { ok: false, reason: `header ${key} contains newline or tab` };
			}
			headerLines.push(line);
			continue;
		}
		// body field
		if (Array.isArray(raw)) {
			if (raw.length === 0) {
				bodyLines.push(`${key}:`);
				continue;
			}
			const rows = /** @type {unknown[]} */ (raw).every((row) =>
				Array.isArray(row),
			)
				? /** @type {unknown[][]} */ (raw)
				: [/** @type {unknown[]} */ (raw)];
			for (const row of rows) {
				if (
					!row.every(
						(cell) => typeof cell === "string" || typeof cell === "number",
					)
				) {
					return { ok: false, reason: `body ${key} rows must be scalars` };
				}
				const line = `${key}:\t${row.join("\t")}`;
				if (line.length > MSG_MAX_BYTES) {
					return { ok: false, reason: `body ${key} exceeds the message limit` };
				}
				bodyLines.push(line);
			}
			continue;
		}
		if (typeof raw === "object") {
			return {
				ok: false,
				reason: `body ${key} is not representable in the flat spool subset`,
			};
		}
		let text = typeof raw === "boolean" ? (raw ? "1" : "0") : String(raw);
		if (text.includes("\n")) {
			// fold: single-space continuation lines
			text = text.split("\n").join("\n ");
		}
		if (text.includes("\t")) {
			return {
				ok: false,
				reason: `body ${key} contains a tab; use row arrays for tabular data`,
			};
		}
		bodyLines.push(`${key}: ${text}`);
	}
	const headerText = headerLines.join("\n");
	const bodyText = bodyLines.join("\n");
	const text = `${headerText}\n\n${bodyText}${bodyText ? "\n" : ""}${END_MARKER}\n`;
	const byteLength = new TextEncoder().encode(text).length;
	if (byteLength > MSG_MAX_BYTES) {
		return {
			ok: false,
			reason: `serialized message is ${byteLength} bytes, limit ${MSG_MAX_BYTES}`,
		};
	}
	return { ok: true, value: text };
}

/**
 * Eight-digit spool sequence filename (utility.md §7.6).
 *
 * @param {number} seq
 * @returns {string}
 */
export function seqFileName(seq) {
	return `${String(seq).padStart(8, "0")}.msg`;
}
