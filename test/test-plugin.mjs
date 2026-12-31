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

class FakeMenuItem {
	constructor() {
		this.title = "";
		this.icon = "";
		this.disabled = false;
		this.onClickFn = null;
	}
	setTitle(title) {
		this.title = title;
		return this;
	}
	setIcon(icon) {
		this.icon = icon;
		return this;
	}
	setDisabled(disabled) {
		this.disabled = disabled;
		return this;
	}
	onClick(fn) {
		this.onClickFn = fn;
		return this;
	}
	async run() {
		await this.onClickFn?.();
	}
}

class FakeMenu {
	constructor() {
		this.items = [];
	}
	addItem(build) {
		const item = new FakeMenuItem();
		build(item);
		this.items.push(item);
	}
}

/** contentEl stand-in for the click-interception tests. */
class MockClickEl {
	constructor() {
		this.handlers = new Map();
	}
	addEventListener(type, handler) {
		const set = this.handlers.get(type) ?? new Set();
		set.add(handler);
		this.handlers.set(type, set);
	}
	removeEventListener(type, handler) {
		this.handlers.get(type)?.delete(handler);
	}
	async fire(type, event) {
		for (const handler of [...(this.handlers.get(type) ?? [])]) {
			await handler(event);
		}
	}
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
/** https://example.com/example normalizes to this hash. */
const EXAMPLE_HASH = "6a7ae9cd579e338a";
/** TABLE plus the saved row the example URL resolves to. */
const SAVED_TABLE = [
	TABLE,
	`${EXAMPLE_HASH}\t1\tnotes/clippings/example.md`,
].join("\n");

/**
 * @param {{ withSpooler?: boolean, table?: string }} [options]
 * @returns {Promise<{plugin: any, adapter: MockAdapter, file: TFile, listeners: Map<string, ((...args: any[]) => unknown)[]>, activeRef: {view: any}, opens: {link: string, source: string}[], noticesText: () => string[]}>}
 */
async function makePlugin(options = {}) {
	const adapter = new MockAdapter();
	if (options.withSpooler) adapter.seedFile("spool/ctl", "status=online\n");
	if (options.table !== undefined)
		adapter.seedFile("var/cache/url.tsv", options.table);
	const file = new TFile("notes/a.md");
	/** @type {Map<string, ((...args: any[]) => unknown)[]>} */
	const listeners = new Map();
	/** @type {Map<string, ((...args: any[]) => unknown)[]>} */
	const vaultListeners = new Map();
	const activeRef = { view: null };
	const opens = [];
	const app = {
		vault: {
			adapter,
			on: (name, handler) => {
				const arr = vaultListeners.get(name) ?? [];
				arr.push(handler);
				vaultListeners.set(name, arr);
				return handler;
			},
		},
		workspace: {
			on: (name, handler) => {
				const arr = listeners.get(name) ?? [];
				arr.push(handler);
				listeners.set(name, arr);
				return handler;
			},
			getActiveViewOfType: () => activeRef.view,
			openLinkText: async (link, source) => {
				opens.push({ link, source });
			},
		},
		commands: [],
	};
	const plugin = new bundle.default(app, { id: "volvelle-fetch-url" });
	await plugin.onload();
	return { plugin, adapter, file, listeners, vaultListeners, activeRef, opens };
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

await test("context menu: Request fetch when the line holds an unsaved URL", async () => {
	const { adapter, listeners, file } = await makePlugin({
		withSpooler: true,
		table: TABLE,
	});
	const handlers = listeners.get("editor-menu") ?? [];
	assert.equal(handlers.length, 1);
	const menu = new FakeMenu();
	const editor = {
		getSelection: () => "",
		getCursor: () => ({ line: 0, ch: 0 }),
		getLine: () => "see https://example.com/Path here",
	};
	for (const handler of handlers) handler(menu, editor, { file });
	assert.equal(menu.items.length, 1);
	assert.equal(menu.items[0].title, "Request fetch");
	await menu.items[0].run();
	const job = await adapter.read("spool/out/fetch/00000001.msg");
	assert.ok(job.includes("\nurl: https://example.com/Path\n"));
});

await test("context menu: no item when the line holds no URL", async () => {
	const { listeners } = await makePlugin({ withSpooler: true, table: TABLE });
	const menu = new FakeMenu();
	const editor = {
		getSelection: () => "",
		getCursor: () => ({ line: 0, ch: 0 }),
		getLine: () => "plain prose",
	};
	for (const handler of listeners.get("editor-menu") ?? []) {
		handler(menu, editor, { file: null });
	}
	assert.equal(menu.items.length, 0);
});

await test("link click: queues the URL and stops the browser path", async () => {
	const { plugin, adapter, activeRef, listeners, file } = await makePlugin({
		withSpooler: true,
		table: TABLE,
	});
	plugin.settings.queueOnLinkClick = true;
	const contentEl = new MockClickEl();
	activeRef.view = { file, contentEl };
	for (const handler of listeners.get("active-leaf-change") ?? []) handler();
	const prevented = [];
	const anchor = { getAttribute: () => "https://example.com/Path" };
	const event = {
		target: { closest: () => anchor },
		preventDefault: () => prevented.push(1),
		stopPropagation: () => {},
		metaKey: false,
		ctrlKey: false,
		shiftKey: false,
		altKey: false,
	};
	await contentEl.fire("click", event);
	assert.ok(adapter.files.has("spool/out/fetch/00000001.msg"));
	assert.equal(prevented.length, 1);
});

await test("link click: a modifier click keeps the browser path", async () => {
	const { plugin, adapter, activeRef, listeners, file } = await makePlugin({
		withSpooler: true,
		table: TABLE,
	});
	plugin.settings.queueOnLinkClick = true;
	const contentEl = new MockClickEl();
	activeRef.view = { file, contentEl };
	for (const handler of listeners.get("active-leaf-change") ?? []) handler();
	const anchor = { getAttribute: () => "https://example.com/Path" };
	const event = {
		target: { closest: () => anchor },
		preventDefault: () => {},
		stopPropagation: () => {},
		metaKey: true,
		ctrlKey: false,
		shiftKey: false,
		altKey: false,
	};
	await contentEl.fire("click", event);
	assert.equal(
		[...adapter.files.keys()].filter((k) => k.endsWith(".msg")).length,
		0,
	);
});

await test("link click: interception stays off by default", async () => {
	const { activeRef, listeners, file } = await makePlugin({
		withSpooler: true,
		table: TABLE,
	});
	const contentEl = new MockClickEl();
	activeRef.view = { file, contentEl };
	for (const handler of listeners.get("active-leaf-change") ?? []) handler();
	assert.equal(contentEl.handlers.size, 0);
});

// ------------------------------------------------------- open fetched copy

await test("open: a saved URL opens its target in Obsidian", async () => {
	const { plugin, adapter, opens } = await makePlugin({ table: SAVED_TABLE });
	adapter.seedFile("notes/clippings/example.md", "# Example\n");
	const opened = await plugin.openFetchedCopy("https://example.com/example");
	assert.equal(opened, true);
	assert.deepEqual(opens, [{ link: "notes/clippings/example.md", source: "" }]);
});

await test("open: a vault-relative working root prefixes the target", async () => {
	const { plugin, adapter, opens } = await makePlugin();
	plugin.settings.workingRoot = "volvelle";
	plugin.rebuildBackend();
	// The whole file contract lives under the working root: table and
	// targets alike (makePlugin seeded nothing at the vault root).
	adapter.seedFile("volvelle/var/cache/url.tsv", SAVED_TABLE);
	adapter.seedFile("volvelle/notes/clippings/example.md", "# Example\n");
	const opened = await plugin.openFetchedCopy("https://example.com/example");
	assert.equal(opened, true);
	assert.deepEqual(opens, [
		{ link: "volvelle/notes/clippings/example.md", source: "" },
	]);
});

await test("open: a stale row notices instead of creating a file", async () => {
	const { plugin, opens } = await makePlugin({ table: SAVED_TABLE });
	const opened = await plugin.openFetchedCopy("https://example.com/example");
	assert.equal(opened, false);
	assert.equal(opens.length, 0);
	assert.equal(
		notices.at(-1),
		"Saved file missing: notes/clippings/example.md",
	);
});

await test("open: a pending URL notices its state", async () => {
	const { plugin, opens } = await makePlugin({
		table: `${TABLE}\n950238c768c0d043\t8\tPENDING:950238c768c0d043`,
	});
	const opened = await plugin.openFetchedCopy("https://example.com/Path/");
	assert.equal(opened, false);
	assert.equal(opens.length, 0);
	assert.equal(notices.at(-1), "Fetch pending");
});

await test("open: an unsaved URL notices", async () => {
	const { plugin, opens } = await makePlugin({ table: TABLE });
	const opened = await plugin.openFetchedCopy("https://example.com/other");
	assert.equal(opened, false);
	assert.equal(opens.length, 0);
	assert.equal(notices.at(-1), "Not fetched yet: https://example.com/other");
});

await test("open: gateway-mode targets surface their path", async () => {
	const backend = bundle.createBackend(
		{ vault: { adapter: new MockAdapter() } },
		{ workingRoot: "/tmp/volvelle-gateway" },
	);
	assert.equal(backend.mode, "gateway");
	assert.equal(backend.vaultPath("web/abc/body.md"), null);
	const vaultBackend = bundle.createBackend(
		{ vault: { adapter: new MockAdapter() } },
		{ workingRoot: "" },
	);
	assert.equal(vaultBackend.mode, "vault");
	assert.equal(vaultBackend.vaultPath("notes/a.md"), "notes/a.md");
});

await test("link click: opens the fetched copy when saved", async () => {
	const { plugin, adapter, activeRef, listeners, opens, file } =
		await makePlugin({
			withSpooler: true,
			table: SAVED_TABLE,
		});
	plugin.settings.queueOnLinkClick = true;
	adapter.seedFile("notes/clippings/example.md", "# Example\n");
	const contentEl = new MockClickEl();
	activeRef.view = { file, contentEl };
	for (const handler of listeners.get("active-leaf-change") ?? []) handler();
	const prevented = [];
	const anchor = { getAttribute: () => "https://example.com/example" };
	const event = {
		target: { closest: () => anchor },
		preventDefault: () => prevented.push(1),
		stopPropagation: () => {},
		metaKey: false,
		ctrlKey: false,
		shiftKey: false,
		altKey: false,
	};
	await contentEl.fire("click", event);
	assert.equal(prevented.length, 1);
	assert.deepEqual(opens, [{ link: "notes/clippings/example.md", source: "" }]);
	assert.equal(
		[...adapter.files.keys()].filter((k) => k.endsWith(".msg")).length,
		0,
	);
});

await test("link click: a pending URL does not queue twice", async () => {
	const { plugin, adapter, activeRef, listeners, opens, file } =
		await makePlugin({
			withSpooler: true,
			table: `${TABLE}\n950238c768c0d043\t8\tPENDING:950238c768c0d043`,
		});
	plugin.settings.queueOnLinkClick = true;
	const contentEl = new MockClickEl();
	activeRef.view = { file, contentEl };
	for (const handler of listeners.get("active-leaf-change") ?? []) handler();
	const anchor = { getAttribute: () => "https://example.com/Path" };
	const event = {
		target: { closest: () => anchor },
		preventDefault: () => {},
		stopPropagation: () => {},
		metaKey: false,
		ctrlKey: false,
		shiftKey: false,
		altKey: false,
	};
	await contentEl.fire("click", event);
	assert.equal(opens.length, 0);
	assert.equal(notices.at(-1), "Fetch pending");
	assert.equal(
		[...adapter.files.keys()].filter((k) => k.endsWith(".msg")).length,
		0,
	);
});

await test("menu: Open local copy for a saved URL", async () => {
	const { adapter, listeners, opens, file } = await makePlugin({
		table: SAVED_TABLE,
	});
	adapter.seedFile("notes/clippings/example.md", "# Example\n");
	const menu = new FakeMenu();
	const editor = {
		getSelection: () => "",
		getCursor: () => ({ line: 0, ch: 0 }),
		getLine: () => "see https://example.com/example here",
	};
	for (const handler of listeners.get("editor-menu") ?? []) {
		handler(menu, editor, { file });
	}
	assert.equal(menu.items.length, 1);
	assert.equal(menu.items[0].title, "Open local copy");
	await menu.items[0].run();
	assert.deepEqual(opens, [{ link: "notes/clippings/example.md", source: "" }]);
	assert.equal(
		[...adapter.files.keys()].filter((k) => k.endsWith(".msg")).length,
		0,
	);
});

await test("menu: a pending URL shows only the disabled marker", async () => {
	const { adapter, listeners, file } = await makePlugin({
		withSpooler: true,
		table: `${TABLE}\n950238c768c0d043\t8\tPENDING:950238c768c0d043`,
	});
	const menu = new FakeMenu();
	const editor = {
		getSelection: () => "",
		getCursor: () => ({ line: 0, ch: 0 }),
		getLine: () => "see https://example.com/Path here",
	};
	for (const handler of listeners.get("editor-menu") ?? []) {
		handler(menu, editor, { file });
	}
	assert.equal(menu.items.length, 1);
	assert.equal(menu.items[0].title, "Fetch pending");
	assert.equal(menu.items[0].disabled, true);
	await menu.items[0].run();
	assert.equal(
		[...adapter.files.keys()].filter((k) => k.endsWith(".msg")).length,
		0,
	);
});

await test("menu: the cache follows url.tsv vault events", async () => {
	const { plugin, adapter, listeners, vaultListeners, file } = await makePlugin(
		{
			table: TABLE,
		},
	);
	// Stale cache: the gateway lands the saved row after the plugin read
	// the table (a vault event is how the write surfaces).
	adapter.seedFile("var/cache/url.tsv", SAVED_TABLE);
	const menu = new FakeMenu();
	const editor = {
		getSelection: () => "",
		getCursor: () => ({ line: 0, ch: 0 }),
		getLine: () => "see https://example.com/example here",
	};
	for (const handler of listeners.get("editor-menu") ?? []) {
		handler(menu, editor, { file });
	}
	assert.equal(menu.items[0].title, "Request fetch");

	for (const handler of vaultListeners.get("modify") ?? []) {
		handler({ path: "var/cache/url.tsv" });
	}
	await plugin.refreshRowCache();
	const refreshed = new FakeMenu();
	for (const handler of listeners.get("editor-menu") ?? []) {
		handler(refreshed, editor, { file });
	}
	assert.equal(refreshed.items[0].title, "Open local copy");
});

await test("menu: a stale cache still notices honestly at click time", async () => {
	const { adapter, listeners, file } = await makePlugin({
		withSpooler: true,
		table: TABLE,
	});
	adapter.seedFile("var/cache/url.tsv", SAVED_TABLE);
	const menu = new FakeMenu();
	const editor = {
		getSelection: () => "",
		getCursor: () => ({ line: 0, ch: 0 }),
		getLine: () => "see https://example.com/example here",
	};
	for (const handler of listeners.get("editor-menu") ?? []) {
		handler(menu, editor, { file });
	}
	assert.equal(menu.items[0].title, "Request fetch");
	await menu.items[0].run();
	assert.equal(notices.at(-1), "Already saved: notes/clippings/example.md");
	assert.equal(
		[...adapter.files.keys()].filter((k) => k.endsWith(".msg")).length,
		0,
	);
});

// ------------------------------------------------------------- url menu

await test("url menu: long-press offers Request fetch for an unsaved URL", async () => {
	const { adapter, listeners } = await makePlugin({
		withSpooler: true,
		table: TABLE,
	});
	const handlers = listeners.get("url-menu") ?? [];
	assert.equal(handlers.length, 1);
	const menu = new FakeMenu();
	for (const handler of handlers) handler(menu, "https://example.com/Path");
	assert.equal(menu.items.length, 1);
	assert.equal(menu.items[0].title, "Request fetch");
	await menu.items[0].run();
	const job = await adapter.read("spool/out/fetch/00000001.msg");
	assert.ok(job.includes("\nurl: https://example.com/Path\n"));
	assert.ok(job.includes("\norigin_node: obsidian\n"));
});

await test("url menu: long-press offers Open local copy when saved", async () => {
	const { adapter, listeners, opens } = await makePlugin({
		table: SAVED_TABLE,
	});
	adapter.seedFile("notes/clippings/example.md", "# Example\n");
	const menu = new FakeMenu();
	for (const handler of listeners.get("url-menu") ?? []) {
		handler(menu, "https://example.com/example");
	}
	assert.equal(menu.items.length, 1);
	assert.equal(menu.items[0].title, "Open local copy");
	await menu.items[0].run();
	assert.deepEqual(opens, [{ link: "notes/clippings/example.md", source: "" }]);
	assert.equal(
		[...adapter.files.keys()].filter((k) => k.endsWith(".msg")).length,
		0,
	);
});

await test("url menu: no items for a non-Volvelle scheme", async () => {
	const { listeners } = await makePlugin({ table: TABLE });
	const menu = new FakeMenu();
	for (const handler of listeners.get("url-menu") ?? []) {
		handler(menu, "mailto:someone@example.com");
	}
	assert.equal(menu.items.length, 0);
});
