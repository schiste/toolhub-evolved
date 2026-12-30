// SPDX-License-Identifier: GPL-3.0-or-later
import ts from "typescript";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const paths = process.argv.slice(2);
if (paths.length === 0) {
	for (const root of ["public_html", "types"]) {
		for (const name of readdirSync(root, { recursive: true }).sort()) {
			if (/\.[cm]?[jt]sx?$/.test(name)) paths.push(join(root, name));
		}
	}
}
let count = 0;
for (const path of paths) {
	const source = readFileSync(path, "utf8");
	for (const match of source.matchAll(
		/@ts-(?:ignore|nocheck|expect-error)\b|@type\s*\{[^}\n]+\}\s*\*\/\s*\(\s*\/\*\*\s*@type\s*\{unknown\}|as\s+unknown\s+as\b/g
	)) {
		const line = source.slice(0, match.index).split("\n").length;
		console.error(`${path}:${line}: unsafe type override`);
		count++;
	}
	if (!/\bany\b/.test(source)) continue;
	const js = /\.[cm]?js$/.test(path);
	const file = js ? null : ts.createSourceFile(path, source, ts.ScriptTarget.Latest, false);
	const lines = js ? ts.computeLineStarts(source) : null;
	const positions = new Set();
	function visit(node) {
		if (node.kind === ts.SyntaxKind.AnyKeyword) {
			const start = file ? node.getStart(file) : ts.skipTrivia(source, node.pos);
			if (positions.has(start)) return;
			positions.add(start);
			const { line, character } = file
				? file.getLineAndCharacterOfPosition(start)
				: ts.computeLineAndCharacterOfPosition(lines, start);
			console.error(`${path}:${line + 1}:${character + 1}: explicit any`);
		}
		// JS annotations live outside the normal syntax child list.
		for (const doc of node.jsDoc || []) visit(doc);
		ts.forEachChild(node, visit);
	}
	if (file) {
		visit(file);
	} else {
		for (const match of source.matchAll(/\/\*\*[\s\S]*?\*\//g)) {
			if (!/\bany\b/.test(match[0])) continue;
			const parsed = ts.parseIsolatedJSDocComment(source, match.index, match[0].length);
			if (parsed?.jsDoc) visit(parsed.jsDoc);
		}
	}
	count += positions.size;
}
if (count) process.exitCode = 1;
