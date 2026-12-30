// SPDX-License-Identifier: GPL-3.0-or-later
import { isJsonArray, isJsonRecord } from "./json.js";
import { backendGetJson } from "./api.js";

const ARTIFACTS_PATH = "/v1/catalog/artifacts/";

/** @typedef {NonNullable<CatalogSkillArtifact["evolved"]["authors"]>[number]} SkillAuthor */
/** @typedef {SkillAuthor | (Omit<SkillAuthor, "display"> & {name: string, display?: string})} CardAuthor */

/** @typedef {Record<string,unknown> & Pick<CatalogSkillArtifact, "name" | "description"> & {
 * evolved: Record<string,unknown> & Pick<CatalogSkillArtifact["evolved"], "artifact_id" | "artifact_type"> & {authors?: CardAuthor[], skill: Record<string,unknown> & {resources: unknown[]}}
 * }} SkillCard */

/** @param {unknown} value @returns {value is SkillCard} */
function isSkillCard(value) {
	if (!isJsonRecord(value) || typeof value.name !== "string" || typeof value.description !== "string") return false;
	const snapshot = value.evolved;
	if (!isJsonRecord(snapshot) || snapshot.artifact_type !== "skill" || typeof snapshot.artifact_id !== "string") {
		return false;
	}
	if (!isJsonRecord(snapshot.skill) || !isJsonArray(snapshot.skill.resources)) return false;
	const authors = snapshot.authors;
	return (
		authors === undefined ||
		(isJsonArray(authors) &&
			authors.every(
				(author) =>
					isJsonRecord(author) &&
					(typeof author.display === "string" || typeof author.name === "string") &&
					["name", "display", "person_id", "github_login"].every(
						(key) => author[key] === undefined || typeof author[key] === "string"
					)
			))
	);
}

/** @param {string} q @param {number|"preview"} page @param {AbortSignal} [signal] */
export async function searchSkills(q, page, signal) {
	const query = new URLSearchParams({ artifact_type: "skill", q });
	if (page === "preview") query.set("page_size", "3");
	else query.set("page", String(page));
	const data = await backendGetJson(`${ARTIFACTS_PATH}?${query}`, signal);
	if (
		!data ||
		typeof data.count !== "number" ||
		!isJsonArray(data.results) ||
		!data.results.every((entry) => isSkillCard(entry))
	) {
		return null;
	}
	return {
		results: data.results,
		count: data.count,
		suggested_author: typeof data.suggested_author === "string" ? data.suggested_author : null,
		next: data.next,
		previous: data.previous
	};
}

/**
 * @typedef {{tool_names:string[], evolved:{
 * source:{id:string,repository:string}, revision:string, content_sha256:string,
 * skill:{root:string,frontmatter:Record<string,unknown>,resources:{uri:string}[]},
 * mcp:{resource_uri:string}
 * }} & SkillCard} SkillDetail
 */

/** @param {unknown} value @returns {value is SkillDetail} */
function isSkillDetail(value) {
	if (!isSkillCard(value)) return false;
	const snapshot = value.evolved;

	return (
		isJsonArray(value.tool_names) &&
		value.tool_names.every((name) => typeof name === "string") &&
		isJsonRecord(snapshot.source) &&
		typeof snapshot.source.id === "string" &&
		typeof snapshot.source.repository === "string" &&
		typeof snapshot.revision === "string" &&
		typeof snapshot.content_sha256 === "string" &&
		typeof snapshot.skill.root === "string" &&
		isJsonRecord(snapshot.skill.frontmatter) &&
		snapshot.skill.resources.every((file) => isJsonRecord(file) && typeof file.uri === "string") &&
		isJsonRecord(snapshot.mcp) &&
		typeof snapshot.mcp.resource_uri === "string"
	);
}

/** @param {string} id @param {AbortSignal} [signal] */
export async function skillDetail(id, signal) {
	const data = await backendGetJson(`${ARTIFACTS_PATH}${encodeURIComponent(id)}/`, signal);
	return isSkillDetail(data) ? data : null;
}
