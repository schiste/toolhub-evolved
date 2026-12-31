// SPDX-License-Identifier: GPL-3.0-or-later
import { esc, safeUrl } from "./dom.js";

const LINK_ATTRS = 'target="_blank" rel="noopener nofollow"';

/** @param {string} value */
function decodeEscapedUrl(value) {
	// Decode ampersands last so a literal entity name cannot be decoded again.
	return value
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&quot;", '"')
		.replaceAll("&#39;", "'")
		.replaceAll("&amp;", "&");
}

/**
 * @param {string[]} tokens
 * @param {string} html
 */
function tokenFor(tokens, html) {
	const key = `\uE000MD${tokens.length}\uE000`;
	tokens.push(html);
	return key;
}

/**
 * @param {string} value
 * @param {string[]} tokens
 */
function restoreTokens(value, tokens) {
	return value.replaceAll(/\uE000MD(\d+)\uE000/g, (_, i) => tokens[Number(i)] || "");
}

/**
 * @param {string} hrefText
 * @param {string} labelHtml
 */
function linkHtml(hrefText, labelHtml) {
	const href = safeUrl(decodeEscapedUrl(hrefText));
	if (!href) return "";
	return `<a href="${href}" ${LINK_ATTRS}>${labelHtml}</a>`;
}

/** @param {string} value */
function trimLinkedPunctuation(value) {
	let url = value;
	let trail = "";
	while (/[!),.:;?]$/.test(url)) {
		trail = url.slice(-1) + trail;
		url = url.slice(0, -1);
	}
	return { url, trail };
}

/**
 * @param {string} value
 * @param {{ allowLinks?: boolean }} [opts]
 */
function renderInline(value, opts = {}) {
	const allowLinks = opts.allowLinks !== false;
	/** @type {string[]} */
	// Stryker disable next-line ArrayDeclaration — a seeded element is never indexed (token keys derive from the live array length), so it is unobservable.
	const tokens = [];
	let out = value.replaceAll(/`([^\n`]+)`/g, (_, code) => tokenFor(tokens, `<code>${code}</code>`));

	if (allowLinks) {
		// Consume incomplete links once, including any nested "[".
		out = out.replaceAll(/\[([^\n\]]+)(?:]\(([^\n)]+)(\))?)?/g, (match, label, href, closed) => {
			if (!closed) return match;
			const linked = linkHtml(href, renderInline(label, { allowLinks: false }));
			return tokenFor(tokens, linked || match);
		});
		out = out.replaceAll(/&lt;(https?:\/\/\S+?)&gt;/gi, (_, href) => {
			const linked = linkHtml(href, href);
			// Stryker disable next-line StringLiteral — the regex guarantees an http(s) URL, so linkHtml never returns empty and this fallback is dead.
			return tokenFor(tokens, linked || `&lt;${href}&gt;`);
		});
		out = out.replaceAll(/\bhttps?:\/\/[^\s<]+/gi, (match) => {
			const parts = trimLinkedPunctuation(match);
			// Stryker disable next-line ConditionalExpression — a matched bare URL always starts with http(s) and cannot trim to empty, so this guard never fires.
			if (!parts.url) return match;
			const linked = linkHtml(parts.url, parts.url);
			return tokenFor(tokens, linked ? linked + parts.trail : match);
		});
	}

	out = out
		.replaceAll(/\*\*([^*]+(?:\*[^*]+)*)\*\*/g, "<strong>$1</strong>")
		.replaceAll(/__([^_]+(?:_[^_]+)*)__/g, "<strong>$1</strong>")
		.replaceAll(/(^|[^*])\*([^\s*](?:[^*]*[^\s*])?)\*(?!\*)/g, "$1<em>$2</em>")
		.replaceAll(/(^|\W)_([^\s_](?:[^_]*[^\s_])?)_(?!\w)/g, "$1<em>$2</em>");

	return restoreTokens(out, tokens);
}

/** @param {string} line */
function isBlank(line) {
	return !line.trim();
}

/** @param {string} line */
function isFence(line) {
	return /^ {0,3}```/.test(line);
}

