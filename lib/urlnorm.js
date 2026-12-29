/**
 * Canonical URL normalization (reader.md §4) and the FNV-1a 64 url_hash.
 * Vendored from volvelle-gateway components/NormalizeUrl.js at commit
 * 92b1f3d (SPDX-License-Identifier: EUPL-1.2). The rules and constants
 * stay pinned: `<url_hash>` is the canonical identity of an article in
 * `var/cache/url.tsv`, the spool job `id`, and the gateway content pool,
 * so a drift here would fork the store. The shared vectors
 * (spec/NormalizeUrl.rec, same source commit) guard the drift.
 *
 * `bon://` links normalize to their https:// twin before hashing
 * (reader.md §3.3, §5.8); that pre-step is host-side (normalizeUrl), and
 * read.rom does the same.
 */

const TRACKING_PREFIXES = ["utm_"];

const TRACKING_PARAMS = ["fbclid", "gclid", "mc_cid", "mc_eid"];

const FNV_BASIS = 0xcbf29ce484222325n;

const FNV_PRIME = 0x100000001b3n;

const FNV_MASK = 0xffffffffffffffffn;

/**
 * Compute the 64-bit FNV-1a hash of a string, rendered as 16 lowercase
 * hex characters (reader.md §4 and §11.3).
 *
 * @param {string} text
 * @returns {string}
 */
export function fnv1a64(text) {
	let hash = FNV_BASIS;
	for (const byte of new TextEncoder().encode(text)) {
		hash ^= BigInt(byte);
		hash = (hash * FNV_PRIME) & FNV_MASK;
	}
	return hash.toString(16).padStart(16, "0");
}

/**
 * Canonicalize a URL per reader.md §4: lowercase scheme and host, strip
 * the fragment, strip tracking query parameters, and remove the trailing
 * slash unless the path is the root. Remaining query parameters keep
 * their original order.
 *
 * @param {string} url
 * @returns {string}
 */
export function canonicalizeUrl(url) {
	const parsed = new URL(url);
	parsed.hash = "";
	const keep = [...parsed.searchParams].filter(
		([name]) =>
			!TRACKING_PARAMS.includes(name) &&
			!TRACKING_PREFIXES.some((prefix) => name.startsWith(prefix)),
	);
	parsed.search = "";
	for (const [name, value] of keep) {
		parsed.searchParams.append(name, value);
	}
	let pathname = parsed.pathname;
	if (pathname.length > 1 && pathname.endsWith("/")) {
		pathname = pathname.slice(0, -1);
	}
	const search = parsed.search;
	// Non-special schemes (gemini://) have a null Web origin, so rebuild
	// from protocol and host instead of URL.origin. WHATWG also keeps the
	// opaque host of non-special schemes case-preserved, so lowercase the
	// host here (reader.md §4: lowercase scheme and host)
	if (!parsed.host) {
		return `${parsed.protocol}${pathname}${search}`;
	}
	return `${parsed.protocol}//${parsed.host.toLowerCase()}${pathname}${search}`;
}

/**
 * Normalize a pasted URL the way the reader queue path does: trim, unwrap
 * `bon://` to its https:// twin (reader.md §3.3), then canonicalize and
 * hash. Throws on invalid input; callers degrade to a notice (app.md
 * §7.5).
 *
 * @param {string} url
 * @returns {{ url: string, urlHash: string }}
 */
export function normalizeUrl(url) {
	const raw = url.trim();
	const unwrapped = raw.toLowerCase().startsWith("bon://")
		? `https://${raw.slice(6)}`
		: raw;
	const canonical = canonicalizeUrl(unwrapped);
	return { url: canonical, urlHash: fnv1a64(canonical) };
}
