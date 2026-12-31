/**
 * Volvelle Fetch URL for Obsidian (docs/platform_obsidian.md, plugin
 * inventory). Queues an arbitrary URL from the editor into the Volvelle
 * deferred-fetch pipeline: reader.md §4 normalization, one
 * `spool/out/fetch/<seq>.msg` job (§9.1), one PENDING `url.tsv` row (§4),
 * and a reversible notice (§5.8). A click or command on a URL the cache
 * already holds opens the fetched Markdown natively (§5.8: local
 * availability is always checked before anything queues). The plugin
 * never fetches anything itself: ROMs request, gateways fetch
 * (utility.md §7.6).
 */

import {
	MarkdownView,
	Modal,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
} from "obsidian";
import { createBackend } from "../../../lib/backend.js";
import {
	MSG_MAX_PENDING,
	seqFileName,
	serializeMsgFile,
} from "../../../lib/spoolmsg.js";
import { normalizeUrl } from "../../../lib/urlnorm.js";
import {
	lookupRow,
	parseUrlTsv,
	removeRow,
	renderUrlTsv,
	upsertRow,
} from "../../../lib/urltsv.js";

/** @typedef {import('../../../lib/urltsv.js').UrlRow} UrlRow */

const FETCH_ROUTE = "spool/out/fetch";
const URL_TSV_PATH = "var/cache/url.tsv";

/**
 * How long the reversible notice stays visible (§5.8: cancellation lives
 * in the toast; after expiry, cancellation moves to read-later.rom).
 */
const NOTICE_TIMEOUT_MS = 8000;

