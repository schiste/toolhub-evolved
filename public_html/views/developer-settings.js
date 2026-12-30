// SPDX-License-Identifier: GPL-3.0-or-later
import { routeSignal } from "./route-signal.js";
import { serverSession } from "../lib/core/session.js";
import { exclusiveAction } from "../lib/core/failures.js";
import { authorKeys, registerAuthorKey, revokeAuthorKey, toolinfoSigningPayload } from "../lib/core/author-key-api.js";
import { isJsonArray, isJsonRecord, parseJson } from "../lib/core/json.js";
import { $, $input, esc } from "../lib/core/dom.js";
import { backendErrorExplanation } from "../lib/core/api.js";
import { t, tWithElements } from "../lib/core/i18n.js";
import {
	TOOLINFO_DATA_MODEL_URL,
	TOOLINFO_EXAMPLE_JSON,
	TOOLINFO_SCHEMA_URL,
	TOOLINFO_SCHEMA_VERSION
} from "../lib/core/toolinfo-docs.js";
import { button } from "../lib/atoms/button.js";
import { fArea, fInput } from "../lib/atoms/form-fields.js";
import { icon } from "../lib/atoms/icon.js";
import { accountSection, accountWorkbenchPage } from "../lib/organisms/account-workbench.js";

const TOOLHUB_BASE = "https://toolhub.wikimedia.org";
const TOOLHUB_DEVELOPER_SETTINGS_URL = `${TOOLHUB_BASE}/developer-settings`;

/** @param {string} label @param {string} id @param {number} rows */
function outputArea(label, id, rows) {
	return `<label class="le__label">${esc(label)}
		<textarea class="le__input account-keys__output" id="${esc(id)}" rows="${rows}" readonly></textarea></label>`;
}

/** @param {string} href @param {string} label */
function externalButton(href, label) {
	return button(label, {
		variant: "outline",
		href,
		icon: "external",
		attrs: 'target="_blank" rel="noopener nofollow"'
	});
}

/** @param {unknown} value */
function areaValue(value) {
	return String(value || "").trim();
}

/** @param {string} id */
function textAreaValue(id) {
	const el = /** @type {HTMLTextAreaElement | null} */ ($(`#${id}`));
	return areaValue(el?.value);
}

/** @param {string} id @param {string} value */
function setTextAreaValue(id, value) {
	const el = /** @type {HTMLTextAreaElement | null} */ ($(`#${id}`));
	if (el) el.value = value;
}

/** @param {string} message @param {"ok" | "err" | ""} [kind] */
function setDeveloperResult(message, kind = "") {
	const out = $("[data-developer-result]");
	if (!out) return;
	out.className = `at__result${kind ? ` at__result--${kind}` : ""}`;
	out.textContent = message;
}

/** @typedef {{keyId:string,algorithm?:string|null,fingerprint?:string|null,revokedAt?:string|null}} AuthorKey */

/** @param {unknown} value @returns {value is AuthorKey} */
function isAuthorKey(value) {
	return (
		isJsonRecord(value) &&
		typeof value.keyId === "string" &&
		/^[A-Za-z0-9_.:-]{1,128}$/.test(value.keyId) &&
		[value.algorithm, value.fingerprint, value.revokedAt].every(
			(field) => field === null || field === undefined || typeof field === "string"
		)
	);
}

/** @param {AuthorKey[]} keys */
function activeKeys(keys) {
	return keys.filter((key) => !key.revokedAt);
}

/** @param {AuthorKey} key */
function authorKeyRow(key) {
	const revoked = Boolean(key.revokedAt);
	const statusClass = revoked ? "review-rejected" : "review-approved";
	const status = revoked ? t("developerSettings.keyRevoked", "Revoked") : t("developerSettings.keyActive", "Active");
	return `<tr>
		<td data-label="${t("developerSettings.keyIdColumn", "Key id")}"><code>${esc(key.keyId)}</code></td>
		<td data-label="${t("developerSettings.keyAlgorithm", "Algorithm")}">${esc(key.algorithm || "ed25519")}</td>
		<td data-label="${t("developerSettings.keyFingerprint", "Fingerprint")}"><code>${esc(key.fingerprint || "")}</code></td>
		<td data-label="${t("developerSettings.keyStatus", "Status")}"><span class="sync-badge sync-badge--${statusClass}">${esc(status)}</span></td>
		<td data-label="${t("developerSettings.keyActions", "Actions")}">
			${revoked ? "" : button(t("developerSettings.revokeKey", "Revoke"), { variant: "danger", size: "sm", attrs: `data-author-key-revoke="${esc(key.keyId)}"` })}
		</td>
	</tr>`;
}

