// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync, readdirSync } from "node:fs";

export function checkBrowserFiles(check) {
	const root = "public_html";
	for (const file of readdirSync(root, { recursive: true }).sort()) {
		if (!file.endsWith(".js")) continue;
		for (const error of check(file, readFileSync(`${root}/${file}`, "utf8"))) {
			console.error(error);
			process.exitCode = 1;
		}
	}
}