/** First URL of the https/http/gemini/bon families in free text. */
const URL_PATTERN = /(?:https?|gemini|bon):\/\/[^\s<>()"']+/i;

/**
 * Extract the first URL from a selection or line (command prefill).
 * Trailing prose punctuation is stripped so a sentence-comma never
 * enters the hash. Exported for tests.
 *
 * @param {string} text
 * @returns {string} the match, or "" when the text holds no URL
 */
export function firstUrlIn(text) {
	const match = URL_PATTERN.exec(text)?.[0] ?? "";
	return match.replace(/[.,;:!?]+$/, "");
}

/**
 * Plugin settings.
 *
 * @typedef {Object} VolvelleFetchUrlSettings
 * @property {string} workingRoot - Absolute path (gateway mode) or
 *   vault-relative directory (vault mode). Empty means the vault root.
 * @property {string} originNode - `origin_node` stamped on spool jobs.
 * @property {boolean} queueOnLinkClick - Intercept left clicks on
 *   external links: open the fetched copy when the cache holds one,
 *   queue the URL otherwise (replaces opening the browser).
 */

/**
 * A completed queue action, held for the reversible notice.
 *
 * @typedef {Object} QueuedJob
 * @property {string} jobPath - Spool job path, relative to the root.
 * @property {string} urlHash
 * @property {{prio: number, target: string} | null} previous - The
 *   url.tsv row this queue replaced (a tombstone re-enqueue), if any.
 */

/**
 * Main plugin class.
 */
export default class VolvelleFetchUrlPlugin extends Plugin {
	async onload() {
		/** @type {VolvelleFetchUrlSettings} */
		this.settings = Object.assign(
			{ workingRoot: "", originNode: "obsidian", queueOnLinkClick: false },
			await this.loadData(),
		);
		/** @type {ReturnType<typeof createBackend>} */
		this.backend = createBackend(this.app, this.settings);
		/** @type {Map<string, UrlRow>} */
		this.rowCache = new Map();
		await this.refreshRowCache();
		/** @type {QueuedJob | null} */
		this.lastQueue = null;
		/** @type {(() => void)[]} */
		this.clickDetachers = [];

		this.addCommand({
			id: "queue-url-fetch",
			name: "Queue URL for later reading",
			icon: "download",
			callback: () => this.openPrompt(),
		});

		this.addCommand({
			id: "open-fetched-copy",
			name: "Open local copy of URL",
			icon: "book-open",
			callback: () => this.openFetchedPrompt(),
		});

		this.registerEvent(
			this.app.workspace.on("editor-menu", (menu, editor, _view) => {
				const selection = editor.getSelection();
				const line = editor.getLine(editor.getCursor().line);
				const url = firstUrlIn(selection) || firstUrlIn(line);
				if (!url) return;
				this.extendUrlMenu(menu, url);
			}),
		);
		this.registerEvent(
			this.app.workspace.on("url-menu", (menu, url) => {
				// The external-URL context menu (Obsidian ≥1.5.1): desktop
				// right-click and mobile long-press on a rendered link.
				this.extendUrlMenu(menu, url);
			}),
		);

		this.registerEvent(
			this.app.workspace.on("active-leaf-change", () => {
				this.bindClickInterception();
				this.refreshRowCache();
			}),
		);
		this.registerEvent(
			this.app.workspace.on("layout-change", () => {
				this.bindClickInterception();
			}),
		);
		// Vault-mode cache invalidation: the working root lives inside
		// the vault, so gateway syncs and cross-device queue writes
		// surface as vault events for the table path.
		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				this.onVaultPathEvent(file.path);
			}),
		);
		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				this.onVaultPathEvent(file.path);
				this.onVaultPathEvent(oldPath);
			}),
		);
		this.registerEvent(
			this.app.vault.on("delete", (file) => {
				this.onVaultPathEvent(file.path);
			}),
		);
		this.bindClickInterception();

		this.addSettingTab(new VolvelleFetchUrlSettingTab(this.app, this));
	}

	onunload() {
		this.unbindClicks();
	}

	/**
	 * Rebuild the backend after a settings change.
	 */
	rebuildBackend() {
		this.backend = createBackend(this.app, this.settings);
		this.refreshRowCache();
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	// ------------------------------------------------------------ command

	/**
	 * Open the URL prompt, prefilled with the first URL in the active
	 * selection or the current cursor line.
	 */
	openPrompt() {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		let prefill = "";
		if (view) {
			const selection = view.editor.getSelection();
			const line = view.editor.getLine(view.editor.getCursor().line);
			prefill = firstUrlIn(selection) || firstUrlIn(line);
		}
		new UrlPromptModal(this.app, prefill, (url) => {
			this.queueUrl(url, view?.file ?? null).catch(() => {});
		}).open();
	}

	/**
	 * Open the fetched-copy prompt, prefilled with the first URL in the
	 * active selection or the current cursor line.
	 */
	openFetchedPrompt() {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		let prefill = "";
		if (view) {
			const selection = view.editor.getSelection();
			const line = view.editor.getLine(view.editor.getCursor().line);
			prefill = firstUrlIn(selection) || firstUrlIn(line);
		}
		new UrlPromptModal(
			this.app,
			prefill,
			(url) => {
				this.openFetchedCopy(url).catch(() => {});
			},
			{ title: "Open local copy of URL", button: "Open" },
		).open();
	}

	/**
	 * Bind the optional external-link click interception to the active
	 * markdown view. The handler checks the setting at click time, so a
	 * settings toggle needs no rebind. Off by default: it replaces
	 * opening the browser with resolve-then-open-or-queue.
	 */
	bindClickInterception() {
		this.unbindClicks();
		if (!this.settings.queueOnLinkClick) return;
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (!view?.contentEl) return;
		const handler = (/** @type {MouseEvent} */ event) => {
			// A modifier click keeps the native open-in-browser path.
			if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
				return;
			}
			const target = /** @type {HTMLElement | null} */ (event.target);
			const anchor = target?.closest?.("a.external-link, a[href]");
			const href = anchor?.getAttribute?.("href") ?? "";
			const url = firstUrlIn(href);
			if (!url) return;
			event.preventDefault();
			event.stopPropagation();
			return this.onLinkClick(url, view.file).catch(() => {});
		};
		view.contentEl.addEventListener("click", handler, true);
		this.clickDetachers.push(() =>
			view.contentEl.removeEventListener("click", handler, true),
		);
	}

	/**
	 * Detach every click-interception listener.
	 */
	unbindClicks() {
		for (const detach of this.clickDetachers) detach();
		this.clickDetachers = [];
	}

	// -------------------------------------------------------- open fetched

	/**
	 * Re-read `var/cache/url.tsv` into the synchronous row cache. Menu
	 * builders are synchronous, so the cache decides which single action
	 * a URL offers (§4). Every click-time action still re-reads the
	 * table, so a stale cache degrades to the honest notices, never a
	 * wrong write.
	 */
	async refreshRowCache() {
		const text = await this.backend.readText(URL_TSV_PATH).catch(() => "");
		this.rowCache = new Map(
			parseUrlTsv(text).rows.map((row) => [row.hash, row]),
		);
	}

	/**
	 * One vault event for the table path. Gateway mode has no vault
	 * path and relies on the leaf-change and queue-time refreshes
	 * instead.
	 *
	 * @param {string} path
	 */
	onVaultPathEvent(path) {
		const vaultPath = this.backend?.vaultPath?.(URL_TSV_PATH);
		if (vaultPath && vaultPath === path) this.refreshRowCache();
	}

	/**
	 * Extend an external-URL context menu with the one Volvelle action
	 * the table state offers (§5.2 cue semantics): `Open local copy` for
	 * a saved URL, a disabled `Fetch pending` marker for prio 8,
	 * `Request fetch` for a miss or tombstone (the §5.8 re-enqueue).
	 * Shared by `editor-menu` (selection or cursor line) and `url-menu`
	 * (long-press and right-click on a rendered link). The item acts on
	 * the cache state; the click-time action re-reads the table, so a
	 * stale cache notices honestly instead of writing wrongly.
	 *
	 * @param {import('obsidian').Menu} menu
	 * @param {string} url
	 */
	extendUrlMenu(menu, url) {
		const target = firstUrlIn(url ?? "");
		if (!target) return;
		const normalized = this.normalize(target);
		if (!normalized.ok) return;
		const { urlHash } = normalized.value;
		const row = this.rowCache.get(urlHash);
		if (row && row.prio >= 1 && row.prio <= 4) {
			menu.addItem((item) => {
				item
					.setTitle("Open local copy")
					.setIcon("book-open")
					.onClick(() => this.openFetchedCopy(target).catch(() => {}));
			});
			return;
		}
		if (row?.prio === 8) {
			menu.addItem((item) => {
				item.setTitle("Fetch pending").setIcon("hourglass").setDisabled(true);
			});
			return;
		}
		menu.addItem((item) => {
			item
				.setTitle("Request fetch")
				.setIcon("download")
				.onClick(() =>
					this.queueUrl(
						target,
						this.app.workspace.getActiveFile?.() ?? null,
					).catch(() => {}),
				);
		});
	}

	/**
	 * Classify one URL against `var/cache/url.tsv` (§4): `saved` (prio
	 * 1-4, a local target exists), `pending` (prio 8), `tombstone`
	 * (prio 9), or `miss`. The click path acts on every state; the
	 * command and menu paths only open.
	 *
	 * @param {string} rawUrl
	 * @returns {Promise<{ state: "saved" | "pending" | "tombstone" | "miss", row: UrlRow | null, url: string }>}
	 */
	async resolveSaved(rawUrl) {
		const normalized = this.normalize(rawUrl);
		if (!normalized.ok) {
			return { state: "miss", row: null, url: "" };
		}
		const { url, urlHash } = normalized.value;
		const table = parseUrlTsv(
			await this.backend.readText(URL_TSV_PATH).catch(() => ""),
		);
		const row = lookupRow(table.rows, urlHash);
		if (!row) return { state: "miss", row: null, url };
		if (row.prio >= 1 && row.prio <= 4) return { state: "saved", row, url };
		if (row.prio === 8) return { state: "pending", row, url };
		return { state: "tombstone", row, url };
	}

	/**
	 * Open one saved row's target in Obsidian. Vault mode opens
	 * natively; a gateway target lives outside the vault and surfaces
	 * its path instead. A stale row (GC lag, vault sync behind) notices
	 * rather than letting `openLinkText` create an empty file.
	 *
	 * @param {UrlRow} row
	 * @returns {Promise<boolean>} whether the target opened
	 */
	async openSavedTarget(row) {
		const vaultPath = this.backend.vaultPath(row.target);
		if (vaultPath === null) {
			new Notice(`Saved outside the vault: ${row.target}`);
			return false;
		}
		if (!(await this.backend.exists(row.target))) {
			new Notice(`Saved file missing: ${row.target}`);
			return false;
		}
		await this.app.workspace.openLinkText(vaultPath, "", false);
		return true;
	}

	/**
	 * Open the fetched copy of one URL: resolve the table, open the
	 * saved target, and notice honestly on pending, tombstone, and miss.
	 * The command and menu path; the click path falls through to
	 * queueing instead (§5.8: the tombstone retry re-enqueues).
	 *
	 * @param {string} rawUrl
	 * @returns {Promise<boolean>} whether a target opened
	 */
	async openFetchedCopy(rawUrl) {
		const resolved = await this.resolveSaved(rawUrl);
		if (resolved.state === "saved" && resolved.row) {
			return this.openSavedTarget(resolved.row);
		}
		if (resolved.state === "pending") {
			new Notice("Fetch pending");
			return false;
		}
		new Notice(
			resolved.url ? `Not fetched yet: ${resolved.url}` : "Not fetched yet",
		);
		return false;
	}

	/**
	 * One intercepted link click, resolved against `var/cache/url.tsv`:
	 * a saved URL opens its fetched copy, a pending URL reports its
	 * state, and a tombstone or miss queues the fetch (§5.8).
	 *
	 * @param {string} rawUrl
	 * @param {import('obsidian').TFile | null} fromFile - Active note.
	 */
	async onLinkClick(rawUrl, fromFile) {
		const resolved = await this.resolveSaved(rawUrl);
		if (resolved.state === "saved" && resolved.row) {
			await this.openSavedTarget(resolved.row);
			return;
		}
		if (resolved.state === "pending") {
			new Notice("Fetch pending");
			return;
		}
		await this.queueUrl(rawUrl, fromFile);
	}

	// ------------------------------------------------------------ queueing

	/**
	 * Queue one URL: normalize, deduplicate against url.tsv, write the
	 * spool job, insert the PENDING row, and show the reversible notice.
	 *
	 * @param {string} rawUrl
	 * @param {import('obsidian').TFile | null} fromFile - Active note.
	 * @returns {Promise<{ seq: number, jobPath: string, urlHash: string } | null>}
	 */
	async queueUrl(rawUrl, fromFile) {
		const normalized = this.normalize(rawUrl);
		if (!normalized.ok) {
			new Notice(normalized.reason);
			return null;
		}
		const { url: canonical, urlHash } = normalized.value;

		const table = parseUrlTsv(
			await this.backend.readText(URL_TSV_PATH).catch(() => ""),
		);
		const existing = lookupRow(table.rows, urlHash);
		if (existing && existing.prio >= 1 && existing.prio <= 4) {
			new Notice(`Already saved: ${existing.target}`);
			return null;
		}
		if (existing?.prio === 8) {
			new Notice("Already queued for fetch");
			return null;
		}
		// Prio 9 falls through: the §5.8 retry path re-enqueues the fetch.

		const pending = (await this.backend.list(FETCH_ROUTE)).filter(
			(name) => name.endsWith(".msg") && name !== ".seq",
		);
		if (pending.length >= MSG_MAX_PENDING) {
			new Notice(`Spool route full (${MSG_MAX_PENDING} pending)`);
			return null;
		}

		const seq = await this.nextSeq();
		const jobPath = `${FETCH_ROUTE}/${seqFileName(seq)}`;
		const message = serializeMsgFile({
			schema: "reader/fetch",
			id: urlHash,
			url: canonical,
			kind: "article",
			state: "NEW",
			created_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
			...(fromFile ? { from_doc: fromFile.path } : {}),
			from_date: new Date().toISOString().slice(0, 10),
			origin_node: this.settings.originNode,
		});
		if (!message.ok) {
			new Notice(message.reason);
			return null;
		}

		await this.backend.mkdir(FETCH_ROUTE);
		await this.backend.writeText(jobPath, message.value);
		const updated = upsertRow(table.rows, urlHash, 8, `PENDING:${urlHash}`);
		await this.backend.mkdir("var/cache");
		await this.backend.writeText(URL_TSV_PATH, renderUrlTsv(updated));
		await this.refreshRowCache();

		const hasSpooler = await this.backend.exists("spool/ctl");
		this.lastQueue = { jobPath, urlHash, previous: existing };
		this.noticeQueued(hasSpooler);
		return { seq, jobPath, urlHash };
	}

	/**
	 * @param {string} rawUrl
	 * @returns {{ ok: true, value: { url: string, urlHash: string } } | { ok: false, reason: string }}
	 */
	normalize(rawUrl) {
		if (typeof rawUrl !== "string" || rawUrl.trim() === "") {
			return { ok: false, reason: "Invalid URL" };
		}
		try {
			return { ok: true, value: normalizeUrl(rawUrl) };
		} catch {
			return { ok: false, reason: `Invalid URL: ${rawUrl.trim()}` };
		}
	}

	/**
	 * Next eight-digit sequence number; the counter persists in the
	 * route's `.seq` dotfile (utility.md §7.6). Gaps are fine: sequences
	 * must be unique, not dense.
	 *
	 * @returns {Promise<number>}
	 */
	async nextSeq() {
		const raw = await this.backend
			.readText(`${FETCH_ROUTE}/.seq`)
			.catch(() => null);
		const current = raw === null ? Number.NaN : Number.parseInt(raw.trim(), 10);
		const next = Number.isFinite(current) && current >= 0 ? current + 1 : 1;
		await this.backend.mkdir(FETCH_ROUTE);
		await this.backend.writeText(`${FETCH_ROUTE}/.seq`, `${next}\n`);
		return next;
	}

	/**
	 * The reversible notice (§5.8): `Queued via spool`, or
	 * `[ QUEUED: NO SPOOLER ]` when `spool/ctl` is absent. While visible,
	 * Undo deletes the job and restores the table row.
	 *
	 * @param {boolean} hasSpooler
	 */
	noticeQueued(hasSpooler) {
		const fragment = document.createDocumentFragment();
		fragment.append(hasSpooler ? "Queued via spool" : "[ QUEUED: NO SPOOLER ]");
		const undo = document.createElement("button");
		undo.textContent = "Undo";
		/** @type {Notice | undefined} */
		let notice;
		undo.addEventListener("click", () => {
			notice?.hide();
			this.undoLast();
		});
		// The button joins the fragment before the Notice consumes it: a
		// DocumentFragment empties itself when attached, so late appends
		// would never render.
		fragment.append(undo);
		notice = new Notice(fragment, NOTICE_TIMEOUT_MS);
	}

	/**
	 * Undo the last queue action: remove the spool job (when it has not
	 * drained yet) and restore the previous url.tsv state (drop the
	 * PENDING row, or put back the tombstone it replaced).
	 */
	async undoLast() {
		const last = this.lastQueue;
		if (!last) return;
		this.lastQueue = null;
		const drained = !(await this.backend.exists(last.jobPath));
		if (!drained) {
			await this.backend.remove(last.jobPath);
		}
		const table = parseUrlTsv(
			await this.backend.readText(URL_TSV_PATH).catch(() => ""),
		);
		const rows = last.previous
			? upsertRow(
					table.rows,
					last.urlHash,
					last.previous.prio,
					last.previous.target,
				)
			: removeRow(table.rows, last.urlHash);
		await this.backend.writeText(URL_TSV_PATH, renderUrlTsv(rows));
		await this.refreshRowCache();
		new Notice(
			drained
				? "Job already drained; the queue row was reverted"
				: "Fetch cancelled",
		);
	}
}

