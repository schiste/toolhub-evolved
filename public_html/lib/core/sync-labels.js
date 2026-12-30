// SPDX-License-Identifier: GPL-3.0-or-later
export const SYNC_STATUS = {
	official: "official",
	localDraft: "local_draft",
	localFallback: "local_fallback",
	evolvedReal: "evolved_real",
	syncError: "sync_error"
};
/** @param {string} status @returns {string} */
export function syncStatusLabel(status) {
	return (
		{
			[SYNC_STATUS.official]: "Published to Toolhub",
			[SYNC_STATUS.localDraft]: "Saved locally",
			[SYNC_STATUS.localFallback]: "Saved locally after Toolhub rejected it",
			[SYNC_STATUS.evolvedReal]: "Evolved data",
			[SYNC_STATUS.syncError]: "Sync issue"
		}[status] || "Saved locally"
	);
}
