// SPDX-License-Identifier: GPL-3.0-or-later
import { reportFailure } from "./failures.js";
import { translationMetrics } from "./i18n.js";

const PREFIX = "toolhub-evolved";
const APP_BOOT_START = `${PREFIX}:app-boot-start`;
/** @typedef {{ name: string, mark?: string, measure?: string, at: number, detail: Record<string,unknown> }} FrontendTiming */
/** @type {FrontendTiming[]} */
export const FRONTEND_TIMINGS = [];
export const FRONTEND_TIMING_LIMIT = 200;
export const PAGE_ERROR_LIMIT = 80;

const markedOnce = new Set();
const PAGE_LOG_LIMIT = 80;
/** @type {Array<{level: string, message: string, at: number}>} */
const PAGE_LOGS = [];
/** @type {Array<{kind: string, message: string, at: number}>} */
const PAGE_ERRORS = [];
let pageStartedAt = Date.now();
let pagePath = typeof location === "object" ? location.pathname : "/";
let consoleCaptureReady = false;

/** @returns {Partial<Performance> | null} */
function perf() {
	return typeof globalThis.performance === "object" ? globalThis.performance : null;
}

function now() {
	const p = perf();
	return typeof p?.now === "function" ? p.now() : Date.now();
}

/**
 * @param {string} markName
 * @param {Record<string,unknown>} detail
 * @param {number} [startTime]
 */
function safeMark(markName, detail, startTime) {
	const p = perf();
	if (typeof p?.mark !== "function") return;
	try {
		// Performance entries live independently of FRONTEND_TIMINGS. Reusing a
		// mark name without clearing the previous entry would therefore grow the
		// browser's performance timeline forever during a long SPA session.
		p.clearMarks?.(markName);
	} catch {
		reportFailure("clear-marks");
	}
	try {
		p.mark(markName, startTime === undefined ? { detail } : { detail, startTime });
	} catch {
		try {
			p.mark(markName);
		} catch {
			reportFailure("performance-mark");
		}
	}
}

/**
 * @param {string} measureName
 * @param {string} start
 * @param {string} end
 * @param {Record<string,unknown>} detail
 */
function safeMeasure(measureName, start, end, detail) {
	const p = perf();
	if (typeof p?.measure !== "function") return;
	try {
		// Keep one current measurement per diagnostic name; the exported timing
		// buffer already retains the bounded recent history used by the report UI.
		p.clearMeasures?.(measureName);
	} catch {
		reportFailure("clear-measures");
	}
	try {
		p.measure(measureName, { start, end, detail });
	} catch {
		try {
			p.measure(measureName, start, end);
		} catch {
			reportFailure("performance-measure");
		}
	}
}

function exposeTimings() {
	try {
		if (Object.prototype.hasOwnProperty.call(globalThis, "__toolhubEvolvedTimings")) return;
		Object.defineProperty(globalThis, "__toolhubEvolvedTimings", {
			configurable: true,
			get: () => FRONTEND_TIMINGS
		});
	} catch {
		reportFailure("expose-timings");
	}
}

/** @param {FrontendTiming} entry */
function rememberTiming(entry) {
	FRONTEND_TIMINGS.push(entry);
	if (FRONTEND_TIMINGS.length > FRONTEND_TIMING_LIMIT) {
		FRONTEND_TIMINGS.splice(0, FRONTEND_TIMINGS.length - FRONTEND_TIMING_LIMIT);
	}
}

/**
 * @param {string} name
 * @param {Record<string,unknown>} [detail]
 * @param {number} [startTime]
 */
export function markFrontendTiming(name, detail = {}, startTime) {
	exposeTimings();
	const markName = `${PREFIX}:${name}`;
	const at = startTime === undefined ? now() : startTime;
	const entry = { name, mark: markName, at, detail };
	rememberTiming(entry);
	safeMark(markName, detail, startTime);
	try {
		document.dispatchEvent(new CustomEvent("toolhub:frontend-timing", { detail: entry }));
	} catch {
		reportFailure("timing-event");
	}
	return entry;
}

/**
 * @param {string} name
 * @param {Record<string,unknown>} [detail]
 * @param {number} [startTime]
 */
