// SPDX-License-Identifier: GPL-3.0-or-later
import { isJsonArray, isJsonRecord } from "./json.js";
export class WriteTimeoutError extends Error {
	constructor() {
		super("The write timed out. Its outcome is unconfirmed. Check Toolhub before trying again.");
		this.name = "TimeoutError";
	}
}
export class BackendError extends Error {
	/**
	 * @param {number} status
	 * @param {string} path
	 * @param {unknown} body
	 */
	constructor(status, path, body) {
		super(`Backend ${status} ${path}`);
		this.name = "BackendError";
		this.status = status;
		this.body = body;
	}
}
/** @param {unknown} error */
export function backendErrorMessage(error) {
	if (error instanceof BackendError) {
		const body = error.body || {};
		if (!isJsonRecord(body)) return JSON.stringify(body);
		const details = body.details || body;
		if (isJsonRecord(details) && typeof details.message === "string") return details.message;
		if (typeof body.error === "string") return body.error;
		return JSON.stringify(details);
	}
	return error instanceof Error ? error.message : String(error);
}
/**
 * Turn a backend or network failure into an actionable message for a person.
 * This intentionally accepts local-fallback response objects as well as thrown
 * errors because official writes can be persisted locally after an upstream
 * rejection.
 * @param {unknown} error
 * @returns {string}
 */
export function backendErrorExplanation(error) {
	if (error instanceof WriteTimeoutError) return error.message;
	const isBackendError = error instanceof BackendError;
	const object = isJsonRecord(error) ? error : null;
	const payload = isBackendError ? error.body : object;
	const body = isJsonRecord(payload) ? payload : {};
	const status = isBackendError
		? error.status
		: Number.isFinite(Number(object?.status))
			? Number(object?.status)
			: null;
	const details = isJsonRecord(body.details) ? body.details : body;
	const rawMessage = [
		body.lastError,
		details.message,
		details.detail,
		body.error,
		error instanceof Error ? error.message : null
	].find((value) => typeof value === "string" && value.trim());
	const message = typeof rawMessage === "string" ? rawMessage.trim() : "The request could not be completed.";
	const normalized = message.toLowerCase();
	const validationErrors = isJsonArray(body.validationErrors)
		? body.validationErrors
				.map((item) => {
					if (typeof item === "string") return item.trim();
					if (!isJsonRecord(item)) return "";
					const field = item.field || item.name;
					const detail = item.message || item.detail || item.error;
					return detail ? `${field ? `${field}: ` : ""}${detail}`.trim() : "";
				})
				.filter(Boolean)
		: [];
	const prefix = status ? `HTTP ${status}: ` : "";

	if (
		body.reauth ||
		status === 401 ||
		/oauth grant|sign[- ]in is required|authorization has expired/.test(normalized)
	) {
		return `${prefix}Your Toolhub sign-in or authorization has expired. Sign in again, grant Toolhub write access, and retry.`;
	}
	if (status === 403 && /csrf|security session/.test(normalized)) {
		return `${prefix}This page's security session is stale. Reload the page and try again; if it persists, sign in again.`;
	}
	if (status === 403 || /permission|not allowed|forbidden/.test(normalized)) {
		return `${prefix}${message} You are signed in, but this account is not allowed to perform this action. Check your Toolhub permissions or use the account that owns the tool.`;
	}
	if (status === 429) {
		return `${prefix}Too many requests were sent. Wait a moment before trying again.`;
	}
	if ((status === 400 || status === 422) && validationErrors.length > 0) {
		return `${prefix}Toolhub rejected the submitted data. Fix these fields: ${validationErrors.join("; ")}.`;
	}
	if (status === 502 || status === 503 || status === 504 || /unavailable|timed out|timeout/.test(normalized)) {
		return `${prefix}Toolhub is temporarily unavailable. No official change was published; wait a moment and retry.`;
	}
	if (
		!isBackendError &&
		(error instanceof TypeError || /network|fetch|failed to fetch|load failed/.test(normalized))
	) {
		return "Could not reach Toolhub Evolved. Check your connection, VPN, or content blocker, then retry.";
	}
	return `${prefix}${message} No official change was published; retry or report this error if it continues.`;
}
