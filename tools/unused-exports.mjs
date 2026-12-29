// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "espree";

// Complement Knip's module graph for entry points and namespace imports.
// Only flag named declarations whose identifier never occurs in a second
// file. Keep quoted property names for dynamic consumers, excluding test titles.
const declaration = /^export\s+(?:async\s+)?(?:function|class|const|let|var)\s+([\w$]+)/gm;
const prose = /^\s*\/\*[\s\S]*?\*\/|^\s*\/\/.*|^\s*(?:it|test|describe)\(("[^"\n]*"|'[^'\n]*')/gm;

// These APIs explicitly support older modules or test instrumentation.
const compatibility = new Map([
	// Keep the tested reference implementation until server parity is established.
	["public_html/lib/core/graph.js", new Set(["globalGraph"])],
	["public_html/lib/core/people.js", new Set(["personByHandle"])],
	["public_html/lib/core/i18n.js", new Set(["setKnownMessageKeys"])],
	[
		"public_html/lib/core/session.js",
		new Set(["expStored", "setExpStored", "expOn", "applyExp", "setServerSessionPending", "setAuth"])
	]
]);

function candidates(files) {
	const entries = new Map();
	const runtimeReads = new Map();
	for (const [file, source] of files) {
		if (file.startsWith("tests/")) continue;
		for (const [, name] of source.matchAll(declaration)) {
			// A namesake elsewhere is ambiguous. Leave that case to Knip.
			entries.set(name, entries.has(name) ? null : file);
		}
	}
	for (const [file, source] of files) {
		if (file.startsWith("public_html/")) {
			for (const word of source.match(/[\w$]+/g) ?? []) {
				if (entries.has(word)) runtimeReads.set(word, (runtimeReads.get(word) ?? 0) + 1);
			}
		}
	}
	const isolated = [...entries].filter(
		([name, file]) =>
			file?.startsWith("public_html/") &&
			runtimeReads.get(name) === 1 &&
			!name.endsWith("ForTests") &&
			!compatibility.get(file)?.has(name)
	);
	for (const [file, source] of files) {
		for (const name of source.replaceAll(prose, " ").match(/[\w$]+/g) ?? []) {
			if (!entries.has(name) || entries.get(name) === file) continue;
			// A view entry needs a production caller, even if a test mounts it.
			if (
				file.startsWith("tests/") &&
				/^view[A-Z]/.test(name) &&
				entries.get(name)?.startsWith("public_html/views/")
			) {
				continue;
			}
			entries.delete(name);
		}
	}
	return new Map([...entries, ...isolated]);
}

// Forwarded names should serve application code. Tests can import the
// defining module directly. A namespace import can read any member.
function forwardedOnlyToTests(files) {
	const pending = new Map();
	const browser = [...files].filter(([file]) => file.startsWith("public_html/"));
	for (const [file, source] of browser) {
		if (!/^export\s*\{/m.test(source)) continue;
		const { body } = parse(source, { ecmaVersion: "latest", sourceType: "module", loc: true });
		const names = new Map();
		for (const node of body) {
			if (node.type !== "ExportNamedDeclaration") continue;
			for (const spec of node.specifiers) names.set(spec.exported.name, spec.loc.start.line);
		}
		pending.set(file, names);
	}
	for (const [file, source] of browser) {
		for (const [, bindings, path] of source.matchAll(
			/^(?:import|export)\s+([^;"']+?)\s+from\s+["']([^"']+)["']/gm
		)) {
			const names = pending.get(join(dirname(file), path));
			if (!names) continue;
			if (bindings.includes("*")) names.clear();
			for (const word of bindings.match(/\w+/g) ?? []) names.delete(word);
		}
		// Lazy consumers access members after loading the module.
		for (const [, path] of source.matchAll(/\bimport\(["']([^"']+)["']\)/g)) {
			const names = pending.get(join(dirname(file), path));
			if (names) for (const word of source.match(/\w+/g) ?? []) names.delete(word);
		}
	}
	return [...pending].flatMap(([file, names]) => [...names].map(([name, line]) => ({ file, name, line })));
}

export function unusedExports(files) {
	const findings = forwardedOnlyToTests(files);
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
