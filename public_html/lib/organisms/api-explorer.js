// SPDX-License-Identifier: GPL-3.0-or-later

import { runTask } from "../core/failures.js";
import { $, $$, esc } from "../core/dom.js";
import {
	API_EXPLORER_ENDPOINTS,
	buildExplorerRequest,
	endpointById,
	previewExplorerRequest
} from "../core/explorer.js";
import { t } from "../core/i18n.js";
import { button } from "../atoms/button.js";

/** @typedef {import("../core/explorer.js").ApiExplorerEndpoint} ApiExplorerEndpoint */
/** @typedef {import("../core/explorer.js").ApiExplorerResult} ApiExplorerResult */
/** @param {ApiExplorerEndpoint} endpoint @param {Record<string, string>} [values] */
function examples(endpoint, values = {}) {
	const request = buildExplorerRequest(endpoint, values);
	return [
		{
			key: "curl-proxy",
			heading: t("apiExplorer.proxyCurl", "Evolved cURL"),
			label: t("apiExplorer.copyProxyCurl", "Copy Evolved cURL"),
			code: request.curlProxy
		},
		...(endpoint.origin === "same-origin"
			? []
			: [
					{
						key: "curl-canonical",
						heading: t("apiExplorer.canonicalCurl", "Official Toolhub cURL"),
						label: t("apiExplorer.copyCanonicalCurl", "Copy official Toolhub cURL"),
						code: request.curlCanonical
					}
				]),
		{
			key: "fetch",
			heading: t("apiExplorer.fetchExample", "Fetch"),
			label: t("apiExplorer.copyFetch", "Copy fetch"),
			code: request.fetchExample
		}
	];
}

/** @param {ApiExplorerEndpoint} endpoint */
function endpointForm(endpoint) {
	const fields = endpoint.fields
		.map((field) => {
			const id = `api-field-${endpoint.id}-${field.name}`;
			const hint = field.hint ? `<span class="le__hint" id="${id}-hint">${esc(field.hint)}</span>` : "";
			const describedBy = field.hint ? ` aria-describedby="${id}-hint"` : "";
			return `<label class="le__label api-endpoint__field" for="${id}">
				${esc(field.label)}
				${hint}
				<input class="le__input" id="${id}" name="${esc(field.name)}" value="${esc(field.defaultValue || "")}" placeholder="${esc(field.placeholder || "")}"${field.required ? " required" : ""}${describedBy} />
			</label>`;
		})
		.join("");
	const request = buildExplorerRequest(endpoint);
	return `<form class="api-endpoint" data-api-endpoint="${esc(endpoint.id)}" aria-labelledby="api-endpoint-${esc(endpoint.id)}-title">
		<div class="api-endpoint__head">
			<h3 class="api-endpoint__title" id="api-endpoint-${esc(endpoint.id)}-title">
				<span class="api-method">GET</span>
				<span>${esc(endpoint.title)}</span>
			</h3>
			<code class="api-endpoint__path" data-api-path>${esc(request.path)}</code>
		</div>
		<p class="api-endpoint__desc">${esc(endpoint.description)}</p>
		${fields ? `<div class="api-endpoint__fields">${fields}</div>` : ""}
		<div class="api-endpoint__actions">
			${button(t("apiExplorer.runRequest", "Run request"), { variant: "primary", icon: "search", type: "submit" })}
			<a href="${esc(request.proxyUrl)}" target="_blank" rel="noopener nofollow">${t("apiExplorer.openJson", "Open JSON")}</a>
		</div>
		<div class="api-endpoint__examples" data-api-examples>${renderExamples(endpoint)}</div>
	</form>`;
}

/** @param {ApiExplorerEndpoint} endpoint @param {Record<string, string>} [values] */
function renderExamples(endpoint, values = {}) {
	return examples(endpoint, values)
		.map(
			(example) => `<div class="api-example">
				<div class="api-example__head">
					<strong>${esc(example.heading)}</strong>
					${button(example.label, {
						size: "sm",
						cls: "api-example__copy",
						attrs: `data-api-copy="${esc(example.key)}"`
					})}
				</div>
				<pre class="api-example__code" tabindex="0"><code>${esc(example.code)}</code></pre>
			</div>`
		)
		.join("");
}

