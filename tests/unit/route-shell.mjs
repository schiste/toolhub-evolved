// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const html = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../public_html/index.html"), "utf8");

export function shellScript(selector, source = html) {
	const page = new DOMParser().parseFromString(source, "text/html");
	const matches = page.querySelectorAll(selector);
	assert.equal(matches.length, 1, `expected exactly one ${selector}`);
	return matches[0].textContent;
}

export function routeHints() {
	return JSON.parse(shellScript('script#route-hints[type="application/json"]'));
}
