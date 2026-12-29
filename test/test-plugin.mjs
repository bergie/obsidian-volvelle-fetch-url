// Plugin-level smoketests: load the built plugin bundle against a mock
// obsidian module and a mock vault adapter, then drive the queue and
// undo paths. Catches runtime crashes that pure-library tests cannot
// see (job byte-shape, table sort stability, notice text, undo state).

import assert from "node:assert/strict";
import { copyFileSync, mkdirSync } from "node:fs";
import Module, { createRequire } from "node:module";

mkdirSync("test/tmp", { recursive: true });
copyFileSync("plugins/fetch-url/main.js", "test/tmp/bundle-under-test.cjs");

const notices = [];

class Notice {
	constructor(message, timeout) {
		notices.push(String(message));
		this.timeout = timeout;
	}
	hide() {}
}

class TFile {
	constructor(path) {
		this.path = path;
		this.extension = path.split(".").pop();
		this.stat = { mtime: 1735563000000, ctime: 1735563000000 };
	}
}

/** Minimal DOM stand-in for the notice fragment shim. */
class MockNode {
	constructor() {
		this.textContent = "";
		/** @type {Map<string, () => void>} */
		this.handlers = new Map();
	}

	/**
	 * @param {string} type
	 * @param {() => void} handler
	 */
	addEventListener(type, handler) {
		this.handlers.set(type, handler);
	}

	/**
	 * @param {string} type
	 */
	click(type) {
		this.handlers.get(type)?.();
	}
}

class MockFragment extends MockNode {
	constructor() {
		super();
		this.text = "";
	}

	/** @param {unknown[]} nodes */
	append(...nodes) {
		for (const node of nodes) {
			// Element children (the Undo button) render as elements, not
			// message text; only string nodes contribute.
			this.text += typeof node === "string" ? node : "";
		}
	}

	toString() {
		return this.text;
	}
}

class Modal {
	constructor() {
		this.contentEl = new MockNode();
	}
	open() {}
	close() {}
}

class PluginSettingTab {}
class Setting {
	setName() {
		return this;
	}
	setDesc() {
		return this;
	}
	addText() {
		return this;
	}
}

class Plugin {
	/**
	 * @param {unknown} app
	 * @param {unknown} manifest
	 */
	constructor(app, manifest) {
		this.app = app;
		this.manifest = manifest;
		/** @type {unknown[]} */
		this.commands = [];
	}

	/**
	 * @param {unknown} cmd
	 */
	addCommand(cmd) {
		this.commands.push(cmd);
		return cmd;
	}

	addSettingTab() {}
	registerEvent() {}
	registerDomEvent() {}
	registerInterval(id) {
		return id;
	}
	async loadData() {
		return null;
	}
	async saveData() {}
}

// ---------------------------------------------------------------- mocks

// The reversible notice builds DOM; Node smoketests shim the globals.
/** @type {any} */ (globalThis).document = {
	createDocumentFragment: () => new MockFragment(),
	createElement: () => new MockNode(),
};

const obsidianMock = {
	Plugin,
	Notice,
	TFile,
	Modal,
	PluginSettingTab,
	Setting,
	MarkdownView: class MarkdownView {},
};

const require = createRequire(import.meta.url);
const originalLoad = /** @type {any} */ (Module)._load;
/** @type {boolean} */
let hooked = false;
if (!hooked) {
	/** @type {any} */ (Module)._load = function (
		/** @type {string} */ request,
		.../** @type {any[]} */ args
	) {
		if (request === "obsidian") return obsidianMock;
		return originalLoad.apply(this, [request, ...args]);
	};
	hooked = true;
}

const bundle = /** @type {any} */ (
	require("../test/tmp/bundle-under-test.cjs")
);

// ---------------------------------------------------------------- fixture

/** Minimal in-memory DataAdapter stand-in. */
class MockAdapter {
	constructor() {
		/** @type {Map<string, string>} */
		this.files = new Map();
		this.writeCalls = 0;
	}

	/**
	 * @param {string} path
	 * @param {string} text
	 */
	seedFile(path, text) {
		this.files.set(path, text);
	}

	/**
	 * @param {string} p
	 */
	async exists(p) {
		return this.files.has(p);
	}

	/**
	 * @param {string} p
	 */
	async stat(p) {
		const text = this.files.get(p);
		return text === undefined
			? null
			: { type: "file", mtime: 1735563000000, size: text.length };
	}

	/**
	 * @param {string} p
	 */
	async read(p) {
		const text = this.files.get(p);
		if (text === undefined) throw new Error(`missing ${p}`);
		return text;
	}