export function renderApiExplorer() {
	return `<section class="api-explorer" data-api-explorer aria-labelledby="api-explorer-title">
		<div class="section-head api-explorer__section-head">
			<div>
				<h2 id="api-explorer-title">${t("apiExplorer.title", "Try read-only endpoints")}</h2>
				<p class="page__intro">${t("apiExplorer.intro", "Inspect responses from the local Toolhub catalog and copy requests for your client.")}</p>
			</div>
			<a href="https://toolhub.wikimedia.org/api-docs" target="_blank" rel="noopener nofollow">${t("apiExplorer.officialDocs", "Official docs")}</a>
		</div>
		<div class="api-explorer__layout">
			<div class="api-explorer__endpoints" aria-label="${t("apiExplorer.endpointForms", "Endpoint forms")}">
				${API_EXPLORER_ENDPOINTS.map((endpoint) => endpointForm(endpoint)).join("")}
			</div>
			<aside class="api-result" aria-labelledby="api-result-title">
				<h3 class="api-result__title" id="api-result-title">${t("apiExplorer.response", "Response")}</h3>
				<p class="api-result__status" data-api-status role="status" aria-live="polite" aria-atomic="true">${t("apiExplorer.chooseEndpoint", "Choose an endpoint and run a request.")}</p>
				<dl class="api-result__meta" data-api-meta></dl>
				<pre class="api-result__body" tabindex="0" aria-label="${t("apiExplorer.responseBody", "API response body")}" data-api-output><code>{}</code></pre>
			</aside>
		</div>
	</section>`;
}

/** @param {HTMLFormElement} form */
function formValues(form) {
	return Object.fromEntries(new FormData(form).entries());
}

/** @param {HTMLFormElement} form */
function formEndpoint(form) {
	const id = form.getAttribute("data-api-endpoint") || "";
	return endpointById(id);
}

/** @param {HTMLFormElement} form */
function updateFormExamples(form) {
	const endpoint = formEndpoint(form);
	if (!endpoint) return;
	const request = buildExplorerRequest(endpoint, /** @type {Record<string, string>} */ (formValues(form)));
	const path = $("[data-api-path]", form);
	if (path) path.textContent = request.path;
	const open = form.querySelector(".api-endpoint__actions a");
	if (open instanceof HTMLAnchorElement) open.href = request.proxyUrl;
	const target = $("[data-api-examples]", form);
	if (target) target.innerHTML = renderExamples(endpoint, /** @type {Record<string, string>} */ (formValues(form)));
}

/** @param {ApiExplorerResult} result */
function resultStatus(result) {
	if (result.error) return t("apiExplorer.requestFailed", "Request failed: $1", result.error);
	const status = result.status === null ? "" : `${result.status} ${result.statusText}`.trim();
	return t(
		"apiExplorer.requestComplete",
		"GET $1 returned $2 in $3 ms.",
		result.request.path,
		status,
		result.durationMs
	);
}

/** @param {ApiExplorerResult} result */
function renderResult(result) {
	const status = $("[data-api-status]");
	const meta = $("[data-api-meta]");
	const output = $("[data-api-output]");
	if (status) {
		status.classList.toggle("api-result__status--error", !result.ok);
		status.textContent = resultStatus(result);
	}
	if (meta) {
		const headers = Object.entries(result.headers)
			.map(([name, value]) => `<div><dt>${esc(name)}</dt><dd>${esc(value)}</dd></div>`)
			.join("");
		meta.innerHTML = `<div><dt>${t("apiExplorer.method", "Method")}</dt><dd>GET</dd></div>
			<div><dt>${t("apiExplorer.proxyUrl", "Local URL")}</dt><dd><code>${esc(result.request.proxyUrl)}</code></dd></div>
			<div><dt>${t("apiExplorer.canonicalUrl", "Canonical URL")}</dt><dd><code>${esc(result.request.canonicalUrl)}</code></dd></div>
			${headers}`;
	}
	if (output) output.innerHTML = `<code>${esc(result.error || result.bodyText || "{}")}</code>`;
}

