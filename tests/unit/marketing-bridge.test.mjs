// SPDX-License-Identifier: GPL-3.0-or-later
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { McpClient } from "../../tools/marketing-bridge.mjs";

function bridge() {
	vi.useFakeTimers();
	const child = Object.assign(new EventEmitter(), {
		stdin: new PassThrough(),
		stdout: new PassThrough(),
		stderr: new PassThrough(),
		kill: vi.fn(),
		exitCode: null,
		signalCode: null
	});
	return { child, client: new McpClient(child, Date.now() + 1000, vi.fn()) };
}
afterEach(() => {
	vi.useRealTimers();
});
it("drains the pending map on a clean exit and rejects later calls", async () => {
	const { child, client } = bridge();
	const result = client.request("initialize");
	child.emit("close", 0);
	await expect(result).rejects.toThrow("closed");
	await expect(client.request("tools/call")).rejects.toThrow("closed");
	expect(client.pending.size).toBe(0);
	expect(vi.getTimerCount()).toBe(0);
});
it("bounds both a stalled request and final tab cleanup", async () => {
	const { client, child } = bridge();
	const stalled = expect(client.request("initialize")).rejects.toThrow("timed out");
	await vi.advanceTimersByTimeAsync(1000);
	await stalled;
	const closing = expect(client.request("tools/call", { name: "tab_close" })).rejects.toThrow("timed out");
	await vi.advanceTimersByTimeAsync(5000);
	await closing;
	client.close();
	await vi.advanceTimersByTimeAsync(2000);
	expect(child.kill).toHaveBeenLastCalledWith("SIGKILL");
	expect(child.stdout.destroyed).toBe(true);
	expect(client.pending.size).toBe(0);
});
it("clears the deadline when a reply arrives", async () => {
	const { client, child } = bridge();
	const result = client.request("initialize");
	child.stdout.write('{"id":1,"result":"ready"}\n');
	expect(await result).toBe("ready");
	client.close();
	child.emit("close", 0);
	expect(vi.getTimerCount()).toBe(0);
});
