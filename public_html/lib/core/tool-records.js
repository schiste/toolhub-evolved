// SPDX-License-Identifier: GPL-3.0-or-later
import { isJsonArray, isJsonRecord } from "./json.js";

/** @param {unknown} value */
function optionalText(value) {
	return value === undefined || typeof value === "string";
}

/** @param {unknown} role */
function optionalRole(role) {
	return (
		role === undefined ||
		role === "author" ||
		role === "maintainer" ||
		role === "record_owner" ||
		role === "catalog_actor"
	);
}

/** @param {unknown} row @returns {row is RelationshipPerson["relationships"][number]} */
function isRelationship(row) {
	return (
		isJsonRecord(row) &&
		optionalRole(row.type) &&
		optionalRole(row.requestedRelationship) &&
		optionalText(row.status) &&
		optionalText(row.verificationStatus) &&
		(row.isVerified === undefined || typeof row.isVerified === "boolean") &&
		(row.observedNames === undefined ||
			(isJsonArray(row.observedNames) && row.observedNames.every((name) => typeof name === "string"))) &&
		(row.evidence === undefined ||
			(isJsonArray(row.evidence) &&
				row.evidence.every((item) => isJsonRecord(item) && optionalText(item.observedName))))
	);
}

/** @param {unknown} value */
export function readRelationships(value) {
	return isJsonArray(value) ? value.filter((item) => isRelationship(item)) : [];
}

/** @param {unknown} value @returns {value is AccountPerson} */
export function isAccountPerson(value) {
	return (
		isJsonRecord(value) &&
		typeof value.id === "string" &&
		optionalText(value.slug) &&
		typeof value.displayName === "string"
	);
}

/** @param {unknown} value @returns {RelationshipPerson[]} */
export function readRelationshipPeople(value) {
	if (!isJsonArray(value)) return [];
	return value.flatMap((person) => {
		if (!isJsonRecord(person) || !isAccountPerson(person) || !isJsonArray(person.relationships)) return [];
		const identifiers = person.identifiers;
		if (
			identifiers !== undefined &&
			(!isJsonArray(identifiers) ||
				!identifiers.every(
					(item) => isJsonRecord(item) && optionalText(item.namespace) && optionalText(item.value)
				))
		) {
			return [];
		}
		return [{ ...person, relationships: readRelationships(person.relationships) }];
	});
}
