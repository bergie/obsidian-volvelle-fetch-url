// Keeps the Obsidian plugin manifest in lockstep with package.json.
// Runs from the npm `version` lifecycle script, so the release tag,
// package.json, and the root manifest.json always agree.

import fs from "node:fs";

const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
const manifestPath = "manifest.json";
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

if (manifest.version === pkg.version) {
	console.log(`manifest.json already at ${pkg.version}`);
} else {
	manifest.version = pkg.version;
	fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
	console.log(`manifest.json synced to ${pkg.version}`);
}
