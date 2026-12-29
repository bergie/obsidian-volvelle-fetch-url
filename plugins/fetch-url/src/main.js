/**
 * Volvelle Fetch URL for Obsidian (docs/platform_obsidian.md, plugin
 * inventory). Queues an arbitrary URL from the editor into the Volvelle
 * deferred-fetch pipeline: reader.md §4 normalization, one
 * `spool/out/fetch/<seq>.msg` job (§9.1), one PENDING `url.tsv` row (§4),
 * and a reversible notice (§5.8). The plugin never fetches anything
 * itself: ROMs request, gateways fetch (utility.md §7.6).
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
			{ workingRoot: "", originNode: "obsidian" },
			await this.loadData(),
		);
		/** @type {ReturnType<typeof createBackend>} */
		this.backend = createBackend(this.app, this.settings);
		/** @type {QueuedJob | null} */
		this.lastQueue = null;

		this.addCommand({
			id: "queue-url-fetch",
			name: "Queue URL for later reading",
			icon: "download",
			callback: () => this.openPrompt(),
		});

		this.addSettingTab(new VolvelleFetchUrlSettingTab(this.app, this));
	}

	/**
	 * Rebuild the backend after a settings change.
	 */
	rebuildBackend() {
		this.backend = createBackend(this.app, this.settings);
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
		new QueueUrlModal(this.app, prefill, (url) => {
			this.queueUrl(url, view?.file ?? null).catch(() => {});
		}).open();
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
		new Notice(
			drained
				? "Job already drained; the queue row was reverted"
				: "Fetch cancelled",
		);
	}
}

/**
 * URL prompt modal. Enter or the button submits; Escape closes (Modal
 * default) and queues nothing.
 */
class QueueUrlModal extends Modal {
	/**
	 * @param {import('obsidian').App} app
	 * @param {string} prefill
	 * @param {(url: string) => void} onSubmit
	 */
	constructor(app, prefill, onSubmit) {
		super(app);
		this.prefill = prefill;
		this.onSubmit = onSubmit;
	}

	onOpen() {
		this.contentEl.createEl("h2", { text: "Queue URL for later reading" });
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
		const button = this.contentEl.createEl("button", { text: "Queue" });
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
	}
}

// Exported for tests; not part of the plugin surface.
export {
	createBackend,
	NodeBackend,
	VaultBackend,
} from "../../../lib/backend.js";
