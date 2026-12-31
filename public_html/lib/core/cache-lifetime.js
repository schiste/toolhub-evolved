// SPDX-License-Identifier: GPL-3.0-or-later
import { memoizeAsync } from "./util.js";
import { reportFailure } from "./failures.js";

/** @typedef {"session"|"all"|"tool"|"list"} CacheReset */
/** Registered only by module-level cache owners, never by mounted views.
 * @type {Set<(kind: CacheReset)=>void>} */
const resets = new Set();
let revision = 0;
export function cacheRevision() {
	return revision;
}
/** @param {(kind: CacheReset)=>void} fn */
export function onCacheReset(fn) {
	resets.add(fn);
}
/** @param {CacheReset} kind */
export function resetCaches(kind) {
	revision++;
	for (const reset of resets) {
		try {
			reset(kind);
		} catch {
			reportFailure("cache-reset");
		}
	}
}

/** Cache one derived public snapshot for at most five minutes. Rejections are retryable.
 * @template T
 * @param {()=>Promise<T>} build
 */
export function catalogSnapshot(build) {
	/** @type {(()=>Promise<T>) | undefined} */
	let read;
	let expires = 0;
	onCacheReset(() => {
		read = undefined;
	});
	return () => {
		const now = performance.now();
		if (read && now < expires) return read();
		expires = now + 300000;
		const generation = revision;
		const load = memoizeAsync(async () => {
			try {
				if (generation !== revision) throw new DOMException("Catalog changed", "AbortError");
				const result = await build();
				if (generation !== revision) throw new DOMException("Catalog changed", "AbortError");
				return result;
			} catch (error) {
				if (read === load) read = undefined;
				throw error;
			}
		});
		read = load;
		return load();
	};
}