/** @param {AuthorKey[]} keys */
function authorKeysTable(keys) {
	if (keys.length === 0) {
		return `<p class="empty">${t("developerSettings.noAuthorKeys", "No public keys registered yet.")}</p>`;
	}
	return `<div class="account-records__table-wrap">
		<table class="account-records__table account-keys__table">
			<caption class="skip-label">${t("developerSettings.authorKeysCaption", "Registered signed-toolinfo public keys")}</caption>
			<thead><tr>
				<th scope="col">${t("developerSettings.keyIdColumn", "Key id")}</th>
				<th scope="col">${t("developerSettings.keyAlgorithm", "Algorithm")}</th>
				<th scope="col">${t("developerSettings.keyFingerprint", "Fingerprint")}</th>
				<th scope="col">${t("developerSettings.keyStatus", "Status")}</th>
				<th scope="col">${t("developerSettings.keyActions", "Actions")}</th>
			</tr></thead>
			<tbody>${keys.map((key) => authorKeyRow(key)).join("")}</tbody>
		</table>
	</div>`;
}

/** @param {AuthorKey[]} keys */
function authorKeyOptions(keys) {
	const active = activeKeys(keys);
	if (active.length === 0) {
		return `<option value="">${t("developerSettings.noActiveKeys", "No active keys")}</option>`;
	}
	return active.map((key) => `<option value="${esc(key.keyId)}">${esc(key.keyId)}</option>`).join("");
}

/** @param {AuthorKey[]} keys */
function renderAuthorKeys(keys) {
	const list = $("[data-author-keys-list]");
	const select = /** @type {HTMLSelectElement | null} */ ($("[data-sign-key]"));
	if (list) list.innerHTML = authorKeysTable(keys);
	if (select) {
		select.innerHTML = authorKeyOptions(keys);
		select.disabled = activeKeys(keys).length === 0;
	}
}