/** @param {string} line */
function headingMatch(line) {
	// Keep one character even for headings of just spaces or hashes.
	const prefix = /^(#{1,6})\s+(.)/.exec(line);
	if (!prefix?.[1]) return null;
	const tail = line.slice(prefix[0].length).trimEnd();
	let end = tail.length;
	while (tail.endsWith("#", end)) end--;
	const text = prefix[2] + tail.slice(0, end).trimEnd();
	if (/[\u2028\u2029]/.test(text)) return null;
	return { level: prefix[1].length, text };
}

/** @param {string} line */
function blockquoteMatch(line) {
	// Stryker disable next-line Regex — the trailing `$` is redundant: `.*` is greedy to end-of-line (lines never contain newlines), so dropping `$` is unobservable.
	return /^ {0,3}&gt; ?(.*)$/.exec(line);
}

/** @param {string} line */
function unorderedMatch(line) {
	return /^ {0,3}[*-]\s+((?:\S.*)?)$/.exec(line);
}

/** @param {string} line */
function orderedMatch(line) {
	return /^ {0,3}\d+\.\s+((?:\S.*)?)$/.exec(line);
}

/** @param {string} line */
function isBlockStart(line) {
	return isFence(line) || headingMatch(line) || blockquoteMatch(line) || unorderedMatch(line) || orderedMatch(line);
}

/**
 * @param {string[]} lines
 * @param {number} start
 * @param {boolean} ordered
 */
function renderList(lines, start, ordered) {
	const tag = ordered ? "ol" : "ul";
	const matcher = ordered ? orderedMatch : unorderedMatch;
	/** @type {string[]} */
	const items = [];
	let i = start;

	for (let line = lines[i]; line !== undefined; line = lines[i]) {
		const first = matcher(line);
		if (!first) break;
		const itemLines = [first[1]];
		i++;

		for (
			let next = lines[i];
			next !== undefined && !isBlank(next) && !matcher(next) && !isBlockStart(next);
			next = lines[i]
		) {
			itemLines.push(next.trim());
			i++;
		}
		items.push(`<li>${renderInline(itemLines.join(" "))}</li>`);
	}
	return { html: `<${tag}>${items.join("")}</${tag}>`, next: i };
}

/**
 * @param {string} escaped
 * @returns {string}
 */
function renderBlocks(escaped) {
	const lines = escaped.split("\n");
	/** @type {string[]} */
	const out = [];
	let i = 0;

	for (let line = lines[i]; line !== undefined; line = lines[i]) {
		if (isBlank(line)) {
			i++;
			continue;
		}

		if (isFence(line)) {
			const code = [];
			i++;
			for (let next = lines[i]; next !== undefined && !isFence(next); next = lines[i]) {
				code.push(next);
				i++;
			}
			// Stryker disable next-line ConditionalExpression,EqualityOperator — when the fence is unterminated i is already at EOF, so the `<=`/true variants only no-op past end: unobservable.
			if (i < lines.length) i++;
			out.push(`<pre><code>${code.join("\n")}</code></pre>`);
			continue;
		}

		const heading = headingMatch(line);
		if (heading) {
			const { level, text } = heading;
			out.push(`<h${level}>${renderInline(text)}</h${level}>`);
			i++;
			continue;
		}

		if (blockquoteMatch(line)) {
			const quote = [];

			for (let next = lines[i]; next !== undefined; next = lines[i]) {
				const quoted = blockquoteMatch(next);
				if (!quoted) break;
				quote.push(quoted[1]);
				i++;
			}
			const inner = renderBlocks(quote.join("\n"));
			out.push(`<blockquote>${inner}</blockquote>`);
			continue;
		}

		if (unorderedMatch(line)) {
			const rendered = renderList(lines, i, false);
			out.push(rendered.html);
			i = rendered.next;
			continue;
		}

		if (orderedMatch(line)) {
			const rendered = renderList(lines, i, true);
			out.push(rendered.html);
			i = rendered.next;
			continue;
		}

		const paragraph = [];

		for (let next = lines[i]; next !== undefined && !isBlank(next) && !isBlockStart(next); next = lines[i]) {
			paragraph.push(next);
			i++;
		}
		out.push(`<p>${renderInline(paragraph.join("\n"))}</p>`);
	}

	return out.join("\n");
}

/** @param {unknown} src */
export function renderMarkdown(src) {
	// Stryker disable next-line all — for every guard-caught input (null/undefined/blank) the downstream esc()+renderBlocks() pipeline already yields "", so the early return is a pure optimization and its mutants are equivalent.
	if (src === null || src === undefined || !String(src).trim()) return "";
	const escaped = esc(src).replaceAll(/\r\n?/g, "\n");
	return renderBlocks(escaped);
}
