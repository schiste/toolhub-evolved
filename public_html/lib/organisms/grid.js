// SPDX-License-Identifier: GPL-3.0-or-later
import { $, esc } from "../core/dom.js";
import { fmt, t } from "../core/i18n.js";

/**
 * @template T
 * @param {string} cls
 * @param {T[]} items
 * @param {(item: T, index: number) => string} render
 * @returns {string}
 */
export function grid(cls, items, render) {
	// a11y: a grid of cards is a list (1.3.1). role="list" keeps the semantics
	// even though list-style:none is applied (Safari drops it otherwise).
	return `<ul class="card-grid ${cls}" role="list">${items.map((it, i) => `<li>${render(it, i)}</li>`).join("")}</ul>`;
}

// Keep short collections unchanged. Each larger page is a whole list or
// table. Local controls never issue a request or change the server page.
const PAGE_ROWS = 48;
/**
 * @template T
 * @param {string} key Static identifier unique within the view.
 * @param {T[]} items
 * @param {(rows:T[]) => string} render
 * @param {{offset?:number,total?:number}} [range]
 * @returns {{html:string,mount?:()=>void}}
 */
export function pagedGrid(key, items, render, { offset = 0, total = items.length } = {}) {
	if (items.length <= 100) return { html: render(items.slice(0, 100)) };
	const selector = `[data-grid="${key}"]`;
	// Preserve the page on an in-place refresh so the router can restore open
	// disclosures. A different search or route must start at the beginning.
	const route = location.pathname + location.search;
	const old = $(selector);
	const last = Math.floor((items.length - 1) / PAGE_ROWS);
	let page = old?.dataset.route === route ? Math.min(Number(old.dataset.index), last) : 0;
	const content = () => render(items.slice(page * PAGE_ROWS, (page + 1) * PAGE_ROWS));
	/** @param {number} index */
	const first = (index) => fmt(offset + index * PAGE_ROWS + 1);
	/** @param {number} index */
	const end = (index) => fmt(offset + Math.min(items.length, (index + 1) * PAGE_ROWS));
	const status = () => t("authors.showingRelatedTools", "Showing $1–$2 of $3", first(page), end(page), fmt(total));
	// Distinguish the local controls from any server pager next to them.
	/** @param {number} step */
	const label = (step) => {
		const index = page + step;
		const action = step < 0 ? t("pager.prev", "‹ Prev") : t("pager.next", "Next ›");
		return index < 0 || index > last ? action : `${action} (${first(index)}–${end(index)})`;
	};
	const html = `<div data-grid="${esc(key)}"><div data-grid-content>${content()}</div>
		<div class="pager">
			<button class="pager__btn" type="button" data-grid-prev ${page === 0 ? "disabled" : ""}>${esc(label(-1))}</button>
			<span class="pager__gap" role="status">${esc(status())}</span>
			<button class="pager__btn" type="button" data-grid-next ${page === last ? "disabled" : ""}>${esc(label(1))}</button>
		</div>
	</div>`;
	function mount() {
		const root = /** @type {HTMLElement} */ ($(selector));
		root.dataset.route = route;
		root.dataset.index = String(page);
		const body = /** @type {HTMLElement} */ ($("[data-grid-content]", root));
		const prev = /** @type {HTMLButtonElement} */ ($("[data-grid-prev]", root));
		const next = /** @type {HTMLButtonElement} */ ($("[data-grid-next]", root));
		const range = /** @type {HTMLElement} */ ($(".pager__gap", root));
		/** @param {number} step */
		const move = (step) => {
			if (!root.isConnected) return;
			page += step;
			root.dataset.index = String(page);
			body.innerHTML = content();
			prev.disabled = page === 0;
			next.disabled = page === last;
			prev.textContent = label(-1);
			next.textContent = label(1);
			range.textContent = status();
			$("a[href]", body)?.focus();
		};
		prev.addEventListener("click", () => move(-1));
		next.addEventListener("click", () => move(1));
	}
	return { html, mount };
}