/**
 * URL prompt modal. Enter or the button submits; Escape closes (Modal
 * default) and submits nothing. Title and button come from the caller:
 * queueing and open-fetched-copy share the shape.
 */
class UrlPromptModal extends Modal {
	/**
	 * @param {import('obsidian').App} app
	 * @param {string} prefill
	 * @param {(url: string) => void} onSubmit
	 * @param {{ title?: string, button?: string }} [options]
	 */
	constructor(app, prefill, onSubmit, options = {}) {
		super(app);
		this.prefill = prefill;
		this.onSubmit = onSubmit;
		this.title = options.title ?? "Queue URL for later reading";
		this.button = options.button ?? "Queue";
	}

	onOpen() {
		this.contentEl.createEl("h2", { text: this.title });
		const input = this.contentEl.createEl("input", {
			type: "text",
			placeholder: "https://example.com/article",
		});
		input.value = this.prefill;
		input.addEventListener("keydown", (event) => {
			if (event.key === "Enter") {
				event.preventDefault();
				this.close();
				this.onSubmit(input.value);
			}
		});
		const button = this.contentEl.createEl("button", { text: this.button });
		button.addEventListener("click", () => {
			this.close();
			this.onSubmit(input.value);
		});
		input.focus();
	}

	onClose() {
		this.contentEl.empty();
	}
}

