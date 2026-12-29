// Canonical URL normalization, driven by the vendored gateway vectors
// (spec/NormalizeUrl.rec, volvelle-gateway commit 92b1f3d). Every Case in
// the file must hold here exactly as it holds in the gateway, or the two
// stores would fork on url_hash. Plus the host-side bon:// pre-step.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canonicalizeUrl, fnv1a64, normalizeUrl } from "../lib/urlnorm.js";

// -------------------------------------------------------------- vectors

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

/** @typedef {{ name: string, sendIn: string, expectations: string[] }} VectorCase */

/**
 * @param {string} text
 * @returns {VectorCase[]}
 */
function parseCases(text) {
	/** @type {VectorCase[]} */
	const cases = [];
	/** @type {VectorCase | null} */
	let current = null;
	for (const line of text.split("\n")) {
		if (line.startsWith("Case: ")) {
			current = { name: line.slice(6), sendIn: "", expectations: [] };
			cases.push(current);
		} else if (current && line.startsWith("Send-in: ")) {
			current.sendIn = line.slice("Send-in: ".length);
		} else if (current && line.startsWith("Expect-out: ")) {
			current.expectations.push(line.slice("Expect-out: ".length));
		}
	}
	return cases.filter((c) => c.sendIn !== "");
}

const cases = parseCases(readFileSync("spec/NormalizeUrl.rec", "utf8"));

test("vector file: found the gateway cases", () => {
	assert.ok(cases.length >= 5, `only ${cases.length} cases parsed`);
});

for (const c of cases) {
	test(`vector: ${c.name}`, () => {
		const input = /** @type {any} */ (JSON.parse(c.sendIn)).url;
		const clean = c.expectations.some((e) => e === "path $.errors equals []");
		if (clean) {
			const url = /path \$\.url equals (.*)$/.exec(
				c.expectations.find((e) => e.includes("$.url equals")) ?? "",
			)?.[1];
			const hash = /path \$\.url_hash equals (.*)$/.exec(
				c.expectations.find((e) => e.includes("$.url_hash equals")) ?? "",
			)?.[1];
			assert.ok(url, `case ${c.name} lacks a $.url expectation`);
			assert.ok(hash, `case ${c.name} lacks a $.url_hash expectation`);
			const result = normalizeUrl(input);
			assert.equal(result.url, url);
			assert.equal(result.urlHash, hash);
		} else {
			// Validation and parse failures degrade to thrown errors here;
			// the plugin turns them into a notice (app.md §7.5).
			assert.throws(() => normalizeUrl(input));
		}
	});
}

// ------------------------------------------------------------ bon:// twin

test("bon:// normalizes to its https:// twin on one hash", () => {
	const bon = normalizeUrl("bon://Example.COM/Path/");
	const https = normalizeUrl("https://Example.COM/Path/");
	assert.equal(bon.url, "https://example.com/Path");
	assert.equal(bon.urlHash, https.urlHash);
	assert.equal(bon.urlHash, "950238c768c0d043");
});

test("surrounding whitespace is trimmed before canonicalization", () => {
	const result = normalizeUrl("  https://example.com/wiki/A#cite_note-1  ");
	assert.equal(result.url, "https://example.com/wiki/A");
	assert.equal(result.urlHash, "50ac440d5cf9e5dc");
});

test("canonicalizeUrl keeps non-tracking query order", () => {
	assert.equal(
		canonicalizeUrl("https://example.com/post?b=2&a=1&utm_term=x"),
		"https://example.com/post?b=2&a=1",
	);
});

test("fnv1a64 matches the vector constants", () => {
	assert.equal(fnv1a64(""), "cbf29ce484222325");
	assert.equal(fnv1a64("https://example.com/Path"), "950238c768c0d043");
});
