// SPDX-License-Identifier: GPL-3.0-or-later
import { serverWrite } from "./serversync.js";

/** @param {{title:string,description:string,includeConsole:boolean,context:Record<string,unknown>,clientId:string}} draft */
export function publishApprovedIssue(draft) {
	return serverWrite("POST", "/v1/issue-reports/", { ...draft, approved: true });
}