/**
 * Settings tab.
 */
class VolvelleFetchUrlSettingTab extends PluginSettingTab {
	/**
	 * @param {import('obsidian').App} app
	 * @param {VolvelleFetchUrlPlugin} plugin
	 */
	constructor(app, plugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display() {
		const { containerEl } = this;
		containerEl.empty();
		new Setting(containerEl)
			.setName("Working root")
			.setDesc(
				"Directory that holds the Volvelle file contracts (spool/, var/cache/url.tsv). Default: the vault root. Desktop with a local gateway: an absolute path to the gateway working root. Mobile: a vault-relative folder.",
			)
			.addText((text) =>
				text
					.setPlaceholder("~/volvelle or notes/volvelle")
					.setValue(this.plugin.settings.workingRoot)
					.onChange(async (value) => {
						this.plugin.settings.workingRoot = value.trim();
						await this.plugin.saveSettings();
						this.plugin.rebuildBackend();
					}),
			);
		new Setting(containerEl)
			.setName("Origin node")
			.setDesc(
				"Name stamped as origin_node on spool jobs, so replies find their way back to this device.",
			)
			.addText((text) =>
				text
					.setPlaceholder("obsidian")
					.setValue(this.plugin.settings.originNode)
					.onChange(async (value) => {
						this.plugin.settings.originNode = value.trim() || "obsidian";
						await this.plugin.saveSettings();
					}),
			);
		new Setting(containerEl)
			.setName("Open or queue on link click")
			.setDesc(
				"A left click on an external link opens the fetched copy when the cache holds one, reports a pending fetch, and queues the URL otherwise. A click with a modifier key still opens the browser. Default: off.",
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.queueOnLinkClick)
					.onChange(async (value) => {
						this.plugin.settings.queueOnLinkClick = value;
						await this.plugin.saveSettings();
						this.plugin.bindClickInterception();
					}),
			);
	}
}

// Exported for tests; not part of the plugin surface.
export {
	createBackend,
	NodeBackend,
	VaultBackend,
} from "../../../lib/backend.js";
