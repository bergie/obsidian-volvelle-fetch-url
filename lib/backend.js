/**
 * Working-root backend (docs/platform_obsidian.md, storage topology).
 * Mirrors the backend split of obsidian-volvelle-progress
 * (plugins/progress/src/main.js); the file contracts are byte-identical
 * in both modes, and the same semantics (sandboxed paths, listing shape,
 * temp+rename writes, removal) are exercised by both repositories' suites.
 *
 * Gateway mode (desktop, Node present, absolute working root set) uses
 * Node fs. Vault mode (default, and always on mobile) uses the vault
 * adapter. The mode picks the backend only.
 */

/**
 * Electron exposes CommonJS `require` in the renderer; Capacitor mobile
 * does not. The bundle keeps `node:*` external, so this resolves against
 * Electron's Node at runtime and returns null on mobile (vault mode).
 *
 * @returns {NodeRequire | null}
 */
function nodeRequire() {
	try {
		return typeof require === "function" ? require : null;
	} catch {
		return null;
	}
}

/**
 * Vault mode backend. `root` is a vault-relative directory ("" is the
 * vault root). All paths are POSIX-style vault paths.
 */
class VaultBackend {
	/**
	 * @param {import('obsidian').DataAdapter} adapter
	 * @param {string} root
	 */
	constructor(adapter, root) {
		this.adapter = adapter;
		this.root = root.replace(/^\/+|\/+$/g, "");
		this.mode = "vault";
	}

	/**
	 * @param {string} p
	 * @returns {string}
	 */
	resolve(p) {
		return this.root ? `${this.root}/${p}` : p;
	}

	/**
	 * Vault path a target resolves to, so host APIs (`openLinkText`)
	 * can open it. Vault targets are always in the vault.
	 *
	 * @param {string} p
	 * @returns {string}
	 */
	vaultPath(p) {
		return this.resolve(p);
	}

	/**
	 * @param {string} p
	 * @returns {Promise<boolean>}
	 */
	async exists(p) {
		return this.adapter.exists(this.resolve(p));
	}

	/**
	 * @param {string} p
	 * @returns {Promise<{mtime: number, size: number} | null>}
	 */
	async stat(p) {
		try {
			const stat = await this.adapter.stat(this.resolve(p));
			return stat ? { mtime: stat.mtime, size: stat.size } : null;
		} catch {
			return null;
		}
	}

	/**
	 * @param {string} p
	 * @returns {Promise<Uint8Array>}
	 */
	async readBinary(p) {
		const buffer = await this.adapter.readBinary(this.resolve(p));
		return new Uint8Array(buffer);
	}

	/**
	 * @param {string} p
	 * @returns {Promise<string>}
	 */
	async readText(p) {
		return this.adapter.read(this.resolve(p));
	}

	/**
	 * @param {string} p
	 * @param {string} text
	 * @returns {Promise<void>}
	 */
	async writeText(p, text) {
		await this.adapter.write(this.resolve(p), text);
	}

	/**
	 * @param {string} p
	 * @returns {Promise<void>}
	 */
	async mkdir(p) {
		const parts = this.resolve(p).split("/").filter(Boolean);
		let current = "";
		for (const part of parts) {
			current = current ? `${current}/${part}` : part;
			if (!(await this.adapter.exists(current))) {
				await this.adapter.mkdir(current);
			}
		}
	}

	/**
	 * @param {string} p
	 * @returns {Promise<string[]>}
	 */
	async list(p) {
		try {
			const listing = await this.adapter.list(this.resolve(p));
			return listing.files.map((f) => f.split("/").pop() ?? "");
		} catch {
			return [];
		}
	}

	/**
	 * @param {string} p
	 * @returns {Promise<void>}
	 */
	async remove(p) {
		await this.adapter.remove(this.resolve(p));
	}
}

/**
 * Gateway mode backend: Node fs at an absolute working root. Writes go
 * through temp + rename (utility.md §7.6 atomic-write convention).
 */
