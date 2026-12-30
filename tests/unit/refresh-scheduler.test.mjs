// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { createRefreshScheduler } from "../../public_html/lib/core/refresh-scheduler.js";

test("refresh requests debounce, stop after four paints and reset on navigation", async () => {
	vi.useFakeTimers();
	try {
		const render = vi.fn(async () => {});
		const scheduler = createRefreshScheduler(render);
		for (let i = 0; i < 6; i += 1) {
			scheduler.scheduleApiRefreshRender();
			scheduler.scheduleApiRefreshRender();
			await vi.advanceTimersByTimeAsync(150);
		}
		assert.equal(render.mock.calls.length, 4);
		scheduler.resetRefreshRenderBudget();
		scheduler.scheduleApiRefreshRender();
		scheduler.resetRefreshRenderBudget();
		await vi.advanceTimersByTimeAsync(150);
		assert.equal(render.mock.calls.length, 4);
		scheduler.scheduleApiRefreshRender();
		await vi.advanceTimersByTimeAsync(150);
		assert.equal(render.mock.calls.length, 5);
	} finally {
		vi.useRealTimers();
	}
});

test("only the final settlement releases a deferred refresh even if rendering rejects", async () => {
	vi.useFakeTimers();
	const first = Promise.withResolvers();
	const second = Promise.withResolvers();
	const render = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
	const scheduler = createRefreshScheduler(render);
	try {
		const one = scheduler.runRender();
		const two = scheduler.runRender();
		scheduler.scheduleApiRefreshRender();
		first.resolve();
		await one;
		await vi.advanceTimersByTimeAsync(150);
		assert.equal(render.mock.calls.length, 2);
		second.reject(new Error("route failed"));
		await assert.rejects(two, /route failed/);
		await vi.advanceTimersByTimeAsync(150);
		assert.equal(render.mock.calls.length, 3);
	} finally {
		vi.useRealTimers();
	}
});

test("failed refresh render is reported and the scheduler remains usable", async () => {
	vi.useFakeTimers();
	try {
		const handler = vi.fn();
		window.addEventListener("toolhub:operation-failed", handler, { once: true });
		const render = vi.fn().mockRejectedValueOnce(new Error("private")).mockResolvedValue(undefined);
		const scheduler = createRefreshScheduler(render);
		scheduler.scheduleApiRefreshRender();
		await vi.advanceTimersByTimeAsync(150);
		assert.deepEqual(handler.mock.calls[0][0].detail, { operation: "refresh-render", visible: true });
		scheduler.scheduleApiRefreshRender();
		await vi.advanceTimersByTimeAsync(150);
		assert.equal(render.mock.calls.length, 2);
	} finally {
		vi.useRealTimers();
	}
});

test("rapid submissions share ownership until settlement and block cosmetic remounts", async () => {
	const { exclusiveAction, hasPendingActions } = await import("../../public_html/lib/core/failures.js");
	const gate = Promise.withResolvers();
	const render = vi.fn(async () => {});
	const save = vi.fn(() => gate.promise);
	const remove = vi.fn(async () => {});
	const submit = exclusiveAction("save", save, "tool:one");
	const discard = exclusiveAction("discard", remove, "tool:one");
	vi.useFakeTimers();
	try {
		const scheduler = createRefreshScheduler(render);
		scheduler.scheduleApiRefreshRender();
		submit();
		for (let i = 0; i < 9; i++) {
			const e = new Event("submit", { cancelable: true });
			discard(e);
			assert.equal(e.defaultPrevented, true);
		}
		await vi.advanceTimersByTimeAsync(150);
		assert.equal(render.mock.calls.length, 0);
		assert.equal(remove.mock.calls.length, 0);
		assert.equal(save.mock.calls.length, 1);
		gate.resolve();
		await vi.advanceTimersByTimeAsync(0);
		assert.equal(hasPendingActions(), false);
		discard();
		assert.equal(remove.mock.calls.length, 1);
	} finally {
		gate.resolve();
		vi.useRealTimers();
	}
});
