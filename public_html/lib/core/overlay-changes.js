// SPDX-License-Identifier: GPL-3.0-or-later
import { isJsonArray, isJsonRecord, parseJson } from "./json.js";

export const DEMO_KEYS = {
	favorites: "favorites",
	lists: "lists",
	toolEdits: "toolEdits",
	toolAnnos: "toolAnnos",
	toolNew: "toolNew",
	revisions: "revisions",
	auditlogs: "auditlogs",
	crawlerUrls: "crawlerUrls"
};
export const DEMO_NS = "thdemo:";
/* A bare thdemo collection has no trustworthy owner. Leave legacy data
   untouched and inactive, including during explicit account deletion. */
/** @param {string} username */
export function overlayPrefix(username) {
	return `${DEMO_NS}v2:${encodeURIComponent(username)}:`;
}

/**
 * A collection and its outstanding edits live in one atomic storage item.
 * An ID marked dirty but absent from value represents a local deletion.
 * A batch includes rapid writes queued against one pull. A fresh pull or
 * explicit account deletion retires every outstanding write in that batch.
 * @typedef {{batch: string, version: string}} Submission
 * @typedef {{value: unknown, pending?: Submission & {ids: string[]}}} Overlay
 */

/** @param {string | null} raw @returns {Overlay | null} */
export function readOverlayRecord(raw) {
	if (raw === null) return null;
	const record = parseJson(raw);
	if (!isJsonRecord(record) || !Object.hasOwn(record, "value")) throw new Error("Unreadable overlay");
	const { pending, value } = record;
	if (pending === undefined) return { value };
	if (
		!isJsonRecord(pending) ||
		typeof pending.version !== "string" ||
		typeof pending.batch !== "string" ||
		!isJsonArray(pending.ids) ||
		!pending.ids.every((id) => typeof id === "string")
	) {
		// Fail closed. A later successful pull must not erase a damaged journal.
		throw new Error("Unreadable overlay changes");
	}
	return { value, pending: { batch: pending.batch, version: pending.version, ids: pending.ids } };
}

/** @param {string} key @param {unknown} row */
function rowId(key, row) {
	if (typeof row === "string") return row; // favorites
	if (!isJsonRecord(row)) return "";
	return String(key === "crawlerUrls" ? row.url : row.id);
}

/** @param {string} key @param {unknown} value @returns {Map<string, unknown>} */
function indexRows(key, value) {
	if (isJsonArray(value)) return new Map(value.map((row) => [rowId(key, row), row]));
	return new Map(isJsonRecord(value) ? Object.entries(value) : []);
}

/** @param {string} key @param {Overlay | null} prior @param {unknown} value */
export function changedOverlay(key, prior, value) {
	const before = indexRows(key, prior?.value);
	const after = indexRows(key, value);
	const ids = new Set(prior?.pending?.ids);
	for (const [id, row] of after) {
		if (!before.has(id) || JSON.stringify(row) !== JSON.stringify(before.get(id))) ids.add(id);
		before.delete(id);
	}
	for (const removed of before.keys()) ids.add(removed);
	const version = crypto.randomUUID();
	return { value, pending: { batch: prior?.pending?.batch ?? version, version, ids: [...ids] } };
}

/** Preserve local decisions for changed IDs only. Unrelated rows, including
 * server-side edits and removals, come from the newly verified collection.
 * @param {string} key @param {Overlay | null} local @param {unknown} remote
 * @returns {Overlay}
 */
export function mergeOverlay(key, local, remote) {
	if (!local?.pending) return { value: remote };
	const dirty = new Set(local.pending.ids);
	const changes = indexRows(key, local.value);
	for (const id of changes.keys()) if (!dirty.has(id)) changes.delete(id);
	for (const [id, row] of indexRows(key, remote)) if (!dirty.has(id)) changes.set(id, row);
	const value = isJsonArray(remote) ? [...changes.values()] : Object.fromEntries(changes);
	const version = crypto.randomUUID();
	return { value, pending: { batch: version, version, ids: local.pending.ids } };
}
