// SPDX-License-Identifier: GPL-3.0-or-later
import { routeSignal } from "./route-signal.js";
import { exclusiveAction } from "../lib/core/failures.js";
import {
	digestArchive,
	digestEdition,
	digestSubscriptions,
	redeemSubscriptionToken,
	subscribeToDigest,
	removeDigestSubscription
} from "../lib/core/digest-api.js";
import { isJsonArray, isJsonRecord } from "../lib/core/json.js";
import { backendErrorMessage } from "../lib/core/api.js";
import { esc, safeUrl } from "../lib/core/dom.js";
import { formats, t } from "../lib/core/i18n.js";
import { serverSession, signedIn } from "../lib/core/session.js";

export const STYLESHEET = "/styles/digests.css";

/** @typedef {import("../lib/core/digest-api.js").Cadence} Cadence */
/** @type {Cadence[]} */
const CADENCES = ["daily", "weekly", "monthly"];
/** @param {Cadence} cadence */
const label = (cadence) =>
	({
		daily: t("digests.cadence.daily", "Daily"),
		weekly: t("digests.cadence.weekly", "Weekly"),
		monthly: t("digests.cadence.monthly", "Monthly")
	})[cadence];

/** @param {string | undefined} value */
function dateLabel(value) {
	const date = new Date(value || "");
	return Number.isNaN(date.getTime())
		? t("digests.dateUnavailable", "Date unavailable")
		: formats.edition.format(date);
}

/** @param {unknown} value @returns {value is Cadence} */
function isCadence(value) {
	return value === "daily" || value === "weekly" || value === "monthly";
}

/** @typedef {{cadence:Cadence,editionKey:string,title:string,introduction?:unknown,periodStart?:string|null,toolCount?:unknown}} Edition */
/** @param {unknown} value @returns {value is Edition} */
function isEdition(value) {
	return (
		isJsonRecord(value) &&
		isCadence(value.cadence) &&
		typeof value.editionKey === "string" &&
		value.editionKey !== "" &&
		typeof value.title === "string" &&
		(value.periodStart === undefined || value.periodStart === null || typeof value.periodStart === "string")
	);
}

/** @typedef {{cadence:Cadence,id:string|number,channel:"email"|"talk",active:boolean,wikiDomain?:string}} Subscription */
/** @param {unknown} value @returns {value is Subscription} */
function isSubscription(value) {
	return (
		isJsonRecord(value) &&
		isCadence(value.cadence) &&
		(typeof value.id === "string" || typeof value.id === "number") &&
		(value.channel === "email" || value.channel === "talk") &&
		typeof value.active === "boolean" &&
		(value.wikiDomain === undefined || typeof value.wikiDomain === "string")
	);
}

/** @param {Edition} edition */
function editionRow(edition) {
	const href = `/digests/${encodeURIComponent(edition.cadence)}/${encodeURIComponent(edition.editionKey)}`;
	const count = Number.isFinite(Number(edition.toolCount)) ? Number(edition.toolCount) : 0;
	return `<article class="digest-list__entry">
		<div class="digest-list__meta"><time class="digest-list__date" datetime="${esc(edition.periodStart || "")}">${esc(dateLabel(edition.periodStart || undefined))}</time>
		<span>${esc(t("digests.toolsAdded", "$1 {{PLURAL:$1|tool|tools}} added", count))}</span></div>
		<div class="digest-list__story">
		<h2><a href="${href}">${esc(edition.title)}</a></h2><p>${esc(edition.introduction)}</p>
		<a class="digest-list__read" href="${href}">${esc(t("digests.readEdition", "Read edition"))} <span aria-hidden="true">→</span></a></div>
	</article>`;
}

/** @param {Subscription} subscription */
function subscriptionRow(subscription) {
	const destination =
		subscription.channel === "email"
			? t("digests.subscription.wikimediaEmail", "Wikimedia email")
			: t("digests.subscription.talkDestination", "Talk page on $1", subscription.wikiDomain || "");
	const state = subscription.active
		? t("digests.subscription.active", "Active")
		: t("digests.subscription.paused", "Paused");
	return `<li class="digest-subscriptions__item" data-subscription-row="${esc(subscription.id)}"><div>
		<strong>${esc(label(subscription.cadence))} · ${esc(destination)}</strong><span>${esc(state)}</span></div>
		<button class="digest-text-button" type="button" data-delete-subscription="${esc(subscription.id)}">${esc(t("digests.subscription.stop", "Stop"))}</button></li>`;
}

