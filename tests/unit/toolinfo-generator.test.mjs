// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";
import {
	buildToolinfoGeneratorEntries,
	toolinfoGeneratorWorkspace
} from "../../public_html/lib/organisms/toolinfo-generator.js";
import * as toolinfo from "../../public_html/lib/core/toolinfo-generator.js";

const writeText = vi.fn();

beforeEach(() => {
	document.body.innerHTML = "";
	vi.clearAllMocks();
	Object.defineProperty(navigator, "clipboard", {
		configurable: true,
		value: { writeText }
	});
});

function tool(name, project, title = name) {
	return {
		name,
		title,
		toolforgeProjects: project ? [project] : [],
		canonicalRecord: {
			name,
			title,
			description: `${title} description`,
			url: `https://${project || "example"}.toolforge.org/`,
			author: [{ name: "Ada" }]
		},
		toolinfoSource: { sourceKind: "toolsadmin" }
	};
}

test("entry builder prefers the correctly named record and includes unregistered projects", () => {
	const entries = buildToolinfoGeneratorEntries(
		[tool("legacy-example", "example", "Legacy"), tool("toolforge-example", "example", "Exact")],
		{
			toolforgeProjects: [
				{ name: "example", developerUsernames: ["ada"] },
				{ name: "new-project", developerUsernames: ["ada-alt"] }
			]
		}
	);

	assert.equal(entries.length, 2);
	assert.equal(entries.find((entry) => entry.projectName === "example").toolName, "toolforge-example");
	assert.equal(entries.find((entry) => entry.projectName === "new-project").sourceKind, "unregistered");
	assert.deepEqual(entries.find((entry) => entry.projectName === "new-project").developerUsernames, ["ada-alt"]);
});

test("workspace renders every core field, prefills identity, validates, copies, and resets", async () => {
	const entries = buildToolinfoGeneratorEntries([tool("toolforge-example", "example", "Example")], {
		toolforgeProjects: [{ name: "example", developerUsernames: ["ada"] }]
	});
	const workspace = toolinfoGeneratorWorkspace(entries, { displayName: "Ada", wikiUsername: "AdaWiki" });
	document.body.innerHTML = workspace.html;
	workspace.mount();

	const choice = document.querySelector("[data-toolinfo-choice]");
	choice.value = entries[0].key;
	choice.dispatchEvent(new Event("change", { bubbles: true }));

	assert.equal(document.querySelector('[data-toolinfo-field="name"]').value, "toolforge-example");
	assert.equal(document.querySelector('[data-toolinfo-field="author-wiki"]').value, "AdaWiki");
	assert.equal(document.querySelector('[data-toolinfo-field="author-developer"]').value, "ada");
	for (const field of toolinfo.CORE_TOOLINFO_FIELDS) {
		const renderedField = field === "author" ? "author-name" : field;
		assert.ok(document.querySelector(`[data-toolinfo-field="${renderedField}"]`), `${field} should be editable`);
	}
	assert.match(document.querySelector("[data-toolinfo-preview]").value, /"name": "toolforge-example"/);
	assert.match(document.querySelector("[data-toolinfo-validation]").textContent, /Valid for schema 1.2.2/);

	document.querySelector("[data-toolinfo-copy]").click();
	await Promise.resolve();
	assert.match(writeText.mock.calls[0][0], /"wiki_username": "AdaWiki"/);

	assert.match(document.querySelector("[data-toolinfo-result]").textContent, /copied/);
	const failure = vi.fn();
	window.addEventListener("toolhub:operation-failed", failure, { once: true });
	writeText.mockRejectedValueOnce(new Error("private clipboard reason"));
	document.querySelector("[data-toolinfo-copy]").click();
	await vi.waitFor(() => assert.equal(failure.mock.calls.length, 1));
	assert.deepEqual(failure.mock.calls[0][0].detail, { operation: "copy-toolinfo", visible: true });
	assert.equal(document.querySelector("[data-toolinfo-result]").textContent, "");

	const description = document.querySelector('[data-toolinfo-field="description"]');
	description.value = "";
	description.dispatchEvent(new Event("input", { bubbles: true }));
	assert.equal(document.querySelector("[data-toolinfo-copy]").disabled, true);
	assert.match(document.querySelector("[data-toolinfo-validation]").textContent, /description is required/);

	document.querySelector("[data-toolinfo-reset]").click();
	assert.equal(document.querySelector('[data-toolinfo-field="description"]').value, "Example description");
});

