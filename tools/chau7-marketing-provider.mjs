#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Small stdio MCP client used by the marketing changelog generator.
 *
 * It deliberately uses only the standard MCP JSON-RPC surface exposed by
 * Chau7. The hook passes the bounded release-note prompt on stdin; this
 * adapter returns only the completed agent output on stdout.
 */

import { McpClient } from "./marketing-bridge.mjs";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import process from "node:process";

const BRIDGE = process.env.TOOLHUB_CHAU7_MCP_BRIDGE || `${homedir()}/.chau7/bin/chau7-mcp-bridge`;
const AGENT_COMMAND = process.env.TOOLHUB_CHANGELOG_AGENT_COMMAND || "codex";
const TIMEOUT_MS = 180_000;
const POLL_MS = 2_000;
const DEBUG = process.env.TOOLHUB_CHANGELOG_PROVIDER_DEBUG === "1";

function debug(message) {
	if (DEBUG) process.stderr.write(`Chau7 marketing provider: ${message}\n`);
}

function readPrompt() {
	return new Promise((resolve, reject) => {
		let value = "";
		process.stdin.setEncoding("utf8");
		process.stdin.on("data", (chunk) => (value += chunk));
		process.stdin.on("end", () => resolve(value.trim()));
		process.stdin.on("error", reject);
	});
}

function resultText(result) {
	if (!result || !Array.isArray(result.content)) return "";
	return result.content
		.filter((item) => item?.type === "text")
		.map((item) => item.text || "")
		.join("\n");
}

function structuredOutput(result) {
	return typeof result?.structuredContent?.output === "string" ? result.structuredContent.output : "";
}

function findTabId(result) {
	const text = resultText(result);
	const match = text.match(/"tab_id"\s*:\s*"([^"]+)"/);
	return match?.[1] || result?.structuredContent?.tab_id || null;
}

function outputText(result) {
	const structured = structuredOutput(result);
	if (structured) return structured;
	const text = resultText(result);
	try {
		const parsed = JSON.parse(text);
		return parsed.output || text;
	} catch {
		return text;
	}
}

function hasBothSections(text) {
	return /<TECHNICAL>[\s\S]*<\/TECHNICAL>/i.test(text) && /<USER>[\s\S]*<\/USER>/i.test(text);
}

async function main() {
	const prompt = await readPrompt();
	if (!prompt) throw new Error("No release-note prompt was supplied on stdin");
	const deadline = Date.now() + TIMEOUT_MS;
	const client = new McpClient(spawn(BRIDGE, [], { stdio: ["pipe", "pipe", "pipe"] }), deadline, debug);
	let tabId = null;
	try {
		await client.request("initialize", {
			protocolVersion: "2025-06-18",
			capabilities: {},
			clientInfo: { name: "toolhub-evolved-marketing-provider", version: "1" }
		});
		client.notify("notifications/initialized");
		const launched = await client.request("tools/call", {
			name: "agent_launch",
			arguments: {
				agent_command: AGENT_COMMAND,
				count: 1,
				directory: process.cwd(),
				prompt,
				ready_timeout_ms: 30_000
			}
		});
		tabId = findTabId(launched);
		debug(`spawned tab ${tabId || "(none)"}`);
		if (!tabId) throw new Error("Chau7 did not return a spawned tab id");

		let latest = "";
		while (Date.now() < deadline) {
			const output = await client.request("tools/call", {
				name: "tab_output",
				arguments: { tab_id: tabId, source: "pty_log", lines: 800 }
			});
			latest = outputText(output);
			debug(`tab output length ${latest.length}, markers=${hasBothSections(latest)}`);
			if (hasBothSections(latest)) {
				process.stdout.write(`${latest}\n`);
				return;
			}
			await new Promise((resolve) => {
				setTimeout(resolve, POLL_MS);
			});
		}
		throw new Error("Chau7 agent did not produce both release-note sections before timeout");
	} finally {
		if (tabId) {
			try {
				await client.request("tools/call", {
					name: "tab_close",
					arguments: { tab_id: tabId, force: true }
				});
			} catch (error) {
				process.stderr.write(`Could not close Chau7 tab ${tabId}: ${error.message}\n`);
			}
		}
		client.close();
	}
}

main().catch((error) => {
	console.error(`Chau7 marketing provider: ${error.message}`);
	process.exitCode = 1;
});