/** @param {Subscription[]} subscriptions @param {Cadence} cadence */
function subscriptionSection(subscriptions, cadence) {
	if (!signedIn()) {
		return `<section class="digest-subscribe digest-subscribe--signed-out"><div><p class="digest-kicker">${esc(t("digests.subscribe.kicker", "Get the digest"))}</p>
		<h2>${esc(t("digests.subscribe.signInTitle", "Send updates to your Wikimedia account"))}</h2></div>
		<p>${esc(t("digests.subscribe.signInBody", "Sign in to receive an edition by Wikimedia email or on a wiki talk page."))}</p>
		<a class="btn btn--primary btn--md" href="/login">${esc(t("digests.subscribe.signIn", "Sign in to subscribe"))}</a></section>`;
	}
	const rows = subscriptions.map((subscription) => subscriptionRow(subscription)).join("");
	return `<section class="digest-subscribe" aria-labelledby="digest-subscribe-title"><div class="digest-subscribe__intro">
		<p class="digest-kicker">${esc(t("digests.subscribe.kicker", "Get the digest"))}</p>
		<h2 id="digest-subscribe-title">${esc(t("digests.subscribe.title", "Choose how it reaches you"))}</h2>
		<p>${esc(t("digests.subscribe.body", "Email uses your private Wikimedia email settings. Talk-page delivery posts from the configured service account."))}</p></div>
		<form class="digest-subscribe__form" data-digest-subscribe>
		<label>${esc(t("digests.subscribe.cadence", "Cadence"))}<select name="cadence">${CADENCES.map((item) => `<option value="${item}"${item === cadence ? " selected" : ""}>${esc(label(item))}</option>`).join("")}</select></label>
		<fieldset><legend>${esc(t("digests.subscribe.delivery", "Delivery"))}</legend>
		<label class="digest-choice"><input type="radio" name="channel" value="email" checked /><span><strong>${esc(t("digests.subscribe.email", "Wikimedia email"))}</strong><small>${esc(t("digests.subscribe.emailHint", "We never see or store your email address."))}</small></span></label>
		<label class="digest-choice"><input type="radio" name="channel" value="talk" /><span><strong>${esc(t("digests.subscribe.talk", "Wiki talk page"))}</strong><small>${esc(t("digests.subscribe.talkHint", "Choose any public Wikimedia wiki where your account exists."))}</small></span></label></fieldset>
		<label data-wiki-domain hidden>${esc(t("digests.subscribe.wiki", "Wiki domain"))}<input name="wikiDomain" value="meta.wikimedia.org" /></label>
		<button class="btn btn--primary btn--md" type="submit">${esc(t("digests.subscribe.submit", "Subscribe"))}</button>
		<p class="digest-subscribe__status" data-subscribe-status role="status" aria-live="polite"></p></form>
		${rows ? `<div class="digest-subscriptions"><h3>${esc(t("digests.subscription.current", "Current subscriptions"))}</h3><ul>${rows}</ul></div>` : ""}</section>`;
}

