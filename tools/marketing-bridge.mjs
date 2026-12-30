// SPDX-License-Identifier: GPL-3.0-or-later
import process from "node:process";
export class McpClient {
	constructor(child, deadline, debug) {
		this.deadline = deadline;
		this.debug = debug;
		this.nextId = 1;
		this.pending = new Map();
		this.buffer = "";
		this.process = child;
		this.process.stderr.on("data", (chunk) => process.stderr.write(chunk));
		this.process.stdout.setEncoding("utf8");
		this.process.stdout.on("data", (chunk) => this.receive(chunk));
		for (const emitter of [child, child.stdin, child.stdout, child.stderr]) {
			emitter.on("error", (error) => this.fail(error));
		}
		child.on("close", (code) => {
			clearTimeout(this.killTimer);
			this.closed = true;
			this.fail(new Error(`MCP bridge closed with status ${code}`));
		});
	}

	receive(chunk) {
		this.buffer += chunk;
		const lines = this.buffer.split("\n");
		this.buffer = lines.pop() || "";
		for (const line of lines) {
			if (!line.trim()) continue;
			try {
				const message = JSON.parse(line);
				if (message.id && this.pending.has(message.id)) {
					const { resolve, reject } = this.pending.get(message.id);
					this.pending.delete(message.id);
					if (message.error) {
						reject(new Error(message.error.message || "MCP request failed"));
					} else {
						this.debug(`response ${message.id}`);
						resolve(message.result);
					}
				}
			} catch {
				process.stderr.write(`Ignoring non-JSON MCP output: ${line.slice(0, 160)}\n`);
			}
		}
	}

	fail(error) {
		this.failure ??= error;
		for (const { reject } of this.pending.values()) reject(this.failure);
		this.pending.clear();
	}

	async request(method, params = {}) {
		if (this.failure) throw this.failure;
		const id = this.nextId++;
		const remaining = params.name === "tab_close" ? 5000 : this.deadline - Date.now();
		if (remaining <= 0) throw new Error("MCP deadline exceeded");
		this.debug(`request ${id}: ${method}`);
		let timer;
		try {
			return await new Promise((resolve, reject) => {
				timer = setTimeout(() => reject(new Error(`MCP request timed out: ${method}`)), remaining);
				this.pending.set(id, { resolve, reject });
				this.process.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
			});
		} finally {
			clearTimeout(timer);
			this.pending.delete(id);
		}
	}

	notify(method, params = {}) {
		if (this.failure) throw this.failure;
		this.process.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
	}

	close() {
		if (this.closed || this.closing) return;
		this.closing = true;
		this.fail(new Error("MCP client closed"));
		this.process.stdin.end();
		this.killTimer = setTimeout(() => {
			if (this.process.exitCode === null && this.process.signalCode === null) this.process.kill("SIGKILL");
			this.process.stdout.destroy();
			this.process.stderr.destroy();
			this.process.stdin.destroy();
		}, 2000);
		this.killTimer.unref?.();
		this.process.kill();
	}
}