test("workspace adds and removes structured author rows", () => {
	const entries = buildToolinfoGeneratorEntries([tool("plain-tool", "")], {});
	const workspace = toolinfoGeneratorWorkspace(entries, { displayName: "Ada", wikiUsername: "Ada" });
	document.body.innerHTML = workspace.html;
	workspace.mount();
	const choice = document.querySelector("[data-toolinfo-choice]");
	choice.value = entries[0].key;
	choice.dispatchEvent(new Event("change", { bubbles: true }));

	document.querySelector("[data-toolinfo-author-add]").click();
	assert.equal(document.querySelectorAll("[data-toolinfo-author]").length, 2);
	document.querySelectorAll("[data-toolinfo-author-remove]")[1].click();
	assert.equal(document.querySelectorAll("[data-toolinfo-author]").length, 1);
});

test("project prefills reject malformed developer handles and non-text project names", () => {
	const entries = buildToolinfoGeneratorEntries([], {
		toolforgeProjects: [
			null,
			{ name: {} },
			{ name: 2 },
			{ name: "example", developerUsernames: [{}, "ada", false] }
		]
	});
	assert.deepEqual(
		entries.map((entry) => entry.projectName),
		["example"]
	);
	assert.deepEqual(entries[0].developerUsernames, ["ada"]);
});

test("live edits keep fixed controls and validation nodes until the errors change", () => {
	const [entry] = buildToolinfoGeneratorEntries([tool("example", "", "Example")], {});
	let reads = 0;
	Object.defineProperty(entry.record, "title", {
		get() {
			reads++;
			return "Example";
		}
	});
	const workspace = toolinfoGeneratorWorkspace([entry], {});
	document.body.innerHTML = workspace.html;
	workspace.mount();
	const choice = document.querySelector("[data-toolinfo-choice]");
	choice.value = entry.key;
	choice.dispatchEvent(new Event("change"));
	const form = document.querySelector("[data-toolinfo-form]");
	const preview = form.querySelector("[data-toolinfo-preview]");
	const validation = form.querySelector("[data-toolinfo-validation]");
	const title = form.querySelector('[data-toolinfo-field="title"]');
	const update = (field, value) => {
		field.value = value;
		field.dispatchEvent(new Event("input", { bubbles: true }));
	};
	const original = validation.firstChild;
	const query = vi.spyOn(form, "querySelector");
	const queryAll = vi.spyOn(form, "querySelectorAll");
	const initial = reads;
	for (let i = 0; i < 10; i++) update(title, `Example ${i}`);
	assert.equal(JSON.parse(preview.value).title, "Example 9");
	assert.equal(reads, initial);
	assert.equal(query.mock.calls.length + queryAll.mock.calls.length, 0);
	assert.ok(validation.firstChild === original);
	update(title, "");
	const error = validation.firstChild;
	assert.ok(error !== original);
	assert.match(validation.textContent, /title is required/);
	update(title, " ");
	assert.ok(validation.firstChild === error);
	update(title, "Edited");
	assert.ok(validation.firstChild !== error);
	form.querySelector("[data-toolinfo-author-add]").click();
	update(form.querySelectorAll('[data-toolinfo-field="author-name"]')[1], "Grace");
	assert.deepEqual(
		JSON.parse(preview.value).author.map(({ name }) => name),
		["Ada", "Grace"]
	);
	form.querySelector("[data-toolinfo-author-remove]").click();
	assert.deepEqual(
		JSON.parse(preview.value).author.map(({ name }) => name),
		["Grace"]
	);
	form.querySelector("[data-toolinfo-reset]").click();
	assert.ok(reads > initial);
	assert.equal(document.querySelector('[data-toolinfo-field="title"]').value, "Example");
});

test("copy and download each validate the current values and serialize the preview once", async () => {
	const entries = buildToolinfoGeneratorEntries([tool("example", "", "Example")], {});
	const workspace = toolinfoGeneratorWorkspace(entries, {});
	document.body.innerHTML = workspace.html;
	workspace.mount();
	const choice = document.querySelector("[data-toolinfo-choice]");
	choice.value = entries[0].key;
	choice.dispatchEvent(new Event("change"));
	const title = document.querySelector('[data-toolinfo-field="title"]');
	const preview = document.querySelector("[data-toolinfo-preview]");
	try {
		const serialize = vi.spyOn(toolinfo, "toolinfoJson");
		const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:example");
		const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
		vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
		title.value = "Copy";
		document.querySelector("[data-toolinfo-copy]").click();
		await Promise.resolve();
		assert.equal(JSON.parse(preview.value).title, "Copy");
		assert.equal(writeText.mock.calls[0][0], preview.value);
		assert.equal(serialize.mock.calls.length, 1);
		title.value = "Download";
		document.querySelector("[data-toolinfo-download]").click();
		assert.equal(JSON.parse(preview.value).title, "Download");
		assert.equal(await create.mock.calls[0][0].text(), preview.value);
		assert.equal(serialize.mock.calls.length, 2);
		assert.deepEqual(revoke.mock.calls, [["blob:example"]]);
	} finally {
		vi.restoreAllMocks();
	}
});