/** @param {Cadence} cadence @param {AbortSignal} [signal] */
async function archiveView(cadence, signal) {
	const owner = serverSession();
	const [archive, subscriptionData] = await Promise.all([
		digestArchive(cadence, undefined, signal),
		signedIn() ? digestSubscriptions(signal) : null
	]);
	const editions = isJsonArray(archive?.editions) ? archive.editions.filter((row) => isEdition(row)) : [];
	const hasMore = isJsonRecord(archive?.pagination) && archive.pagination.hasMore === true;
	const subscriptions =
		owner === serverSession() && isJsonArray(subscriptionData?.subscriptions)
			? subscriptionData.subscriptions.filter((row) => isSubscription(row))
			: [];
	return {
		title: `${label(cadence)} ${t("digests.title", "Toolhub Digest")}`,
		styles: [STYLESHEET],
		html: `<div class="digest-page"><header class="digest-masthead"><div class="digest-masthead__inner">
		<p class="digest-kicker">${esc(t("digests.masthead.kicker", "From the Toolhub catalog"))}</p><h1>${esc(t("digests.title", "Toolhub Digest"))}</h1>
		<p>${esc(t("digests.masthead.body", "A short editorial briefing on the tools newly added to Wikimedia's Toolhub."))}</p>
		<nav class="digest-cadences" aria-label="${esc(t("digests.cadence.label", "Digest cadence"))}">${CADENCES.map((item) => `<a href="/digests/${item}" class="digest-cadences__link${item === cadence ? " is-active" : ""}"${item === cadence ? ' aria-current="page"' : ""}>${esc(label(item))}</a>`).join("")}</nav>
		</div></header><main class="digest-layout"><div class="digest-layout__heading"><div><p class="digest-kicker">${esc(t("digests.archive.kicker", "Latest editions"))}</p><h2>${esc(label(cadence))}</h2></div>
		<a class="digest-rss" href="/feeds/digests/${cadence}.xml" target="_blank" rel="noopener">RSS <span aria-hidden="true">↗</span></a></div>
		<div class="digest-list" data-digest-list>${editions.map((edition) => editionRow(edition)).join("") || `<p class="digest-empty">${esc(t("digests.archive.empty", "No edition has been published for this cadence yet."))}</p>`}</div>
		${hasMore ? `<button class="btn btn--outline btn--md digest-load-more" type="button" data-digest-load-more>${esc(t("digests.archive.more", "Load older editions"))}</button>` : ""}
		${subscriptionSection(subscriptions, cadence)}</main></div>`,
		mount: () => mountArchive(cadence, owner)
	};
}

/** @param {Cadence} cadence @param {string} editionKey @param {AbortSignal} [signal] */
async function detailView(cadence, editionKey, signal) {
	const edition = await digestEdition(cadence, editionKey, signal);
	if (!edition || typeof edition.title !== "string" || typeof edition.html !== "string") {
		throw new Error(t("digests.notFound", "Digest edition not found"));
	}
	const metaUrl = typeof edition.metaPageUrl === "string" ? safeUrl(edition.metaPageUrl) : "";
	const publicationFooter = metaUrl
		? `<footer class="digest-edition-canonical"><p>${esc(t("digests.canonical", "This edition is permanently published on Meta-Wiki."))}</p>
		<a class="btn btn--outline btn--md" href="${metaUrl}" target="_blank" rel="noopener">${esc(t("digests.readOnMeta", "Read on Meta-Wiki"))} ↗</a></footer>`
		: "";
	return {
		title: edition.title,
		styles: [STYLESHEET],
		html: `<div class="digest-page digest-page--edition"><nav class="digest-edition-nav" aria-label="${esc(t("digests.editionNavigation", "Digest edition"))}">
		<a href="/digests/${esc(cadence)}"><span aria-hidden="true">←</span> ${esc(t("digests.backToArchive", "All $1 editions", label(cadence).toLowerCase()))}</a>
		<a href="/feeds/digests/${esc(cadence)}.xml" target="_blank" rel="noopener">RSS <span aria-hidden="true">↗</span></a></nav>
		<div class="digest-edition-body">${edition.html}</div>${publicationFooter}</div>`
	};
}

/** @param {"confirm" | "unsubscribe"} action */
async function actionView(action) {
	const token = new URLSearchParams(location.search).get("token") || "";
	try {
		await redeemSubscriptionToken(action, token);
		return actionResult(
			true,
			action === "confirm"
				? t("digests.action.confirmed", "Your digest subscription is confirmed.")
				: t("digests.action.unsubscribed", "That digest subscription has been stopped.")
		);
	} catch (error) {
		return actionResult(false, backendErrorMessage(error));
	}
}

/** @param {boolean} ok @param {string} message */
function actionResult(ok, message) {
	return {
		title: t("digests.title", "Toolhub Digest"),
		styles: [STYLESHEET],
		html: `<div class="digest-action"><p class="digest-kicker">${esc(t("digests.title", "Toolhub Digest"))}</p>
		<h1>${esc(ok ? t("digests.action.done", "You're all set") : t("digests.action.problem", "We couldn't update that subscription"))}</h1>
		<p>${esc(message)}</p><a class="btn btn--primary btn--md" href="/digests">${esc(t("digests.action.return", "Return to the digest"))}</a></div>`
	};
}

