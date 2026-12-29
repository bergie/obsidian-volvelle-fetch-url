// url.tsv codec (reader.md §4): sorted lexicographically by hash, one
// row per hash, PENDING and TOMBSTONE lifecycle states.

import assert from "node:assert/strict";
import {
	lookupRow,
	parseUrlTsv,
	removeRow,
	renderUrlTsv,
	upsertRow,
} from "../lib/urltsv.js";

let n = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
	n += 1;
	try {
		fn();
		console.log(`ok ${n} - ${name}`);
	} catch (err) {
		console.log(`not ok ${n} - ${name}`);
		console.log(String(err?.stack || err));
		process.exitCode = 1;
	}
}

const TABLE = [
	"0c8b41cfdcb3c914\t4\tsys/book/the-odyssey/index.md",
	"50ac440d5cf9e5dc\t1\tnotes/clippings/example.md",
	"950238c768c0d043\t9\tTOMBSTONE:404+no-wayback",
].join("\n");

test("parse keeps rows and tolerates a trailing newline", () => {
	const table = parseUrlTsv(`${TABLE}\n`);
	assert.equal(table.rows.length, 3);
	assert.equal(table.malformed, 0);
	assert.deepEqual(lookupRow(table.rows, "50ac440d5cf9e5dc"), {
		hash: "50ac440d5cf9e5dc",
		prio: 1,
		target: "notes/clippings/example.md",
	});
});

test("render sorts lexicographically by hash", () => {
	const rendered = renderUrlTsv(parseUrlTsv(TABLE).rows);
	assert.equal(rendered, `${TABLE}\n`);
	const unsorted = renderUrlTsv([
		{ hash: "950238c768c0d043", prio: 9, target: "TOMBSTONE:x" },
		{ hash: "0c8b41cfdcb3c914", prio: 4, target: "sys/book/a.md" },
	]);
	assert.ok(unsorted.startsWith("0c8b41cfdcb3c914"));
});

test("upsert inserts the PENDING row in sorted position", () => {
	const table = parseUrlTsv(TABLE);
	const updated = upsertRow(
		table.rows,
		"1728e5aeddeab4ed",
		8,
		"PENDING:1728e5aeddeab4ed",
	);
	const rendered = renderUrlTsv(updated);
	assert.equal(
		rendered,
		[
			"0c8b41cfdcb3c914\t4\tsys/book/the-odyssey/index.md",
			"1728e5aeddeab4ed\t8\tPENDING:1728e5aeddeab4ed",
			"50ac440d5cf9e5dc\t1\tnotes/clippings/example.md",
			"950238c768c0d043\t9\tTOMBSTONE:404+no-wayback",
			"",
		].join("\n"),
	);
});

test("upsert replaces a tombstone in place", () => {
	const table = parseUrlTsv(TABLE);
	const updated = upsertRow(
		table.rows,
		"950238c768c0d043",
		8,
		"PENDING:950238c768c0d043",
	);
	const row = lookupRow(updated, "950238c768c0d043");
	assert.deepEqual(row, {
		hash: "950238c768c0d043",
		prio: 8,
		target: "PENDING:950238c768c0d043",
	});
	assert.equal(updated.length, 3);
});

test("removeRow drops a row and keeps the rest", () => {
	const table = parseUrlTsv(TABLE);
	const updated = removeRow(table.rows, "950238c768c0d043");
	assert.equal(updated.length, 2);
	assert.equal(lookupRow(updated, "950238c768c0d043"), null);
});

test("malformed rows are dropped and counted, never thrown", () => {
	const table = parseUrlTsv(
		[
			"xyz\t1\tbroken-hash",
			"50ac440d5cf9e5dc\t11\tbad-prio",
			"950238c768c0d043\t9",
			"",
			"0c8b41cfdcb3c914\t4\tsys/book/the-odyssey/index.md",
		].join("\n"),
	);
	assert.equal(table.rows.length, 1);
	assert.equal(table.malformed, 3);
});

test("render deduplicates by hash, last wins", () => {
	const rendered = renderUrlTsv([
		{ hash: "0c8b41cfdcb3c914", prio: 4, target: "old.md" },
		{ hash: "0c8b41cfdcb3c914", prio: 2, target: "new.md" },
	]);
	assert.equal(rendered, "0c8b41cfdcb3c914\t2\tnew.md\n");
});

test("empty table renders as an empty string", () => {
	assert.equal(renderUrlTsv([]), "");
	assert.equal(parseUrlTsv("").rows.length, 0);
});
