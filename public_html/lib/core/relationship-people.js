// SPDX-License-Identifier: GPL-3.0-or-later
import { isJsonArray, isJsonRecord } from "./json.js";
import { readRelationships } from "./tool-records.js";

/** @param {unknown} value */
function identityKey(value) {
	return typeof value === "string" ? value.trim().toLocaleLowerCase() : "";
}

/** @param {Record<string,unknown>} relationship */
function observedNames(relationship) {
	const compact = isJsonArray(relationship.observedNames) ? relationship.observedNames : [];
	const evidence = isJsonArray(relationship.evidence)
		? relationship.evidence.filter((item) => isJsonRecord(item)).map((item) => item.observedName)
		: [];
	return [...compact, ...evidence].map((value) => identityKey(value)).filter(Boolean);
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

/** Resolve one label only when exactly one relationship-backed person matches. @param {unknown} people @param {string} label @param {string} role */
export function personForRelationshipLabel(people, label, role) {
	const key = identityKey(label);
	if (!key) return null;
	const matches = peopleForRole(people, role).filter((person) => {
		if (identityKey(person.displayName) === key) return true;
		if (
			isJsonArray(person.identifiers) &&
			person.identifiers.some((identifier) => isJsonRecord(identifier) && identityKey(identifier.value) === key)
		) {
			return true;
		}
		return relationshipsForRole(person, role).some((relationship) => observedNames(relationship).includes(key));
	});
	return matches.length === 1 ? matches[0] : null;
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