export function viewDeveloperSettings() {
	const toolhubActions = `${externalButton(
		TOOLHUB_DEVELOPER_SETTINGS_URL,
		t("developerSettings.openToolhub", "Open Toolhub developer settings")
	)}
		${button(t("developerSettings.reconnect", "Reconnect Toolhub OAuth"), {
			variant: "outline",
			href: "/oauth/login"
		})}`;
	const signedToolinfoBody = `<div class="prose account-keys__schema-note">
		<h3>${t("developerSettings.toolinfoSchemaHeading", "toolinfo.json reference")}</h3>
		<p>${tWithElements("developerSettings.toolinfoSchemaBody", "Toolhub validates crawler input against $1. Start with the required fields, add _schema for the version marker, then build a signing payload from the exact object you publish.", { html: `<code>${esc(TOOLINFO_SCHEMA_VERSION)}</code>` })}</p>
		<pre tabindex="0" aria-label="${t("developerSettings.toolinfoExampleLabel", "Minimal toolinfo JSON example")}"><code>${esc(TOOLINFO_EXAMPLE_JSON)}</code></pre>
		<p><a href="${esc(TOOLINFO_SCHEMA_URL)}" target="_blank" rel="noopener nofollow">${t("developerSettings.openToolinfoSchema", "Open official schema source")} ${icon("external")}</a><br>
		<a href="${esc(TOOLINFO_DATA_MODEL_URL)}" target="_blank" rel="noopener nofollow">${t("developerSettings.openToolinfoFieldReference", "Open Toolhub field reference")} ${icon("external")}</a></p>
	</div>
	<div class="account-keys__layout">
		<form class="account-keys__form" data-author-key-form novalidate>
			${fInput(t("developerSettings.keyId", "Key id"), "author-key-id", "", { req: true, ph: "release-2026", hint: t("developerSettings.keyIdHint", "Stable id used in the toolinfo signature metadata."), max: 128 })}
			${fArea(t("developerSettings.publicKey", "Ed25519 public key"), "author-public-key", "", t("developerSettings.publicKeyHint", "PEM public key or base64 raw 32-byte Ed25519 public key."), { rows: 4, max: false })}
			<div class="account-keys__actions">${button(t("developerSettings.registerKey", "Register key"), { variant: "primary", type: "submit" })}</div>
		</form>
		<div class="account-keys__list" data-author-keys-list>${t("developerSettings.keysLoading", "Loading keys...")}</div>
	</div>
	<form class="account-keys__signer" data-signing-form novalidate>
		<label class="le__label">${t("developerSettings.signingKey", "Signing key")}
			<select class="le__input" id="signature-key" data-sign-key></select>
		</label>
		${fArea(t("developerSettings.toolinfoItem", "Toolinfo item"), "signature-toolinfo", "", t("developerSettings.toolinfoItemHint", "Use the exact toolinfo object the crawler will read."), { rows: 8, max: false })}
		<div class="account-keys__actions">${button(t("developerSettings.buildPayload", "Build payload"), { variant: "outline", type: "submit" })}</div>
	</form>
	<div class="account-keys__payloads" data-signature-output hidden>
		${outputArea(t("developerSettings.canonicalPayload", "Canonical payload"), "signature-canonical", 6)}
		${outputArea(t("developerSettings.canonicalPayloadBase64", "Canonical payload, base64"), "signature-canonical-base64", 2)}
		${outputArea(t("developerSettings.signatureMetadata", "Signature metadata"), "signature-metadata", 5)}
		${outputArea(t("developerSettings.signedToolinfoPreview", "Signed toolinfo preview"), "signature-preview", 8)}
	</div>
	<p class="at__result" data-developer-result aria-live="polite"></p>`;
	const html = accountWorkbenchPage({
		active: "developer",
		title: t("developerSettings.title", "Developer settings"),
		intro: t(
			"developerSettings.intro",
			"Manage Evolved developer features connected to this sign-in. Official Toolhub developer tasks open on Toolhub."
		),
		actions: toolhubActions,
		body: `
			${accountSection({
				id: "developer-signed-toolinfo-title",
				title: t("developerSettings.signedToolinfoTitle", "Signed toolinfo authorship"),
				intro: t(
					"developerSettings.signedToolinfoNote",
					"Register Ed25519 public keys for Evolved-only signed toolinfo verification. Private keys stay outside Evolved."
				),
				body: signedToolinfoBody,
				className: "account-keys"
			})}`
	});
	function mount() {
		const root = $("[data-developer-result]");
		if (!root) return;
		const owner = serverSession();
		const signal = routeSignal();
		const current = () => !signal.aborted && root.isConnected && serverSession() === owner;
		let revision = 0;
		async function loadKeys() {
			const request = ++revision;
			const data = await authorKeys(signal);
			if (!current() || request !== revision) return;
			if (!data) throw new Error(t("developerSettings.keysUnavailable", "Unable to load public keys."));
			const keys = data.keys === undefined ? [] : data.keys;
			if (!isJsonArray(keys) || !keys.every((key) => isAuthorKey(key))) {
				throw new TypeError("Invalid author key list");
			}
			renderAuthorKeys(keys);
		}
		loadKeys().catch((error) => {
			if (!current() || revision !== 1) return;
			renderAuthorKeys([]);
			setDeveloperResult(backendErrorExplanation(error), "err");
		});
		$("[data-author-key-form]")?.addEventListener(
			"submit",
			exclusiveAction(
				"register-author-key",
				async (event) => {
					event.preventDefault();
					if (!current()) return;
					setDeveloperResult(t("developerSettings.registeringKey", "Registering key..."));
					try {
						const keyId = $input("#author-key-id")?.value.trim() || "";
						const key = textAreaValue("author-public-key");
						await registerAuthorKey(keyId, key);
						if (!current()) return;
						if (
							$input("#author-key-id")?.value.trim() === keyId &&
							textAreaValue("author-public-key") === key
						) {
							/** @type {HTMLFormElement | null} */ ($("[data-author-key-form]"))?.reset();
						}
						await loadKeys();
						if (!current()) return;
						setDeveloperResult(t("developerSettings.keyRegistered", "Public key registered."), "ok");
					} catch (error) {
						if (!current()) return;
						setDeveloperResult(
							t(
								"developerSettings.keyRegisterFailed",
								"Key registration failed: $1",
								backendErrorExplanation(error)
							),
							"err"
						);
					}
				},
				root
			)
		);
		$("[data-author-keys-list]")?.addEventListener(
			"click",
			exclusiveAction(
				"revoke-author-key",
				async (event) => {
					const target =
						event.target instanceof HTMLElement ? event.target.closest("[data-author-key-revoke]") : null;
					const keyId = target?.getAttribute("data-author-key-revoke") || "";
					if (!keyId || !current()) return;
					setDeveloperResult(t("developerSettings.revokingKey", "Revoking key..."));
					try {
						await revokeAuthorKey(keyId);
						if (!current()) return;
						await loadKeys();
						if (!current()) return;
						setDeveloperResult(t("developerSettings.keyRevokedOk", "Public key revoked."), "ok");
					} catch (error) {
						if (!current()) return;
						setDeveloperResult(
							t(
								"developerSettings.keyRevokeFailed",
								"Key revocation failed: $1",
								backendErrorExplanation(error)
							),
							"err"
						);
					}
				},
				root
			)
		);
		$("[data-signing-form]")?.addEventListener("input", () => {
			if (!current()) return;
			const output = $("[data-signature-output]");
			if (output) output.hidden = true;
		});
		$("[data-signing-form]")?.addEventListener(
			"submit",
			exclusiveAction(
				"sign-toolinfo",
				async (event) => {
					event.preventDefault();
					if (!current()) return;
					const key = /** @type {HTMLSelectElement | null} */ ($("[data-sign-key]"));
					const keyId = key?.value || "";
					const source = textAreaValue("signature-toolinfo");
					const unchanged = () =>
						source === textAreaValue("signature-toolinfo") && (key?.value || "") === keyId;
					let toolinfo;
					try {
						const input = parseJson(source);
						const record = typeof input === "string" ? parseJson(input) : input;
						if (!isJsonRecord(record) || typeof record.name !== "string" || !record.name.trim()) {
							throw new TypeError("Expected a named toolinfo object");
						}
						toolinfo = typeof input === "string" ? input : record;
					} catch {
						setDeveloperResult(
							t("developerSettings.invalidToolinfoJson", "Toolinfo must be valid JSON."),
							"err"
						);
						return;
					}
					setDeveloperResult(t("developerSettings.buildingPayload", "Building canonical payload..."));
					try {
						const data = await toolinfoSigningPayload(keyId, toolinfo);
						if (!current()) return;
						if (!unchanged()) {
							setDeveloperResult("");
							return;
						}
						setTextAreaValue("signature-canonical", data.canonicalPayload);
						setTextAreaValue("signature-canonical-base64", data.canonicalPayloadBase64);
						setTextAreaValue("signature-metadata", JSON.stringify(data.signatureMetadata, null, 2));
						setTextAreaValue("signature-preview", JSON.stringify(data.signedToolinfoPreview, null, 2));
						const output = $("[data-signature-output]");
						if (output) output.hidden = false;
						setDeveloperResult(t("developerSettings.payloadReady", "Canonical payload ready."), "ok");
					} catch (error) {
						if (!current()) return;
						setDeveloperResult(
							t(
								"developerSettings.payloadFailed",
								"Payload generation failed: $1",
								backendErrorExplanation(error)
							),
							"err"
						);
					}
				},
				root
			)
		);
	}
	return { title: t("developerSettings.docTitle", "Developer settings - Toolhub"), html, mount };
}