class NodeBackend {
	/**
	 * @param {typeof import('node:fs')} fs
	 * @param {typeof import('node:path')} path
	 * @param {string} root
	 */
	constructor(fs, path, root) {
		this.fs = fs;
		this.path = path;
		this.root = root;
		this.mode = "gateway";
	}

	/**
	 * @param {string} p
	 * @returns {string}
	 */
	resolve(p) {
		return this.path.join(this.root, p);
	}

	/**
	 * Gateway targets live at an absolute path outside the vault, so no
	 * vault path exists and host APIs cannot open them natively.
	 *
	 * @param {string} _p
	 * @returns {null}
	 */
	vaultPath(_p) {
		return null;
	}

	/**
	 * @param {string} p
	 * @returns {Promise<boolean>}
	 */
	async exists(p) {
		try {
			await this.fs.promises.access(this.resolve(p));
			return true;
		} catch {
			return false;
		}
	}

	/**
	 * @param {string} p
	 * @returns {Promise<{mtime: number, size: number} | null>}
	 */
	async stat(p) {
		try {
			const stat = await this.fs.promises.stat(this.resolve(p));
			return { mtime: stat.mtimeMs, size: stat.size };
		} catch {
			return null;
		}
	}

	/**
	 * @param {string} p
	 * @returns {Promise<Uint8Array>}
	 */
	async readBinary(p) {
		return this.fs.promises.readFile(this.resolve(p));
	}

	/**
	 * @param {string} p
	 * @returns {Promise<string>}
	 */
	async readText(p) {
		return this.fs.promises.readFile(this.resolve(p), "utf8");
	}

	/**
	 * @param {string} p
	 * @param {string} text
	 * @returns {Promise<void>}
	 */
	async writeText(p, text) {
		const target = this.resolve(p);
		const tmp = `${target}.tmp-${Date.now()}`;
		await this.fs.promises.writeFile(tmp, text, "utf8");
		await this.fs.promises.rename(tmp, target);
	}

	/**
	 * @param {string} p
	 * @returns {Promise<void>}
	 */
	async mkdir(p) {
		await this.fs.promises.mkdir(this.resolve(p), { recursive: true });
	}

	/**
	 * @param {string} p
	 * @returns {Promise<string[]>}
	 */
	async list(p) {
		try {
			const entries = await this.fs.promises.readdir(this.resolve(p), {
				withFileTypes: true,
			});
			return entries.filter((e) => e.isFile()).map((e) => e.name);
		} catch {
			return [];
		}
	}

	/**
	 * @param {string} p
	 * @returns {Promise<void>}
	 */
	async remove(p) {
		try {
			await this.fs.promises.unlink(this.resolve(p));
		} catch {
			// already gone
		}
	}
}

/**
 * Pick the backend per docs/platform_obsidian.md: Node with an absolute
 * working-root setting (including `~` and Windows drive forms) means
 * gateway mode; otherwise vault mode with a vault-relative root
 * (default: the vault root). A relative root stays vault mode even on
 * desktop, matching the setting's description.
 *
 * @param {import('obsidian').App} app
 * @param {{workingRoot: string}} settings
 * @returns {VaultBackend | NodeBackend}
 */
function createBackend(app, settings) {
	const raw = settings.workingRoot.trim();
	const req = nodeRequire();
	const absolute =
		raw.startsWith("/") || raw.startsWith("~") || /^[A-Za-z]:[\\/]/.test(raw);
	if (raw && absolute && req) {
		const fs = /** @type {typeof import('node:fs')} */ (req("node:fs"));
		const path = /** @type {typeof import('node:path')} */ (req("node:path"));
		const os = /** @type {typeof import('node:os')} */ (req("node:os"));
		const root = raw.startsWith("~")
			? raw.replace(/^~(?=\/|$)/, os.homedir())
			: raw;
		return new NodeBackend(fs, path, root);
	}
	return new VaultBackend(app.vault.adapter, raw);
}

export { createBackend, NodeBackend, VaultBackend };