// All explorer forms share one result panel. Invalidate before validation so
// even a cleared required field takes precedence over an earlier response.
/** @type {AbortController | null} */
let pendingPreview = null;

function cancelPreview() {
	pendingPreview?.abort();
	pendingPreview = null;
}

/** @param {HTMLFormElement} form */
function preparePreview(form) {
	cancelPreview();
	const endpoint = formEndpoint(form);
	if (!endpoint) return null;
	try {
		updateFormExamples(form);
		return endpoint;
	} catch (error) {
		$("[data-api-examples]", form)?.replaceChildren();
		$("[data-api-path]", form)?.replaceChildren();
		form.querySelector(".api-endpoint__actions a")?.removeAttribute("href");
		renderResult({
			ok: false,
			status: null,
			statusText: t("apiExplorer.validationError", "Validation error"),
			durationMs: 0,
			request: buildExplorerRequest(endpoint),
			headers: {},
			bodyText: "",
			error: error instanceof Error ? error.message : String(error)
		});
		return null;
	}
}

/** @param {HTMLFormElement} form */
async function runForm(form) {
	const endpoint = preparePreview(form);
	if (!endpoint) return;
	const status = $("[data-api-status]");
	if (status) {
		status.classList.remove("api-result__status--error");
		status.textContent = t("apiExplorer.loading", "Loading $1...", endpoint.title);
	}
	const controller = new AbortController();
	pendingPreview = controller;
	try {
		const result = await previewExplorerRequest(
			endpoint,
			/** @type {Record<string, string>} */ (formValues(form)),
			controller.signal
		);
		if (pendingPreview === controller && form.isConnected) renderResult(result);
	} finally {
		if (pendingPreview === controller) pendingPreview = null;
	}
}

/** @param {HTMLButtonElement} buttonEl */
async function copyExample(buttonEl) {
	const form = buttonEl.closest("form");
	if (!(form instanceof HTMLFormElement)) return;
	const endpoint = formEndpoint(form);
	if (!endpoint) return;
	const key = buttonEl.getAttribute("data-api-copy");
	const example = examples(endpoint, /** @type {Record<string, string>} */ (formValues(form))).find(
		(item) => item.key === key
	);
	if (!example) return;
	const status = $("[data-api-status]");
	try {
		await navigator.clipboard.writeText(example.code);
		if (status) status.textContent = t("apiExplorer.copied", "Copied $1.", example.label);
	} catch {
		if (status) {
			status.classList.add("api-result__status--error");
			status.textContent = t("apiExplorer.copyFailed", "Copy failed. Select the example text manually.");
		}
	}
}

export function mountApiExplorer() {
	cancelPreview();
	const root = $("[data-api-explorer]");
	if (!root) return;
	$$("[data-api-endpoint]", root).forEach((form) => {
		if (!(form instanceof HTMLFormElement)) return;
		form.addEventListener("input", () => {
			if (!preparePreview(form)) return;
			const status = $("[data-api-status]", root);
			if (status) {
				status.classList.remove("api-result__status--error");
				status.textContent = t("apiExplorer.chooseEndpoint", "Choose an endpoint and run a request.");
			}
			$("[data-api-meta]", root)?.replaceChildren();
			$("[data-api-output]", root)?.replaceChildren();
		});
		form.addEventListener("submit", (event) => {
			event.preventDefault();
			runTask("run-api-example", runForm(form));
		});
	});
	root.addEventListener("click", (event) => {
		const copy = /** @type {HTMLElement | null} */ (
			event.target instanceof Element ? event.target.closest("[data-api-copy]") : null
		);
		if (!(copy instanceof HTMLButtonElement)) return;
		event.preventDefault();
		runTask("copy-api-example", copyExample(copy));
	});
}