export function markFrontendTimingOnce(name, detail = {}, startTime) {
	if (markedOnce.has(name)) return null;
	markedOnce.add(name);
	return markFrontendTiming(name, detail, startTime);
}

/**
 * @param {string} name
 * @param {Record<string,unknown>} [detail]
 * @param {string} [startMark]
 */
export function measureFrontendTiming(name, detail = {}, startMark = APP_BOOT_START) {
	const endMark = `${PREFIX}:${name}:end`;
	const endedAt = now();
	safeMark(endMark, detail);
	safeMeasure(`${PREFIX}:${name}`, startMark, endMark, detail);
	const entry = { name, measure: `${PREFIX}:${name}`, at: endedAt, detail };
	rememberTiming(entry);
	return entry;
}

export function markAppBootStart() {
	return markFrontendTimingOnce("app-boot-start", { path: location.pathname }, 0);
}

/** @param {unknown} value @param {number} [depth] @returns {string} */
function diagnosticValue(value, depth = 0) {
	if (value instanceof Error) return redact(`${value.name}: ${value.message}\n${value.stack || ""}`).slice(0, 4000);
	if (value === null || value === undefined) return String(value);
	if (typeof value === "string") return redact(value).slice(0, 4000);
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	if (depth >= 2) {
		return "[object]";
	}
	if (Array.isArray(value)) {
		return `[${value
			.slice(0, 10)
			.map((item) => diagnosticValue(item, depth + 1))
			.join(", ")}]`;
	}
	if (typeof value === "object") {
		try {
			return JSON.stringify(diagnosticContext(value)).slice(0, 4000);
		} catch {
			return "[unserializable object]";
		}
	}
	return redact(String(value)).slice(0, 4000);
}