	/**
	 * @param {string} p
	 */
	async readBinary(p) {
		const text = this.files.get(p);
		if (text === undefined) throw new Error(`missing ${p}`);
		return new TextEncoder().encode(text);
	}

	/**
	 * @param {string} p
	 * @param {string} text
	 */
	async write(p, text) {
		this.writeCalls += 1;
		this.files.set(p, text);
	}

	/**
	 * @param {string} _p
	 */
	async mkdir(_p) {}

	/**
	 * @param {string} p
	 */
	async list(p) {
		const prefix = p.endsWith("/") ? p : `${p}/`;
		const files = [...this.files.keys()].filter(
			(k) => k.startsWith(prefix) && !k.slice(prefix.length).includes("/"),
		);
		return { files, folders: [] };
	}

	/**
	 * @param {string} p
	 */
	async remove(p) {
		this.files.delete(p);
	}
}

const TABLE = [
	"0c8b41cfdcb3c914\t4\tsys/book/the-odyssey/index.md",
	"50ac440d5cf9e5dc\t1\tnotes/clippings/example.md",
].join("\n");

/**
 * @param {{ withSpooler?: boolean, table?: string }} [options]
 * @returns {Promise<{plugin: any, adapter: MockAdapter, file: TFile}>}
 */
async function makePlugin(options = {}) {
	const adapter = new MockAdapter();
	if (options.withSpooler) adapter.seedFile("spool/ctl", "status=online\n");
	if (options.table !== undefined)
		adapter.seedFile("var/cache/url.tsv", options.table);
	const file = new TFile("notes/a.md");
	const app = {
		vault: { adapter },
		workspace: { on: () => {}, getActiveViewOfType: () => null },
		commands: [],
	};
	const plugin = new bundle.default(app, { id: "volvelle-fetch-url" });
	await plugin.onload();
	return { plugin, adapter, file };
}

// ---------------------------------------------------------------- tests

let n = 0;
/** @param {string} name @param {() => Promise<void> | void} fn */
async function test(name, fn) {
	n += 1;
	try {
		await fn();
		console.log(`ok ${n} - ${name}`);
	} catch (err) {
		console.log(`not ok ${n} - ${name}`);
		console.log(String(err?.stack || err));
		process.exitCode = 1;
	}
}

await test("queue: writes the job, the PENDING row, and bumps the counter", async () => {
	const { plugin, adapter, file } = await makePlugin({
		withSpooler: true,
		table: TABLE,
	});
	const result = await plugin.queueUrl("HTTPS://Example.COM/Path/", file);
	assert.ok(result);
	assert.equal(result.seq, 1);
	assert.equal(result.urlHash, "950238c768c0d043");

	const today = new Date().toISOString().slice(0, 10);
	const stamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
	const job = await adapter.read("spool/out/fetch/00000001.msg");
	const lines = job.split("\n");
	assert.equal(lines[0], "schema: reader/fetch");
	assert.equal(lines[1], "id: 950238c768c0d043");
	assert.equal(lines[2], "");
	assert.equal(lines[3], "url: https://example.com/Path");
	assert.equal(lines[4], "kind: article");
	assert.equal(lines[5], "state: NEW");
	assert.ok(
		stamp.test(lines[6].replace(/^created_at: /, "")),
		`created_at: ${lines[6]}`,
	);
	assert.equal(lines[7], "from_doc: notes/a.md");
	assert.equal(lines[8], `from_date: ${today}`);
	assert.equal(lines[9], "origin_node: obsidian");
	assert.equal(lines[10], "--end--");
	assert.equal(lines[11], "");

	assert.equal(await adapter.read("spool/out/fetch/.seq"), "1\n");
	assert.equal(
		await adapter.read("var/cache/url.tsv"),
		[
			"0c8b41cfdcb3c914\t4\tsys/book/the-odyssey/index.md",
			"50ac440d5cf9e5dc\t1\tnotes/clippings/example.md",
			"950238c768c0d043\t8\tPENDING:950238c768c0d043",
			"",
		].join("\n"),
	);
	assert.equal(notices.at(-1), "Queued via spool");
});

await test("queue: an already-pending URL is not queued twice", async () => {
	const { plugin, adapter, file } = await makePlugin({
		withSpooler: true,
		table: `${TABLE}\n950238c768c0d043\t8\tPENDING:950238c768c0d043`,
	});
	const result = await plugin.queueUrl("https://example.com/Path/", file);
	assert.equal(result, null);
	assert.equal(notices.at(-1), "Already queued for fetch");
	assert.equal(
		[...adapter.files.keys()].filter((k) => k.endsWith(".msg")).length,
		0,
	);
	assert.equal(adapter.files.has("spool/out/fetch/.seq"), false);
});

