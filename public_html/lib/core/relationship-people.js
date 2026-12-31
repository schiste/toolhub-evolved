// SPDX-License-Identifier: GPL-3.0-or-later
import { isJsonArray, isJsonRecord } from "./json.js";
import { readRelationships } from "./tool-records.js";

/** @param {unknown} value */
function identityKey(value) {
	return typeof value === "string" ? value.trim().toLocaleLowerCase() : "";
}

/** @param {unknown} person @param {string} role */
export function relationshipsForRole(person, role) {
	if (!isJsonRecord(person) || !isJsonArray(person.relationships)) return [];
	return person.relationships
		.filter((row) => isJsonRecord(row))
		.filter((row) => row.type === role || row.requestedRelationship === role);
}

/** @param {unknown} value @returns {value is Record<string,unknown>&{id:string,slug?:string}} */
function hasIdentity(value) {
	return (
		isJsonRecord(value) &&
		typeof value.id === "string" &&
		value.id.trim() !== "" &&
		(value.slug === undefined || typeof value.slug === "string")
	);
}

/** @param {unknown} people @param {string} role */
export function peopleForRole(people, role) {
	return isJsonArray(people)
		? people
				.filter((person) => hasIdentity(person))
				.filter((person) => relationshipsForRole(person, role).length > 0)
		: [];
}

/**
 * Index once for a batch of labels. Evidence repeated for the same row
 * counts once. A second matching row makes the label ambiguous permanently.
 * @param {unknown} people @param {string} role
 */
export function relationshipLabelLookup(people, role) {
	/** @type {Map<string, ReturnType<typeof peopleForRole>[number] | null>} */
	const matches = new Map();
	for (const person of isJsonArray(people) ? people : []) {
		if (!hasIdentity(person)) continue;
		const rows = relationshipsForRole(person, role);
		if (rows.length === 0) continue;
		const keys = new Set([identityKey(person.displayName)]);
		if (isJsonArray(person.identifiers)) {
			for (const identifier of person.identifiers) {
				if (isJsonRecord(identifier)) keys.add(identityKey(identifier.value));
			}
		}
		for (const { observedNames, evidence } of rows) {
			if (isJsonArray(observedNames)) {
				for (const name of observedNames) keys.add(identityKey(name));
			}
			if (isJsonArray(evidence)) {
				for (const item of evidence) {
					if (isJsonRecord(item)) keys.add(identityKey(item.observedName));
				}
			}
		}
		for (const key of keys) {
			if (key) matches.set(key, matches.has(key) ? null : person);
		}
	}
	return (/** @type {string} */ label) => matches.get(identityKey(label)) ?? null;
}

/** Resolve one label only when exactly one relationship-backed person matches. @param {unknown} people @param {string} label @param {string} role */
export function personForRelationshipLabel(people, label, role) {
	return relationshipLabelLookup(people, role)(label);
}

/** Group relationship rows that already carry public person identity. @param {unknown} rows */
export function peopleFromRelationships(rows) {
	/** @type {Map<string,RelationshipPerson>} */
	const byId = new Map();
	if (!isJsonArray(rows)) return [];
	for (const row of rows) {
		if (!isJsonRecord(row) || typeof row.personId !== "string") continue;
		const id = row.personId.trim();
		if (!id) continue;
		const relationships = readRelationships([row]);
		if (relationships.length === 0) continue;
		const person = byId.get(id);
		if (person) person.relationships.push(...relationships);
		else byId.set(id, { id, displayName: typeof row.personName === "string" ? row.personName : "", relationships });
	}
	return [...byId.values()];
}
