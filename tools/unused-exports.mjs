// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "espree";

// Complement Knip's module graph for entry points and namespace imports.
// Only flag named declarations whose identifier never occurs in a second
// file. Keep quoted property names for dynamic consumers, excluding test titles.
const declaration = /^export\s+(?:async\s+)?(?:function|class|const|let|var)\s+([\w$]+)/gm;
const prose = /^\s*\/\*[\s\S]*?\*\/|^\s*\/\/.*|^\s*(?:it|test|describe)\(("[^"\n]*"|'[^'\n]*')/gm;

function candidates(files) {
	const entries = new Map();
	for (const [file, source] of files) {
		if (file.startsWith("tests/")) continue;
		for (const [, name] of source.matchAll(declaration)) {
			// A namesake elsewhere is ambiguous. Leave that case to Knip.
			entries.set(name, entries.has(name) ? null : file);
		}
	}
	for (const [file, source] of files) {
		for (const name of source.replaceAll(prose, " ").match(/[\w$]+/g) ?? []) {
			if (entries.has(name) && entries.get(name) !== file) entries.delete(name);
		}
	}
	return entries;
}

export function unusedExports(files) {
	const findings = [];
	const parsed = new Map();
	for (const [name, file] of candidates(files)) {
		if (!file) continue;
		// Avoid reporting sample declarations inside strings and comments.
		if (!parsed.has(file)) {
			parsed.set(file, parse(files.get(file), { ecmaVersion: "latest", sourceType: "module", loc: true }).body);
		}
		const node = parsed
			.get(file)
			.find(
				({ type, declaration: d }) =>
					type === "ExportNamedDeclaration" &&
					(d?.id?.name === name || d?.declarations?.some((item) => item.id.name === name))
			);
		if (node) findings.push({ file, name, line: node.loc.start.line });
	}
	return findings;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const files = ["public_html", "tools", "tests"].flatMap((root) =>
		readdirSync(root, { recursive: true })
			.filter((file) => /\.m?js$/.test(file))
			.map((file) => join(root, file))
	);
	const sources = new Map(files.map((file) => [file, readFileSync(file, "utf8")]));
	for (const { file, line, name } of unusedExports(sources)) {
		process.stderr.write(`${file}:${line}: unused export ${name}\n`);
		process.exitCode = 1;
	}
}