/** @param {string} value */
function redact(value) {
	// Drop the remainder of unstructured text at a credential marker. Values
	// may span words, escaped JSON or several cookie pairs.
	const safe = value.replaceAll(/(?:https?:\/\/|\/)[^\s"'<>]+/gi, (url) =>
		url.replace(/[?#].*/s, "").replace(/^(https?:)?\/\/[^/]*@/i, "$1//")
	);
	const marker = safe.search(
		/(?:authorization|cookie|token|secret|password|csrf|api[-_]?key)["']?\s*[:=]|\bbearer\s/i
	);
	return marker < 0 ? safe : `${safe.slice(0, marker)}[redacted]`;
}

/**
 * Copy data before review. Never pass a live provider object or a toJSON
 * method to the issue publisher. Depth is bounded for cyclic console data.
 * @param {unknown} value
 * @param {number} [depth]
 * @param {WeakSet<object>} [seen]
 * @returns {unknown}
 */
export function diagnosticContext(value, depth = 0, seen = new WeakSet()) {
	if (typeof value === "string") return redact(value);
	if (typeof value === "bigint") return String(value);
	if (typeof value === "function") return undefined;
	if (value === null || typeof value !== "object") return value;
	if (depth >= 8 || seen.has(value)) return "[object]";
	seen.add(value);
	if (Array.isArray(value)) return value.map((item) => diagnosticContext(item, depth + 1, seen));
	return Object.fromEntries(
		Object.entries(value).map(([key, item]) => [
			key,
			/authorization|cookie|token|secret|password|csrf|api[-_]?key/i.test(key)
				? "[redacted]"
				: diagnosticContext(item, depth + 1, seen)
		])
	);
}

/** @param {string} level @param {unknown[]} args */
function recordConsole(level, args) {
	PAGE_LOGS.push({
		level,
		message: redact(args.map((value) => diagnosticValue(value)).join(" ")).slice(0, 6000),
		at: Date.now()
	});
	if (PAGE_LOGS.length > PAGE_LOG_LIMIT) PAGE_LOGS.splice(0, PAGE_LOGS.length - PAGE_LOG_LIMIT);
}

/** @param {{ kind: string, message: string, at: number }} entry */
function rememberPageError(entry) {
	PAGE_ERRORS.push(entry);
	if (PAGE_ERRORS.length > PAGE_ERROR_LIMIT) PAGE_ERRORS.splice(0, PAGE_ERRORS.length - PAGE_ERROR_LIMIT);
}

/**
 * Install a bounded console/error buffer. It keeps only the current route's
 * entries when the report drawer asks for context; original console behavior is preserved.
 */
export function initPageDiagnostics() {
	if (consoleCaptureReady) return;
	consoleCaptureReady = true;
	// Keep the native receiver and argument list when forwarding each call.
	const methods = console;
	/** @type {Array<"debug"|"info"|"warn"|"error">} */
	const levels = ["debug", "info", "warn", "error"];
	for (const level of levels) {
		const original = methods[level];
		if (typeof original !== "function") continue;
		methods[level] = (/** @type {unknown[]} */ ...args) => {
			recordConsole(level, args);
			original.apply(console, args);
		};
	}
	if (typeof window === "object") {
		window.addEventListener("toolhub:operation-failed", (event) => {
			if (!(event instanceof CustomEvent)) return;
			const label = event.detail?.operation;
			if (typeof label === "string" && /^[a-z][a-z0-9._-]{0,63}$/i.test(label)) {
				rememberPageError({ kind: "operation", message: label, at: Date.now() });
			}
		});
		window.addEventListener("error", (event) => {
			rememberPageError({
				kind: "error",
				message: redact(event.message || "Unknown window error").slice(0, 4000),
				at: Date.now()
			});
		});
		window.addEventListener("unhandledrejection", (event) => {
			rememberPageError({ kind: "unhandledrejection", message: diagnosticValue(event.reason), at: Date.now() });
		});
	}
}

/** @param {string} [path] */
export function markPageDiagnostics(path = typeof location === "object" ? location.pathname : "/") {
	pageStartedAt = Date.now();
	pagePath = path.replace(/[?#].*/s, "");
}

/** @template {{at:number}} T @param {T[]} items */
function recent(items) {
	return items.filter((item) => item.at >= pageStartedAt);
}

export function pageDiagnostics() {
	const navigation = /** @type {PerformanceNavigationTiming | undefined} */ (
		perf()?.getEntriesByType?.("navigation")[0]
	);
	return {
		url: typeof location === "object" ? location.origin + location.pathname : pagePath,
		path: pagePath,
		title: typeof document === "object" ? redact(document.title) : "",
		locale: typeof document === "object" ? document.documentElement.lang : "",
		translations: translationMetrics(),
		userAgent: typeof navigator === "object" ? navigator.userAgent : "",
		platform: typeof navigator === "object" ? navigator.platform : "",
		viewport:
			typeof window === "object"
				? { width: window.innerWidth, height: window.innerHeight, devicePixelRatio: window.devicePixelRatio }
				: {},
		console: recent(PAGE_LOGS),
		errors: recent(PAGE_ERRORS),
		timings: diagnosticContext(FRONTEND_TIMINGS.slice(-30)),
		navigation: navigation
			? {
					type: navigation.type,
					responseEnd: navigation.responseEnd,
					domContentLoaded: navigation.domContentLoadedEventEnd,
					load: navigation.loadEventEnd
				}
			: null
	};
}

export function observeFirstContentPaint() {
	const p = perf();
	if (typeof globalThis.PerformanceObserver !== "function" || typeof p?.getEntriesByType !== "function") {
		return false;
	}
	/** @param {PerformanceEntry} entry */
	const recordPaint = (entry) => {
		if (entry.name !== "first-contentful-paint") return;
		markFrontendTimingOnce("first-content-paint", { source: "paint", entryType: entry.entryType }, entry.startTime);
	};
	for (const entry of p.getEntriesByType("paint")) recordPaint(entry);
	if (markedOnce.has("first-content-paint")) return true;
	try {
		const observer = new PerformanceObserver((list) => {
			for (const entry of list.getEntries()) recordPaint(entry);
			if (markedOnce.has("first-content-paint")) observer.disconnect();
		});
		observer.observe({ type: "paint", buffered: true });
		return true;
	} catch {
		return false;
	}
}

export function resetFrontendTimingsForTests() {
	FRONTEND_TIMINGS.length = 0;
	markedOnce.clear();
}