await test("queue: a cached URL reports its target instead", async () => {
	const { plugin, file } = await makePlugin({
		withSpooler: true,
		table: TABLE,
	});
	const result = await plugin.queueUrl("https://example.com/wiki/A", file);
	assert.equal(result, null);
	assert.equal(notices.at(-1), "Already saved: notes/clippings/example.md");
});

await test("queue: a tombstoned URL re-enqueues and replaces the row", async () => {
	const { plugin, adapter, file } = await makePlugin({
		withSpooler: true,
		table: `${TABLE}\n950238c768c0d043\t9\tTOMBSTONE:404+no-wayback`,
	});
	const result = await plugin.queueUrl("https://example.com/Path/", file);
	assert.ok(result);
	const row = (await adapter.read("var/cache/url.tsv"))
		.split("\n")
		.find((l) => l.startsWith("950238c768c0d043"));
	assert.equal(row, "950238c768c0d043\t8\tPENDING:950238c768c0d043");
});

await test("undo: removes the job and the PENDING row", async () => {
	const { plugin, adapter, file } = await makePlugin({
		withSpooler: true,
		table: TABLE,
	});
	await plugin.queueUrl("https://example.com/Path/", file);
	await plugin.undoLast();
	assert.equal(adapter.files.has("spool/out/fetch/00000001.msg"), false);
	assert.equal(await adapter.read("var/cache/url.tsv"), `${TABLE}\n`);
	assert.equal(notices.at(-1), "Fetch cancelled");
});

await test("undo: restores the tombstone a retry replaced", async () => {
	const { plugin, adapter, file } = await makePlugin({
		withSpooler: true,
		table: `${TABLE}\n950238c768c0d043\t9\tTOMBSTONE:404+no-wayback`,
	});
	await plugin.queueUrl("https://example.com/Path/", file);
	await plugin.undoLast();
	const row = (await adapter.read("var/cache/url.tsv"))
		.split("\n")
		.find((l) => l.startsWith("950238c768c0d043"));
	assert.equal(row, "950238c768c0d043\t9\tTOMBSTONE:404+no-wayback");
	assert.equal(notices.at(-1), "Fetch cancelled");
});

await test("degrade: no spool/ctl queues locally with the honest badge", async () => {
	const { plugin, adapter, file } = await makePlugin({ table: TABLE });
	await plugin.queueUrl("https://example.com/Path/", file);
	assert.equal(notices.at(-1), "[ QUEUED: NO SPOOLER ]");
	assert.ok(adapter.files.has("spool/out/fetch/00000001.msg"));
});

await test("degrade: a full route refuses politely", async () => {
	const { plugin, adapter, file } = await makePlugin({
		withSpooler: true,
		table: TABLE,
	});
	for (let i = 1; i <= 32; i++) {
		adapter.seedFile(
			`spool/out/fetch/${String(i).padStart(8, "0")}.msg`,
			"schema: reader/fetch\n\n--end--\n",
		);
	}
	const result = await plugin.queueUrl("https://example.com/Path/", file);
	assert.equal(result, null);
	assert.equal(notices.at(-1), "Spool route full (32 pending)");
	assert.equal(adapter.files.has("spool/out/fetch/.seq"), false);
});

await test("degrade: invalid input never writes", async () => {
	const { plugin, adapter, file } = await makePlugin({
		withSpooler: true,
		table: TABLE,
	});
	const result = await plugin.queueUrl("not a url", file);
	assert.equal(result, null);
	assert.equal(notices.at(-1), "Invalid URL: not a url");
	assert.equal(adapter.writeCalls, 0);
});

await test("prefill: extracts the first URL, stripping prose punctuation", () => {
	assert.equal(
		bundle.firstUrlIn("see https://Example.COM/Path, and more"),
		"https://Example.COM/Path",
	);
	assert.equal(
		bundle.firstUrlIn("read gemini://Example.COM/docs/guide.gmi."),
		"gemini://Example.COM/docs/guide.gmi",
	);
	assert.equal(bundle.firstUrlIn("no url here"), "");
	assert.equal(
		bundle.firstUrlIn("(parenthetical https://example.com/wiki/A)"),
		"https://example.com/wiki/A",
	);
});
