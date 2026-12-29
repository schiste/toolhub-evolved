// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";
import {
	WHATS_NEW_COLLAPSED_KEY,
	WHATS_NEW_NEVER_KEY,
	WHATS_NEW_SEEN_KEY,
	clearWhatsNewCollapsed,
	disableWhatsNewAutoOpen,
	markWhatsNewCollapsed,
	markWhatsNewSeen,
	whatsNewCollapsed,
	whatsNewForced,
	whatsNewNever
} from "../../public_html/lib/core/release-notices.js";

beforeEach(() => {
	localStorage.clear();
	window.history.replaceState({}, "", "/");
	vi.restoreAllMocks();
});

test("release notice preferences round-trip through browser storage", () => {
	assert.equal(whatsNewNever(), false);
	assert.equal(whatsNewCollapsed(), false);
	assert.equal(localStorage.getItem(WHATS_NEW_SEEN_KEY), null);
	markWhatsNewSeen("");
	assert.equal(localStorage.getItem(WHATS_NEW_SEEN_KEY), null);

	disableWhatsNewAutoOpen();
	markWhatsNewCollapsed();
	markWhatsNewSeen("release-1");
	assert.equal(localStorage.getItem(WHATS_NEW_NEVER_KEY), "1");
	assert.equal(localStorage.getItem(WHATS_NEW_COLLAPSED_KEY), "1");
	assert.equal(localStorage.getItem(WHATS_NEW_SEEN_KEY), "release-1");
	assert.equal(whatsNewNever(), true);
	assert.equal(whatsNewCollapsed(), true);
	markWhatsNewSeen("");
	assert.equal(localStorage.getItem(WHATS_NEW_SEEN_KEY), "release-1");

	clearWhatsNewCollapsed();
	assert.equal(whatsNewCollapsed(), false);
});

test("forced release notices require the explicit query value", () => {
	window.history.replaceState({}, "", "/?whats-new=1");
	assert.equal(whatsNewForced(), true);
	window.history.replaceState({}, "", "/?whats-new=0");
	assert.equal(whatsNewForced(), false);
});

test("release notice state fails closed when storage is unavailable", () => {
	const unavailable = () => {
		throw new Error("storage disabled");
	};
	const getItem = vi.fn(unavailable);
	const setItem = vi.fn(unavailable);
	const removeItem = vi.fn(unavailable);
	vi.stubGlobal("localStorage", { getItem, setItem, removeItem });
	try {
		assert.equal(whatsNewNever(), false);
		assert.equal(whatsNewCollapsed(), false);
		assert.deepEqual(getItem.mock.calls, [[WHATS_NEW_NEVER_KEY], [WHATS_NEW_COLLAPSED_KEY]]);
		assert.doesNotThrow(() => disableWhatsNewAutoOpen());
		assert.doesNotThrow(() => markWhatsNewCollapsed());
		assert.doesNotThrow(() => markWhatsNewSeen("release-1"));
		assert.doesNotThrow(() => markWhatsNewSeen(""));
		assert.equal(setItem.mock.calls.length, 3);
		assert.doesNotThrow(() => clearWhatsNewCollapsed());
		assert.deepEqual(removeItem.mock.calls, [[WHATS_NEW_COLLAPSED_KEY]]);
	} finally {
		vi.unstubAllGlobals();
	}
});
