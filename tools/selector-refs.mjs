// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Literal class attributes, helper arguments, className and classList values.
// Treat space-separated BEM fragments as class lists, not arbitrary prose.
function collectClasses(source, classes) {
	for (const match of source.matchAll(/\bclass(?:Name)?\s*[:=]\s*["'`]([^"'`\n]*)/g)) {
		for (const word of match[1].match(/[\w-]+/g) ?? []) classes.add(word);
	}
	for (const match of source.matchAll(/["'`]([\w -]+)(?:["'`]|\$\{)/g)) {
		const value = match[1].trim();
		if (!value.includes(" ") || /--|__/.test(value)) {
			for (const word of value.split(/ +/)) classes.add(word);
		}
	}
}

// The digest endpoint emits markup that never appears in browser source.
export function references() {
	const files = readdirSync("public_html", { recursive: true })
		.filter((file) => /\.(?:html|js|css)$/.test(file))
		.map((file) => join("public_html", file));
	files.push("proxy/backend/digests.py");
	const classes = new Set();
	const words = new Set();
	const tokens = new Set();
	for (const file of files) {
		const source = readFileSync(file, "utf8");
		if (file.endsWith(".css")) {
			for (const match of source.matchAll(/var\(\s*(--[\w-]+)/g)) tokens.add(match[1]);
		} else {
			collectClasses(source, classes);
			for (const word of source.match(/[\w-]+/g) ?? []) words.add(word);
		}
	}
	return { classes, words, tokens };
}

// The maintainer chip in tool-health-summary.js has a closed tone set.
// Other dynamic families (e.g. health-score) can include API values.
const closedModifiers = new Map([["health-chip", new Set(["good", "risk", "watch"])]]);
export function hasClass(classes, value) {
	if (classes.has(value)) return true;
	const modifier = value.indexOf("--");
	if (modifier <= 0 || !classes.has(value.slice(0, modifier + 2))) return false;
	return closedModifiers.get(value.slice(0, modifier))?.has(value.slice(modifier + 2)) ?? true;
}

// Fast preflight for simple selectors. Stylelint parses full selector syntax.
function* missing(css, { classes, words }) {
	const code = css.replaceAll(/\/\*[\s\S]*?\*\//g, (comment) => comment.replaceAll(/[^\n]/g, " "));
	for (const block of code.matchAll(/[^{};]+[{};]/g)) {
		if (!block[0].endsWith("{")) continue;
		for (const match of block[0].matchAll(/\.([a-zA-Z_][\w-]*)|\[(data-[\w-]+)/g)) {
			const [, name, attribute] = match;
			if (name ? hasClass(classes, name) : words.has(attribute)) continue;
			yield `${code.slice(0, block.index + match.index).split("\n").length}: ${name ? `.${name}` : `[${attribute}]`}`;
		}
	}
}

function selfTest() {
	const classes = new Set();
	collectClasses('text("parity views"); <i class="live health-chip-- toast--">', classes);
	const words = new Set(["data-live"]);
	const css = [
		".live:where([data-live]) { background: url(logo.svg); }",
		".toast--warning, .health-chip--good { color: red; }",
		"/* .ignored */ .views, .health-chip--unknown, :where([data-stale]) {}"
	].join("\n");
	assert.deepEqual(
		[...missing(css, { classes, words })],
		["3: .views", "3: .health-chip--unknown", "3: [data-stale]"]
	);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	selfTest();
	const index = references();
	for (const file of readdirSync("public_html/styles", { recursive: true })) {
		if (!file.endsWith(".css")) continue;
		const path = join("public_html/styles", file);
		for (const finding of missing(readFileSync(path, "utf8"), index)) {
			console.error(`${path}:${finding}`);
			process.exitCode = 1;
		}
	}
}
