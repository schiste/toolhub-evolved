// SPDX-License-Identifier: GPL-3.0-or-later
// Cards request a breakdown when opened and update the panel in place.
import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";

const h = vi.hoisted(() => ({ attachEvolvedSummaries: vi.fn() }));
vi.mock("../../public_html/lib/core/signals.js", async (orig) => {
	const actual = await orig();
	return { ...actual, attachEvolvedSummaries: h.attachEvolvedSummaries };
});

const { hydrateHealthPopovers, initLazyHealthPopovers } =
	await import("../../public_html/lib/molecules/health-popover-lazy.js");
const { healthScoreChip } = await import("../../public_html/lib/molecules/tool-health-summary.js");

const CARD_SUMMARY = { health: { score: 71, grade: "good" } };
const FULL_SUMMARY = {
	health: {
		score: 71,
		grade: "good",
		calculation: { includedDimensionCount: 1, dimensionCount: 1, includedWeight: 1 },
		dimensions: [
			{ key: "maintainer-status", label: "Maintainer status", score: 100, weight: 1, includedInScore: true }
		]
	}
};

/** @param {any} summary */
function renderCard(summary) {
	document.body.innerHTML = `<article data-tool="ada-tool">${healthScoreChip(summary, { compact: true })}</article>`;
}

beforeEach(() => {
	h.attachEvolvedSummaries.mockReset();
	document.body.innerHTML = "";
});

test("a card summary renders a pending panel rather than claiming there are no dimensions", () => {
	renderCard(CARD_SUMMARY);
	const panel = document.querySelector("[data-health-panel]");

	assert.ok(panel, "no panel rendered");
	assert.equal(panel.getAttribute("data-health-panel"), "pending");
	// The score is already known, so the chip itself must not wait.
	assert.match(document.body.innerHTML, /71/);
	assert.doesNotMatch(panel.textContent, /No local dimensions are available yet/);
});

test("hydration fills the panel in place and asks for the full view once", async () => {
	renderCard(CARD_SUMMARY);
	h.attachEvolvedSummaries.mockImplementation(async (carriers) => {
		for (const carrier of carriers) carrier.evolvedSummary = FULL_SUMMARY;
		return carriers;
	});

	const filled = await hydrateHealthPopovers(document.querySelector("details"));

	assert.equal(filled, 1);
	assert.equal(h.attachEvolvedSummaries.mock.calls.length, 1, "expected a single batched request");
	const [carriers, opts] = h.attachEvolvedSummaries.mock.calls[0];
	assert.deepEqual(
		carriers.map((c) => c.name),
		["ada-tool"]
	);
	assert.equal(opts.view, "full");
	// Must not take the deferred path: that queue served every request as a
	// card read, so the breakdown never arrived and the panel re-queued forever.
	assert.equal(opts.waitForFresh, true, "hydration must wait for the answer it patches in");
	// Patched in place: still one card, now carrying the breakdown.
	assert.equal(document.querySelectorAll("article[data-tool]").length, 1);
	assert.equal(document.querySelector('[data-health-panel="pending"]'), null);
	assert.match(document.body.textContent, /Maintainer status/);
});

test("a summary that never arrives stays pending so a later pass can retry", async () => {
	renderCard(CARD_SUMMARY);
	h.attachEvolvedSummaries.mockImplementation(async (carriers) => carriers);

	const filled = await hydrateHealthPopovers(document.querySelector("details"));

	assert.equal(filled, 0);
	assert.ok(document.querySelector('[data-health-panel="pending"]'), "pending marker was cleared with no data");
});

test("a card that already has the breakdown is not re-requested", async () => {
	renderCard(FULL_SUMMARY);
	assert.equal(document.querySelector('[data-health-panel="pending"]'), null, "full summary should render ready");

	const filled = await hydrateHealthPopovers(document.querySelector("details"));

	assert.equal(filled, 0);
	assert.deepEqual(h.attachEvolvedSummaries.mock.calls, [], "requested a breakdown it already had");
});

test("routes leave closed scores alone and the first click loads just its own breakdown", async () => {
	const chips = Array.from(
		{ length: 60 },
		(_, i) => `<article data-tool="card-${i}">${healthScoreChip(CARD_SUMMARY, { compact: true })}</article>`
	);
	document.body.innerHTML = `${chips.join("")}<details><summary>Other</summary></details>`;
	h.attachEvolvedSummaries.mockImplementation(async ([carrier]) => {
		carrier.evolvedSummary = FULL_SUMMARY;
	});
	initLazyHealthPopovers();
	initLazyHealthPopovers();
	const idle = vi.fn();
	vi.stubGlobal("requestIdleCallback", idle);
	try {
		for (const phase of ["end", "start", "end"]) document.dispatchEvent(new Event(`toolhub:route-render-${phase}`));
		document.querySelector("details:not(.health-popover) summary").click();
		assert.equal(idle.mock.calls.length, 0);
		assert.equal(h.attachEvolvedSummaries.mock.calls.length, 0);
		const selected = document.querySelector('[data-tool="card-59"]');
		selected.querySelector("summary").click();
		await Promise.resolve();
		assert.equal(h.attachEvolvedSummaries.mock.calls.length, 1);
		assert.deepEqual(
			h.attachEvolvedSummaries.mock.calls[0][0].map((c) => c.name),
			["card-59"]
		);
		assert.match(selected.textContent, /Maintainer status/);
		assert.equal(document.querySelectorAll("[data-health-panel]").length, 59);
		selected.querySelector("summary").click();
		selected.querySelector("summary").click();
		assert.equal(h.attachEvolvedSummaries.mock.calls.length, 1);
	} finally {
		vi.unstubAllGlobals();
	}
});

test("native non-bubbling toggles retry pending scores and ignore detached panels", async () => {
	initLazyHealthPopovers();
	renderCard(CARD_SUMMARY);
	const disclosure = document.querySelector("details");
	const lost = Promise.withResolvers();
	h.attachEvolvedSummaries.mockResolvedValueOnce([]).mockImplementationOnce(async ([carrier]) => {
		await lost.promise;
		carrier.evolvedSummary = FULL_SUMMARY;
	});
	disclosure.open = true;
	await Promise.resolve();
	disclosure.open = false;
	assert.equal(h.attachEvolvedSummaries.mock.calls.length, 1);
	disclosure.open = true;
	assert.equal(h.attachEvolvedSummaries.mock.calls.length, 2);
	renderCard(CARD_SUMMARY);
	lost.resolve();
	await lost.promise;
	await Promise.resolve();
	assert.ok(disclosure.querySelector("[data-health-panel]"));
	assert.ok(document.querySelector("[data-health-panel]"));
});

test("failed and empty breakdowns replace the loading message and allow retry", async () => {
	renderCard(CARD_SUMMARY);
	const disclosure = document.querySelector("details");
	h.attachEvolvedSummaries
		.mockRejectedValueOnce(new Error("offline"))
		.mockResolvedValueOnce([])
		.mockImplementationOnce(async ([carrier]) => {
			carrier.evolvedSummary = FULL_SUMMARY;
		});
	await assert.rejects(hydrateHealthPopovers(disclosure), /offline/);
	assert.match(disclosure.textContent, /Reopen to retry/);
	const retry = hydrateHealthPopovers(disclosure);
	assert.match(disclosure.textContent, /Loading the breakdown/);
	assert.equal(await retry, 0);
	assert.match(disclosure.textContent, /Reopen to retry/);
	assert.equal(await hydrateHealthPopovers(disclosure), 1);
	assert.match(disclosure.textContent, /Maintainer status/);
});
