// Spool message writer (utility.md §7.6), vendored from volvelle-gateway
// lib/msgfile.js. The §9.1 reader/fetch example must serialize byte-for-
// byte, and the §7.6 limits must hold.

import assert from "node:assert/strict";
import {
	END_MARKER,
	MSG_MAX_BYTES,
	MSG_MAX_PENDING,
	seqFileName,
	serializeMsgFile,
} from "../lib/spoolmsg.js";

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

test("serializes the reader.md §9.1 example exactly", () => {
	const result = serializeMsgFile({
		schema: "reader/fetch",
		id: "19b4e02a77c1d804",
		url: "https://example.com/deep/article",
		kind: "article",
		state: "NEW",
		created_at: "2026-11-30T09:10:00Z",
		from_doc: "notes/projects/volvelle.md",
		from_date: "2026-11-28",
		origin_node: "tdeck-max",
	});
	assert.ok(result.ok);
	assert.equal(
		result.value,
		"schema: reader/fetch\n" +
			"id: 19b4e02a77c1d804\n" +
			"\n" +
			"url: https://example.com/deep/article\n" +
			"kind: article\n" +
			"state: NEW\n" +
			"created_at: 2026-11-30T09:10:00Z\n" +
			"from_doc: notes/projects/volvelle.md\n" +
			"from_date: 2026-11-28\n" +
			"origin_node: tdeck-max\n" +
			"--end--\n",
	);
});

test("routes only the declared header keys into the header section", () => {
	const result = serializeMsgFile({
		id: "abc",
		schema: "reader/fetch",
		account: "internet",
		kind: "article",
	});
	assert.ok(result.ok);
	assert.ok(
		result.value.startsWith(
			"id: abc\nschema: reader/fetch\naccount: internet\n\n",
		),
	);
});

test("rejects a body value containing a tab", () => {
	const result = serializeMsgFile({ kind: "bad\tvalue" });
	assert.equal(result.ok, false);
	assert.match(result.reason ?? "", /tab/);
});

test("folds newline values as single-space continuation lines", () => {
	const result = serializeMsgFile({ note: "one\ntwo" });
	assert.ok(result.ok);
	assert.ok(result.value.includes("note: one\n two\n"));
});

test("rejects messages over the 2048-byte limit", () => {
	const result = serializeMsgFile({
		url: "https://example.com/".padEnd(3000, "x"),
	});
	assert.equal(result.ok, false);
	assert.match(result.reason ?? "", /limit 2048/);
});

test("constants match utility.md §7.6", () => {
	assert.equal(MSG_MAX_BYTES, 2048);
	assert.equal(MSG_MAX_PENDING, 32);
	assert.equal(END_MARKER, "--end--");
});

test("sequence filenames are eight digits", () => {
	assert.equal(seqFileName(1), "00000001.msg");
	assert.equal(seqFileName(42), "00000042.msg");
	assert.equal(seqFileName(123456789), "123456789.msg");
});
