// SPDX-License-Identifier: GPL-3.0-or-later
import { backendGetJson } from "./api.js";

export const readStatistics = () => backendGetJson("/v1/statistics/");
export const readCoverageReport = () => backendGetJson("/v1/coverage/");
export const readWorkers = () => backendGetJson("/v1/workers/");
/** @param {string} name */
export const readWorker = (name) => backendGetJson(`/v1/workers/${encodeURIComponent(name)}/`);