/** @param {ReturnType<typeof serverSession>} owner */
function mountSubscriptions(owner) {
	const form = document.querySelector("[data-digest-subscribe]");
	if (!(form instanceof HTMLFormElement)) return;
	const current = () => form.isConnected && serverSession() === owner;
	let revision = 0;
	const status = form.querySelector("[data-subscribe-status]");
	form.addEventListener("input", () => {
		revision++;
		if (status) status.textContent = "";
	});
	const domain = form.querySelector("[data-wiki-domain]");
	form.addEventListener("change", () => {
		if (domain instanceof HTMLElement) domain.hidden = new FormData(form).get("channel") !== "talk";
	});
	form.addEventListener(
		"submit",
		exclusiveAction(
			"subscribe-to-digest",
			async (event) => {
				event.preventDefault();
				if (!current()) return;
				const submitted = revision;
				const submit = form.querySelector('button[type="submit"]');
				const data = new FormData(form);
				if (submit instanceof HTMLButtonElement) submit.disabled = true;
				try {
					await subscribeToDigest({
						channel: data.get("channel"),
						cadence: data.get("cadence"),
						wikiDomain: data.get("wikiDomain")
					});
					if (current() && submitted === revision && status) {
						status.textContent = t("digests.subscribe.active", "Subscription active.");
					}
				} catch (error) {
					if (current() && submitted === revision && status) status.textContent = backendErrorMessage(error);
				} finally {
					if (submit instanceof HTMLButtonElement) submit.disabled = false;
				}
			},
			form
		)
	);
	document.querySelectorAll("[data-delete-subscription]").forEach((button) => {
		button.addEventListener(
			"click",
			exclusiveAction(
				"remove-digest-subscription",
				async () => {
					const id = button.getAttribute("data-delete-subscription");
					if (!id || !current() || !button.isConnected) {
						return;
					}
					button.setAttribute("disabled", "");
					try {
						await removeDigestSubscription(id);
						if (current()) button.closest("[data-subscription-row]")?.remove();
					} catch (error) {
						if (!current()) return;
						button.removeAttribute("disabled");
						throw error;
					}
				},
				form
			)
		);
	});
}

/** @param {Cadence} cadence @param {ReturnType<typeof serverSession>} owner */
function mountArchive(cadence, owner) {
	mountSubscriptions(owner);
	const button = document.querySelector("[data-digest-load-more]");
	const list = document.querySelector("[data-digest-list]");
	if (!(button instanceof HTMLButtonElement) || !(list instanceof HTMLElement)) return;
	const signal = routeSignal();
	const current = () => !signal.aborted && button.isConnected && list.isConnected;
	let page = 2;
	button.addEventListener(
		"click",
		exclusiveAction("load-older-digests", async () => {
			if (!current()) return;
			button.disabled = true;
			button.textContent = t("digests.archive.loading", "Loading…");
			try {
				const archive = await digestArchive(cadence, page, signal);
				if (!current()) return;
				const editions = isJsonArray(archive?.editions) ? archive.editions.filter((row) => isEdition(row)) : [];
				list.insertAdjacentHTML("beforeend", editions.map((edition) => editionRow(edition)).join(""));
				page += 1;
				if (!isJsonRecord(archive?.pagination) || archive.pagination.hasMore !== true) {
					button.remove();
					return;
				}
				button.textContent = t("digests.archive.more", "Load older editions");
			} catch {
				if (current()) button.textContent = t("digests.archive.loadError", "Try loading older editions again");
			} finally {
				if (current()) button.disabled = false;
			}
		})
	);
}

/** @param {string | undefined} cadence @param {string | undefined} editionKey @param {string | undefined} action @param {AbortSignal} [signal] */
export function viewDigests(cadence, editionKey, action, signal) {
	if (action === "confirm" || action === "unsubscribe") return actionView(action);
	const selected = isCadence(cadence) ? cadence : "weekly";
	return editionKey ? detailView(selected, editionKey, signal) : archiveView(selected, signal);
}
