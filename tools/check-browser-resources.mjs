// SPDX-License-Identifier: GPL-3.0-or-later
import { readFileSync, readdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parse, VisitorKeys } from "espree";
import { checkBrowserFiles } from "./browser-sources.mjs";

export function resourceViolations(file, source) {
	if (
		!/createObjectURL|new\s+\w+Observer|\.\s*pipe\s*\(|function\s+(?:initCommandPalette|initLazyHealthPopovers)|class McpClient|INDEX\s*\[[^\]\n]+\]\s*=(?!=)/.test(
			source
		)
	) {
		return [];
	}
	const errors = [];
	function check(node, parent) {
		if (!node) return;
		function fail(message) {
			errors.push(`${file}:${node.loc.start.line} ${message}`);
		}
		const name = node.callee?.property?.name;
		if (name === "pipe") fail("use pipeline for stream teardown");
		if (name === "createObjectURL") {
			const key = parent.id?.name;
			const after = source.slice(node.end).replaceAll(/\s/g, "");
			if (!key || !after.includes(`finally{URL.revokeObjectURL(${key})`)) {
				fail("revoke the same blob URL in finally");
			}
		}
		if (
			node.type === "NewExpression" &&
			/^(?:Mutation|Intersection|Resize|Performance)Observer$/.test(node.callee.name)
		) {
			const owner = parent.id?.name ?? parent.left?.name;
			if (!owner || !source.includes(`${owner}.disconnect(`)) fail("disconnect the observer");
		}
		if (node.type === "FunctionDeclaration") {
			const body = source.slice(node.start, node.end);
			if (node.id?.name === "initCommandPalette" && (!body.includes("signal") || !body.includes(".abort("))) {
				fail("release old palette listeners");
			}
			if (node.id?.name === "initLazyHealthPopovers") {
				const delegated =
					/if\s*\(started\b/.test(body) &&
					/started\s*=\s*true/.test(body) &&
					/addEventListener\(\s*["']toggle["']/.test(body);
				if (!delegated || /\b(?:whenIdle|requestIdleCallback|setTimeout)\s*\(/.test(body)) {
					fail("register one health toggle listener without scheduling route-wide work");
				}
			}
		}
		if (node.type === "ClassDeclaration" && node.id?.name === "McpClient") {
			const body = source.slice(node.start, node.end);
			if (!body.includes("clearTimeout(") || !body.includes('on("close"')) {
				fail("bound child requests and drain on close");
			}
		}
		if (
			node.type === "AssignmentExpression" &&
			node.left.object?.name === "INDEX" &&
			!source.includes("INDEX_LIMIT")
		) {
			fail("bound retained tool records");
		}
		for (const key of VisitorKeys[node.type]) {
			const child = node[key];
			if (Array.isArray(child)) for (const item of child) check(item, node);
			else check(child, node);
		}
	}
	check(parse(source, { ecmaVersion: "latest", sourceType: "module", loc: true }));
	return errors;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	checkBrowserFiles(resourceViolations);
	for (const file of readdirSync("tools").filter((file) => file.endsWith(".mjs"))) {
		for (const issue of resourceViolations(file, readFileSync(`tools/${file}`, "utf8"))) {
			console.error(issue);
			process.exitCode = 1;
		}
	}
}
